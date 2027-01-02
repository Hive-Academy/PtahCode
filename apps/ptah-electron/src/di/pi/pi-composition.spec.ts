import type { PiDiscoverCommands } from './pi-command';
import * as commands from './pi-command';
import 'reflect-metadata';
import {
  PAGE_QUESTION_DENY_MESSAGE,
  SessionMetadataStore,
  type UnattendedSessionPolicy,
} from '@ptah-extension/agent-sdk';
import {
  SessionId,
  getCustomProviderEntries,
  setCustomProviderEntries,
} from '@ptah-extension/shared';
import {
  createMockStateStorage,
  createMockWorkspaceProvider,
} from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  defaultOrphanCleanupDependencies,
  PtahFileSettingsManager,
} from '@ptah-extension/platform-core';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  mkdtempSync,
  rmSync,
  writeFileSync,
  mkdirSync,
  symlinkSync,
  existsSync,
  readFileSync,
  realpathSync,
  readdirSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'node:http';
import { EventEmitter, once } from 'node:events';
import {
  CustomProviderStore,
  ReactiveSettingsStore,
} from '@ptah-extension/settings-core';
import {
  createProviderSessionHistoryPort,
  createProviderSessionChatHostPorts,
  createProviderSessionOpenRequests,
  ProviderSessionPool,
  type ProviderSessionChatHostPorts,
} from '@ptah-extension/rpc-handlers';
import type { ProviderApprovalSink } from '@ptah-extension/provider-session-contracts';
import { NativeToolBridge } from '@ptah-extension/vscode-lm-tools';
import {
  AgentSpawnEnvironment,
  PI_CHILD_SAVED_ONLY,
} from '@ptah-extension/cli-agent-runtime';
import * as connections from './pi-connection';
import { piProcessFactory, type PiSpawnOptions } from './pi-isolation';
import { createPiWorkerJobs } from './pi-worker-job';
import { signalPid } from '../safe-pid';
import { waitForPidFile } from './pi-test-pids';
import { PiLiveSession, PiChatRuntime } from './pi-runtime';
import {
  createPiComposition,
  isPiPolicyRoot,
  piConnections,
  piSettings,
} from './pi-composition';
import type { PiMcpGatewayPort } from './pi-mcp';
import {
  PiChannel,
  piAddressFromOpen,
  type PiAddress,
  type PiHostMessage,
  type PiWorkerMessage,
} from './pi-protocol';
import type { PiProcess } from './pi-isolation';

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error('Missing test fixture');
  return value;
}
class Child implements PiProcess {
  pid = 123;
  exit!: () => void;
  exited = new Promise<void>((resolve) => {
    this.exit = resolve;
  });
  listener?: (frame: unknown) => void;
  worker?: PiChannel<'worker'>;
  address?: PiAddress;
  messages: PiHostMessage[] = [];
  outbound: unknown[] = [];
  autoClose = true;
  kill: jest.Mock<void, Parameters<PiProcess['kill']>> = jest.fn(() =>
    this.exit(),
  );
  listen(listener: (frame: unknown) => void) {
    this.listener = listener;
    return () => {
      this.listener = undefined;
    };
  }
  post = (frame: unknown) => {
    queueMicrotask(() => {
      if (!this.worker) {
        this.address = piAddressFromOpen(frame);
        this.worker = new PiChannel('worker', this.address, (raw) => {
          this.outbound.push(raw);
          queueMicrotask(() => this.listener?.(raw));
        });
      }
      const msg = this.worker.receive(frame);
      if (!msg) return;
      this.messages.push(msg);
      if (msg.type === 'open')
        this.send({ type: 'ready', nativeId: msg.nativeId });
      if (msg.type === 'ping')
        this.send({ type: 'pong', requestId: msg.requestId });
      if (msg.type === 'close' && this.autoClose) this.exit();
      if (
        msg.type === 'prompt' ||
        msg.type === 'compact' ||
        msg.type === 'steer'
      )
        this.send({
          type: 'admitted',
          turnId: msg.turnId,
          ...(msg.type === 'steer' ? { requestId: msg.requestId } : {}),
        });
      if (msg.type === 'cancel')
        this.send({
          type: 'settled',
          turnId: msg.turnId,
          status: 'interrupted',
        });
      if (msg.type === 'inferenceReply')
        this.send({
          type: 'replyCredit',
          turnId: msg.turnId,
          requestId: msg.requestId,
          index: msg.index,
        });
    });
  };
  send(msg: PiWorkerMessage) {
    required(this.worker).send(msg);
  }
}

