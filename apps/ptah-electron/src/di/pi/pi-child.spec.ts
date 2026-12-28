import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  realpathSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  existsSync,
  symlinkSync,
} from 'node:fs';
import fsPromises from 'node:fs/promises';
import { container } from 'tsyringe';
import {
  SDK_TOKENS,
  SessionToolDispositionRegistry,
  SessionAdmissionRefusedError,
  SessionMetadataStore,
  UnattendedSessionPolicyRegistry,
  SessionIdResolvedCallbackRegistry,
  SessionEndCallbackRegistry,
  SdkAdapterEvents,
  SessionTurnStateRegistry,
} from '@ptah-extension/agent-sdk';
import {
  CLI_AGENT_RUNTIME_TOKENS,
  SessionChildRegistry,
  SessionSpawnerService,
} from '@ptah-extension/cli-agent-runtime';
import { resolveWorktreePath, type Logger } from '@ptah-extension/vscode-core';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  NativeToolBridge,
  buildSessionNamespace,
  getCallerSessionId,
  type NativeToolSession,
} from '@ptah-extension/vscode-lm-tools';
import type {
  ProviderApprovalSink,
  ProviderSessionPermission,
} from '@ptah-extension/provider-session-contracts';
import { PiGate, type PiGateAuthority } from './pi-gate';
import { buildPiCatalog, createPiToolResolver } from './pi-tools';

// A plain copy, so that a test can replace one function.
jest.mock('node:fs/promises', () => {
  const actual = jest.requireActual('node:fs/promises');
  return {
    ...actual,
    __esModule: true,
    default: actual,
    realpath: (path: string) => mockRealpath(path),
  };
});
let mockRealpath = (path: string): Promise<string> => fsPromises.realpath(path);

let root: string;
beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pi-child-')));
});
const start = { task: 'Inspect', branch: 'feat/check' };
const cleanup: SessionSpawnerService[] = [];
afterEach(() => {
  for (const service of cleanup.splice(0)) service.dispose();
  rmSync(root, { recursive: true, force: true });
});