async function until(check: () => boolean) {
  for (let i = 0; i < 500; i++) {
    if (check()) return;
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
  throw new Error('Missing Pi frame');
}
/** A point that a mock reaches, so that a test waits for it and not for a time. */
function signal() {
  let fire!: () => void;
  const fired = new Promise<void>((resolve) => (fire = resolve));
  return { fire, fired };
}
/** Runs after all pending promise callbacks of the mocked process cleanup. */
const drain = () => new Promise<void>((resolve) => setImmediate(resolve));
const key = 'fake-local-only-123456789';
const saved = 'provider.ptah-pi.selection';
const choice = {
  sourceId: 'unsloth-local',
  connectionId: 'studio',
  model: 'qwen',
  contextWindow: 8192,
  outputLimit: 1024,
  toolProfile: 'coding',
  promptProfile: 'small',
};
const sample =
  "const password = 'token'; const key = 'data:image/png;base64," +
  'A'.repeat(2048) +
  "';";
async function fixture(
  instructions?: string,
  permission: 'plan' | 'ask' = 'ask',
) {
  const temp = realpathSync(mkdtempSync(join(tmpdir(), 'pi-host-')));
  const root = join(temp, 'root'),
    workspacePath = join(temp, 'link'),
    userData = join(temp, 'data');
  mkdirSync(root);
  mkdirSync(userData);
  symlinkSync(root, workspacePath, 'dir');
  writeFileSync(join(root, 'source.ts'), sample);
  const requests: string[] = [];
  const server = createServer((req, res) => {
    let body = '';
    req.setEncoding('utf8');
    req.on('data', (part) => (body += part));
    req.on('end', () => {
      if (req.headers.authorization === 'Bearer ' + key) requests.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end('data: [DONE]\n\n');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw new Error('No port');
  const values = new Map<string, unknown>([
    [saved, choice],
    [
      'provider.custom.entries',
      [
        {
          id: 'studio',
          name: 'Studio',
          baseUrl: 'http://127.0.0.1:' + addr.port + '/v1',
          lane: 'openai',
        },
      ],
    ],
  ]);
  const unused = () => {
    throw new Error('Unexpected settings access');
  };
  const settings = new ReactiveSettingsStore({
    readGlobal: <T>(name: string) => values.get(name) as T | undefined,
    writeGlobal: async (name, value) => {
      values.set(name, value);
    },
    readSecret: unused,
    writeSecret: unused,
    deleteSecret: unused,
    watchGlobal: unused,
    watchSecret: unused,
    flushSync: unused,
  });

  const children: Child[] = [];
  const logger = {
    debug: jest.fn(),
    error: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
  };
  const card = {
    action: 'spawn',
    target: 'codex',
    folder: root,
    effectiveMode: 'plan',
    proposedMode: 'plan',
    network: false,
    instruction: 'inspect',
    separateLaneSpending: true,
  } as const;
  const contexts: Array<typeof AgentSpawnEnvironment.piCall> = [];
  const folders = [workspacePath];
  const deps = {
    workspaceProvider: { getWorkspaceFolders: () => folders },
    logger,
    onToolResult: jest.fn(),
    ptahAPI: {
      agent: {
        spawn: async () => {
          await Promise.resolve();
          contexts.push(AgentSpawnEnvironment.piCall);
          return { agentId: 'lane', cli: 'codex', status: 'running' };
        },
      },
      diagnostics: {
        getErrors: async () => {
          contexts.push(AgentSpawnEnvironment.piCall);
          return { status: 'available', diagnostics: [], requestedFiles: [] };
        },
      },
    },
  };
  const disposeOwner = jest.fn();
  const owner = new AbortController();
  const showMessageBox = jest.fn(async () => ({ response: 1 }));
  const mcpCall = jest.fn(async () => ({
    content: [{ type: 'text', text: 'ticket 7 is open' }],
  }));
  const mcpGateway = {
    listTools: async () => [
      {
        name: 'tracker__get_ticket',
        description: '[Tracker via Ptah] Read one ticket.',
        inputSchema: {
          type: 'object',
          properties: { id: { type: 'number' } },
          required: ['id'],
        },
      },
    ],
    isGatewayTool: (name: string) => name === 'tracker__get_ticket',
    callTool: mcpCall,
  } as unknown as PiMcpGatewayPort;
  const services = jest.fn(() => ({
    mcpGateway,
    userData,
    logger,
    fetch,
    connections: new CustomProviderStore(settings),
    keys: {
      getProviderKey: async () => key,
      getCredential: async () => undefined,
    },
    secrets: {
      getValueProtection: () => 'unknown' as const,
      getValueRevision: () => 'fixture-key-revision',
      onDidChange: () => ({ dispose: jest.fn() }),
    },
    roots: () => folders,
    manager: {
      getStatus: jest.fn(),
      previewPiLane: jest.fn().mockResolvedValue(card),
    },
    askQuestion: jest.fn(),
    asksOnPage: jest.fn(() => false),
    askPlan: jest.fn(),
    childPolicy: jest.fn<
      UnattendedSessionPolicy | undefined,
      [readonly string[]]
    >(),
    hooks: {
      sessionStart: { notifyAll: jest.fn() },
      userPromptSubmit: { notifyAll: jest.fn() },
      postToolUse: { notifyAll: jest.fn() },
      stop: { notifyAll: jest.fn() },
      sessionEnd: { notifyAll: jest.fn() },
    },
    setChatMode: jest.fn(),
    discoverCommands: jest.fn<
      ReturnType<PiDiscoverCommands>,
      Parameters<PiDiscoverCommands>
    >(async () => ({ success: true, commands: [] })),
    skills: async (): Promise<
      { name: string; description: string; directory: string }[]
    > => [],
    spawn: () => {
      const child = new Child();
      children.push(child);
      return child;
    },
    bridge: (current: ConstructorParameters<typeof NativeToolBridge>[0]) =>
      new NativeToolBridge(
        current,
        () =>
          deps as unknown as ReturnType<
            ConstructorParameters<typeof NativeToolBridge>[1]
          >,
      ),
  }));
  function compose() {
    const host = createPiComposition({
      userData,
      logger,
      settings,
      services,
      capture: () => () => ({
        signal: owner.signal,
        showMessageBox,
        dispose: disposeOwner,
      }),
    });
    const pool = new ProviderSessionPool({
      runtimeFor: () => ({
        profile: 'pi',
        load: false,
        runtime: {
          open: (r, s) => {
            if (r.profile !== 'pi') throw new Error();
            return host.open(r, s);
          },
        },
      }),
      pidLedger: { record: jest.fn(), remove: jest.fn() },
      logger,
    });
    return { host, pool };
  }
  const { host, pool } = compose();
  const ports = host.bind(
    {
      tabId: (id: string) => id,
      prepare: async () => ({ seed: { profile: 'pi' }, open: {} }),
      acquire: async (
        {
          sessionId: runId,
          approvals,
          resume,
        }: Parameters<ProviderSessionChatHostPorts['acquire']>[0],
        signal: AbortSignal,
      ) => {
        const nativeSessionId = resume?.nativeSessionId;
        const selection = required(
          host.selection({ runId, workspacePath, nativeSessionId }),
        );
        return pool.acquire(
          runId,
          {
            profile: 'pi',
            providerId: 'ptah-pi',
            workspaceRoot: workspacePath,
            nativeSessionId,
            assertCurrent() {
              if (host.generation() === undefined)
                throw new Error('Pi disabled');
            },
            openOptionsKey: String(host.generation()) + selection.model,
            build: ({ attach }) => ({
              ...selection,
              instructions,
              runId,
              approvals,
              attach,
              profile: 'pi',
              consumer: 'chat',
              toolProfile: 'coding',
              policy: { cwd: workspacePath, permission },
            }),
          },
          signal,
        );
      },
      release: pool.release.bind(pool),
      releaseAll: pool.releaseAll.bind(pool),
    } as unknown as ProviderSessionChatHostPorts,
    (id) => pool.retirePi(id),
  );
  async function open(
    id = 'one',
    nativeSessionId?: string,
    signal = new AbortController().signal,
    savedOnly = false,
  ) {
    const sessionId = id as NonNullable<Parameters<typeof ports.prepare>[1]>;
    if (settings.readGlobal(saved) == null)
      await settings.writeGlobal(saved, choice);
    const request = jest
      .fn<
        ReturnType<ProviderApprovalSink['request']>,
        Parameters<ProviderApprovalSink['request']>
      >()
      .mockResolvedValue('accept');
    const prepared = await ports.prepare(
      (savedOnly ? { [PI_CHILD_SAVED_ONLY]: true } : {}) as never,
      sessionId,
    );
    const session = await ports.acquire(
      {
        ...prepared,
        sessionId,
        tabId: 'first-tab',
        approvals: { request },
        resume: nativeSessionId
          ? { nativeSessionId, onFailure: 'error' }
          : undefined,
      },
      signal,
    );
    const child = required(children.at(-1));
    const turn = await session.prompt({ text: 'hello' });
    const invoke = async (
      name: string,
      args: Extract<PiWorkerMessage, { type: 'invoke' }>['args'],
    ) => {
      const requestId = String(child.messages.length + 1);
      child.send({ type: 'invoke', ...turn, name, args, requestId });
      const reply = () =>
        child.messages.find(
          (m) =>
            (m.type === 'toolResult' || m.type === 'refused') &&
            m.requestId === requestId,
        );
      await until(() => !!reply());
      const frame = reply();
      if (frame?.type === 'refused') return { error: frame.reason };
      if (frame?.type !== 'toolResult') throw new Error();
      return frame.result;
    };
    /** The worker stores the user message before the model can call a tool. */
    const storeUser = async (id = 'user') => {
      child.send({
        ...turn,
        type: 'entry',
        requestId: 'store-' + id,
        entry: {
          type: 'message',
          id,
          parentId: null,
          timestamp: new Date().toISOString(),
          message: { role: 'user', timestamp: 1, content: 'hello' },
        },
      });
      await until(() =>
        child.messages.some(
          (m) => m.type === 'stored' && m.requestId === 'store-' + id,
        ),
      );
    };
    /** Act as the worker: report the output of an approved Pi tool. */
    const report = async (output: string) => {
      // A mode change can send a new tool list after the result.
      const approved = child.messages
        .filter((message) => message.type !== 'catalog')
        .at(-1);
      if (approved?.type !== 'toolResult') throw new Error();
      const { requestId } = approved;
      const count = child.messages.length;
      child.send({
        ...turn,
        type: 'toolDone',
        requestId,
        output,
        isError: false,
      });
      await until(() => child.messages.length > count);
      const clean = child.messages.at(-1);
      if (clean?.type !== 'toolResult' || clean.requestId !== requestId)
        throw new Error();
      return clean.result;
    };
    return {
      child,
      session,
      request,
      turn,
      storeUser,
      invoke,
      report,
      finish: async () => {
        child.send({ ...turn, type: 'settled', status: 'completed' });
        await until(() => !session.isTurnRunning());
      },
    };
  }
  return {
    mcpCall,
    open,
    compose,
    workspacePath,
    children,
    host,
    services,
    userData,
    requests,
    root,
    logger,
    pool,
    card,
    contexts,
    diagnostics: deps.ptahAPI.diagnostics,
    settings,
    ports,
    folders,
    owner,
    disposeOwner,
    showMessageBox,
    async dispose() {
      await pool.dispose();
      await host.dispose();
      server.close();
      server.closeAllConnections();
      rmSync(temp, { force: true, recursive: true });
    },
  };
}
describe('Pi Electron host', () => {
  let f: Awaited<ReturnType<typeof fixture>>;
  beforeEach(async () => {
    f = await fixture();
  });
  it('rechecks plugin enablement before reading an open chat skill', async () => {
    const directory = join(realpathSync(f.workspacePath), 'plugin');
    mkdirSync(directory);
    writeFileSync(join(directory, 'SKILL.md'), 'fixture');
    const skills = jest
      .fn()
      .mockResolvedValue([{ name: 'fixture', directory, description: 'test' }]);
    f.services.mockReturnValue({ ...f.services(), skills });
    const chat = await f.open();
    await chat.finish();
    skills.mockResolvedValue([]);
    await expect(
      chat.session.prompt({ text: '/fixture', userTypedSlash: true }),
    ).rejects.toThrow('skill disabled');
  });
  it('refuses a child attach without a saved grant before prompting or spawning', async () => {
    await expect(f.open('child', undefined, undefined, true)).rejects.toThrow();
    expect(f.showMessageBox).not.toHaveBeenCalled();
    expect(f.children).toHaveLength(0);
    await f.open();
    await f.open('child', undefined, undefined, true);
    expect(f.showMessageBox).toHaveBeenCalledTimes(1);
  });
  it('keeps consent time outside the tool setup deadline', async () => {
    let approve!: (result: { response: number }) => void;
    f.showMessageBox.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          approve = resolve;
        }),
    );
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    try {
      const pending = f.open();
      await jest.advanceTimersByTimeAsync(31000);
      expect(f.showMessageBox).toHaveBeenCalledTimes(1);
      expect(f.children).toHaveLength(0);
      approve({ response: 1 });
      await pending;
    } finally {
      jest.useRealTimers();
    }
  });
  it('sends an empty catalog without listing disabled tools', async () => {
    const key = 'provider.ptah-pi.selection';
    const selection = f.settings.readGlobal<Record<string, unknown>>(key);
    await f.settings.writeGlobal(key, {
      ...selection,
      toolProfile: 'disabled',
    });
    const list = jest.spyOn(NativeToolBridge.prototype, 'list');
    try {
      const a = await f.open();
      expect(a.child.messages[0]).toMatchObject({
        toolProfile: 'disabled',
        catalog: [],
      });
      expect(list).not.toHaveBeenCalled();
    } finally {
      list.mockRestore();
    }
  });
  it('logs skipped tools through the host', async () => {
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockResolvedValueOnce([
        {
          name: 'ptah_grep',
          description: 'test',
          inputSchema: {
            type: 'object',
            properties: {},
            required: ['missing'],
          },
        },
      ]);
    try {
      await f.open();
      expect(f.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('ptah_grep'),
      );
    } finally {
      list.mockRestore();
    }
  });
  it('logs only a reason code for unresolved user data', async () => {
    f.services.mockReturnValue({
      ...f.services(),
      userData: join(f.userData, 'missing'),
    });
    await expect(f.open()).rejects.toThrow();
    expect(f.logger.warn).toHaveBeenCalledWith('PI_USER_DATA_UNRESOLVED');
  });
  it('reports shortened role restrictions to the worker and log', async () => {
    const g = await fixture('restriction '.repeat(2000));
    try {
      const a = await g.open();
      expect(a.child.messages[0]).toMatchObject({
        instructions: expect.stringContaining('Role instructions shortened.'),
      });
      expect(g.logger.warn).toHaveBeenCalledWith('PI_ROLE_TRUNCATED');
    } finally {
      await g.dispose();
    }
  });
  it('accepts a linked userData parent for consent and history', async () => {
    const link = join(f.root, 'parent');
    symlinkSync(join(f.userData, '..'), link, 'junction');
    const services = f.services();
    f.services.mockReturnValue({ ...services, userData: join(link, 'data') });
    await f.open();
    expect(existsSync(join(f.userData, 'pi', 'history'))).toBe(true);
  });
  it('refuses a linked pi directory', async () => {
    symlinkSync(f.root, join(f.userData, 'pi'), 'junction');
    await expect(f.open()).rejects.toThrow();
    expect(f.children).toHaveLength(0);
  });
  it('revokes the live chat if its bridge fails after applying a mode', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const a = await f.open();
    await a.invoke('ptah_agent_spawn', spawn);
    const lease = required(f.contexts[0]?.lease);
    jest.spyOn(services, 'bridge').mockImplementationOnce(() => {
      throw Error();
    });
    await expect(a.session.setPermission('plan')).resolves.toMatchObject({
      timing: 'effectiveNow',
    });
    expect(() => lease()).toThrow();
    expect(f.disposeOwner).toHaveBeenCalled();
  });
  it('rejects a replay at the gate even across mode changes', async () => {
    const a = await f.open();
    if (!(a.session instanceof PiLiveSession)) throw Error();
    const op = a.session['operation'](required(a.session['turn']), 'same');
    const gate = a.session['ports'].gate;
    expect((await gate(op, 'read', { path: 'source.ts' })).outcome).toBe(
      'completed',
    );
    f.host.permissionChanged('one', 'plan');
    expect((await gate(op, 'read', { path: 'source.ts' })).outcome).toBe(
      'failed',
    );
    expect(
      (await gate({ ...op, requestId: 'new' }, 'read', { path: 'source.ts' }))
        .outcome,
    ).toBe('completed');
  });
  it('recovers after unconfirmed shutdown without restoring old authority', async () => {
    const create = jest.spyOn(connections, 'createPiConnection');
    const a = await f.open();
    const connection: ReturnType<typeof connections.createPiConnection> =
      create.mock.results[0].value;
    create.mockRestore();
    const grant = required(connection.grants.current('one', 'qwen'));
    if (!(a.session instanceof PiLiveSession)) throw Error();
    const op = a.session['operation'](required(a.session['turn']), 'old');
    const ports = a.session['ports'];
    await a.invoke('ptah_agent_spawn', spawn);
    const lease = required(f.contexts[0]?.lease);
    a.child.autoClose = false;
    a.child.kill.mockImplementation(() => undefined);
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    try {
      await f.settings.writeGlobal(saved, undefined);
      await jest.advanceTimersByTimeAsync(4000);
      expect(f.logger.warn).toHaveBeenCalledWith(
        'Pi could not confirm worker shutdown.',
      );
      jest.useRealTimers();
      const b = await f.open('one', a.session.nativeSessionId);
      expect(grant.signal.aborted).toBe(true);
      expect(connection.grants.current('one', 'qwen')?.signal.aborted).toBe(
        false,
      );
      expect(b.child).not.toBe(a.child);
      expect(() => lease()).toThrow();
      expect(
        (await ports.gate(op, 'read', { path: 'source.ts' })).outcome,
      ).toBe('failed');
      await expect(
        ports.inference(op, {}, async () => undefined),
      ).rejects.toThrow('Pi chat is no longer active');
      expect(f.requests).toHaveLength(0);
      a.child.exit();
      await new Promise((resolve) => setImmediate(resolve));
      expect(await b.invoke('read', { path: 'source.ts' })).toContain(
        'source.ts',
      );
      await b.report(sample);
      await b.finish();
    } finally {
      jest.useRealTimers();
      a.child.exit();
    }
  });
  it('bounds stop waits on open and disposal and honors cancellation', async () => {
    await f.open();
    let done!: () => void;
    const pending = new Promise<void>((resolve) => {
      done = resolve;
    });
    const stop = jest
      .spyOn(PiChatRuntime.prototype, 'dispose')
      .mockReturnValue(pending);
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    try {
      await f.settings.writeGlobal(saved, undefined);
      const cancel = new AbortController();
      const cancelled = expect(
        f.open('cancel', undefined, cancel.signal),
      ).rejects.toThrow();
      await jest.advanceTimersByTimeAsync(1);
      cancel.abort();
      await cancelled;
      const timed = expect(f.open('other')).rejects.toThrow(
        'Pi is still stopping. Try again.',
      );
      await jest.advanceTimersByTimeAsync(10000);
      await timed;
      const disposed = f.host.dispose();
      await jest.advanceTimersByTimeAsync(10000);
      await disposed;
    } finally {
      done();
      stop.mockRestore();
      jest.useRealTimers();
    }
  });
  afterEach(async () => {
    await f.dispose();
  });
  it('publishes TodoWrite in the existing chat tool format and rejects malformed lists', async () => {
    const live = await f.open();
    const stream = live.session.events(new AbortController().signal);
    const events = stream[Symbol.asyncIterator]();
    const input = {
      todos: [
        { content: 'Review', status: 'pending', activeForm: 'Reviewing' },
      ],
    };
    await expect(live.invoke('TodoWrite', input)).resolves.toBe(
      'Todo list updated.',
    );
    expect((await events.next()).value).toMatchObject({
      type: 'toolStarted',
      toolName: 'TodoWrite',
      input,
    });
    expect((await events.next()).value).toMatchObject({
      type: 'toolCompleted',
      status: 'completed',
    });
    expect(
      await live.invoke('TodoWrite', { todos: [{ name: 'invalid' }] }),
    ).toHaveProperty('error');
    expect(live.request).not.toHaveBeenCalled();
  });
  it('binds question cards to the host tab and returns only the user answers', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const answers = { choice: 'B' };
    services.askQuestion.mockResolvedValue({
      behavior: 'allow',
      updatedInput: { answers },
    });
    const id = SessionId.create();
    const live = await f.open(id);
    const input = {
      questions: [
        {
          question: 'Choice?',
          header: 'Choice',
          multiSelect: false,
          options: ['A', 'B'].map((label) => ({ label, description: label })),
        },
      ],
    };
    await live.invoke('AskUserQuestion', { ...input, tabId: 'forged' });
    expect(services.askQuestion).not.toHaveBeenCalled();
    services.askQuestion.mockImplementationOnce(
      async (_input, _request, _session, signal) => {
        await live.session.setPermission('yolo');
        signal.throwIfAborted();
        return { behavior: 'allow', updatedInput: { answers } };
      },
    );
    expect(await live.invoke('AskUserQuestion', input)).toContain(
      JSON.stringify(answers),
    );
    expect(services.askQuestion).toHaveBeenCalledWith(
      input,
      expect.any(String),
      id,
      expect.any(AbortSignal),
      id,
    );
    expect(live.request).not.toHaveBeenCalled();
  });
  it('refuses a question with the page text when the chat asks on the page', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const id = SessionId.create();
    const live = await f.open(id);
    const input = {
      questions: [
        {
          question: 'Choice?',
          header: 'Choice',
          multiSelect: false,
          options: ['A', 'B'].map((label) => ({ label, description: label })),
        },
      ],
    };
    services.asksOnPage.mockReturnValue(true);
    expect(await live.invoke('AskUserQuestion', input)).toEqual({
      error: PAGE_QUESTION_DENY_MESSAGE,
    });
    expect(services.asksOnPage).toHaveBeenCalledWith(id);
    expect(services.askQuestion).not.toHaveBeenCalled();
  });
  it('leaves plan mode only after the user approves the plan', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const id = SessionId.create();
    const live = await f.open(id);
    services.setChatMode.mockImplementation(async (_id, mode) => {
      await live.session.setPermission(mode);
    });
    const plan = { plan: '# Plan' };
    expect(await live.invoke('ExitPlanMode', plan)).toEqual({
      error: 'ExitPlanMode is only available in plan mode.',
    });
    expect(services.askPlan).not.toHaveBeenCalled();
    await live.session.setPermission('plan');
    services.askPlan.mockResolvedValueOnce({
      behavior: 'deny',
      message: 'Add tests',
    });
    expect(JSON.stringify(await live.invoke('ExitPlanMode', plan))).toContain(
      'Add tests',
    );
    expect(live.session.getPermission?.()).toBe('plan');
    services.askPlan.mockResolvedValueOnce({ behavior: 'allow' });
    expect(JSON.stringify(await live.invoke('ExitPlanMode', plan))).toContain(
      'Plan approved',
    );
    expect(services.setChatMode).toHaveBeenCalledTimes(1);
    expect(services.setChatMode).toHaveBeenCalledWith(id, 'ask');
    expect(live.session.getPermission?.()).toBe('ask');
  });
  it('rebuilds the plan catalog and decodes a newly available lane call in the same turn', async () => {
    const g = await fixture(undefined, 'plan');
    // Exercise the describe-context boundary with a worker catalog sink.
    const updateCatalog = jest.fn();
    const openSession = PiChatRuntime.prototype.open;
    const runtime = jest
      .spyOn(PiChatRuntime.prototype, 'open')
      .mockImplementationOnce(function (this: PiChatRuntime, request, signal) {
        const ports = this['ports'];
        const describe = ports.describe;
        ports.describe = (r, context, abort) =>
          describe(r, Object.assign({}, context, { updateCatalog }), abort);
        return openSession.call(this, request, signal);
      });
    try {
      const services = g.services();
      g.services.mockReturnValue(services);
      const live = await g.open(SessionId.create());
      const open = live.child.messages[0];
      if (open.type !== 'open') throw Error('Expected the open catalog');
      expect(open.catalog.map((entry) => entry.name)).not.toContain(
        'ptah_agent_spawn',
      );
      services.setChatMode.mockImplementation(async (_id, mode) => {
        await live.session.setPermission(mode);
      });
      services.askPlan.mockResolvedValueOnce({ behavior: 'allow' });
      expect(
        JSON.stringify(
          await live.invoke('ExitPlanMode', { plan: 'Delegate the task' }),
        ),
      ).toContain('Plan approved');
      expect(updateCatalog).toHaveBeenCalledWith(
        expect.arrayContaining([
          expect.objectContaining({ name: 'ptah_agent_spawn', deferred: true }),
        ]),
      );
      await live.invoke('ptah_agent_spawn', spawn);
      expect(live.request).toHaveBeenCalledTimes(1);
      expect(g.contexts).toHaveLength(1);
    } finally {
      runtime.mockRestore();
      await g.dispose();
    }
  });
  it('ignores a plan card that was open while the user changed the mode', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const live = await f.open(SessionId.create());
    await live.session.setPermission('plan');
    services.askPlan.mockImplementationOnce(async (_i, _r, _s, signal) => {
      await live.session.setPermission('ask');
      await live.session.setPermission('plan');
      expect(signal.aborted).toBe(true);
      return { behavior: 'allow' };
    });
    expect(
      JSON.stringify(await live.invoke('ExitPlanMode', { plan: '# Plan' })),
    ).toContain('permission mode changed');
    expect(services.setChatMode).not.toHaveBeenCalled();
    expect(live.session.getPermission?.()).toBe('plan');
  });
  it('removes stored keys from the reason of a rejected plan', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const live = await f.open(SessionId.create());
    // The host learns the key when it sends the first model request.
    const messages = [{ role: 'user', content: 'hello' }];
    live.child.send({
      ...live.turn,
      type: 'inference',
      requestId: 'first',
      body: { model: 'qwen', stream: true, max_tokens: 64, messages },
    });
    await until(() =>
      live.child.messages.some((m) => m.type === 'inferenceReply' && m.end),
    );
    await live.session.setPermission('plan');
    services.askPlan.mockResolvedValueOnce({
      behavior: 'deny',
      message: 'Use ' + key + ' here',
    });
    const reply = JSON.stringify(
      await live.invoke('ExitPlanMode', { plan: '# Plan' }),
    );
    expect(reply).toContain('here');
    expect(reply).not.toContain(key);
  });
  it('tells the hook listeners about a chat from start to end', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const id = SessionId.create();
    const live = await f.open(id);
    await live.storeUser();
    await live.session.setPermission('yolo');
    await live.invoke('write', { path: 'new.txt', content: 'new' });
    await live.report('done');
    await live.finish();
    f.ports.release(id, 'tab-closed');
    await until(
      () => services.hooks.sessionEnd.notifyAll.mock.calls.length > 0,
    );
    const session = { sessionId: id, workspaceRoot: f.root };
    for (const hook of Object.values(services.hooks)) {
      expect(hook.notifyAll).toHaveBeenCalledTimes(1);
      expect(hook.notifyAll).toHaveBeenCalledWith(
        expect.objectContaining(session),
      );
    }
    expect(services.hooks.sessionEnd.notifyAll).toHaveBeenCalledWith(
      expect.objectContaining({ cause: 'tab-close' }),
    );
    expect(services.hooks.postToolUse.notifyAll).toHaveBeenCalledWith(
      expect.objectContaining({
        toolName: 'Write',
        toolInput: expect.objectContaining({ file_path: 'new.txt' }),
      }),
    );
  });
  it.each(['quit', 'crash'])(
    'tells the hook listeners once why a chat ended on %s',
    async (reason) => {
      const services = f.services();
      f.services.mockReturnValue(services);
      const { child } = await f.open(SessionId.create());
      const { notifyAll } = services.hooks.sessionEnd;
      if (reason === 'quit') {
        f.host.quit();
        await f.pool.dispose();
        await f.host.dispose();
      } else child.exit();
      await until(() => notifyAll.mock.calls.length > 0);
      expect(notifyAll).toHaveBeenCalledTimes(1);
      expect(notifyAll).toHaveBeenCalledWith(
        expect.objectContaining({
          cause: reason === 'quit' ? 'host-shutdown' : 'provider-error',
        }),
      );
    },
  );
  it('expands only the selected command inside its own chat and refuses oversized or unknown commands', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const command = {
      name: 'orchestrate',
      description: '',
      scope: 'project',
      source: 'command',
      template: 'Task $ARGUMENTS',
    } as const;
    services.discoverCommands.mockResolvedValue({
      success: true,
      commands: [
        command,
        { ...command, name: 'other', template: 'unselected-body' },
      ],
    });
    const live = await f.open();
    await live.finish();
    expect(services.discoverCommands).not.toHaveBeenCalled();
    const typed = { text: '/orchestrate one', userTypedSlash: true as const };
    await expect(
      live.session.prompt({ ...typed, text: '/missing' }),
    ).rejects.toThrow('Unknown Pi command');
    services.discoverCommands.mockResolvedValueOnce({
      success: true,
      commands: [{ ...command, template: 'large '.repeat(100000) }],
    });
    await expect(live.session.prompt(typed)).rejects.toThrow('model window');
    services.discoverCommands.mockImplementationOnce(async () => {
      await live.session.setPermission('plan');
      return { success: true, commands: [command] };
    });
    await live.session.prompt(typed);
    expect(services.discoverCommands).toHaveBeenCalledWith(
      realpathSync(f.workspacePath),
    );
    expect(
      live.child.messages.filter((m) => m.type === 'prompt').map((m) => m.text),
    ).toEqual(['hello', 'Task one']);
  });
  it('wires reserved codex commands and the chat gate without discovery', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const live = await f.open();
    await live.finish();
    await live.session.prompt({ text: '/codex:gate on', userTypedSlash: true });
    expect(
      live.child.messages.filter((m) => m.type === 'prompt').at(-1),
    ).toMatchObject({ text: expect.stringContaining('gate is on') });
    expect(services.discoverCommands).not.toHaveBeenCalled();
  });
  it('checks the changed turn id and clears gate activity between turns', async () => {
    const services = f.services();
    services.manager.previewPiLane.mockResolvedValue({
      ...f.card,
      effectiveMode: 'auto-edit',
      proposedMode: 'auto-edit',
    });
    f.services.mockReturnValue(services);
    const a = await f.open();
    await a.storeUser();
    if (!(a.session instanceof PiLiveSession)) throw Error();
    const ports = a.session['ports'];
    const expansion = await ports.expandCommand?.(a.session['request'], {
      text: '/codex:gate on',
      userTypedSlash: true,
    });
    if (typeof expansion === 'object') expansion.commit?.();
    const turn = a.turn;
    const op = a.session['operation'](
      required(a.session['turn']),
      'write-gate',
    );
    const changed = await ports.gate(op, 'write', {
      path: 'gate-test.ts',
      content: 'changed',
    });
    expect(changed.errorText).toBeUndefined();
    expect(changed.outcome).toBe('completed');
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: turn.turnId,
        status: 'completed',
      }),
    ).toContain('/codex:review');
    // Another write followed by a mismatched turn must not produce a notice.
    await ports.gate({ ...op, requestId: 'write-again' }, 'write', {
      path: 'gate-test.ts',
      content: 'again',
    });
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: 'stale',
        status: 'completed',
      }),
    ).toBeUndefined();
    // A stale turn id must not erase the marker of the active turn.
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: turn.turnId,
        status: 'completed',
      }),
    ).toContain('/codex:review');
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: turn.turnId,
        status: 'completed',
      }),
    ).toBeUndefined();
    const shell = await ports.gate({ ...op, requestId: 'bash-gate' }, 'bash', {
      command: 'printf gate',
    });
    expect(shell.outcome).toBe('completed');
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: turn.turnId,
        status: 'completed',
      }),
    ).toContain('/codex:review');
    // Exercise post-spawn tracking with a completed host lane call.
    const call = jest
      .spyOn(NativeToolBridge.prototype, 'call')
      .mockResolvedValueOnce({
        agentId: 'rescue',
        cli: 'codex',
        status: 'running',
      });
    try {
      const spawned = await ports.gate(
        { ...op, requestId: 'spawn-gate' },
        'ptah_agent_spawn',
        { ...spawn, permission: 'auto-edit', network: 'deny' },
      );
      expect(spawned.errorText).toBeUndefined();
      expect(spawned.outcome).toBe('completed');
    } finally {
      call.mockRestore();
    }
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: turn.turnId,
        status: 'completed',
      }),
    ).toContain('/codex:review');
    a.child.send({ ...turn, type: 'settled', status: 'completed' });
    await until(() => !a.session.isTurnRunning());
    const next = await a.session.prompt({ text: 'read only' });
    expect(
      ports.hooks?.gateNotice?.('one', {
        turnId: next.turnId,
        status: 'completed',
      }),
    ).toBeUndefined();
    const b = await f.open('two');
    await b.finish();
    await b.session.prompt({
      text: '/codex:gate status',
      userTypedSlash: true,
    });
    expect(
      b.child.messages.filter((m) => m.type === 'prompt').at(-1),
    ).toMatchObject({ text: expect.stringContaining('gate is off') });
  });
  it('does not apply a gate toggle rejected by the model window check', async () => {
    const a = await f.open();
    await a.finish();
    const expansion = jest
      .spyOn(commands, 'expandPiCommand')
      .mockResolvedValueOnce({ text: 'large '.repeat(100000), nextGate: true });
    try {
      await expect(
        a.session.prompt({ text: '/codex:gate on', userTypedSlash: true }),
      ).rejects.toThrow('model window');
    } finally {
      expansion.mockRestore();
    }
    await a.session.prompt({
      text: '/codex:gate status',
      userTypedSlash: true,
    });
    expect(
      a.child.messages.filter((m) => m.type === 'prompt').at(-1),
    ).toMatchObject({ text: expect.stringContaining('gate is off') });
  });
  it('refuses unavailable commands in Plan mode but permits read commands and gate control', async () => {
    const a = await f.open();
    await a.finish();
    await a.session.setPermission('plan');
    for (const command of [
      'review',
      'adversarial-review',
      'rescue task',
      'cancel lane',
    ]) {
      await expect(
        a.session.prompt({ text: '/codex:' + command, userTypedSlash: true }),
      ).rejects.toThrow('Leave Plan mode');
    }
    for (const command of [
      'status',
      'result lane',
      'setup',
      'gate on',
      'gate status',
      'gate off',
    ]) {
      const turn = await a.session.prompt({
        text: '/codex:' + command,
        userTypedSlash: true,
      });
      a.child.send({ ...turn, type: 'settled', status: 'completed' });
      await until(() => !a.session.isTurnRunning());
    }
  });
  it('refuses lane commands when the agent tools are absent from the catalog', async () => {
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockResolvedValue([
        {
          name: 'ptah_grep',
          description: 'test',
          inputSchema: { type: 'object', properties: {} },
        },
      ]);
    try {
      const a = await f.open();
      await a.finish();
      for (const command of [
        'review',
        'adversarial-review',
        'rescue task',
        'cancel lane',
        'status',
        'result lane',
        'setup',
      ]) {
        await expect(
          a.session.prompt({ text: '/codex:' + command, userTypedSlash: true }),
        ).rejects.toThrow('Enable the Agent tools');
      }
      const turn = await a.session.prompt({
        text: '/codex:gate status',
        userTypedSlash: true,
      });
      a.child.send({ ...turn, type: 'settled', status: 'completed' });
    } finally {
      list.mockRestore();
    }
  });
  it('reads the agent tools at command time, not from the opening catalog', async () => {
    const real = NativeToolBridge.prototype.list;
    let agentTools = true;
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockImplementation(async function (this: NativeToolBridge) {
        const tools = await real.call(this);
        return agentTools
          ? tools
          : tools.filter((tool) => !tool.name.startsWith('ptah_agent_'));
      });
    try {
      const a = await f.open();
      await a.finish();
      // The namespace is disabled after the chat opened.
      agentTools = false;
      await expect(
        a.session.prompt({ text: '/codex:review', userTypedSlash: true }),
      ).rejects.toThrow('Enable the Agent tools');
      // It is enabled again in the same chat.
      agentTools = true;
      const turn = await a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      a.child.send({ ...turn, type: 'settled', status: 'completed' });
      await until(() => !a.session.isTurnRunning());
    } finally {
      list.mockRestore();
    }
  });
  it('names Plan mode when the chat enters it while the catalog loads', async () => {
    const a = await f.open();
    await a.finish();
    const real = NativeToolBridge.prototype.list;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockImplementation(async function (this: NativeToolBridge) {
        await gate;
        return (await real.call(this)).filter(
          (tool) => !tool.name.startsWith('ptah_agent_'),
        );
      });
    try {
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      await until(() => list.mock.calls.length > 0);
      // The mode change rebuilds the catalog too, so it settles after release.
      const planned = a.session.setPermission('plan');
      release();
      await planned;
      await expect(prompt).rejects.toThrow('Leave Plan mode');
    } finally {
      release();
      list.mockRestore();
    }
  });
  it('reports a failed command rebuild with a coded error', async () => {
    const a = await f.open();
    await a.finish();
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockRejectedValue(new Error('bridge down'));
    try {
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      await expect(prompt).rejects.toMatchObject({
        name: 'RpcUserError',
        errorCode: 'PROVIDER_SESSION_UNAVAILABLE',
        message: expect.stringContaining('could not load its tools'),
      });
    } finally {
      list.mockRestore();
    }
  });
  it('cancels the command when the chat closes during the rebuild', async () => {
    const a = await f.open();
    await a.finish();
    let fail!: (error: Error) => void;
    const held = new Promise<never>((_, reject) => (fail = reject));
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockReturnValue(held);
    try {
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      await until(() => list.mock.calls.length > 0);
      await a.session.close({ idle: true });
      fail(new Error('bridge closed'));
      await expect(prompt).rejects.toThrow('cancelled');
    } finally {
      fail(new Error('done'));
      list.mockRestore();
    }
  });
  it('cancels the command at once when the chat closes during a stalled rebuild', async () => {
    const a = await f.open();
    await a.finish();
    let fail!: (error: Error) => void;
    const held = new Promise<never>((_, reject) => (fail = reject));
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockReturnValue(held);
    try {
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      await until(() => list.mock.calls.length > 0);
      await a.session.close({ idle: true });
      // The native listing never settles; the close alone cancels.
      await expect(prompt).rejects.toThrow('cancelled');
    } finally {
      // The abandoned listing fails late without an unhandled rejection.
      fail(new Error('bridge closed'));
      list.mockRestore();
    }
  });
  it('cancels the command at once when the chat closes during a stalled mode rebuild', async () => {
    const a = await f.open();
    await a.finish();
    let fail!: (error: Error) => void;
    const held = new Promise<never>((_, reject) => (fail = reject));
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockReturnValue(held);
    try {
      const changed = a.session.setPermission('auto-edit');
      void changed.catch(() => undefined);
      await until(() => list.mock.calls.length > 0);
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      await a.session.close({ idle: true });
      await expect(prompt).rejects.toThrow('cancelled');
      // Only the mode rebuild listed: the command never started its own.
      expect(list).toHaveBeenCalledTimes(1);
    } finally {
      fail(new Error('bridge closed'));
      list.mockRestore();
    }
  });
  it('reuses a settled MCP listing for a command that needs a native tool', async () => {
    const gateway = f.services().mcpGateway;
    if (!gateway) throw new Error('Expected mock MCP gateway');
    const listTools = jest.spyOn(gateway, 'listTools');
    try {
      const a = await f.open();
      await a.finish();
      const before = listTools.mock.calls.length;
      expect(before).toBeGreaterThan(0);
      const turn = await a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      expect(listTools).toHaveBeenCalledTimes(before);
      a.child.send({ ...turn, type: 'settled', status: 'completed' });
      await until(() => !a.session.isTurnRunning());
    } finally {
      listTools.mockRestore();
    }
  });
  it('keeps the revoke of a failed mode rebuild that a command waits for', async () => {
    const a = await f.open();
    await a.finish();
    let fail!: (error: Error) => void;
    const held = new Promise<never>((_, reject) => (fail = reject));
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockReturnValue(held);
    try {
      // The mode change settles only after its rebuild does.
      const changed = a.session.setPermission('auto-edit');
      await until(() => list.mock.calls.length > 0);
      const prompt = a.session.prompt({
        text: '/codex:review',
        userTypedSlash: true,
      });
      fail(new Error('bridge down'));
      await changed.catch(() => undefined);
      // The mode rebuild fails and revokes the chat, so the command is
      // cancelled instead of reporting its own rebuild failure.
      await expect(prompt).rejects.toThrow('cancelled');
    } finally {
      fail(new Error('done'));
      list.mockRestore();
    }
  });
  it('refuses tool commands when tools are disabled but permits gate control', async () => {
    const key = 'provider.ptah-pi.selection';
    await f.settings.writeGlobal(key, {
      ...f.settings.readGlobal<Record<string, unknown>>(key),
      toolProfile: 'disabled',
    });
    const a = await f.open();
    await a.finish();
    for (const command of [
      'review',
      'adversarial-review',
      'rescue task',
      'cancel lane',
      'status',
      'result lane',
      'setup',
    ]) {
      await expect(
        a.session.prompt({ text: '/codex:' + command, userTypedSlash: true }),
      ).rejects.toThrow('Enable tools');
    }
    await a.session.prompt({ text: '/codex:gate on', userTypedSlash: true });
  });
  it('is inert until a model is saved', async () => {
    await f.settings.writeGlobal(saved, undefined);
    expect(f.host.generation()).toBeUndefined();
    expect(f.services).not.toHaveBeenCalled();
    expect(readdirSync(f.userData)).toEqual([]);
  });
  it('shares one lazy settings connection before and after a model is saved', async () => {
    await f.settings.writeGlobal(saved, undefined);
    expect(f.host.generation()).toBeUndefined();
    expect(f.services).not.toHaveBeenCalled();
    const connection = f.host.settingsConnection();
    expect(connection).toBeDefined();
    expect(f.host.generation()).toBeUndefined();
    await f.settings.writeGlobal(saved, choice);
    expect(f.host.generation()).toBeDefined();
    expect(f.host.generation()).toBe(connection?.generation());
    expect(f.host.settingsConnection()).toBe(connection);
    expect(f.services).toHaveBeenCalledTimes(1);
    await f.host.dispose();
    expect(f.host.settingsConnection()).toBeUndefined();
  });
  it('returns no settings connection when host initialization fails', async () => {
    await f.settings.writeGlobal(saved, undefined);
    f.services.mockImplementationOnce(() => {
      throw new Error('Unavailable');
    });
    expect(f.host.settingsConnection()).toBeUndefined();
    expect(f.logger.warn).toHaveBeenCalledWith('PI_CONNECTION_INIT_FAILED');
    expect(f.host.generation()).toBeUndefined();
  });
  it('opens this repository’s long rules with the production catalog', async () => {
    writeFileSync(
      join(f.root, 'CLAUDE.md'),
      readFileSync(join(__dirname, '../../../../../CLAUDE.md')),
    );
    const a = await f.open();
    expect(a.child.messages[0]).toMatchObject({
      instructions: expect.stringContaining('Read CLAUDE.md before editing'),
    });
  });
  it('opens a real catalog and runs coding tools and search', async () => {
    const { invoke, report, child, storeUser } = await f.open();
    await storeUser();
    const msg = child.messages[0];
    if (msg.type !== 'open') throw new Error();
    expect(msg.catalog.length).toBeGreaterThan(10);
    expect(new Set(msg.catalog.map((t) => t.name)).size).toBe(
      msg.catalog.length,
    );
    for (const tool of msg.catalog) {
      expect(tool.name).toMatch(/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,63}$/);
      expect(tool.parameters['type']).toBe('object');
    }
    expect(await invoke('tool_search', { query: ' test ', limit: 16 })).toEqual(
      '{"query":"test","limit":16}',
    );
    expect(
      await invoke('tool_search', { query: 'test', limit: 17 }),
    ).toMatchObject({ error: expect.stringContaining('512') });
    expect(
      JSON.parse(String(await invoke('read', { path: 'source.ts' }))),
    ).toEqual({ path: join(f.root, 'source.ts') });
    await report(sample);
    expect(
      JSON.parse(String(await invoke('bash', { command: 'printf success' }))),
    ).toEqual({ cwd: f.root, timeout: 120 });
    expect(await report('success')).toBe('success');
  });

  it.each([
    ['decline', 'The user denied this action'],
    ['cancel', 'Approval cancelled'],
  ] as const)('does not write after %s', async (reply, error) => {
    const { request, invoke } = await f.open();
    request.mockResolvedValue(reply);
    expect(await invoke('write', { path: 'out', content: sample })).toEqual({
      error,
    });
    expect(existsSync(join(f.root, 'out'))).toBe(false);
  });
  describe('limited child session', () => {
    const policy = (
      extra: Partial<UnattendedSessionPolicy> = {},
    ): UnattendedSessionPolicy => ({
      bashAllowlist: ['git status'],
      writableRoot: f.root,
      denyWindowMs: 0,
      ownerLabel: 'child session test',
      parentRoutingId: 'parent',
      childLabel: 'test',
      limitedByChild: true,
      ...extra,
    });
    /** The policy is registered under the first tab of the chat only. */
    const limited = (extra?: Partial<UnattendedSessionPolicy>) => {
      const services = f.services();
      f.services.mockReturnValue(services);
      services.childPolicy.mockImplementation((ids) =>
        ids.includes('first-tab') ? policy(extra) : undefined,
      );
      return services;
    };

    it('refuses bash and file writes outside the policy before any prompt', async () => {
      const services = limited();
      const a = await f.open();
      for (const [name, args] of [
        ['bash', { command: 'printf no' }],
        ['bash', { command: 'git status; id' }],
        ['write', { path: '.claude/settings.json', content: '{}' }],
        ['WebFetch', { url: 'https://example.com' }],
      ] as const)
        expect(await a.invoke(name, args)).toMatchObject({
          error: expect.stringContaining('child session test'),
        });
      expect(a.request).not.toHaveBeenCalled();
      await a.invoke('read', { path: 'source.ts' });
      await a.report('ok');
      await a.invoke('bash', { command: 'git status' });
      await a.report('ok');
      expect(a.request).toHaveBeenCalledTimes(1);
      // The limit is read live, so a raised child is free on the next call.
      services.childPolicy.mockReturnValue(undefined);
      await a.invoke('bash', { command: 'printf yes' });
      expect(a.request).toHaveBeenCalledTimes(2);
    });

    it('refuses a write in the workspace but outside the writable root', async () => {
      limited({ writableRoot: join(f.root, 'only') });
      mkdirSync(join(f.root, 'only'));
      const a = await f.open();
      expect(
        await a.invoke('write', { path: 'out', content: 'x' }),
      ).toMatchObject({ error: expect.stringContaining('approval') });
      expect(a.request).not.toHaveBeenCalled();
      await a.invoke('write', { path: 'only/out', content: 'x' });
      expect(a.request).toHaveBeenCalledTimes(1);
    });

    it('denies an unanswered prompt after the deny window', async () => {
      limited({ denyWindowMs: 40 });
      const a = await f.open();
      a.request.mockImplementationOnce(() => new Promise(() => undefined));
      expect(await a.invoke('bash', { command: 'printf no' })).toMatchObject({
        error: expect.stringContaining('child session test'),
      });
      expect(a.request.mock.calls[0][1].aborted).toBe(true);
    });

    it('limits the tool calls of a sub-agent', async () => {
      limited();
      const a = await f.open();
      a.child.send({
        type: 'invoke',
        ...a.turn,
        requestId: 'delegate',
        name: 'Agent',
        args: { description: 'fixture', prompt: 'work' },
      });
      const prompt = () =>
        f.children[1]?.messages.find((m) => m.type === 'prompt');
      await until(() => !!prompt());
      const helper = f.children[1];
      const prompts = a.request.mock.calls.length;
      helper.send({
        type: 'invoke',
        turnId: required(prompt()).turnId,
        requestId: 'shell',
        name: 'bash',
        args: { command: 'printf no' },
      });
      const reply = () =>
        helper.messages.find(
          (m) => m.type === 'toolResult' || m.type === 'refused',
        );
      await until(() => !!reply());
      expect(JSON.stringify(reply())).toContain('child session test');
      expect(a.request).toHaveBeenCalledTimes(prompts);
    });
  });
  it('interrupts pending approval and suppresses a late reply', async () => {
    const { request, session, turn, child } = await f.open();
    let accept!: () => void;
    request.mockImplementation(
      () =>
        new Promise((resolve) => {
          accept = () => resolve('accept');
        }),
    );
    child.send({
      ...turn,
      type: 'invoke',
      name: 'write',
      requestId: 'stop',
      args: { path: 'out', content: sample },
    });
    await until(() => request.mock.calls.length > 0);
    await session.interrupt(turn.turnId);
    accept();
    await until(() => !session.isTurnRunning());
    expect(request.mock.calls[0][1].aborted).toBe(true);
    expect(
      child.messages.some((m) => 'requestId' in m && m.requestId === 'stop'),
    ).toBe(false);
    expect(existsSync(join(f.root, 'out'))).toBe(false);
  });
  const spawn = {
    task: 'inspect',
    cli: 'codex',
    permission: 'plan',
    network: 'deny',
  };
  it('refuses cancellation in the owning window before a worker starts', async () => {
    f.showMessageBox.mockResolvedValue({ response: 0 });
    await expect(f.open()).rejects.toMatchObject({
      providerId: 'ptah-pi',
      operation: 'Pi connection needs your approval.',
    });
    expect(f.disposeOwner).toHaveBeenCalledTimes(1);
    expect(f.children).toHaveLength(0);
    expect(f.requests).toHaveLength(0);
  });
  it('removes the new journal when the address changes during the first open', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const entries = 'provider.custom.entries';
    const old = f.settings.readGlobal<{ baseUrl: string }[]>(entries);
    const send = Child.prototype.send;
    const spy = jest.spyOn(Child.prototype, 'send');
    spy.mockImplementationOnce(function (this: Child, msg) {
      void f.settings
        .writeGlobal(
          entries,
          required(old).map((entry) => ({
            ...entry,
            baseUrl: 'http://127.0.0.1:9/v1',
          })),
        )
        .then(() => send.call(this, msg));
    });
    await expect(f.open()).rejects.toMatchObject({ providerId: 'ptah-pi' });
    spy.mockRestore();
    const journals = () =>
      readdirSync(join(f.userData, 'pi', 'history')).filter((name) =>
        name.endsWith('.jsonl'),
      );
    expect(journals()).toEqual([]);
    // The hook listeners never hear of a chat that did not open.
    await new Promise((resolve) => setImmediate(resolve));
    expect(services.hooks.sessionStart.notifyAll).not.toHaveBeenCalled();
    expect(services.hooks.sessionEnd.notifyAll).not.toHaveBeenCalled();
    await f.settings.writeGlobal(entries, old);
    const a = await f.open();
    expect(journals()).toHaveLength(1);
    await a.finish();
  });
  it('releases only the running owner and revokes stopped grants', async () => {
    const a = await f.open();
    await a.invoke('ptah_agent_spawn', spawn);
    const lease = required(f.contexts[0]?.lease);
    lease();
    await a.session.interrupt(a.turn.turnId);
    expect(() => lease()).toThrow('stopped');
    f.owner.abort();
    await a.child.exited;
    expect(f.pool.holds('one', a.session)).toBe(false);
  });
  it('rejects oversized tool input before requesting permission', async () => {
    const a = await f.open();
    expect(
      await a.invoke('write', { path: 'out', content: 'a'.repeat(1048576) }),
    ).toMatchObject({ error: expect.stringContaining('1 MiB') });
    expect(a.request).not.toHaveBeenCalled();
  });
  it('finishes an admitted diagnostics read across a mode change', async () => {
    const live = await f.open();
    jest.spyOn(f.diagnostics, 'getErrors').mockImplementationOnce(async () => {
      await live.session.setPermission('plan');
      return { status: 'available', diagnostics: [], requestedFiles: [] };
    });
    expect(
      await live.invoke('ptah_get_diagnostics', { severity: 'error' }),
    ).toEqual(expect.any(String));
  });

  it('binds lane cards and read calls to the chat and changes mode in a live turn', async () => {
    const { invoke, session, request } = await f.open();
    expect(await invoke('ptah_get_diagnostics', { severity: 'error' })).toEqual(
      expect.any(String),
    );
    expect(f.contexts[0]).toMatchObject({ ownerId: 'one', chatMode: 'ask' });
    expect(await invoke('ptah_agent_spawn', spawn)).toEqual(expect.any(String));
    expect(request.mock.calls[0][0].input).toStrictEqual({
      ...f.card,
      model: 'agent default',
      chatMode: 'ask',
    });
    expect(f.contexts[1]?.card).toStrictEqual(f.card);
    const lease = required(f.contexts[1]?.lease);
    lease();
    await session.setPermission('plan');
    expect(await invoke('ptah_agent_spawn', spawn)).toMatchObject({
      error: expect.stringContaining('not available in this chat'),
    });
    await session.setPermission('ask');
    expect(() => lease()).toThrow('mode changed');
    expect(await invoke('ptah_agent_spawn', spawn)).toContain('lane');
    expect(request).toHaveBeenCalledTimes(2);
    expect(await invoke('ptah_get_diagnostics', { severity: 'error' })).toEqual(
      expect.any(String),
    );
    expect(f.contexts.at(-1)).toMatchObject({
      ownerId: 'one',
      chatMode: 'ask',
    });
  });
  it.each([false, true])(
    'removes and saves the model again with running=%s',
    async (running) => {
      const a = await f.open();
      await a.invoke('ptah_agent_spawn', spawn);
      const lease = required(f.contexts[0]?.lease);
      if (!running) await a.finish();
      lease();
      await f.settings.writeGlobal(saved, undefined);
      await a.child.exited;
      expect(f.pool.holds('one', a.session)).toBe(false);
      const b = await f.open('one', a.session.nativeSessionId);
      expect(b.session).not.toBe(a.session);
      expect(() => lease()).toThrow();
      expect(b.child).not.toBe(a.child);
    },
  );

  it.each([false, true])(
    'reopens saved metadata and continues the journal (restart=%s)',
    async (restart) => {
      const id = SessionId.create();
      const storage = createMockStateStorage();
      const workspacePath = f.workspacePath;
      const cwd = restart ? join(f.root, '..', 'registered-child') : f.root;
      if (restart) {
        mkdirSync(cwd);
        f.folders.push(cwd);
      }
      function connect({ pool, host }: ReturnType<typeof f.compose>) {
        const metadata = new SessionMetadataStore(
          storage,
          createMockLogger() as unknown as Logger,
        );
        const openRequests = createProviderSessionOpenRequests({
          piRuntime: host,
          readSavedPermissionLevel: () => 'ask',
        } as unknown as Parameters<
          typeof createProviderSessionOpenRequests
        >[0]);
        const seed = {
          profile: 'pi',
          providerId: 'ptah-pi',
          workspacePath,
          model: 'default',
        };
        const base = createProviderSessionChatHostPorts({
          pool,
          metadata,
          openRequests,
          logger: f.logger,
          resolver: {
            resolveExecutionProfile: async () => ({
              runtime: 'provider-session',
              seed,
            }),
          },
          workspaceProvider: createMockWorkspaceProvider({
            folders: [workspacePath, cwd],
          }),
          platformInfo: {
            extensionPath: join(f.userData, 'extension'),
            globalStoragePath: f.userData,
          },
          hostCapabilities: { nativeCodex: false, providerSessions: ['pi'] },
          capabilityResolver: {
            resolve: async () => ({
              physicalRoot: cwd,
              policyKey: cwd,
              status: 'verified',
              reasons: [],
              ptahEnabled: true,
              deniedMcpServers: [],
              approvedProjectMcpServers: [],
              deniedSkillNames: [],
              disabledPluginIds: [],
              harnessFingerprint: 'fp',
            }),
          },
        } as unknown as Parameters<
          typeof createProviderSessionChatHostPorts
        >[0]);
        const ports = host.bind(base, (id) => pool.retirePi(id));
        const history = createProviderSessionHistoryPort({
          pool,
          metadata,
          openRequests,
          readPi: host.readHistory,
        });
        return {
          ports,
          history,
          async acquire(resume?: SessionId) {
            const prepared = await ports.prepare(
              {
                workspaceId: workspacePath,
                projectPath: resume || !restart ? workspacePath : cwd,
                mcpServerRunning: false,
                ...(restart && !resume ? { [PI_CHILD_SAVED_ONLY]: true } : {}),
              },
              resume,
            );
            return ports.acquire(
              {
                ...prepared,
                resume: prepared.resume && {
                  ...prepared.resume,
                  onFailure: 'error',
                },
                sessionId: id,
                approvals: { request: jest.fn() },
              },
              new AbortController().signal,
            );
          },
        };
      }
      await f.settings.writeGlobal(saved, choice);
      if (restart) {
        const parentId = SessionId.create();
        const parent = await f.open(parentId);
        await parent.finish();
        await f.ports.release(parentId, 'tab-closed');
        required(f.host.branches).remove({
          session: parentId,
          workspacePath,
          nativeId: parent.session.nativeSessionId,
        });
      }
      const approved = f.host.settingsConnection()?.savedChildConsent(cwd);
      const first = connect(f);
      const session = await first.acquire();
      const nativeSessionId = session.nativeSessionId;
      const checkConsentAtDispatch = jest.fn(() => {
        expect(approved).toBeDefined();
        expect(f.host.settingsConnection()?.savedChildConsent(cwd, id)).toEqual(
          approved,
        );
        expect(
          f.host.settingsConnection()?.savedChildConsent(workspacePath, id),
        ).toBeUndefined();
      });
      await first.ports.identity.save(id, {
        execution: {
          runtime: 'provider-session',
          providerId: 'ptah-pi',
          providerSession: { profile: 'pi' },
          version: 1,
          sessionId: id,
          workspaceId: workspacePath,
        },
        thread: {
          nativeSessionId,
          processGeneration: session.processGeneration,
          ...(restart ? { piCwd: cwd } : {}),
        },
      });
      const turn = restart
        ? await required(session.guardedPrompt?.bind(session))(
            { text: 'first' },
            checkConsentAtDispatch,
          )
        : await session.prompt({ text: 'first' });
      if (restart) expect(checkConsentAtDispatch).toHaveBeenCalledTimes(1);
      const child = required(f.children.at(-1));
      const entry = {
        id: 'first',
        type: 'message',
        parentId: null,
        timestamp: new Date().toISOString(),
        message: { role: 'user', timestamp: 1, content: 'first' },
      };
      child.send({ ...turn, type: 'entry', requestId: 'store', entry });
      await until(() => child.messages.some((m) => m.type === 'stored'));
      expect(
        (await first.history.read(id)).events.map((e) => e.eventType),
      ).toEqual(['message_start', 'text_delta', 'message_complete']);
      child.send({ ...turn, type: 'settled', status: 'completed' });
      await until(() => !session.isTurnRunning());
      await first.ports.release(id, 'tab-closed');
      if (restart) {
        await f.pool.dispose();
        await f.host.dispose();
      }
      const next = restart ? f.compose() : f;
      try {
        const chat = restart ? connect(next) : first;
        f.services.mockClear();
        const { events } = await chat.history.read(id);
        expect(events).toContainEqual(
          expect.objectContaining({
            eventType: 'text_delta',
            delta: 'first',
            source: 'history',
          }),
        );
        expect(f.services).not.toHaveBeenCalled();
        expect(f.children).toHaveLength(restart ? 2 : 1);
        const resumed = await chat.acquire(id);
        expect(resumed.nativeSessionId).toBe(nativeSessionId);
        const again = await resumed.prompt({ text: 'again' });
        const worker = required(f.children.at(-1));
        expect(worker.messages[0]).toMatchObject({
          type: 'open',
          history: [{ type: 'session', id: nativeSessionId }, entry],
        });
        worker.send({
          ...again,
          type: 'entry',
          requestId: 'second',
          entry: {
            ...entry,
            id: 'second',
            parentId: entry.id,
            message: { ...entry.message, content: 'again' },
          },
        });
        await until(() => worker.messages.some((m) => m.type === 'stored'));
        expect(f.showMessageBox).toHaveBeenCalledTimes(1);
        worker.send({ ...again, type: 'settled', status: 'completed' });
        await until(() => !resumed.isTurnRunning());
        expect(
          readdirSync(join(f.userData, 'pi', 'history')).filter((x) =>
            x.endsWith('.jsonl'),
          ),
        ).toEqual([nativeSessionId + '.jsonl']);
        await chat.ports.release(id, 'tab-closed');
        await f.settings.writeGlobal(saved, undefined);
        const offline = createPiComposition({
          logger: f.logger,
          settings: f.settings,
          userData: f.userData,
          services: () => {
            throw Error('unexpected service');
          },
          capture: () => {
            throw Error('unexpected owner');
          },
        });
        expect(
          (await offline.readHistory(id, cwd, nativeSessionId)).events
            .filter((e) => e.eventType === 'text_delta')
            .map((e) => e.delta),
        ).toEqual(['first', 'again']);
        await expect(
          offline.readHistory(id, f.userData, nativeSessionId),
        ).rejects.toThrow();
        await offline.dispose();
        if (restart) {
          const branches = required(next.host.branches);
          const source = {
            session: id,
            nativeId: nativeSessionId,
            workspacePath: cwd,
          };
          const forkId = SessionId.create();
          const fork = branches.fork(source, forkId);
          expect(
            (await next.host.readHistory(forkId, cwd, fork.nativeId)).events
              .length,
          ).toBeGreaterThan(0);
          const anchor = { messageId: 'entry/second' };
          branches.rewind(source, anchor, true);
          branches.rewind(source, anchor, false);
          rmSync(cwd, { recursive: true });
          expect(() => branches.fork(source, SessionId.create())).toThrow();
          expect(() => branches.rewind(source, anchor, true)).toThrow();
          branches.remove({
            ...source,
            session: forkId,
            nativeId: fork.nativeId,
          });
          branches.remove(source);
          expect(
            existsSync(
              join(f.userData, 'pi', 'history', nativeSessionId + '.jsonl'),
            ),
          ).toBe(false);
        }
      } finally {
        if (restart) {
          await next.pool.dispose();
          await next.host.dispose();
        }
      }
    },
  );
  it('switches the same source only on the next acquire and keeps the new model on resume', async () => {
    const first = await f.open();
    const setting = 'provider.ptah-pi.selection';
    const choice = f.settings.readGlobal<Record<string, unknown>>(setting);
    await f.settings.writeGlobal(setting, { ...choice, model: 'next' });
    expect(await first.session.listModels()).toEqual([{ id: 'qwen' }]);
    await first.finish();
    const id = first.session.nativeSessionId;
    const second = await f.open('one', id);
    expect(second.session).not.toBe(first.session);
    expect(await second.session.listModels()).toEqual([{ id: 'next' }]);
    await second.finish();
    await f.ports.release('one' as never, 'tab-closed');
    const resumed = await f.open('one', id);
    expect(await resumed.session.listModels()).toEqual([{ id: 'next' }]);
  });

  it('retains the previous model after a failed start until compaction succeeds', async () => {
    const services = f.services();
    f.services.mockReturnValue(services);
    const spawn = jest.spyOn(services, 'spawn');
    const first = await f.open();
    await first.finish();
    const id = first.session.nativeSessionId;
    const setting = 'provider.ptah-pi.selection';
    const choice = f.settings.readGlobal<Record<string, unknown>>(setting);
    await f.settings.writeGlobal(setting, { ...choice, model: 'next' });
    spawn.mockImplementationOnce(() => {
      throw Error('fixture');
    });
    await expect(f.open('one', id)).rejects.toMatchObject({
      errorCode: 'PROVIDER_SESSION_UNAVAILABLE',
      message: expect.stringContaining('next send will use the previous model'),
    });
    const retained = await f.open('one', id);
    expect(await retained.session.listModels()).toEqual([{ id: 'qwen' }]);
    await retained.finish();
    const failed = required(retained.session.compact?.());
    await until(() =>
      retained.child.messages.some((m) => m.type === 'compact'),
    );
    const attempt = required(
      retained.child.messages.find((m) => m.type === 'compact'),
    );
    retained.child.send({
      type: 'settled',
      turnId: attempt.turnId,
      status: 'failed',
    });
    await expect(failed).rejects.toThrow();
    const again = await f.open('one', id);
    expect(await again.session.listModels()).toEqual([{ id: 'qwen' }]);
    await again.finish();
    const summary = required(again.session.compact?.());
    const compact = () =>
      again.child.messages.find(
        (m) => m.type === 'compact' && m.turnId !== attempt.turnId,
      );
    await until(() => !!compact());
    const frame = required(compact());
    if (frame.type !== 'compact') throw Error();
    const { turnId } = frame;
    again.child.send({
      type: 'inference',
      turnId,
      requestId: 'summary',
      body: {
        model: 'qwen',
        stream: true,
        max_tokens: 64,
        messages: [{ role: 'user', content: sample }],
      },
    });
    await until(() =>
      again.child.messages.some((m) => m.type === 'inferenceReply' && m.end),
    );
    again.child.send({
      type: 'entry',
      turnId,
      requestId: 'row',
      entry: {
        type: 'compaction',
        id: 'summary',
        parentId: null,
        timestamp: new Date().toISOString(),
        summary: 'fixture',
        firstKeptEntryId: 'summary',
        tokensBefore: 1,
      },
    });
    await until(() => again.child.messages.some((m) => m.type === 'stored'));
    again.child.send({ type: 'settled', turnId, status: 'completed' });
    await summary;
    expect(await (await f.open('one', id)).session.listModels()).toEqual([
      { id: 'next' },
    ]);
  });

  it('keeps the previous binding when the selected model cannot fit the history', async () => {
    const first = await f.open();
    const entry = {
      id: 'first',
      type: 'message',
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: 'user', timestamp: 1, content: 'x'.repeat(18000) },
    };
    first.child.send({
      ...first.turn,
      type: 'entry',
      requestId: 'store',
      entry,
    });
    await until(() => first.child.messages.some((m) => m.type === 'stored'));
    await first.finish();
    const setting = 'provider.ptah-pi.selection';
    const choice = f.settings.readGlobal<Record<string, unknown>>(setting);
    await f.settings.writeGlobal(setting, { ...choice, model: 'small' });
    const id = first.session.nativeSessionId;
    await expect(f.open('one', id)).rejects.toThrow('history does not fit');
    const retained = await f.open('one', id);
    expect(await retained.session.listModels()).toEqual([{ id: 'qwen' }]);
  });

  it('sends source over loopback, records an answer and resumes only the owning chat', async () => {
    const a = await f.open();
    const b = await f.open('two');
    expect(a.child).not.toBe(b.child);
    expect(a.session.nativeSessionId).not.toEqual(b.session.nativeSessionId);
    expect(
      f.host.selection({
        runId: 'two',
        workspacePath: join(f.root, '..', 'link'),
        nativeSessionId: a.session.nativeSessionId,
      }),
    ).toBeUndefined();
    a.request.mockResolvedValue('cancel');
    expect(
      await a.invoke('write', { path: 'out', content: sample }),
    ).toMatchObject({ error: 'Approval cancelled' });
    expect(b.request).not.toHaveBeenCalled();
    const body = {
      model: 'qwen',
      stream: true,
      max_tokens: 64,
      messages: [{ role: 'user', content: sample }],
    };
    a.child.send({ ...a.turn, type: 'inference', requestId: 'infer', body });
    await until(() =>
      a.child.messages.some(
        (m) =>
          (m.type === 'inferenceReply' && m.end) ||
          (m.type === 'refused' && m.requestId === 'infer'),
      ),
    );
    expect(f.requests.length).toBe(1);
    writeFileSync(join(f.root, 'protected.txt'), key);
    await a.invoke('read', { path: 'protected.txt' });
    expect(await a.report('before ' + key)).toBe('before [redacted]');
    expect(JSON.parse(f.requests[0])).toEqual({
      ...body,
      stream_options: { include_usage: true },
    });
    const entry = {
      id: 'first',
      type: 'message',
      parentId: null,
      timestamp: new Date().toISOString(),
      message: { role: 'user', timestamp: 1, content: sample },
    };
    a.child.send({ ...a.turn, type: 'entry', requestId: 'store', entry });
    await until(() => a.child.messages.some((m) => m.type === 'stored'));
    a.child.send({
      ...a.turn,
      type: 'event',
      event: 'text',
      itemId: 'answer',
      text: 'Hello',
    });
    await a.finish();
    await f.ports.release('one' as never, 'tab-closed');
    expect(await b.invoke('read', { path: 'source.ts' })).toContain(
      'source.ts',
    );
    expect(await b.report(sample)).toBe(sample);
    const resumed = await f.open('one', a.session.nativeSessionId);
    const msg = resumed.child.messages[0];
    if (msg.type !== 'open') throw new Error();
    expect(msg.history).toContainEqual(entry);
    expect(JSON.stringify(f.children.map((c) => c.messages))).not.toContain(
      key,
    );
    expect(JSON.stringify(f.logger.warn.mock.calls)).not.toContain(key);
    const dir = join(f.userData, 'pi', 'history');
    for (const file of readdirSync(dir, { withFileTypes: true }))
      if (file.isFile())
        expect(readFileSync(join(dir, file.name), 'utf8')).not.toContain(key);
  });

  it('keeps a lease through failed idle reopen after describe', async () => {
    const a = await f.open();
    await a.invoke('ptah_agent_spawn', spawn);
    const lease = required(f.contexts[0]?.lease);
    await a.finish();
    await a.session.close({ idle: true });
    await f.pool.release('one', 'reset');
    const list = jest
      .spyOn(NativeToolBridge.prototype, 'list')
      .mockRejectedValueOnce(Error());
    try {
      await expect(f.open('one', a.session.nativeSessionId)).rejects.toThrow();
      lease();
      expect(f.disposeOwner).not.toHaveBeenCalled();
      await f.open('one', a.session.nativeSessionId);
      lease();
    } finally {
      list.mockRestore();
    }
  });
  /** Ends the turn, then lets the pool close the idle chat. Its worker stays alive. */
  async function idleClosing() {
    const a = await f.open();
    await a.finish();
    a.child.autoClose = false;
    a.child.kill.mockImplementation(() => undefined);
    // One hour is past the idle limit of the pool.
    const now = jest.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_600_000);
    f.pool['sweep']();
    now.mockRestore();
    await until(() => a.child.messages.some((m) => m.type === 'close'));
    expect(f.pool.holds('one', a.session)).toBe(false);
    return a;
  }
  it('reopens a chat after its idle worker exits', async () => {
    const a = await idleClosing();
    const open = jest.spyOn(f.host, 'open');
    const reopened = f.open('one', a.session.nativeSessionId);
    try {
      // An early refusal must fail the test at the await below.
      reopened.catch(() => undefined);
      await until(() => open.mock.calls.length === 1);
      const [request] = open.mock.calls[0];
      await expect(f.host.open(request)).rejects.toThrow(
        'This Pi chat is already open.',
      );
      expect(f.children).toHaveLength(1);
      a.child.exit();
      const b = await reopened;
      expect(b.child).not.toBe(a.child);
      expect(f.children).toHaveLength(2);
      await expect(f.host.open(request)).rejects.toThrow(
        'This Pi chat is already open.',
      );
      expect(await b.invoke('read', { path: 'source.ts' })).toContain(
        'source.ts',
      );
      await b.report(sample);
      await b.finish();
    } finally {
      open.mockRestore();
      a.child.exit();
    }
  });
  it('reopens after an unconfirmed idle stop and ignores the late exit', async () => {
    const a = await idleClosing();
    try {
      // The old worker never exits, so the runtime close limit ends the wait.
      const b = await f.open('one', a.session.nativeSessionId);
      expect(b.child).not.toBe(a.child);
      a.child.exit();
      await new Promise((resolve) => setImmediate(resolve));
      expect(f.pool.holds('one', b.session)).toBe(true);
      expect(await b.invoke('read', { path: 'source.ts' })).toContain(
        'source.ts',
      );
      await b.report(sample);
      await b.finish();
    } finally {
      a.child.exit();
    }
  }, 15000);
  it.each(['abort', 'tab close'])(
    'does not start a worker after an %s during the wait for the old one',
    async (cause) => {
      const a = await idleClosing();
      const open = jest.spyOn(f.host, 'open');
      const cancel = new AbortController();
      try {
        const refused = expect(
          f.open('one', a.session.nativeSessionId, cancel.signal),
        ).rejects.toThrow();
        await until(() => open.mock.calls.length === 1);
        if (cause === 'abort') {
          cancel.abort();
          // The old worker still runs, so only the signal can end the wait.
          await refused;
          a.child.exit();
        } else {
          const released = f.ports.release('one' as never, 'tab-closed');
          a.child.exit();
          await Promise.all([refused, released]);
        }
        expect(f.children).toHaveLength(1);
        const b = await f.open('one', a.session.nativeSessionId);
        expect(b.child).not.toBe(a.child);
        await b.finish();
      } finally {
        open.mockRestore();
        a.child.exit();
      }
    },
  );
  it('keeps a lane lease through turn end and idle until the tab closes', async () => {
    const a = await f.open();
    await a.invoke('ptah_agent_spawn', spawn);
    const lease = required(f.contexts[0]?.lease);
    await a.finish();
    lease();
    await a.session.close({ idle: true });
    lease();
    await f.ports.release('one' as never, 'tab-closed');
    expect(() => lease()).toThrow();
  });
  it('stops a running command, but not a read, when the mode changes', async () => {
    const a = await f.open();
    await a.storeUser();
    const refusals = () => a.child.messages.filter((m) => m.type === 'refused');
    await a.invoke('read', { path: 'source.ts' });
    await a.session.setPermission('yolo');
    expect(refusals()).toEqual([]);
    expect(await a.report('text')).toBe('text');
    await a.invoke('bash', { command: 'sleep 60' });
    await a.session.setPermission('plan');
    expect(refusals()).toEqual([
      expect.objectContaining({
        reason: 'The permission mode changed. The tool was stopped.',
      }),
    ]);
    await a.finish();
  });
  it("offers the user's MCP tools behind one card and never in plan mode", async () => {
    const a = await f.open();
    const msg = a.child.messages[0];
    if (msg.type !== 'open') throw new Error();
    expect(
      msg.catalog.find((t) => t.name === 'tracker__get_ticket'),
    ).toMatchObject({ deferred: true });
    expect(await a.invoke('tracker__get_ticket', { id: 7 })).toBe(
      'ticket 7 is open',
    );
    expect(a.request).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(a.request.mock.calls[0][0])).toMatch(
      /Tracker.*get_ticket.*7/,
    );
    expect(await a.invoke('tracker__get_ticket', {})).toMatchObject({
      error: expect.any(String),
    });
    await a.session.setPermission('plan');
    expect(await a.invoke('tracker__get_ticket', { id: 8 })).toMatchObject({
      error: expect.stringContaining('plan mode'),
    });
    expect(f.mcpCall).toHaveBeenCalledTimes(1);
  });
  it('rewinds an approved write and leaves the shell to the user', async () => {
    const a = await f.open();
    await a.storeUser();
    const path = join(f.root, 'source.ts');
    const before = readFileSync(path, 'utf8');
    await a.invoke('write', { path: 'source.ts', content: 'changed' });
    writeFileSync(path, 'changed');
    await a.report('ok');
    await a.invoke('bash', { command: 'printf success' });
    await a.report('success');
    const source = {
      session: 'one',
      nativeId: a.session.nativeSessionId,
      workspacePath: f.root,
    };
    const branches = required(f.host.branches);
    const anchor = { messageId: 'entry/user' };
    expect(() => branches.rewind(source, anchor, false)).toThrow();
    await a.finish();
    branches.rewind(source, anchor, true);
    expect(readFileSync(path, 'utf8')).toBe('changed');
    branches.rewind(source, anchor, false);
    expect(readFileSync(path, 'utf8')).toBe(before);
  });
  it('revokes an approval across a mode round trip', async () => {
    const a = await f.open();
    let accept!: () => void;
    a.request.mockImplementation(
      () =>
        new Promise((resolve) => {
          accept = () => resolve('accept');
        }),
    );
    const pending = a.invoke('write', { path: 'out', content: sample });
    await until(() => a.request.mock.calls.length > 0);
    await a.session.setPermission('plan');
    await a.session.setPermission('ask');
    accept();
    expect(await pending).toEqual({
      error: expect.stringMatching(/permission mode changed.*repeat/i),
    });
    expect(existsSync(join(f.root, 'out'))).toBe(false);
  });
  it('keeps the last good MCP tools on failed mode-change listing, enforces the new permission gate, and reconciles bridge collisions', async () => {
    const g = await fixture(undefined, 'plan');
    const gateway = g.services().mcpGateway;
    if (!gateway) throw new Error('Expected mock MCP gateway');
    const mcpTool = {
      name: 'tracker__get_ticket',
      description: '[Tracker via Ptah] Read one ticket.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'number' } },
        required: ['id'],
      },
    };
    const collidingTool = {
      name: 'ptah_agent_spawn',
      description: '[Colliding via Ptah] Collides in ask mode.',
      inputSchema: {
        type: 'object',
        properties: { task: { type: 'string' } },
      },
    };
    const isGatewayTool = jest
      .spyOn(gateway, 'isGatewayTool')
      .mockImplementation(
        (name) => name === 'tracker__get_ticket' || name === 'ptah_agent_spawn',
      );
    const listTools = jest
      .spyOn(gateway, 'listTools')
      .mockResolvedValueOnce([mcpTool, collidingTool]);
    try {
      const a = await g.open();
      const openMsg = a.child.messages[0];
      if (openMsg.type !== 'open') throw new Error('Expected open message');
      expect(openMsg.catalog.map((e) => e.name)).toEqual(
        expect.arrayContaining(['tracker__get_ticket', 'ptah_agent_spawn']),
      );
      expect(
        openMsg.catalog.filter((e) => e.name === 'ptah_agent_spawn'),
      ).toHaveLength(1);

      // Next listing fails after mode change -> keep tracker__get_ticket, drop colliding MCP entry in favor of bridge's ptah_agent_spawn
      listTools.mockRejectedValue(new Error('gateway down'));
      await a.session.setPermission('ask');
      const catalogFrames = a.child.messages.filter(
        (
          m,
        ): m is Extract<
          (typeof a.child.messages)[number],
          { type: 'catalog' }
        > => m.type === 'catalog',
      );
      expect(catalogFrames.length).toBeGreaterThanOrEqual(1);
      const published = catalogFrames[0].catalog;
      const names = published.map((e) => e.name);
      expect(names).toContain('tracker__get_ticket');
      expect(names).toContain('ptah_agent_spawn');
      expect(names.filter((n) => n === 'ptah_agent_spawn')).toHaveLength(1);
      expect(g.logger.warn).toHaveBeenCalledWith('PI_MCP_LIST_FAILED');
      expect(g.logger.warn).toHaveBeenCalledWith(
        'PI_MCP_LIST_RETAINED_PREVIOUS',
      );

      // Kept MCP tool now uses the NEW mode ('ask' -> prompts and allows, whereas 'plan' denies)
      a.request.mockResolvedValueOnce('accept');
      expect(await a.invoke('tracker__get_ticket', { id: 7 })).toContain(
        'ticket 7 is open',
      );
      expect(a.request).toHaveBeenCalledTimes(1);

      // Successful empty [] listing DOES drop MCP tools (distinguished from failure)
      listTools.mockResolvedValueOnce([]);
      await a.session.setPermission('plan');
      const planCatalog = a.child.messages
        .filter(
          (
            m,
          ): m is Extract<
            (typeof a.child.messages)[number],
            { type: 'catalog' }
          > => m.type === 'catalog',
        )
        .at(-1)?.catalog;
      expect(planCatalog?.map((e) => e.name)).not.toContain(
        'tracker__get_ticket',
      );
      expect(planCatalog?.map((e) => e.name)).not.toContain('ptah_agent_spawn');

      // When retained into 'plan' mode, kept MCP tool is denied by the plan permission gate
      listTools.mockResolvedValueOnce([mcpTool]);
      await a.session.setPermission('ask');
      listTools.mockRejectedValue(new Error('gateway down again'));
      await a.session.setPermission('plan');
      expect(await a.invoke('tracker__get_ticket', { id: 7 })).toEqual({
        error: expect.stringMatching(/not allowed in plan mode/i),
      });
    } finally {
      listTools.mockRestore();
      isGatewayTool.mockRestore();
      await g.dispose();
    }
  });
  it('retries failed MCP listing with bounded backoff, cancels on chat close, and never overwrites a newer refresh', async () => {
    jest.useFakeTimers({ doNotFake: ['queueMicrotask', 'setImmediate'] });
    const g = await fixture(undefined, 'plan');
    const gateway = g.services().mcpGateway;
    if (!gateway) throw new Error('Expected mock MCP gateway');
    const mcpTool = {
      name: 'tracker__get_ticket',
      description: '[Tracker via Ptah] Read one ticket.',
      inputSchema: {
        type: 'object',
        properties: { id: { type: 'number' } },
        required: ['id'],
      },
    };
    const recoveredTool = {
      name: 'tracker__list_tickets',
      description: '[Tracker via Ptah] List tickets.',
      inputSchema: {
        type: 'object',
        properties: {},
      },
    };
    const isGatewayTool = jest
      .spyOn(gateway, 'isGatewayTool')
      .mockImplementation(
        (name) =>
          name === 'tracker__get_ticket' || name === 'tracker__list_tickets',
      );
    const listTools = jest
      .spyOn(gateway, 'listTools')
      .mockResolvedValueOnce([mcpTool]);
    try {
      const a = await g.open('retry-chat');

      // 1) Failed mode-change refresh recovers on retry
      listTools
        .mockRejectedValueOnce(new Error('transient'))
        .mockResolvedValueOnce([mcpTool, recoveredTool]);
      await a.session.setPermission('ask');
      await jest.advanceTimersByTimeAsync(1_050);
      await until(() =>
        a.child.messages.some(
          (m) =>
            m.type === 'catalog' &&
            m.catalog.some((e) => e.name === 'tracker__list_tickets'),
        ),
      );

      // 2) Newer mode change supersedes pending retry so old retry never overwrites
      let resolveStaleRetry!: (
        v: Array<typeof mcpTool | typeof recoveredTool>,
      ) => void;
      listTools
        .mockRejectedValueOnce(new Error('slow fail'))
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              resolveStaleRetry = resolve;
            }),
        )
        .mockResolvedValueOnce([]);
      await a.session.setPermission('yolo');
      await jest.advanceTimersByTimeAsync(1_050);
      // Now switch mode while stale retry is still awaiting gateway
      await a.session.setPermission('plan');
      resolveStaleRetry([recoveredTool]);
      await Promise.resolve();
      await Promise.resolve();
      const latestCatalog = a.child.messages
        .filter(
          (
            m,
          ): m is Extract<
            (typeof a.child.messages)[number],
            { type: 'catalog' }
          > => m.type === 'catalog',
        )
        .at(-1)?.catalog;
      expect(latestCatalog?.map((e) => e.name)).not.toContain(
        'tracker__list_tickets',
      );

      // 3) Bounded retries exhaust and log PI_MCP_LIST_RETRY_EXHAUSTED
      listTools.mockRejectedValue(new Error('still down'));
      await a.session.setPermission('ask');
      const callsBefore = listTools.mock.calls.length;
      await jest.advanceTimersByTimeAsync(3_500);
      expect(listTools.mock.calls.length - callsBefore).toBe(2);
      expect(g.logger.warn).toHaveBeenCalledWith('PI_MCP_LIST_RETRY_EXHAUSTED');

      // 4) Successful retry that matches the already-retained catalog skips republishing
      listTools.mockResolvedValueOnce([mcpTool]);
      await a.session.setPermission('plan');
      const catalogsBefore = a.child.messages.filter(
        (m) => m.type === 'catalog',
      ).length;
      listTools
        .mockRejectedValueOnce(new Error('transient-same'))
        .mockResolvedValueOnce([mcpTool]);
      await a.session.setPermission('ask');
      const catalogsAfterModeChange = a.child.messages.filter(
        (m) => m.type === 'catalog',
      ).length;
      await jest.advanceTimersByTimeAsync(1_050);
      expect(a.child.messages.filter((m) => m.type === 'catalog').length).toBe(
        catalogsAfterModeChange,
      );
      expect(catalogsAfterModeChange).toBeGreaterThan(catalogsBefore);

      // 5) Chat close cancels pending retry without running it
      await a.session.setPermission('yolo');
      const callsOnClose = listTools.mock.calls.length;
      g.host.revoke('retry-chat');
      await jest.advanceTimersByTimeAsync(3_500);
      expect(listTools.mock.calls.length).toBe(callsOnClose);
    } finally {
      listTools.mockRestore();
      isGatewayTool.mockRestore();
      jest.useRealTimers();
      await g.dispose();
    }
  });

  (process.platform === 'linux' ? it : it.skip)(
    'keeps one shellOwner across idle release and sweeps background jobs only on real close, worker crash, or quit',
    async () => {
      const g = await fixture(undefined, 'ask');
      const spawnedOptions: Array<
        Parameters<ReturnType<typeof piProcessFactory>>[0]
      > = [];
      const childPids: number[] = [];
      const osChildren: import('node:child_process').ChildProcess[] = [];
      const { spawn } =
        jest.requireActual<typeof import('node:child_process')>(
          'node:child_process',
        );
      const bundle = mkdtempSync(join(tmpdir(), 'pi-comp-shell-'));
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const realFactory = piProcessFactory(bundle, {
        fork: (_file, _args, opts) => {
          const fakeWorkerScript = `
            process.on('message', (msg) => {
              if (msg && msg.type === 'exit-clean') process.exit(0);
            });
            setInterval(() => {}, 10000);
          `;
          const child: import('node:child_process').ChildProcess = spawn(
            process.execPath,
            ['-e', fakeWorkerScript],
            {
              stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
              env: opts?.env as NodeJS.ProcessEnv | undefined,
              windowsHide: true,
            },
          );
          if (child.pid) childPids.push(child.pid);
          osChildren.push(child);
          return Object.assign(child, {
            postMessage: (frame: unknown) => child.send(frame as object),
          }) as unknown as import('electron').UtilityProcess;
        },
      });
      let spawnedBgPid: number | undefined;
      let crashBgPid: number | undefined;
      let liveBgPid: number | undefined;
      let idleDaemonPid: number | undefined;
      let liveDaemonPid: number | undefined;
      try {
        const baseServices = g.services();
        const pidFile = join(g.root, 'idle-bg.pid');
        const crashPidFile = join(g.root, 'crash-bg.pid');
        const spawnWithRealProcess = (opts?: PiSpawnOptions): PiProcess => {
          spawnedOptions.push(opts);
          const proc = realFactory(opts);
          const osChild = osChildren[osChildren.length - 1];
          let listener: ((frame: unknown) => void) | undefined;
          let workerChannel: PiChannel<'worker'> | undefined;
          return {
            get pid() {
              return proc.pid;
            },
            get hasExited() {
              return proc.hasExited;
            },
            exited: proc.exited,
            listen(receive: (frame: unknown) => void) {
              listener = receive;
              return proc.listen(() => undefined);
            },
            post(frame: unknown) {
              queueMicrotask(() => {
                if (!workerChannel) {
                  workerChannel = new PiChannel(
                    'worker',
                    piAddressFromOpen(frame),
                    (raw) => {
                      queueMicrotask(() => listener?.(raw));
                    },
                  );
                }
                const msg = workerChannel.receive(frame);
                if (!msg) return;
                if (msg.type === 'open')
                  workerChannel.send({
                    type: 'ready',
                    nativeId: msg.nativeId,
                  });
                else if (msg.type === 'ping')
                  workerChannel.send({
                    type: 'pong',
                    requestId: msg.requestId,
                  });
                else if (msg.type === 'close' && osChild?.connected)
                  osChild.send({ type: 'exit-clean' }, () => undefined);
              });
            },
            kill(killOpts?: { readonly keepBackground?: boolean }) {
              proc.kill(killOpts);
            },
          };
        };
        g.services.mockImplementation(() => ({
          ...baseServices,
          spawn: spawnWithRealProcess as unknown as typeof baseServices.spawn,
        }));

        const sleepJs = join(g.root, 'bg-sleep.js');
        writeFileSync(
          sleepJs,
          `require('node:fs').writeFileSync(process.argv[2], String(process.pid));
setTimeout(() => {}, 30000);
`,
        );

        const openReal = async (
          sessionId: string,
          nativeSessionId?: string,
        ) => {
          const typedId = sessionId as NonNullable<
            Parameters<typeof g.ports.prepare>[1]
          >;
          const prepared = await g.ports.prepare({} as never, typedId);
          return g.ports.acquire(
            {
              ...prepared,
              sessionId: typedId,
              approvals: { request: jest.fn(async () => 'accept' as const) },
              resume: nativeSessionId
                ? { nativeSessionId, onFailure: 'error' as const }
                : undefined,
            },
            new AbortController().signal,
          );
        };

        const a = await openReal('idle-bg-chat');
        const owner1 = required(spawnedOptions[0]?.shellOwner);
        const ledger1 = required(spawnedOptions[0]?.shellLedgerPath);

        // Start a real detached background job using the chat's PTAH_PI_OWNER & PTAH_PI_SHELL_LEDGER
        const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;
        const startBg = (
          owner: string,
          ledger: string,
          targetPidFile: string,
        ) =>
          spawn(
            '/bin/sh',
            [
              '-c',
              `if _ids=$(LC_ALL=C /bin/ps -p $$ -o pgid=,sess= 2>/dev/null); then printf '%s\\n' "$_ids" >> ${q(ledger)}; fi; (${q(process.execPath)} ${q(sleepJs)} ${q(targetPidFile)} </dev/null >/dev/null 2>&1 &)`,
            ],
            {
              detached: true,
              stdio: 'ignore',
              env: { ...process.env, PTAH_PI_OWNER: `${owner}/call-1` },
              windowsHide: true,
            },
          );

        const startDetached = (owner: string, targetPidFile: string) => {
          const proc = spawn(process.execPath, [sleepJs, targetPidFile], {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, PTAH_PI_OWNER: `${owner}/detached` },
            windowsHide: true,
          });
          proc.unref();
        };

        const bgProc = startBg(owner1, ledger1, pidFile);
        await new Promise<void>((resolve) =>
          bgProc.once('close', () => resolve()),
        );
        const bgPid1 = await waitForPidFile(pidFile);
        spawnedBgPid = bgPid1;
        expect(() => process.kill(bgPid1, 0)).not.toThrow();

        const idleDaemonPidFile = join(g.root, 'idle-daemon.pid');
        startDetached(owner1, idleDaemonPidFile);
        const daemon1 = await waitForPidFile(idleDaemonPidFile);
        idleDaemonPid = daemon1;
        expect(() => process.kill(daemon1, 0)).not.toThrow();

        // 1) Pool eviction (idle: true) keeps the job alive!
        await openReal('evictor-1');
        await openReal('evictor-2');
        await openReal('evictor-3');
        expect(() => process.kill(bgPid1, 0)).not.toThrow();

        // 2) Reopening the evicted chat reuses the exact same shellOwner and ledgerPath
        await openReal('idle-bg-chat', a.nativeSessionId);
        expect(spawnedOptions[4]?.shellOwner).toBe(owner1);
        expect(spawnedOptions[4]?.shellLedgerPath).toBe(ledger1);
        // Evict idle-bg-chat again so it is truly idle-released in the pool
        await openReal('evictor-4');
        await openReal('evictor-5');
        await openReal('evictor-6');
        expect(() => process.kill(bgPid1, 0)).not.toThrow();

        // 3) Real close of the ALREADY idle-released chat sweeps the background job
        // and warns once with pid + count only for the surviving session-detached daemon
        g.logger.warn.mockClear();
        await g.ports.release('idle-bg-chat' as never, 'tab-closed');
        await until(() => {
          try {
            process.kill(bgPid1, 0);
            return false;
          } catch {
            return true;
          }
        });
        spawnedBgPid = undefined;
        expect(() => process.kill(daemon1, 0)).not.toThrow();
        const idleDaemonWarn = `PI_SHELL_DETACHED_TAGGED_SURVIVED count=1 pids=${daemon1}`;
        expect(g.logger.warn).toHaveBeenCalledWith(idleDaemonWarn);
        for (const call of g.logger.warn.mock.calls) {
          const line = call.map(String).join(' ');
          expect(line).not.toContain('sleep.js');
          expect(line).not.toContain('PTAH_PI_OWNER');
          expect(line).not.toContain(owner1);
        }

        // 4) Worker crash on a chat sweeps its background job
        const c = await openReal('crash-bg-chat');
        const crashIdx = spawnedOptions.length - 1;
        const owner2 = required(spawnedOptions[crashIdx]?.shellOwner);
        const ledger2 = required(spawnedOptions[crashIdx]?.shellLedgerPath);
        const crashBgProc = startBg(owner2, ledger2, crashPidFile);
        await new Promise<void>((resolve) =>
          crashBgProc.once('close', () => resolve()),
        );
        const bgPid2 = await waitForPidFile(crashPidFile);
        crashBgPid = bgPid2;
        expect(() => process.kill(bgPid2, 0)).not.toThrow();
        osChildren[osChildren.length - 1]?.kill('SIGKILL');
        await until(() => {
          try {
            process.kill(bgPid2, 0);
            return false;
          } catch {
            return true;
          }
        });
        crashBgPid = undefined;
        await c.close().catch(() => undefined);

        // 5) Real close while worker is live also sweeps its background job
        const livePidFile = join(g.root, 'live-bg.pid');
        await openReal('live-bg-chat');
        const liveIdx = spawnedOptions.length - 1;
        const liveOwner = required(spawnedOptions[liveIdx]?.shellOwner);
        const liveLedger = required(spawnedOptions[liveIdx]?.shellLedgerPath);
        const liveBgProc = startBg(liveOwner, liveLedger, livePidFile);
        await new Promise<void>((resolve) =>
          liveBgProc.once('close', () => resolve()),
        );
        const bgPid3 = await waitForPidFile(livePidFile);
        liveBgPid = bgPid3;
        expect(() => process.kill(bgPid3, 0)).not.toThrow();
        const liveDaemonPidFile = join(g.root, 'live-daemon.pid');
        startDetached(liveOwner, liveDaemonPidFile);
        const daemon2 = await waitForPidFile(liveDaemonPidFile);
        liveDaemonPid = daemon2;
        expect(() => process.kill(daemon2, 0)).not.toThrow();
        g.logger.warn.mockClear();
        await g.ports.release('live-bg-chat' as never, 'tab-closed');
        await until(() => {
          try {
            process.kill(bgPid3, 0);
            return false;
          } catch {
            return true;
          }
        });
        liveBgPid = undefined;
        expect(() => process.kill(daemon2, 0)).not.toThrow();
        expect(g.logger.warn).toHaveBeenCalledWith(
          `PI_SHELL_DETACHED_TAGGED_SURVIVED count=1 pids=${daemon2}`,
        );
        for (const call of g.logger.warn.mock.calls) {
          const line = call.map(String).join(' ');
          expect(line).not.toContain('sleep.js');
          expect(line).not.toContain('PTAH_PI_OWNER');
          expect(line).not.toContain(liveOwner);
        }
      } finally {
        for (const pid of [
          spawnedBgPid,
          crashBgPid,
          liveBgPid,
          idleDaemonPid,
          liveDaemonPid,
          ...childPids,
        ]) {
          if (pid !== undefined) {
            try {
              signalPid(pid, 'SIGKILL');
            } catch {
              // degradation-audit: cleanup — test process already exited.
            }
          }
        }
        rmSync(bundle, { recursive: true, force: true });
        await g.dispose();
      }
    },
  );

  (process.platform === 'linux' ? it : it.skip)(
    'keeps background jobs across options-changed Pi pool reopen and sweeps on later close',
    async () => {
      const g = await fixture(undefined, 'ask');
      const spawnedOptions: Array<
        Parameters<ReturnType<typeof piProcessFactory>>[0]
      > = [];
      const childPids: number[] = [];
      const osChildren: import('node:child_process').ChildProcess[] = [];
      const { spawn } =
        jest.requireActual<typeof import('node:child_process')>(
          'node:child_process',
        );
      const bundle = mkdtempSync(join(tmpdir(), 'pi-comp-opts-'));
      writeFileSync(join(bundle, 'pi-worker.mjs'), '');
      const realFactory = piProcessFactory(bundle, {
        fork: (_file, _args, opts) => {
          const fakeWorkerScript = `
            process.on('message', (msg) => {
              if (msg && msg.type === 'exit-clean') process.exit(0);
            });
            setInterval(() => {}, 10000);
          `;
          const child = spawn(process.execPath, ['-e', fakeWorkerScript], {
            stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
            env: opts?.env as NodeJS.ProcessEnv | undefined,
            windowsHide: true,
          });
          if (child.pid) childPids.push(child.pid);
          osChildren.push(child);
          return Object.assign(child, {
            postMessage: (frame: unknown) => child.send(frame as object),
          }) as unknown as import('electron').UtilityProcess;
        },
      });
      let bgPid: number | undefined;
      try {
        const baseServices = g.services();
        g.services.mockImplementation(() => ({
          ...baseServices,
          spawn: ((opts?: PiSpawnOptions): PiProcess => {
            spawnedOptions.push(opts);
            const proc = realFactory(opts);
            const osChild = osChildren[osChildren.length - 1];
            let listener: ((frame: unknown) => void) | undefined;
            let workerChannel: PiChannel<'worker'> | undefined;
            return {
              get pid() {
                return proc.pid;
              },
              get hasExited() {
                return proc.hasExited;
              },
              exited: proc.exited,
              listen(receive: (frame: unknown) => void) {
                listener = receive;
                return proc.listen(() => undefined);
              },
              post(frame: unknown) {
                queueMicrotask(() => {
                  if (!workerChannel) {
                    workerChannel = new PiChannel(
                      'worker',
                      piAddressFromOpen(frame),
                      (raw) => {
                        queueMicrotask(() => listener?.(raw));
                      },
                    );
                  }
                  const msg = workerChannel.receive(frame);
                  if (!msg) return;
                  if (msg.type === 'open')
                    workerChannel.send({
                      type: 'ready',
                      nativeId: msg.nativeId,
                    });
                  else if (msg.type === 'close' && osChild?.connected)
                    osChild.send({ type: 'exit-clean' }, () => undefined);
                });
              },
              kill(killOpts?: { readonly keepBackground?: boolean }) {
                proc.kill(killOpts);
              },
            };
          }) as unknown as typeof baseServices.spawn,
        }));

        const sleepJs = join(g.root, 'opts-sleep.js');
        const pidFile = join(g.root, 'opts-bg.pid');
        writeFileSync(
          sleepJs,
          `require('node:fs').writeFileSync(process.argv[2], String(process.pid));
setTimeout(() => {}, 30000);
`,
        );
        const q = (v: string) => `'${v.replaceAll("'", "'\\''")}'`;

        const prepared1 = await g.ports.prepare(
          {} as never,
          'opts-chat' as never,
        );
        const firstSession = await g.ports.acquire(
          {
            ...prepared1,
            sessionId: 'opts-chat' as never,
            approvals: { request: jest.fn(async () => 'accept' as const) },
            resume: undefined,
          },
          new AbortController().signal,
        );
        const owner1 = required(spawnedOptions[0]?.shellOwner);
        const ledger1 = required(spawnedOptions[0]?.shellLedgerPath);
        const proc = spawn(
          '/bin/sh',
          [
            '-c',
            `if _ids=$(LC_ALL=C /bin/ps -p $$ -o pgid=,sess= 2>/dev/null); then printf '%s\\n' "$_ids" >> ${q(ledger1)}; fi; (${q(process.execPath)} ${q(sleepJs)} ${q(pidFile)} </dev/null >/dev/null 2>&1 &)`,
          ],
          {
            detached: true,
            stdio: 'ignore',
            env: { ...process.env, PTAH_PI_OWNER: `${owner1}/call-1` },
            windowsHide: true,
          },
        );
        await new Promise<void>((resolve) =>
          proc.once('close', () => resolve()),
        );
        const spawnedPid = await waitForPidFile(pidFile);
        bgPid = spawnedPid;
        expect(() => process.kill(spawnedPid, 0)).not.toThrow();

        // Trigger pool options-changed reopen on the same chat with changed openOptionsKey
        const selection = required(
          g.host.selection({
            runId: 'opts-chat',
            workspacePath: g.workspacePath,
          }),
        );
        await g.pool.acquire(
          'opts-chat',
          {
            profile: 'pi',
            providerId: 'ptah-pi',
            workspaceRoot: g.workspacePath,
            nativeSessionId: firstSession.nativeSessionId,
            openOptionsKey: 'updated-options-v2',
            assertCurrent: () => undefined,
            build: ({ attach }) => ({
              ...selection,
              instructions: 'updated-instructions',
              runId: 'opts-chat',
              approvals: { request: jest.fn(async () => 'accept' as const) },
              attach,
              profile: 'pi',
              consumer: 'chat',
              toolProfile: 'coding',
              policy: { cwd: g.workspacePath, permission: 'ask' },
            }),
          },
          new AbortController().signal,
        );
        expect(spawnedOptions[1]?.shellOwner).toBe(owner1);
        expect(() => process.kill(spawnedPid, 0)).not.toThrow();

        await g.ports.release('opts-chat' as never, 'tab-closed');
        await until(() => {
          try {
            process.kill(spawnedPid, 0);
            return false;
          } catch {
            return true;
          }
        });
        bgPid = undefined;
      } finally {
        for (const pid of [bgPid, ...childPids]) {
          if (pid !== undefined) {
            try {
              signalPid(pid, 'SIGKILL');
            } catch {
              // degradation-audit: cleanup — test child already exited.
            }
          }
        }
        rmSync(bundle, { recursive: true, force: true });
        await g.dispose();
      }
    },
  );

  (process.platform === 'linux' ? describe : describe.skip)(
    'shells of a chat and its sub-agents (real processes)',
    () => {
      /** Runs a command like ownedBashOperations: own session, tag and ledger line. */
      const workerScript = `
        const { spawn } = require('node:child_process');
        const { randomUUID } = require('node:crypto');
        const q = (v) => "'" + v.replaceAll("'", "'\\\\''") + "'";
        process.on('message', (msg) => {
          if (msg.type === 'exit-clean') process.exit(0);
          if (msg.type !== 'shell') return;
          const tag = process.env.PTAH_PI_OWNER + '/' + randomUUID();
          spawn('/bin/sh', ['-c', ': ptah-pi/' + tag + ';\\n' +
            'export PTAH_PI_OWNER=' + q(tag) + '\\n' +
            'LC_ALL=C /bin/ps -p $$ -o pgid=,sess= >> ' +
            q(process.env.PTAH_PI_SHELL_LEDGER) + '\\n' +
            'exec /bin/sh -c ' + q(msg.command)],
            { detached: true, stdio: 'ignore' });
        });
        setInterval(() => {}, 10000);
      `;
      type OsProcess = import('node:child_process').ChildProcess;
      class OsChild extends Child {
        constructor(
          private readonly proc: PiProcess,
          readonly os: OsProcess,
        ) {
          super();
          this.exited = proc.exited;
          this.exit = () => {
            if (os.connected) os.send({ type: 'exit-clean' }, () => undefined);
          };
          this.kill = jest.fn((options) => proc.kill(options));
        }
        get hasExited() {
          return this.proc.hasExited ?? false;
        }
      }
      /** Live processes with this owner tag. Zombies have no environment. */
      const taggedPids = (owner: string) =>
        readdirSync('/proc')
          .filter((name) => /^\d+$/.test(name))
          .filter((name) => {
            try {
              return readFileSync(`/proc/${name}/environ`, 'utf8')
                .split('\0')
                .some(
                  (entry) =>
                    entry === `PTAH_PI_OWNER=${owner}` ||
                    entry.startsWith(`PTAH_PI_OWNER=${owner}/`),
                );
            } catch {
              return false;
            }
          })
          .map(Number);

      let g: Awaited<ReturnType<typeof fixture>>;
      let bundle: string;
      let workers: { child: OsChild; owner: string }[];
      beforeEach(async () => {
        g = await fixture(undefined, 'ask');
        workers = [];
        bundle = mkdtempSync(join(tmpdir(), 'pi-comp-sub-'));
        writeFileSync(join(bundle, 'pi-worker.mjs'), '');
        writeFileSync(
          join(bundle, 'sleep.js'),
          `require('node:fs').writeFileSync(process.argv[2], String(process.pid));
setTimeout(() => {}, 60000);
`,
        );
        const { spawn } =
          jest.requireActual<typeof import('node:child_process')>(
            'node:child_process',
          );
        let os: OsProcess | undefined;
        const factory = piProcessFactory(bundle, {
          fork: (_file, _args, options) => {
            const started: OsProcess = spawn(
              process.execPath,
              ['-e', workerScript],
              {
                stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
                env: options?.env as NodeJS.ProcessEnv | undefined,
                windowsHide: true,
              },
            );
            os = started;
            return started as unknown as import('electron').UtilityProcess;
          },
        });
        const base = g.services();
        g.services.mockImplementation(() => ({
          ...base,
          spawn: (options?: PiSpawnOptions) => {
            const proc = factory(options);
            const child = new OsChild(proc, required(os));
            workers.push({ child, owner: required(options?.shellOwner) });
            g.children.push(child);
            return child;
          },
        }));
      });
      afterEach(async () => {
        // Each owner starts with a random ID of this test.
        const stop = () => {
          for (const { owner } of workers)
            for (const pid of taggedPids(owner)) {
              try {
                signalPid(pid, 'SIGKILL');
              } catch {
                // degradation-audit: cleanup — test process already exited.
              }
            }
        };
        stop();
        try {
          await g.dispose();
        } finally {
          stop();
          rmSync(bundle, { recursive: true, force: true });
        }
      });

      let count = 0;
      /** Start one foreground or background job in the shell of a worker. */
      const job = async (child: OsChild, background = false) => {
        const file = join(bundle, `job-${++count}.pid`);
        const command = `'${process.execPath}' '${join(bundle, 'sleep.js')}' '${file}'`;
        child.os.send({
          type: 'shell',
          command: background ? `${command} &` : `${command}; true`,
        });
        return waitForPidFile(file);
      };
      const delegate = async (
        parent: Awaited<ReturnType<typeof g.open>>,
        requestId: string,
      ) => {
        const index = workers.length;
        parent.child.send({
          type: 'invoke',
          ...parent.turn,
          requestId,
          name: 'Agent',
          args: { description: 'fixture', prompt: 'work' },
        });
        await until(() =>
          (workers[index]?.child.messages ?? []).some(
            (m) => m.type === 'prompt',
          ),
        );
        return workers[index].child;
      };
      const replied = (child: Child, requestId: string) =>
        until(() =>
          child.messages.some(
            (m) =>
              (m.type === 'toolResult' || m.type === 'refused') &&
              m.requestId === requestId,
          ),
        );
      const settle = (child: Child) =>
        child.send({
          type: 'settled',
          turnId: required(child.messages.find((m) => m.type === 'prompt'))
            .turnId,
          status: 'completed',
        });

      it('stops only the processes of the sub-agent that finished or crashed', async () => {
        const parent = await g.open('sub-chat');
        const { child, owner } = workers[0];
        const kept = [await job(child, true), await job(child)];
        const finished = await delegate(parent, 'finished');
        const crashed = await delegate(parent, 'crashed');
        const sibling = await delegate(parent, 'sibling');
        kept.push(await job(sibling, true), await job(sibling));
        const finishedJobs = [await job(finished, true), await job(finished)];
        const crashedJobs = [await job(crashed, true), await job(crashed)];
        const alive = (pids: number[]) => {
          const live = taggedPids(owner);
          return pids.filter((pid) => live.includes(pid));
        };
        expect(alive([...kept, ...finishedJobs, ...crashedJobs])).toHaveLength(
          8,
        );

        settle(finished);
        await replied(parent.child, 'finished');
        expect(alive(finishedJobs)).toEqual([]);
        expect(alive([...kept, ...crashedJobs])).toEqual([
          ...kept,
          ...crashedJobs,
        ]);

        crashed.os.kill('SIGKILL');
        await replied(parent.child, 'crashed');
        expect(alive(crashedJobs)).toEqual([]);
        expect(alive(kept)).toEqual(kept);
        expect(parent.session.isTurnRunning()).toBe(true);
      });

      it.each(['release', 'parent crash', 'quit'] as const)(
        'stops the processes of the chat and of each sub-agent on %s',
        async (how) => {
          const parent = await g.open('sub-chat');
          const other = await g.open('other-chat');
          const { child, owner } = workers[0];
          const otherWorker = workers[1];
          const otherJob = await job(otherWorker.child, true);
          await job(child, true);
          await job(child);
          for (const id of ['one', 'two']) {
            const sub = await delegate(parent, id);
            await job(sub, true);
            await job(sub);
          }
          expect(other.session.isTurnRunning()).toBe(true);
          if (how === 'release')
            await g.ports.release('sub-chat' as never, 'tab-closed');
          else if (how === 'quit') await g.host.dispose();
          else child.os.kill('SIGKILL');
          await until(() => taggedPids(owner).length === 0);
          expect(taggedPids(otherWorker.owner).includes(otherJob)).toBe(
            how !== 'quit',
          );
        },
      );

      it('stops the kept background jobs when a sub-agent exits last after the chat closed', async () => {
        const parent = await g.open('sub-chat');
        const { child, owner } = workers[0];
        const kept = await job(child, true);
        const slow = await delegate(parent, 'slow');
        // The worker ignores the close request, so only the forced stop ends it.
        slow.autoClose = false;
        await parent.session.interrupt(parent.turn.turnId);
        await until(() => !parent.session.isTurnRunning());
        await g.open('evictor-1');
        await g.open('evictor-2');
        const evicting = g.open('evictor-3');
        await until(() => child.hasExited);
        expect(taggedPids(owner)).toContain(kept);
        expect(slow.hasExited).toBe(false);
        await g.ports.release('sub-chat' as never, 'tab-closed');
        await until(() => taggedPids(owner).length === 0);
        await evicting;
      });
    },
  );

  it('tracks preserved Windows workers across idle release/reopen and sweeps with PID-reuse guard on close and quit', async () => {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    );
    if (!platformDescriptor) throw new Error('Missing platform descriptor');
    const g = await fixture(undefined, 'ask');
    const bundle = mkdtempSync(join(tmpdir(), 'pi-win-comp-'));
    const envMock = jest.replaceProperty(process, 'env', {
      ...process.env,
      SystemRoot: bundle,
    });
    Object.defineProperty(process, 'platform', {
      ...platformDescriptor,
      value: 'win32',
    });
    writeFileSync(join(bundle, 'pi-worker.mjs'), '');
    let nextPid = 300;
    const workerRecords: Array<{ pid: number; child: EventEmitter }> = [];
    const closedJobs: number[] = [];
    const jobs = createPiWorkerJobs(
      { assignToNewJob: (pid) => ({ close: () => closedJobs.push(pid) }) },
      jest.fn(),
    );
    const utility = {
      fork: () => {
        const pid = ++nextPid;
        const child = Object.assign(new EventEmitter(), {
          pid,
          kill: jest.fn(),
          stdout: { resume: jest.fn() },
          stderr: { resume: jest.fn() },
          postMessage: jest.fn(),
        });
        workerRecords.push({ pid, child });
        queueMicrotask(() => child.emit('spawn'));
        return child as unknown as import('electron').UtilityProcess;
      },
    };
    const realFactory = piProcessFactory(bundle, utility, jobs);
    const killedPids: number[] = [];
    let rows: Array<{
      ProcessId: number;
      ParentProcessId: number;
      CreationDate: string | null;
    }> = [];
    const querySpy = jest
      .spyOn(defaultOrphanCleanupDependencies, 'query')
      .mockImplementation(async () => rows);
    const killSpy = jest
      .spyOn(defaultOrphanCleanupDependencies, 'kill')
      .mockImplementation(async (pid) => {
        killedPids.push(pid);
      });
    try {
      const baseServices = g.services();
      g.services.mockImplementation(() => ({
        ...baseServices,
        spawn: ((opts?: PiSpawnOptions): PiProcess => {
          const proc = realFactory(opts);
          const rec = workerRecords[workerRecords.length - 1];
          let listener: ((frame: unknown) => void) | undefined;
          let workerChannel: PiChannel<'worker'> | undefined;
          return {
            get pid() {
              return proc.pid;
            },
            get hasExited() {
              return proc.hasExited;
            },
            exited: proc.exited,
            listen(receive: (frame: unknown) => void) {
              listener = receive;
              return proc.listen(() => undefined);
            },
            post(frame: unknown) {
              queueMicrotask(() => {
                if (!workerChannel) {
                  workerChannel = new PiChannel(
                    'worker',
                    piAddressFromOpen(frame),
                    (raw) => {
                      queueMicrotask(() => listener?.(raw));
                    },
                  );
                }
                const msg = workerChannel.receive(frame);
                if (!msg) return;
                if (msg.type === 'open')
                  workerChannel.send({
                    type: 'ready',
                    nativeId: msg.nativeId,
                  });
                else if (msg.type === 'close') rec?.child.emit('exit', 0);
              });
            },
            kill(killOpts?: { readonly keepBackground?: boolean }) {
              proc.kill(killOpts);
              rec?.child.emit('exit', 0);
            },
          };
        }) as unknown as typeof baseServices.spawn,
      }));

      const openWin = async (sessionId: string, nativeSessionId?: string) => {
        const typedId = sessionId as NonNullable<
          Parameters<typeof g.ports.prepare>[1]
        >;
        const prepared = await g.ports.prepare({} as never, typedId);
        return g.ports.acquire(
          {
            ...prepared,
            sessionId: typedId,
            approvals: { request: jest.fn(async () => 'accept' as const) },
            resume: nativeSessionId
              ? { nativeSessionId, onFailure: 'error' as const }
              : undefined,
          },
          new AbortController().signal,
        );
      };

      // 1) Open win-idle chat (worker pid 301), then evict via 3 new chats
      const w1Start = Date.now();
      const s1 = await openWin('win-idle');
      await openWin('ev-1');
      await openWin('ev-2');
      await openWin('ev-3');
      const w1Exit = Date.now();
      expect(querySpy).not.toHaveBeenCalled();
      // The background shells of an idle chat live in the job of its old worker.
      expect(closedJobs).toEqual([]);

      // Reopen win-idle (worker pid 305) then close while live: must sweep both 305 AND preserved 301!
      await openWin('win-idle', s1.nativeSessionId);
      const liveStart = Date.now();
      rows = [
        // Proven child of preserved worker 301 within [w1Start - 1000, w1Exit]
        {
          ProcessId: 4001,
          ParentProcessId: 301,
          CreationDate: new Date(w1Start).toISOString(),
        },
        // PID reuse: ParentProcessId 301 created AFTER w1Exit -> must NOT be killed!
        {
          ProcessId: 4002,
          ParentProcessId: 301,
          CreationDate: new Date(w1Exit + 5_000).toISOString(),
        },
        // Unlinked orphan grandchild (parent 999 gone) -> must NOT be killed!
        {
          ProcessId: 4003,
          ParentProcessId: 999,
          CreationDate: new Date(w1Start).toISOString(),
        },
        // Missing CreationDate -> must NOT be killed!
        {
          ProcessId: 4004,
          ParentProcessId: 301,
          CreationDate: null,
        },
        // Proven child of worker 305
        {
          ProcessId: 4005,
          ParentProcessId: 305,
          CreationDate: new Date(liveStart).toISOString(),
        },
      ];
      await g.ports.release('win-idle' as never, 'tab-closed');
      expect([...closedJobs].sort()).toEqual([301, 305]);
      expect(killedPids).toContain(4001);
      expect(killedPids).toContain(4005);
      expect(killedPids).not.toContain(4002);
      expect(killedPids).not.toContain(4003);
      expect(killedPids).not.toContain(4004);

      // 2) Preserved chat swept on quit (releaseAll / dispose)
      killedPids.length = 0;
      const wQuitStart = Date.now();
      await openWin('win-quit');
      await openWin('ev-4');
      await openWin('ev-5');
      await openWin('ev-6');
      rows = [
        {
          ProcessId: 5001,
          ParentProcessId: workerRecords[workerRecords.length - 4]?.pid ?? 0,
          CreationDate: new Date(wQuitStart).toISOString(),
        },
      ];
      await g.ports.releaseAll();
      expect(killedPids).toEqual([5001]);
    } finally {
      killSpy.mockRestore();
      querySpy.mockRestore();
      Object.defineProperty(process, 'platform', platformDescriptor);
      envMock.restore();
      rmSync(bundle, { recursive: true, force: true });
      await g.dispose();
    }
  });

  function setupWin32PreservedWorkerHarness(
    g: Awaited<ReturnType<typeof fixture>>,
    options?: {
      queryImpl?: (
        rows: Array<{
          ProcessId: number;
          ParentProcessId: number;
          CreationDate: string | null;
        }>,
      ) => Promise<
        Array<{
          ProcessId: number;
          ParentProcessId: number;
          CreationDate: string | null;
        }>
      >;
      killImpl?: (pid: number) => Promise<void>;
      onCloseEmitExit?: (emitExit: () => void) => void;
      onWorkerExited?: (pid: number) => void;
    },
  ) {
    const platformDescriptor = Object.getOwnPropertyDescriptor(
      process,
      'platform',
    );
    if (!platformDescriptor) throw new Error('Missing platform descriptor');
    const bundle = mkdtempSync(join(tmpdir(), 'pi-win-comp-'));
    const envMock = jest.replaceProperty(process, 'env', {
      ...process.env,
      SystemRoot: bundle,
    });
    Object.defineProperty(process, 'platform', {
      ...platformDescriptor,
      value: 'win32',
    });
    writeFileSync(join(bundle, 'pi-worker.mjs'), '');
    let nextPid = 300;
    const workerRecords: Array<{
      pid: number;
      child: EventEmitter;
      exited: boolean;
    }> = [];
    const realFactory = piProcessFactory(bundle, {
      fork: () => {
        const pid = ++nextPid;
        const child = Object.assign(new EventEmitter(), {
          pid,
          kill: jest.fn(),
          stdout: { resume: jest.fn() },
          stderr: { resume: jest.fn() },
          postMessage: jest.fn(),
        });
        workerRecords.push({ pid, child, exited: false });
        return child as unknown as import('electron').UtilityProcess;
      },
    });
    const killedPids: number[] = [];
    let rows: Array<{
      ProcessId: number;
      ParentProcessId: number;
      CreationDate: string | null;
    }> = [];
    const querySpy = jest
      .spyOn(defaultOrphanCleanupDependencies, 'query')
      .mockImplementation(async () =>
        options?.queryImpl ? options.queryImpl(rows) : rows,
      );
    const killSpy = jest
      .spyOn(defaultOrphanCleanupDependencies, 'kill')
      .mockImplementation(async (pid) => {
        killedPids.push(pid);
        await options?.killImpl?.(pid);
      });
    const baseServices = g.services();
    g.services.mockImplementation(() => ({
      ...baseServices,
      spawn: ((opts?: PiSpawnOptions): PiProcess => {
        const proc = realFactory(opts);
        const rec = workerRecords[workerRecords.length - 1];
        if (rec) {
          void proc.exited.finally(() => {
            options?.onWorkerExited?.(rec.pid);
          });
        }
        let listener: ((frame: unknown) => void) | undefined;
        let workerChannel: PiChannel<'worker'> | undefined;
        const emitExit = () => {
          if (!rec || rec.exited) return;
          rec.exited = true;
          rec.child.emit('exit', 0);
        };
        return {
          get pid() {
            return proc.pid;
          },
          get hasExited() {
            return proc.hasExited;
          },
          exited: proc.exited,
          listen(receive: (frame: unknown) => void) {
            listener = receive;
            return proc.listen(() => undefined);
          },
          post(frame: unknown) {
            queueMicrotask(() => {
              if (!workerChannel) {
                workerChannel = new PiChannel(
                  'worker',
                  piAddressFromOpen(frame),
                  (raw) => {
                    queueMicrotask(() => listener?.(raw));
                  },
                );
              }
              const msg = workerChannel.receive(frame);
              if (!msg) return;
              if (msg.type === 'open')
                workerChannel.send({
                  type: 'ready',
                  nativeId: msg.nativeId,
                });
              else if (msg.type === 'close') {
                if (options?.onCloseEmitExit) options.onCloseEmitExit(emitExit);
                else emitExit();
              }
            });
          },
          kill(killOpts?: { readonly keepBackground?: boolean }) {
            proc.kill(killOpts);
            if (options?.onCloseEmitExit) options.onCloseEmitExit(emitExit);
            else emitExit();
          },
        };
      }) as unknown as typeof baseServices.spawn,
    }));
    const openWin = async (sessionId: string, nativeSessionId?: string) => {
      const typedId = sessionId as NonNullable<
        Parameters<typeof g.ports.prepare>[1]
      >;
      const prepared = await g.ports.prepare({} as never, typedId);
      return g.ports.acquire(
        {
          ...prepared,
          sessionId: typedId,
          approvals: { request: jest.fn(async () => 'accept' as const) },
          resume: nativeSessionId
            ? { nativeSessionId, onFailure: 'error' as const }
            : undefined,
        },
        new AbortController().signal,
      );
    };
    return {
      workerRecords,
      killedPids,
      querySpy,
      setRows(next: typeof rows) {
        rows = next;
      },
      openWin,
      async cleanup() {
        killSpy.mockRestore();
        querySpy.mockRestore();
        Object.defineProperty(process, 'platform', platformDescriptor);
        envMock.restore();
        rmSync(bundle, { recursive: true, force: true });
        await g.dispose();
      },
    };
  }

  it('shares one in-flight process query across many preserved Windows workers while keeping a separate confirmation query and per-worker windows', async () => {
    const g = await fixture(undefined, 'ask');
    let activeQueries = 0;
    let maxConcurrentQueries = 0;
    const h = setupWin32PreservedWorkerHarness(g, {
      queryImpl: async (currentRows) => {
        activeQueries++;
        maxConcurrentQueries = Math.max(maxConcurrentQueries, activeQueries);
        try {
          // Stays in flight for a turn, so that a second query would overlap.
          await drain();
          return currentRows;
        } finally {
          activeQueries--;
        }
      },
    });
    let nowMs = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    try {
      const windows: Array<{ pid: number; childTime: number }> = [];
      let nativeId: string | undefined;
      // Two preserved workers are enough: without sharing they need 6 queries.
      for (let i = 0; i < 2; i++) {
        const start = nowMs;
        const session = await h.openWin('many-win', nativeId);
        nativeId ??= session.nativeSessionId;
        const workerPid = h.workerRecords[h.workerRecords.length - 1]?.pid ?? 0;
        nowMs += 5_000;
        for (let k = 0; k < 3; k++) {
          await h.openWin(`ev-${i}-${k}`);
        }
        windows.push({ pid: workerPid, childTime: start + 2_500 });
        nowMs += 10_000;
      }
      expect(h.querySpy).not.toHaveBeenCalled();

      const first = windows[0];
      const last = windows[windows.length - 1];
      if (!first || !last) throw new Error('Expected preserved windows');

      h.setRows([
        // Proven child of first preserved worker within its [startedAt, exitedAt]
        {
          ProcessId: 6001,
          ParentProcessId: first.pid,
          CreationDate: new Date(first.childTime).toISOString(),
        },
        // PID reuse of first worker after its exitedAt (even though inside last worker's window)
        {
          ProcessId: 6002,
          ParentProcessId: first.pid,
          CreationDate: new Date(last.childTime).toISOString(),
        },
        // Proven child of last preserved worker within its [startedAt, exitedAt]
        {
          ProcessId: 6003,
          ParentProcessId: last.pid,
          CreationDate: new Date(last.childTime).toISOString(),
        },
        // Created before last worker startedAt - 1000ms (even though inside first worker's window)
        {
          ProcessId: 6004,
          ParentProcessId: last.pid,
          CreationDate: new Date(first.childTime).toISOString(),
        },
      ]);

      await g.ports.release('many-win' as never, 'tab-closed');

      // For all preserved workers: 1 shared initial query, 1 separate
      // confirmation query and 1 sweep query after the kills.
      expect(h.querySpy).toHaveBeenCalledTimes(3);
      expect(maxConcurrentQueries).toBe(1);
      expect(h.killedPids).toContain(6001);
      expect(h.killedPids).toContain(6003);
      expect(h.killedPids).not.toContain(6002);
      expect(h.killedPids).not.toContain(6004);
    } finally {
      nowSpy.mockRestore();
      await h.cleanup();
    }
  });

  it('never sweeps a worker with a query that started before its own last kill', async () => {
    const g = await fixture(undefined, 'ask');
    let finishKill!: () => void;
    const killGate = new Promise<void>((resolve) => (finishKill = resolve));
    let finishSweep!: () => void;
    const sweepGate = new Promise<void>((resolve) => (finishSweep = resolve));
    let queries = 0;
    let slowPid = 0;
    const slowKill = signal();
    const sweepQuery = signal();
    const h = setupWin32PreservedWorkerHarness(g, {
      queryImpl: async (currentRows) => {
        if (++queries === 3) {
          sweepQuery.fire();
          await sweepGate;
        }
        return currentRows;
      },
      killImpl: async (pid) => {
        if (pid === slowPid) {
          slowKill.fire();
          await killGate;
        }
      },
    });
    try {
      const rows: Parameters<typeof h.setRows>[0] = [];
      let nativeId: string | undefined;
      for (let i = 0; i < 2; i++) {
        const session = await h.openWin('slow-kill', nativeId);
        nativeId ??= session.nativeSessionId;
        const pid = h.workerRecords[h.workerRecords.length - 1]?.pid ?? 0;
        rows.push({
          ProcessId: pid + 6000,
          ParentProcessId: pid,
          CreationDate: new Date().toISOString(),
        });
        slowPid = pid + 6000;
        for (let k = 0; k < 3; k++) await h.openWin(`slow-${i}-${k}`);
      }
      h.setRows(rows);
      const releasing = g.ports.release('slow-kill' as never, 'tab-closed');
      await Promise.all([slowKill.fired, sweepQuery.fired]);
      await drain();
      expect(h.killedPids).toEqual(rows.map((row) => row.ProcessId));
      // The sweep of the first worker runs while the second kill is pending.
      expect(h.querySpy).toHaveBeenCalledTimes(3);
      finishKill();
      await drain();
      expect(h.querySpy).toHaveBeenCalledTimes(4);
      finishSweep();
      await releasing;
    } finally {
      finishKill();
      finishSweep();
      await h.cleanup();
    }
  });

  it('never confirms a sweep with a query of another chat that started before its first snapshot', async () => {
    const g = await fixture(undefined, 'ask');
    const gates: Array<() => void> = [];
    let gated = false;
    const queried = [signal(), signal()];
    let queries = 0;
    const h = setupWin32PreservedWorkerHarness(g, {
      queryImpl: async (currentRows) => {
        queried[queries++]?.fire();
        if (gated) await new Promise<void>((resolve) => gates.push(resolve));
        return currentRows;
      },
    });
    let nowMs = 1_700_000_000_000;
    const nowSpy = jest.spyOn(Date, 'now').mockImplementation(() => nowMs);
    try {
      const preserve = async (name: string) => {
        const start = nowMs;
        await h.openWin(name);
        const pid = h.workerRecords[h.workerRecords.length - 1]?.pid ?? 0;
        nowMs += 5_000;
        for (let k = 0; k < 3; k++) await h.openWin(`${name}-other-${k}`);
        return {
          ProcessId: pid + 6000,
          ParentProcessId: pid,
          CreationDate: new Date(start + 2_500).toISOString(),
        };
      };
      const childB = await preserve('chat-b');
      nowMs += 1_000;
      const betweenExits = nowMs;
      nowMs += 1_000;
      const childA = await preserve('chat-a');
      h.setRows([childB, childA]);
      // The query of chat B starts before the last worker exit of chat A, so
      // chat A cannot join it and starts its own query.
      nowMs = betweenExits;
      gated = true;
      const releaseB = g.ports.release('chat-b' as never, 'tab-closed');
      await queried[0]?.fired;
      await drain();
      expect(h.querySpy).toHaveBeenCalledTimes(1);
      const releaseA = g.ports.release('chat-a' as never, 'tab-closed');
      await queried[1]?.fired;
      await drain();
      expect(h.querySpy).toHaveBeenCalledTimes(2);

      gates[0]?.();
      await drain();
      // B's confirmation is a new query, not the one that A already started.
      expect(h.querySpy).toHaveBeenCalledTimes(3);

      gated = false;
      for (const release of gates) release();
      await Promise.all([releaseA, releaseB]);
    } finally {
      gated = false;
      for (const release of gates) release();
      nowSpy.mockRestore();
      await h.cleanup();
    }
  });

  it('awaits sweeps scheduled from proc.exited.finally during dispose() when a live worker has preserved workers', async () => {
    const g = await fixture(undefined, 'ask');
    let delayExit = false;
    let liveWorkerPid = 0;
    let liveWorkerExited = false;
    let preservedSweepStarted = false;
    let releasePreservedSweep!: () => void;
    const preservedSweepGate = new Promise<void>((resolve) => {
      releasePreservedSweep = resolve;
    });
    const h = setupWin32PreservedWorkerHarness(g, {
      onCloseEmitExit: (emitExit) => {
        if (delayExit) setTimeout(emitExit, 15);
        else emitExit();
      },
      onWorkerExited: (pid) => {
        if (delayExit && pid === liveWorkerPid) liveWorkerExited = true;
      },
      queryImpl: async (currentRows) => {
        if (liveWorkerExited && !preservedSweepStarted) {
          preservedSweepStarted = true;
          await preservedSweepGate;
        }
        return currentRows;
      },
    });
    try {
      const start1 = Date.now();
      const s1 = await h.openWin('disp-chat');
      const preservedPid = h.workerRecords[0]?.pid ?? 0;
      await h.openWin('ev-d1');
      await h.openWin('ev-d2');
      await h.openWin('ev-d3');

      // Reopen so disp-chat has both a live worker and a preserved worker
      await h.openWin('disp-chat', s1.nativeSessionId);
      liveWorkerPid = h.workerRecords[h.workerRecords.length - 1]?.pid ?? 0;
      h.setRows([
        {
          ProcessId: 7001,
          ParentProcessId: preservedPid,
          CreationDate: new Date(start1).toISOString(),
        },
      ]);

      delayExit = true;
      let disposeSettled = false;
      const disposing = g.host.dispose().then(() => {
        disposeSettled = true;
      });
      await until(() => preservedSweepStarted);
      await new Promise((resolve) => setTimeout(resolve, 20));
      expect(disposeSettled).toBe(false);
      expect(h.killedPids).toEqual([]);

      releasePreservedSweep();
      await disposing;
      expect(h.killedPids).toContain(7001);
      expect(g.logger.warn).not.toHaveBeenCalledWith('Pi shutdown timed out.');
    } finally {
      releasePreservedSweep();
      await h.cleanup();
    }
  });
});

it.each([
  ['/repo', '/repo', true],
  ['/repo', '/repo/packages/app', true],
  ['/repo', '/repo/..data', true],
  ['/repo/app', '/repo', false],
  ['/repo', '/repository', false],
  ['/other', '/repo/app', false],
  ['D:\\repo', 'C:\\data\\pi', false],
])('checks that policy root %s covers %s', (policyRoot, workspace, covered) => {
  expect(isPiPolicyRoot(policyRoot, workspace)).toBe(covered);
});

/**
 * Writes until the watcher reports it. On macOS a new watcher can miss a
 * change that comes directly after its start.
 */
async function writeUntil(write: () => void, seen: () => boolean) {
  write();
  const again = setInterval(write, 400);
  try {
    await until(seen);
  } finally {
    clearInterval(again);
  }
}

it('sees that another program removes the model from the settings file', async () => {
  const key = 'provider.ptah-pi.selection';
  const dir = mkdtempSync(join(tmpdir(), 'pi-settings-'));
  const file = join(dir, 'settings.json');
  writeFileSync(
    file,
    JSON.stringify({
      provider: { 'ptah-pi': { selection: { model: 'qwen' } } },
    }),
  );
  const files = new PtahFileSettingsManager({}, dir);
  const watch = files.enableCrossProcessWatch();
  try {
    const settings = piSettings(files);
    expect(settings.readGlobal(key)).toEqual({ model: 'qwen' });
    const seen: unknown[] = [];
    settings.watchGlobal(key, (value) => seen.push(value));
    await writeUntil(
      () => writeFileSync(file, JSON.stringify({ provider: {} })),
      () => seen.length > 0,
    );
    expect(seen).toEqual([undefined]);
    expect(settings.readGlobal(key)).toBeUndefined();
  } finally {
    watch.dispose();
    rmSync(dir, { recursive: true });
  }
});