async function fixture(mode: 'plan' | 'ask' | 'auto-edit' = 'ask') {
  const sessionId = randomUUID();
  const policy: PiGateAuthority = {
    sessionId,
    mode,
    threadId: randomUUID(),
    turnId: randomUUID(),
    generation: 1,
    revision: 1,
    capability: mode === 'plan' ? 'read-only' : 'privileged',
  };
  const lifetime = new AbortController();
  const turn = new AbortController();
  const request = jest
    .fn<
      ReturnType<ProviderApprovalSink['request']>,
      Parameters<ProviderApprovalSink['request']>
    >()
    .mockResolvedValue('accept');
  const gate = new PiGate(
    () => policy,
    lifetime.signal,
    { request },
    () => 'revoked',
  );
  const registry = new SessionChildRegistry();
  const route = {
    target: 'codex',
    model: 'fixture',
    network: 'deny',
    permission: mode,
  };
  const turnState = new SessionTurnStateRegistry();
  const policies = new UnattendedSessionPolicyRegistry();
  /** The live level of each chat; a missing one runs at the start mode. */
  const levels = new Map<string, ProviderSessionPermission>();
  const tabs = new Set<string>();
  const checkouts = new Set<string>();
  const messages: string[] = [];
  const provider = {
    busy: false,
    prepareChild: async () => ({ ...route }),
    piChildRoute: (_owner: string, id?: string) => ({
      ...route,
      permission: (id && levels.get(id)) ?? route.permission,
    }),
    isNamedAccountParent: async () => false,
    startApprovedChild: jest.fn(
      async (
        input: { tabId: string },
        check: (actual: typeof route) => void,
      ) => {
        check(route);
        tabs.add(input.tabId);
        turnState.forceIdle(input.tabId);
        return { started: true, uiAnnounced: true };
      },
    ),
    isSessionActive: (id: string) => id === sessionId || tabs.has(id),
    getPermissionLevel: (id: string) => levels.get(id) ?? mode,
    setSessionPermissionLevel: jest.fn(
      async (id: string, level: ProviderSessionPermission) => {
        levels.set(id, level);
      },
    ),
    resolveLiveSessionId: (id: string) => (tabs.has(id) ? id : undefined),
    interruptCurrentTurn: async () => true,
    interruptSession: jest.fn(async (id: string) => {
      tabs.delete(id);
    }),
    queuedInputCount: () => 0,
    sendMessageToSession: jest.fn(
      async (
        id: string,
        message: string,
        options: { admission: string; checkBeforeDispatch(): void },
      ) => {
        options.checkBeforeDispatch();
        if (options.admission === 'require-idle' && provider.busy)
          throw new SessionAdmissionRefusedError('busy', id);
        messages.push(message);
      },
    ),
  };
  const scope = container.createChildContainer();
  const close = jest.fn(async (targets: { tabId: string }[]) =>
    targets.map(({ tabId }) => ({ tabId, outcome: 'closed' })),
  );
  scope.registerInstance(CLI_AGENT_RUNTIME_TOKENS.CHILD_TAB_CLOSER, {
    closeTabs: close,
  });
  scope.registerInstance(
    SDK_TOKENS.SDK_SESSION_TOOL_DISPOSITION,
    new SessionToolDispositionRegistry(),
  );
  scope.registerInstance(
    CLI_AGENT_RUNTIME_TOKENS.CHILD_CHAT_SESSION_HOST,
    provider,
  );
  const provisioner = {
    create: jest.fn(
      async (
        workspace: string,
        branch: string,
        _base: unknown,
        _signal: unknown,
        acquire?: () => void,
      ) => {
        acquire?.();
        const worktreePath = resolveWorktreePath(workspace, branch);
        mkdirSync(worktreePath, { recursive: true });
        checkouts.add(worktreePath);
        return {
          ok: true,
          worktree: {
            root: workspace,
            branch,
            worktreePath,
            baseSha: 'a'.repeat(40),
          },
        };
      },
    ),
    commitCheckout: async () => undefined,
    rollback: jest.fn(async () => {
      for (const folder of checkouts) rmSync(folder, { recursive: true });
      checkouts.clear();
      return [];
    }),
  };
  const workspace = {
    getConfiguration: (_section: string, _key: string, fallback: unknown) =>
      fallback,
    getWorkspaceFolders: () => [root],
  };
  const logger = createMockLogger() as unknown as Logger;
  const spawner = new SessionSpawnerService(
    registry,
    provisioner as never,
    {} as never,
    { scopedWorkspaceRoot: () => root } as never,
    { listTrackedAgents: () => [] } as never,
    policies,
    new SdkAdapterEvents(logger),
    new SessionIdResolvedCallbackRegistry(logger),
    new SessionEndCallbackRegistry(logger),
    { onPromptLifecycle: () => () => undefined } as never,
    { find: () => undefined } as never,
    turnState,
    {} as never,
    workspace as never,
    { appendLine: jest.fn() } as never,
    provider as never,
    scope,
    { getPort: () => 4321 } as never,
    null,
    null,
    null,
    logger,
    null,
    () => 2 ** 36,
    null,
    // A limited child starts only in a host that can save its limit.
    new SessionMetadataStore(createMockStateStorage(), logger),
  );
  cleanup.push(spawner);
  const session = buildSessionNamespace({
    getSpawner: () => spawner,
    getHandoff: () => undefined,
    getCallerSessionId,
  });
  const current: NativeToolSession = {
    ...policy,
    get chatMode() {
      return policy.mode;
    },
    workspaceRoot: root,
    toolProfile: 'coding',
    port: {},
    signal: turn.signal,
    skills: { names: [], read: jest.fn() },
    permits: () => true,
  };
  const deps = {
    workspaceProvider: workspace,
    ptahAPI: { session },
    logger,
    onToolResult: jest.fn(),
  };
  const bridge = new NativeToolBridge(
    () => current,
    () =>
      deps as unknown as ReturnType<
        ConstructorParameters<typeof NativeToolBridge>[1]
      >,
  );
  const catalog = buildPiCatalog(await bridge.list(), 'small');
  const resolve = createPiToolResolver({
    catalog,
    bridge,
    children: spawner,
    turnId: policy.turnId,
    workspaceRoots: [root],
    toolProfile: 'coding',
    agentProcessManager: { previewPiLane: jest.fn() },
  });
  const call = (action: string, args: object, id: string = randomUUID()) =>
    gate.call(id, 'ptah_session_' + action, args, turn.signal, resolve);
  /** The user changes the level of the parent chat. */
  const setParent = (level: ProviderSessionPermission) => {
    policy.mode = level;
    policy.revision++;
    levels.set(sessionId, level);
    policies.notifyLevelChange(sessionId, level, 'user');
  };
  const settled = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++)
      await new Promise((done) => setTimeout(done, 5));
    expect(check()).toBe(true);
  };
  const launch = async () => {
    const result = await call('start', { ...start });
    const [child] = tabs;
    if (!child) throw new Error(JSON.stringify(result));
    return child;
  };
  return {
    call,
    levels,
    policies,
    setParent,
    settled,
    logger,
    fetchPage: (url: string) =>
      gate.call(randomUUID(), 'WebFetch', { url }, turn.signal, resolve),
    launch,
    close,
    spawner,
    provider,
    registry,
    provisioner,
    route,
    tabs,
    messages,
    checkouts,
    sessionId,
    request,
    lifetime,
    turn,
    policy,
    catalog,
  };
}