it('sees a new address during its change event, from the app and from outside', async () => {
  const key = 'provider.custom.entries';
  const dir = mkdtempSync(join(tmpdir(), 'pi-settings-'));
  const file = join(dir, 'settings.json');
  const entries = (port: number) => [
    {
      id: 'studio',
      name: 'Studio',
      lane: 'openai',
      baseUrl: `http://127.0.0.1:${port}/v1`,
    },
  ];
  writeFileSync(
    file,
    JSON.stringify({ provider: { custom: { entries: entries(1) } } }),
  );
  const files = new PtahFileSettingsManager({}, dir);
  const unused = () => {
    throw new Error('Unexpected settings access');
  };
  const shared = new ReactiveSettingsStore({
    readGlobal: (name) => files.get(name),
    writeGlobal: (name, value) => files.set(name, value),
    watchGlobal: (name, cb) => files.watch(name, cb),
    readSecret: unused,
    writeSecret: unused,
    deleteSecret: unused,
    watchSecret: unused,
    flushSync: unused,
  });
  const settings = piSettings(files);
  const connections = piConnections(settings);
  const url = () => connections.get('studio')?.baseUrl;
  const watch = files.enableCrossProcessWatch();
  try {
    expect(shared.readGlobal(key)).toEqual(entries(1));
    expect(url()).toContain(':1/');
    const seen: (string | undefined)[] = [];
    settings.watchGlobal(key, () => seen.push(url()));
    await shared.writeGlobal(key, entries(2));
    expect(seen.at(-1)).toContain(':2/');
    setCustomProviderEntries([]);
    expect(url()).toContain(':2/');
    // The shared registry of the other providers stays as it was.
    expect(getCustomProviderEntries()).toEqual([]);
    await writeUntil(
      () =>
        writeFileSync(
          file,
          JSON.stringify({ provider: { custom: { entries: entries(3) } } }),
        ),
      () => seen.at(-1)?.includes(':3/') === true,
    );
  } finally {
    watch.dispose();
    rmSync(dir, { recursive: true });
  }
});

it('runs only while the settings file holds a model', async () => {
  const key = 'provider.ptah-pi.selection';
  const model = { model: 'qwen' };
  const dir = mkdtempSync(join(tmpdir(), 'pi-settings-'));
  const file = join(dir, 'settings.json');
  const write = (selection?: object) =>
    writeFileSync(
      file,
      JSON.stringify({ provider: { 'ptah-pi': { selection } } }),
    );
  write();
  const files = new PtahFileSettingsManager({}, dir);
  const settings = piSettings(files);
  try {
    const saved = files.set(key, model);
    // The shared value changes before the write ends.
    expect(files.get(key)).toEqual(model);
    expect(settings.readGlobal(key)).toBeUndefined();
    await saved;
    expect(settings.readGlobal(key)).toEqual(model);
    // No watcher runs here, so each change event is missed.
    const seen: unknown[] = [];
    settings.watchGlobal(key, () => seen.push(settings.readGlobal(key)));
    expect(settings.readGlobal(key)).toEqual(model);
    await Promise.all([files.set(key, undefined), files.set(key, model)]);
    expect(seen).toEqual([undefined, model]);
    const now = performance.now();
    const clock = jest.spyOn(performance, 'now').mockReturnValue(now + 300);
    // A replacement that is not on the disk yet does not count.
    const next = { model: 'next' };
    const replaced = files.set(key, next);
    expect(files.get(key)).toEqual(next);
    expect(settings.readGlobal(key)).toEqual(model);
    await replaced;
    expect(settings.readGlobal(key)).toEqual(next);
    await files.set(key, model);
    // Another program replaces it and the event is missed.
    write(next);
    clock.mockReturnValue(now + 301);
    expect(settings.readGlobal(key)).toEqual(model);
    clock.mockReturnValue(now + 600);
    expect(settings.readGlobal(key)).toEqual(next);
    expect(settings.readGlobal(key)).toEqual(next);
    clock.mockReturnValue(now + 900);
    write();
    expect(files.get(key)).toEqual(model);
    expect(settings.readGlobal(key)).toBeUndefined();
    write(model);
    expect(settings.readGlobal(key)).toEqual(model);
    writeFileSync(file, '{"provider":');
    clock.mockReturnValue(now + 1200);
    expect(settings.readGlobal(key)).toBeUndefined();
    write(model);
    expect(settings.readGlobal(key)).toEqual(model);
    rmSync(file);
    expect(settings.readGlobal(key)).toEqual(model);
    clock.mockReturnValue(now + 1500);
    expect(settings.readGlobal(key)).toBeUndefined();
    clock.mockRestore();
  } finally {
    rmSync(dir, { recursive: true });
  }
});