describe('Pi child dispatch', () => {
  it.each([
    ['Pi child model or saved consent changed.', 'pi-model-consent-mismatch'],
    [
      'Pi child sessions require saved consent for the current connection and revision.',
      'pi-consent-unavailable',
    ],
    [
      'private task, /home/example/private or credential',
      'provider-preparation-failed',
    ],
  ])(
    'reports a safe start refusal when provider preparation fails (%s)',
    async (message, code) => {
      const h = await fixture();
      jest
        .spyOn(h.provider, 'prepareChild')
        .mockRejectedValueOnce(new Error(message));
      await expect(h.call('start', start)).rejects.toThrow(
        'To start a child, provide a task and branch in an open Git workspace',
      );
      const warnings = jest
        .mocked(h.logger.warn)
        .mock.calls.filter(
          ([label]) => label === '[SessionSpawner] Pi child start refused',
        );
      expect(warnings).toEqual([
        ['[SessionSpawner] Pi child start refused', { code }],
      ]);
      expect(h.request).not.toHaveBeenCalled();
      expect(h.provisioner.create).not.toHaveBeenCalled();
    },
  );

  it('starts a child when the system spells the workspace path differently', async () => {
    // Windows can return the long name of a short path, for example.
    const other = root + '-other';
    symlinkSync(root, other, 'junction');
    const resolvePath = mockRealpath;
    const real = await resolvePath(root);
    mockRealpath = async (path) =>
      (await resolvePath(path)).replace(real, other);
    try {
      const f = await fixture();
      await expect(f.launch()).resolves.toBeTruthy();
    } finally {
      mockRealpath = resolvePath;
      rmSync(other, { force: true, recursive: true });
    }
  });
  it('starts and sends once with idle admission through the native catalog', async () => {
    const h = await fixture();
    const child = await h.launch();
    const args = { sessionId: child, message: 'Inspect again' };
    const id = randomUUID();
    await h.call('send', args, id);
    await expect(h.call('send', args, id)).rejects.toThrow();
    expect(existsSync(resolveWorktreePath(root, start.branch))).toBe(true);
    expect(h.messages).toEqual([args.message]);
    expect(h.request.mock.calls.map(([card]) => card.input)).toMatchObject([
      {
        action: 'start',
        model: h.route.model,
        instruction: start.task,
        folder: resolveWorktreePath(root, start.branch),
      },
      {
        action: 'send',
        targetId: child,
        delivery: 'only when the child is idle',
      },
    ]);
    expect(h.provider.sendMessageToSession).toHaveBeenCalledWith(
      child,
      args.message,
      expect.objectContaining({ admission: 'require-idle' }),
    );
    expect(
      h.catalog.entries.filter(
        (t) => t.name.startsWith('ptah_session_') && t.deferred,
      ),
    ).toHaveLength(6);
  });

  it('rejects worker authority and unsupported delivery before approval', async () => {
    const h = await fixture();
    const sessionId = randomUUID();
    for (const extra of [
      { force: true },
      { account: 'fixture' },
      { connection: 'fixture' },
      { permission: 'yolo' },
      { card: {} },
      { callerSessionId: sessionId },
    ]) {
      await expect(h.call('start', { ...start, ...extra })).rejects.toThrow();
    }
    for (const mode of ['queue', 'steer']) {
      await expect(
        h.call('send', { sessionId, message: 'Inspect', mode }),
      ).rejects.toThrow();
    }
    await expect(
      h.call('stop', { sessionId, followHandoff: true }),
    ).rejects.toThrow();
    expect(h.request).not.toHaveBeenCalled();
    expect(h.provisioner.create).not.toHaveBeenCalled();
  });

  it.each(['stop', 'close'])(
    'refuses %s after the child changes owner',
    async (action) => {
      const h = await fixture();
      const sessionId = await h.launch();
      h.request.mockImplementationOnce(async () => {
        h.registry.reparent(sessionId, randomUUID(), undefined);
        return 'accept';
      });
      await expect(h.call(action, { sessionId })).rejects.toThrow();
      expect(h.provider.interruptSession).not.toHaveBeenCalled();
      expect(h.close).not.toHaveBeenCalled();
    },
  );

  it.each(['ask', 'auto-edit', 'plan'] as const)(
    'gates WebFetch in %s',
    async (mode) => {
      const h = await fixture(mode);
      h.request.mockResolvedValue('decline');
      const url = 'https://example.com/page';
      await expect(h.fetchPage(url)).rejects.toThrow();
      if (mode === 'plan') expect(h.request).not.toHaveBeenCalled();
      else
        expect(h.request.mock.calls.map(([card]) => card.input)).toEqual([
          { url, chatMode: mode },
        ]);
    },
  );

  it('denies starts and sends before effects', async () => {
    const h = await fixture();
    h.request.mockResolvedValueOnce('decline');
    await expect(h.call('start', start)).rejects.toThrow();
    expect(h.provisioner.create).not.toHaveBeenCalled();
    const sessionId = await h.launch();
    h.request.mockResolvedValueOnce('decline');
    await expect(
      h.call('send', { sessionId, message: 'Inspect' }),
    ).rejects.toThrow();
    expect(h.provider.sendMessageToSession).not.toHaveBeenCalled();
  });

  it.each(['instruction', 'folder', 'model', 'permission', 'replacement'])(
    'refuses changed %s during send approval',
    async (change) => {
      const h = await fixture();
      const sessionId = await h.launch();
      const args = { sessionId, message: 'Inspect' };
      const record = h.registry.get(sessionId);
      if (!record) throw new Error('Missing child');
      h.request.mockImplementationOnce(async () => {
        if (change === 'instruction') args.message += ' again';
        if (change === 'folder') Object.assign(record, { worktreePath: root });
        if (change === 'model') h.route.model = 'changed';
        if (change === 'permission') h.route.permission = 'auto-edit';
        if (change === 'replacement') {
          h.registry.remove(sessionId);
          const slot = h.registry.reserveSlot(1);
          if (!slot) throw new Error('Missing replacement slot');
          h.registry.add(record, slot);
        }
        return 'accept';
      });
      await expect(h.call('send', args)).rejects.toThrow();
      expect(h.request).toHaveBeenCalledTimes(2);
      if (change === 'replacement') {
        expect(h.registry.get(sessionId)).toEqual(record);
        expect(h.registry.get(sessionId)).not.toBe(record);
      }
      expect(h.provider.sendMessageToSession).not.toHaveBeenCalled();
    },
  );

  it('starts with a limit and follows a lower parent while it runs', async () => {
    const h = await fixture('auto-edit');
    const child = await h.launch();
    expect(h.policies.get(child)?.limitedByChild).toBe(true);
    h.setParent('plan');
    await h.settled(() => h.levels.get(child) === 'plan');
    expect(h.provider.setSessionPermissionLevel).toHaveBeenCalledWith(
      child,
      'plan',
      'parent-follow',
    );
    expect(h.policies.get(child)?.limitedByChild).toBe(true);
  });

  it.each([
    ['ask', 'auto-edit'],
    ['auto-edit', 'ask'],
    ['ask', 'yolo'],
  ] as const)(
    'can send after the child followed its parent from %s to %s',
    async (from, to) => {
      const h = await fixture(from);
      const child = await h.launch();
      h.setParent(to);
      await h.settled(() => h.levels.get(child) === to);
      // The network of some routes depends on the level.
      if (to === 'yolo') h.route.network = 'allow';
      await h.call('send', { sessionId: child, message: 'Go on' });
      expect(h.messages).toEqual(['Go on']);
    },
  );

  it('keeps and accepts a lower user level when the parent raises', async () => {
    const h = await fixture('ask');
    const child = await h.launch();
    h.levels.set(child, 'ask');
    h.policies.notifyLevelChange(child, 'ask', 'user');
    h.setParent('auto-edit');
    await h.call('send', { sessionId: child, message: 'Go on' });
    expect(h.levels.get(child)).toBe('ask');
    expect(h.messages).toEqual(['Go on']);
  });

  it('refuses a send to a child that is wider than the rule allows', async () => {
    const h = await fixture('ask');
    const child = await h.launch();
    const send = {
      callerSessionId: h.sessionId,
      childSessionId: child,
      message: 'Go on',
      mode: 'if-idle',
    } as const;
    await expect(h.spawner.previewPiChild(send)).resolves.toBeDefined();
    h.levels.set(child, 'auto-edit');
    await expect(h.spawner.previewPiChild(send)).rejects.toThrow(
      'Recorded Pi child policy differs from live policy',
    );
  });

  it('rechecks the live model at send after an approved child reacquires its runtime', async () => {
    const h = await fixture();
    const sessionId = await h.launch();
    h.provider.sendMessageToSession.mockImplementationOnce(
      async (_id, message, options) => {
        h.route.model = 'changed';
        options.checkBeforeDispatch();
        h.messages.push(message);
      },
    );
    const result = await h.call('send', { sessionId, message: 'Inspect' });
    expect(h.provider.sendMessageToSession).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).toMatch(/NOT delivered.*delivery-failed/);
    expect(h.messages).toEqual([]);
  });

  it.each(['stop', 'close', 'generation'])(
    'cancels an open card on parent %s',
    async (change) => {
      const h = await fixture();
      h.request.mockImplementationOnce(async () => {
        if (change === 'stop') h.turn.abort();
        if (change === 'close') h.lifetime.abort();
        if (change === 'generation') h.policy.generation++;
        return 'accept';
      });
      await expect(h.call('start', start)).rejects.toThrow();
      expect(h.request).toHaveBeenCalledTimes(1);
      expect(h.provisioner.create).not.toHaveBeenCalled();
    },
  );

  it('never queues a busy send', async () => {
    const h = await fixture();
    const sessionId = await h.launch();
    h.provider.busy = true;
    const result = await h.call('send', { sessionId, message: 'Inspect' });
    expect(JSON.stringify(result)).toMatch(/NOT delivered.*busy/);
    h.provider.busy = false;
    await h.call('status', {});
    expect(h.messages).toEqual([]);
    expect(h.provider.sendMessageToSession).toHaveBeenCalledTimes(1);
  });

  it('rolls back a failed final launch check and releases the only slot', async () => {
    const h = await fixture();
    h.provider.startApprovedChild.mockImplementationOnce(
      async (input, check) => {
        check({ ...h.route, model: 'changed' });
        h.tabs.add(input.tabId);
        return { started: true, uiAnnounced: true };
      },
    );
    await expect(h.call('start', start)).rejects.toThrow();
    expect(h.provider.startApprovedChild).toHaveBeenCalledTimes(1);
    expect(h.provisioner.rollback).toHaveBeenCalledTimes(1);
    expect(h.tabs.size).toBe(0);
    expect(h.spawner.listUiDescriptors(root)).toEqual([]);
    expect(existsSync(resolveWorktreePath(root, start.branch))).toBe(false);
    expect(h.registry.childrenOf([h.sessionId])).toMatchObject([
      { terminalStatus: 'failed', startup: { kind: 'failed' } },
    ]);
    expect(h.registry.pendingOf([h.sessionId])).toEqual([]);
    expect(h.registry.liveCount()).toBe(0);
    const slot = h.registry.reserveSlot(1);
    expect(slot).not.toBeNull();
    if (slot) h.registry.release(slot);
  });

  it('does not reveal or control another chat’s child', async () => {
    const h = await fixture();
    const sessionId = await h.launch();
    expect(JSON.stringify(await h.call('status', {}))).toContain(sessionId);
    h.registry.reparent(sessionId, randomUUID(), undefined);
    expect(JSON.stringify(await h.call('status', {}))).not.toContain(sessionId);
    for (const tool of ['read', 'status']) {
      expect(JSON.stringify(await h.call(tool, { sessionId }))).toContain(
        'unknown-child',
      );
    }
    for (const tool of ['stop', 'close', 'send']) {
      await expect(
        h.call(tool, {
          sessionId,
          ...(tool === 'send' && { message: 'Inspect' }),
        }),
      ).rejects.toThrow();
    }
    expect(h.request).toHaveBeenCalledTimes(1);
    expect(h.provider.interruptSession).not.toHaveBeenCalled();
  });

  it.each(['ask', 'auto-edit'] as const)(
    'prompts separately for stop and close in %s',
    async (mode) => {
      const h = await fixture(mode);
      const sessionId = await h.launch();
      h.request.mockResolvedValueOnce('decline');
      await expect(h.call('stop', { sessionId })).rejects.toThrow();
      expect(h.provider.interruptSession).not.toHaveBeenCalled();
      await h.call('stop', { sessionId });
      expect(h.registry.get(sessionId)?.terminalStatus).toBe('stopped');
      h.request.mockResolvedValueOnce('decline');
      await expect(h.call('close', { sessionId })).rejects.toThrow();
      expect(h.close).not.toHaveBeenCalled();
      await h.call('close', { sessionId });
      expect(h.close).toHaveBeenCalledTimes(1);
      expect(
        h.request.mock.calls.slice(1).map(([card]) => card.input),
      ).toMatchObject(
        ['stop', 'stop', 'close', 'close'].map((action) => ({
          action,
          targetId: sessionId,
        })),
      );
    },
  );
});
