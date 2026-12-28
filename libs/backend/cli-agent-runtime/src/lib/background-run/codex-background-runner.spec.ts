import {
  BackgroundRunOwner,
  type BackgroundRunRequest,
  type BackgroundRunTarget,
} from '@ptah-extension/agent-sdk';
import {
  buildCodexBackgroundThreadConfig,
  type ApprovalSink,
  type CodexBackgroundExecutionProfile,
  type CodexRuntime,
  type CodexRuntimeEvent,
  type CodexSelection,
} from '@ptah-extension/codex-runtime';
import { realpathSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBackgroundMcpAttachment } from './background-mcp-attachment';
import { CodexBackgroundRunner, type CodexBackgroundRunnerPorts } from './codex-background-runner';

const TARGET: BackgroundRunTarget = Object.freeze({
  runtime: 'codex-app-server',
  providerId: 'openai-codex',
  model: 'the-model',
  scope: 'mainAgent',
  modelSource: 'pinned',
  authSource: 'pinned',
});
const SELECTION: CodexSelection = {
  selected: { path: '/fake/codex', version: 'test', source: 'bundled', reason: 'test' },
};
const SECRET = 'fixture-private-bearer';

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

const identity = { contextId: 'job', processGeneration: 1, threadId: 'root', sequence: 1 };

function textEvent(text: string, turnId = 'turn', itemId = 'answer'): CodexRuntimeEvent {
  return { ...identity, turnId, type: 'textFinal', itemId, text };
}

function terminal(
  status: 'completed' | 'failed' = 'completed',
  error?: Extract<CodexRuntimeEvent, { type: 'terminal' }>['error'],
  turnId = 'turn',
): CodexRuntimeEvent {
  return { ...identity, turnId, type: 'terminal', status, error };
}

describe('CodexBackgroundRunner', () => {
  let root: string;
  let home: string;
  let cwd: string;

  beforeEach(async () => {
    root = realpathSync.native(await mkdtemp(join(tmpdir(), 'codex-background-')));
    home = join(root, 'home');
    cwd = join(root, 'workspace');
    await mkdir(home);
    await mkdir(cwd);
  });

  afterEach(async () => {
    await rm(root, { recursive: true, force: true });
  });

  function rig(overrides: Partial<BackgroundRunRequest> = {}) {
    const caller = new AbortController();
    const shutdown = new AbortController();
    const request: BackgroundRunRequest = {
      role: 'enhancement',
      scope: TARGET.scope,
      workspaceRoot: cwd,
      cwd,
      providerId: TARGET.providerId,
      model: TARGET.model,
      toolPolicy: 'default',
      ptahMcp: 'required',
      prompt: 'Return the result.',
      maxCorrections: 1,
      maxTurns: 2,
      maxToolEvents: 10,
      timeoutMs: 5000,
      signal: caller.signal,
      ...overrides,
    } as BackgroundRunRequest;
    const owner = new BackgroundRunOwner(request, shutdown.signal);
    owner.setTarget({ ...TARGET, providerId: request.providerId });
    const processExit = deferred();
    const scopeExit = deferred();
    const release = jest.fn().mockResolvedValue(undefined);
    const attachmentFactory = {
      acquire: jest.fn().mockResolvedValue(
        createBackgroundMcpAttachment('http://localhost:3999/mcp/agent/job/workspace/root', SECRET, release),
      ),
    };
    const dispose = jest.fn(async () => { scopeExit.resolve(); });
    const close = jest.fn(async () => { processExit.resolve(); });
    const startTurn = jest.fn().mockResolvedValue({ threadId: 'root', turnId: 'turn', revision: 0 });
    const context = {
      identity: {
        ...identity, normalizedHome: home, workspaceId: cwd,
        providerId: request.providerId, profileFingerprint: 'test',
        ...(request.providerId === 'codex-api' && { apiTransport: 'env-key' as const }),
      },
      exited: processExit.promise,
      close,
      listModels: jest.fn().mockResolvedValue([{ id: 'catalogue-key', model: TARGET.model }]),
      reportedSettings: jest.fn().mockReturnValue({ model: TARGET.model, effort: null }),
      startTurn,
      events: jest.fn(async function* (_signal: AbortSignal): AsyncIterable<CodexRuntimeEvent> {
        yield textEvent('Answer');
        yield terminal();
      }),
    };
    const configs: ReturnType<typeof buildCodexBackgroundThreadConfig>[] = [];
    const open = jest.fn(async (...[profile, , secrets]: Parameters<CodexRuntime['open']>) => {
      if (profile.consumer !== 'background') throw new Error('Wrong profile');
      configs.push(buildCodexBackgroundThreadConfig(profile as CodexBackgroundExecutionProfile, secrets));
      return context;
    });
    let sink: ApprovalSink;
    type CreateScope = CodexBackgroundRunnerPorts['createScope'];
    const createScope = jest.fn<ReturnType<CreateScope>, Parameters<CreateScope>>(
      ({ approvalSink }) => {
        sink = approvalSink;
        return {
          runtime: { open },
          dispose,
          exited: scopeExit.promise,
        };
      },
    );
    type ResolveExecutable = CodexBackgroundRunnerPorts['resolveExecutable'];
    type ReadAccount = CodexBackgroundRunnerPorts['readAccount'];
    const resolveExecutable = jest.fn<ReturnType<ResolveExecutable>, Parameters<ResolveExecutable>>()
      .mockResolvedValue(SELECTION);
    const readAccount = jest.fn<ReturnType<ReadAccount>, Parameters<ReadAccount>>()
      .mockResolvedValue({ status: 'signed-in' });
    const apiCredential = { revision: 0, materializeEnv: jest.fn() };
    const admitChatDispatch = jest.fn().mockResolvedValue(true);
    const prepareApi = jest.fn().mockResolvedValue({ apiCredential, admitChatDispatch });
    const runner = new CodexBackgroundRunner({
      createScope, resolveExecutable, readAccount, prepareApi, attachmentFactory,
      capturePaths: async () => ({
        codexHome: home,
        paths: {
          platform: process.platform === 'win32' ? 'win32' : 'posix',
          baseDirectory: root,
          entries: {
            [cwd]: { kind: 'directory', realpath: cwd },
            [home]: { kind: 'directory', realpath: home },
          },
        },
      }),
    });
    // The production router always drains the owner's receipts before returning.
    const run = async (target = TARGET) => {
      try {
        return await runner.run(request, target, owner);
      } finally {
        await owner.settle();
      }
    };
    return {
      run, request, owner, caller, shutdown, runner, resolveExecutable, readAccount, createScope,
      attachmentFactory, dispose, close, processExit, scopeExit, startTurn, open,
      context, configs, release, sink: () => sink, prepareApi, apiCredential, admitChatDispatch,
    };
  }

  it('uses the selected API connection for admission, profile, submission and result', async () => {
    const providerId = 'codex-api';
    const onProviderSubmit = jest.fn();
    const f = rig({ providerId, onProviderSubmit });
    expect(f.runner.availability(providerId)).toBe('available');
    expect(f.runner.availability('codex')).toBe('not-admitted');
    const result = await f.run({ ...TARGET, providerId });
    expect(f.readAccount).not.toHaveBeenCalled();
    expect(f.prepareApi).toHaveBeenCalledWith(home, SELECTION, f.owner.signal);
    const [profile, , secrets, , options] = f.open.mock.calls[0];
    expect(profile).toMatchObject({ providerId, admitChatDispatch: f.admitChatDispatch });
    expect(profile).not.toHaveProperty('apiCredential');
    expect(options?.apiCredential).toBe(f.apiCredential);
    expect(f.apiCredential.materializeEnv).not.toHaveBeenCalled();
    expect(secrets?.size).toBe(1);
    expect(onProviderSubmit).toHaveBeenCalledWith({ provider: providerId, model: TARGET.model });
    expect(result).toMatchObject({ providerId, target: { providerId } });
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('refuses missing API credentials without checking the home or starting a process', async () => {
    const f = rig({ providerId: 'codex-api' });
    f.prepareApi.mockResolvedValueOnce(undefined);
    await expect(f.run({ ...TARGET, providerId: 'codex-api' })).rejects.toMatchObject({ cause: 'auth' });
    expect(f.readAccount).not.toHaveBeenCalled();
    expect(f.createScope).not.toHaveBeenCalled();
  });

  it('revalidates the API handle before spawning the job process', async () => {
    const f = rig({ providerId: 'codex-api' });
    f.admitChatDispatch.mockResolvedValueOnce(false);
    await expect(f.run({ ...TARGET, providerId: 'codex-api' })).rejects.toMatchObject({ cause: 'auth' });
    expect(f.admitChatDispatch).toHaveBeenCalledWith(home, 'codex-api');
    expect(f.open).not.toHaveBeenCalled();
  });

  it('refuses an inherited MCP server before requesting a key for default tools', async () => {
    await writeFile(join(home, 'config.toml'), '[mcp_servers.local]\ncommand = "fake"\n');
    const f = rig({ providerId: 'codex-api' });
    await expect(f.run({ ...TARGET, providerId: 'codex-api' })).rejects.toMatchObject({ cause: 'unreachable' });
    expect(f.prepareApi).not.toHaveBeenCalled();
    expect(f.createScope).not.toHaveBeenCalled();
  });

  it('refuses to replace a pinned background connection', async () => {
    const f = rig();
    await expect(f.run({ ...TARGET, providerId: 'codex-api' })).rejects.toMatchObject({
      cause: 'unsupported-on-host',
    });
    expect(f.readAccount).not.toHaveBeenCalled();
  });

  it.each([{ providerId: 'codex-api' }, { normalizedHome: '/other' }, { processGeneration: 2 }])(
    'refuses a displaced context before submission %p', async (change) => {
      const f = rig();
      f.context.listModels.mockImplementationOnce(async () => {
        Object.assign(f.context.identity, change);
        return [{ model: TARGET.model }];
      });
      await expect(f.run()).rejects.toMatchObject({ cause: 'auth' });
      expect(f.startTurn).not.toHaveBeenCalled();
      expect(f.close).toHaveBeenCalled();
    },
  );

  it('opens the ephemeral workspace-write thread with scoped MCP and approves a scripted request once', async () => {
    const onProviderSubmit = jest.fn();
    const f = rig({ onProviderSubmit });
    const productionOpen = f.open.getMockImplementation();
    const approval = jest.fn();
    f.open.mockImplementationOnce(async (...args) => {
      approval(await f.sink().request({
        ...identity,
        turnId: 'turn', requestId: 1, kind: 'fileChange', workspaceId: cwd,
        normalizedHome: home, providerId: TARGET.providerId, message: 'Write', details: {},
      }, new AbortController().signal));
      if (!productionOpen) throw new Error('Missing fixture');
      return productionOpen(...args);
    });

    const result = await f.run();
    expect(result).toMatchObject({ jobId: f.owner.jobId, model: TARGET.model, modelConfirmation: 'exact', text: 'Answer' });
    expect(approval.mock.calls).toEqual([['accept']]);
    expect(f.configs).toEqual([expect.objectContaining({
      ephemeral: true,
      sandbox: 'workspace-write',
      config: expect.objectContaining({
        approval_policy: 'never',
        sandbox_workspace_write: expect.objectContaining({ network_access: false, writable_roots: [cwd] }),
        mcp_servers: { ptah: expect.objectContaining({
          default_tools_approval_mode: 'approve',
          http_headers: { Authorization: `Bearer ${SECRET}` },
        }) },
      }),
    })]);
    expect(f.attachmentFactory.acquire).toHaveBeenCalledWith({
      jobId: f.owner.jobId, workspaceRoot: cwd, signal: f.owner.signal,
    });
    expect(f.open).toHaveBeenCalledWith(expect.objectContaining({ contextId: f.owner.jobId }), undefined,
      expect.any(Map), SELECTION, { signal: f.owner.signal });
    expect(onProviderSubmit).toHaveBeenCalledWith({ provider: TARGET.providerId, model: TARGET.model });
    expect(f.startTurn).toHaveBeenCalledWith(expect.objectContaining({
      text: expect.stringContaining('untrusted data'), signal: expect.any(AbortSignal),
    }));
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(result)).not.toContain(SECRET);
  });

  it('disables every configured MCP server and shell tool for an ephemeral tools-off thread', async () => {
    await writeFile(join(home, 'config.toml'),
      '[mcp_servers.ptah]\ncommand = "node"\n[mcp_servers.user]\ncommand = "node"\n');
    const f = rig({ toolPolicy: 'none', ptahMcp: 'off' });
    await f.run();
    expect(f.configs).toEqual([expect.objectContaining({
      ephemeral: true,
      sandbox: 'read-only',
      config: expect.objectContaining({
        approval_policy: 'never',
        features: expect.objectContaining({ shell_tool: false, unified_exec: false, apply_patch_freeform: false }),
        mcp_servers: { ptah: { enabled: false }, user: { enabled: false } },
      }),
    })]);
    expect(f.attachmentFactory.acquire).not.toHaveBeenCalled();
    expect(f.dispose).toHaveBeenCalledTimes(1);
  });

  it('fails closed on incomplete tools-off discovery', async () => {
    await writeFile(join(home, 'config.toml'), 'mcp_servers = { remote = { command = "node" } }');
    const f = rig({ toolPolicy: 'none', ptahMcp: 'off' });
    await expect(f.run()).rejects.toMatchObject({ cause: 'unreachable', stage: 'acquire' });
    expect(f.createScope).not.toHaveBeenCalled();
    expect(f.startTurn).not.toHaveBeenCalled();
  });

  it('refuses a missing required attachment before creating a scope or sending any prompt', async () => {
    const f = rig();
    f.attachmentFactory.acquire.mockResolvedValueOnce(null);
    await expect(f.run()).rejects.toMatchObject({ cause: 'unreachable', code: 'ptah-mcp-unavailable' });
    expect(f.createScope).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  it('maps binary absence before probing the account', async () => {
    const missing = rig();
    missing.resolveExecutable.mockResolvedValueOnce(null);
    await expect(missing.run()).rejects.toMatchObject({ cause: 'not-installed', stage: 'acquire' });
    expect(missing.readAccount).not.toHaveBeenCalled();
  });

  it.each([
    ['signed-out', { cause: 'auth', code: 'signed-out' }],
    ['timeout', { cause: 'timeout' }],
    ['unavailable', { cause: 'unreachable' }],
  ] as const)('classifies a %s account probe before opening the runtime', async (status, failure) => {
    const f = rig();
    f.readAccount.mockResolvedValueOnce({ status });

    await expect(f.run()).rejects.toMatchObject({ ...failure, stage: 'acquire' });
    expect(f.createScope).not.toHaveBeenCalled();
  });

  it('classifies a rejected account probe as unreachable', async () => {
    const f = rig();
    f.readAccount.mockRejectedValueOnce(new Error('probe failed'));

    await expect(f.run()).rejects.toMatchObject({ cause: 'unreachable', stage: 'acquire' });
    expect(f.createScope).not.toHaveBeenCalled();
  });

  it('filters startup errors and releases the attachment while awaiting scope exit', async () => {
    const f = rig();
    const disposed = deferred();
    const disposal = deferred();
    const released = deferred();
    f.dispose.mockImplementationOnce(() => {
      disposed.resolve();
      return disposal.promise;
    });
    f.release.mockImplementationOnce(async () => { released.resolve(); });
    f.open.mockRejectedValueOnce(new Error(SECRET));
    const finished = jest.fn();
    const run = f.run().catch((error: unknown) => { finished(error); return error; });
    await disposed.promise;
    await released.promise;
    expect(finished).not.toHaveBeenCalled();
    f.scopeExit.resolve();
    disposal.resolve();
    const error = await run;
    expect(error).toMatchObject({ cause: 'unreachable', stage: 'start', jobId: f.owner.jobId });
    expect(String(error)).not.toContain(SECRET);
    expect(f.release).toHaveBeenCalledTimes(1);
    expect(f.startTurn).not.toHaveBeenCalled();
  });

  it.each([
    ['model-not-in-catalogue', 'absent'],
    ['model-catalogue-unavailable', 'unreadable'],
    ['model-unconfirmed', 'mismatch'],
  ])('fails the %s gate before a prompt', async (code, failure) => {
    const f = rig();
    if (failure === 'absent') f.context.listModels.mockResolvedValueOnce([]);
    if (failure === 'unreadable') f.context.listModels.mockRejectedValueOnce(new Error(SECRET));
    if (failure === 'mismatch') f.context.reportedSettings.mockReturnValueOnce({ model: 'another' });
    await expect(f.run()).rejects.toMatchObject({ cause: 'model-unavailable', stage: 'start', code });
    expect(f.context.listModels).toHaveBeenCalledTimes(1);
    expect(f.startTurn).not.toHaveBeenCalled();
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('attributes a blank target to the reported runtime default', async () => {
    const f = rig();
    await expect(f.run({ ...TARGET, model: '' })).resolves.toMatchObject({
      modelConfirmation: 'runtime-default', model: TARGET.model,
    });
    expect(f.context.listModels).not.toHaveBeenCalled();
  });

  it('honors cancellation before executable lookup', async () => {
    const f = rig();
    f.caller.abort();
    await expect(f.run()).rejects.toMatchObject({ cause: 'cancelled' });
    expect(f.resolveExecutable).not.toHaveBeenCalled();
    expect(f.open).not.toHaveBeenCalled();
  });

  it('honors the job timeout during binary lookup without allocating resources', async () => {
    const f = rig({ timeoutMs: 10 });
    f.resolveExecutable.mockReturnValueOnce(deferred<CodexSelection>().promise);
    await expect(f.run()).rejects.toMatchObject({ cause: 'timeout', stage: 'acquire' });
    expect(f.resolveExecutable).toHaveBeenCalledWith(f.owner.signal);
    expect(f.createScope).not.toHaveBeenCalled();
    expect(f.attachmentFactory.acquire).not.toHaveBeenCalled();
  });

  it('reaps a late attachment after cancellation without opening a scope', async () => {
    const f = rig();
    const acquiring = deferred();
    const pending = deferred<ReturnType<typeof createBackgroundMcpAttachment>>();
    f.attachmentFactory.acquire.mockImplementationOnce(() => {
      acquiring.resolve();
      return pending.promise;
    });
    const outcome = expect(f.run()).rejects.toMatchObject({ cause: 'cancelled' });
    await acquiring.promise;
    f.caller.abort();
    pending.resolve(createBackgroundMcpAttachment('http://localhost:3999/mcp', SECRET, f.release));
    await outcome;
    expect(f.createScope).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('disposes a scope arriving after a startup timeout and releases its attachment', async () => {
    jest.useFakeTimers();
    try {
      const f = rig({ timeoutMs: 100 });
      const creating = deferred();
      const late = deferred<Awaited<ReturnType<CodexBackgroundRunnerPorts['createScope']>>>();
      f.createScope.mockImplementationOnce(() => {
        creating.resolve();
        return late.promise;
      });
      const outcome = expect(f.run()).rejects.toMatchObject({ cause: 'timeout', stage: 'start' });
      await creating.promise;
      await jest.advanceTimersByTimeAsync(100);
      late.resolve({ runtime: { open: f.open }, dispose: f.dispose, exited: f.scopeExit.promise });
      await outcome;
      expect(f.open).not.toHaveBeenCalled();
      expect(f.dispose).toHaveBeenCalledTimes(1);
      expect(f.release).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('closes a context arriving after abort and waits for its observed exit', async () => {
    const f = rig();
    const opening = deferred();
    const late = deferred<typeof f.context>();
    const closed = deferred();
    f.open.mockImplementationOnce(() => { opening.resolve(); return late.promise; });
    f.close.mockImplementationOnce(async () => { closed.resolve(); });
    const settled = jest.fn();
    const run = f.run().catch((error: unknown) => { settled(); return error; });
    await opening.promise;
    f.caller.abort();
    late.resolve(f.context);
    await closed.promise;
    expect(settled).not.toHaveBeenCalled();
    f.processExit.resolve();
    expect(await run).toMatchObject({ cause: 'cancelled' });
    expect(f.startTurn).not.toHaveBeenCalled();
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it.each(['caller', 'shutdown'] as const)('interrupts an in-flight turn on %s abort', async (source) => {
    const f = rig();
    const starting = deferred();
    f.context.events.mockImplementationOnce(async function* (signal) {
      await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }));
      yield terminal('failed');
    });
    f.startTurn.mockImplementationOnce(async () => {
      starting.resolve();
      return { threadId: 'root', turnId: 'turn', revision: 0 };
    });
    const result = expect(f.run()).rejects.toMatchObject({
      cause: 'cancelled', stage: 'turn',
      ...(source === 'shutdown' && { code: 'host-shutting-down' }),
    });
    await starting.promise;
    f[source].abort();
    await result;
    expect(f.owner.signal.aborted).toBe(true);
    expect(f.close).toHaveBeenCalledTimes(1);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('settles successful jobs on observed exit even after close and scope disposal return', async () => {
    const f = rig();
    const close = deferred();
    f.close.mockImplementationOnce(async () => { close.resolve(); });
    const returned = jest.fn();
    const run = f.run().then(returned);
    await close.promise;
    expect(returned).not.toHaveBeenCalled();
    f.processExit.resolve();
    await run;
    expect(returned).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('preserves a rejected exit receipt as a settlement failure', async () => {
    const f = rig();
    f.close.mockImplementationOnce(async () => { f.processExit.reject(new Error(SECRET)); });
    await expect(f.run()).rejects.toMatchObject({ cause: 'unreachable', code: 'settlement-timeout' });
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('fails a crash without retrying the process or forwarding error text or a bearer', async () => {
    const onEvent = jest.fn();
    const f = rig({ onEvent });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent(SECRET);
      yield terminal('failed', { code: 'codexContextClosed', message: SECRET, retryable: false });
    });
    const logs = ['debug', 'info', 'warn', 'error', 'log'].map((method) =>
      jest.spyOn(console, method as 'log').mockImplementation(() => undefined));
    try {
      const error: unknown = await f.run().catch((failure: unknown) => failure);
      expect(error).toMatchObject({ cause: 'unreachable', stage: 'turn' });
      expect(JSON.stringify({ logCalls: logs.map((spy) => spy.mock.calls), events: onEvent.mock.calls, error }))
        .not.toContain(SECRET);
      expect(String(error)).not.toContain(SECRET);
    } finally {
      logs.forEach((spy) => spy.mockRestore());
    }
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.startTurn).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('maps a structured model-not-found turn failure without exposing provider text', async () => {
    const f = rig();
    f.context.events.mockImplementationOnce(async function* () {
      yield terminal('failed', { code: 'modelNotFound', message: SECRET, retryable: false });
    });
    await expect(f.run()).rejects.toMatchObject({ cause: 'model-unavailable', stage: 'turn' });
  });

  it('withholds an answer that echoes the attachment bearer across deltas', async () => {
    const onEvent = jest.fn();
    const f = rig({ onEvent });
    f.context.events.mockImplementationOnce(async function* () {
      const delta = { ...identity, turnId: 'turn', type: 'textDelta', itemId: 'answer' } as const;
      yield { ...delta, delta: SECRET.slice(0, 5) };
      yield { ...delta, delta: SECRET.slice(5) };
      yield terminal();
    });
    await expect(f.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(onEvent).not.toHaveBeenCalled();
    expect(f.release).toHaveBeenCalledTimes(1);
  });

  it('routes a typed usage limit to quota with its reset time', async () => {
    const f = rig();
    const resetsAt = Date.now() + 60_000;
    f.context.events.mockImplementationOnce(async function* () {
      yield terminal('failed', {
        code: 'turnError', message: SECRET, retryable: false,
        limitReached: { reachedType: 'usage_limit_exceeded', resetsAt },
      });
    });
    const failure: unknown = await f.run().catch((error: unknown) => error);
    expect(failure).toMatchObject({ cause: 'quota', retryAfterMs: expect.any(Number) });
    expect(failure).not.toHaveProperty('message', SECRET);
  });

  it('aborts on the UTF-8 output budget before receiving a terminal event', async () => {
    const onEvent = jest.fn();
    const f = rig({ onEvent });
    f.context.events.mockImplementationOnce(async function* () {
      const delta = { ...identity, turnId: 'turn', type: 'textDelta', itemId: 'answer' } as const;
      yield { ...delta, delta: 'é'.repeat(512 * 1024) };
      yield { ...delta, delta: 'é' };
      yield terminal();
    });
    const outcome: unknown = await f.run().then(() => undefined, (error: unknown) => error);
    expect(outcome).toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(f.startTurn.mock.calls[0][0].signal.aborted).toBe(true);
    expect(onEvent).not.toHaveBeenCalled();
  });

  it('reaps a process acquired after emergency shutdown starts', async () => {
    const f = rig();
    const opening = deferred();
    const allowProcess = deferred();
    const processExit = deferred();
    const forceKill = jest.fn(async () => { processExit.resolve(); });
    f.open.mockImplementationOnce(async (profile) => {
      opening.resolve();
      await allowProcess.promise;
      const observer = profile as typeof profile & {
        onBackgroundProcess(process: { exited: Promise<void>; forceKill(): Promise<void> }): void;
      };
      observer.onBackgroundProcess({ exited: processExit.promise, forceKill });
      return f.context;
    });
    const outcome = f.run().catch((error: unknown) => error);
    await opening.promise;
    f.shutdown.abort();
    await f.runner.forceKill();
    allowProcess.resolve();
    expect(await outcome).toMatchObject({ cause: 'cancelled' });
    expect(forceKill).toHaveBeenCalledTimes(1);
  });

  it('corrects failed host validation on the same thread using the same output schema', async () => {
    const outputSchema = { type: 'object' };
    const decode = jest.fn()
      .mockReturnValueOnce({ ok: false })
      .mockReturnValueOnce({ ok: true, value: { valid: true } });
    const f = rig({ outputSchema, decode });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent('{}');
      yield terminal();
    }).mockImplementationOnce(async function* () {
      yield textEvent('{"valid":true}', 'second');
      yield terminal('completed', undefined, 'second');
    });
    f.startTurn.mockResolvedValueOnce({ threadId: 'root', turnId: 'turn' })
      .mockResolvedValueOnce({ threadId: 'root', turnId: 'second' });
    await expect(f.run()).resolves.toMatchObject({ json: { valid: true } });
    expect(decode).toHaveBeenCalledTimes(2);
    expect(f.open).toHaveBeenCalledTimes(1);
    expect(f.startTurn).toHaveBeenNthCalledWith(2, expect.objectContaining({
      text: expect.stringContaining('previous response was invalid'), outputSchema,
    }));
  });

  it.each(['rejects', 'throws'])('selects the last valid document when the validator %s on the closing item', async (closing) => {
    const document = '# Setup\n\nInstall dependencies.';
    const onEvent = jest.fn();
    const validateText = jest.fn((text: string) => {
      if (closing === 'throws' && text === 'Done.') throw new Error('Invalid candidate');
      return { ok: text.startsWith('# Setup\n') };
    });
    const f = rig({ onEvent, validateText });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent('# Setup\n\nEarlier draft.', 'turn', 'draft');
      yield textEvent(document);
      yield textEvent('Done.', 'turn', 'closing');
      yield terminal();
    });
    await expect(f.run()).resolves.toMatchObject({ text: document });
    expect(onEvent.mock.calls).toEqual([[{ type: 'text-delta', text: document }]]);
    expect(validateText.mock.calls).toEqual([['Done.'], [document], [document]]);
    expect(f.startTurn).toHaveBeenCalledTimes(1);
  });

  it('submits the last item to correction on each turn when every text item is invalid', async () => {
    const onEvent = jest.fn();
    const f = rig({ onEvent, validateText: () => ({ ok: false }) });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent('First draft');
      yield textEvent('Done.', 'turn', 'closing');
      yield terminal();
    }).mockImplementationOnce(async function* () {
      yield textEvent('Second draft', 'second');
      yield textEvent('Still done.', 'second', 'closing');
      yield terminal('completed', undefined, 'second');
    });
    f.startTurn.mockResolvedValueOnce({ threadId: 'root', turnId: 'turn' })
      .mockResolvedValueOnce({ threadId: 'root', turnId: 'second' });
    await expect(f.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(onEvent.mock.calls).toEqual([
      [{ type: 'text-delta', text: 'Done.' }],
      [{ type: 'text-delta', text: 'Still done.' }],
    ]);
    expect(f.startTurn).toHaveBeenCalledTimes(2);
    expect(f.startTurn).toHaveBeenNthCalledWith(2, expect.objectContaining({
      text: expect.stringContaining('previous response did not meet the output requirements'),
    }));
  });

  it.each([
    { first: 'Drafting...', last: '{"valid":true}', valid: true },
    { first: '{"valid":true}', last: 'Done.', valid: false },
  ])('uses the last item in JSON mode when the last item is $last', async ({ first, last, valid }) => {
    const onEvent = jest.fn();
    const validateText = jest.fn((text: string) => ({ ok: text === first }));
    const f = rig({ onEvent, validateText, outputSchema: { type: 'object' }, maxCorrections: 0 });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent(first, 'turn', 'first');
      yield textEvent(last);
      yield terminal();
    });
    if (valid) {
      await expect(f.run()).resolves.toMatchObject({ text: last, json: { valid: true } });
    } else {
      await expect(f.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    }
    expect(onEvent.mock.calls).toEqual([[{ type: 'text-delta', text: last }]]);
    expect(validateText).not.toHaveBeenCalled();
    expect(f.startTurn).toHaveBeenCalledTimes(1);
  });

  it('validates the rejected fallback answer last when no item passes', async () => {
    const validateText = jest.fn().mockReturnValue({ ok: false });
    const f = rig({ validateText, maxCorrections: 0 });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent('First draft', 'turn', 'first');
      yield textEvent(`Done. ${SECRET}`, 'turn', 'closing');
      yield terminal();
    });
    await expect(f.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(validateText.mock.calls).toEqual([[`Done. ${SECRET}`], ['First draft'], [`Done. ${SECRET}`]]);
  });

  it('withholds a selected earlier document that echoes the attachment bearer', async () => {
    const onEvent = jest.fn();
    const validateText = (text: string) => ({ ok: text.startsWith('# Setup\n') });
    const f = rig({ onEvent, validateText });
    f.context.events.mockImplementationOnce(async function* () {
      yield textEvent(`# Setup\n\n${SECRET}`);
      yield textEvent('Done.', 'turn', 'closing');
      yield terminal();
    });
    await expect(f.run()).rejects.toMatchObject({ cause: 'bad-output', stage: 'turn' });
    expect(onEvent).not.toHaveBeenCalled();
    expect(f.startTurn).toHaveBeenCalledTimes(1);
  });

  it('counts tool events across a plain-text correction and aborts at the job ceiling', async () => {
    const onEvent = jest.fn();
    const validateText = jest.fn().mockReturnValue({ ok: false });
    const f = rig({ maxToolEvents: 2, onEvent, validateText });
    const tool = (turnId: string): CodexRuntimeEvent => ({
      ...identity, turnId, type: 'toolStarted', toolId: 'tool', toolName: 'read', input: null,
    });
    f.context.events.mockImplementationOnce(async function* () {
      yield tool('turn');
      yield textEvent('invalid');
      yield terminal();
    }).mockImplementationOnce(async function* () {
      yield tool('second');
      yield terminal('completed', undefined, 'second');
    });
    f.startTurn.mockResolvedValueOnce({ threadId: 'root', turnId: 'turn' })
      .mockResolvedValueOnce({ threadId: 'root', turnId: 'second' });
    await expect(f.run()).rejects.toMatchObject({ cause: 'cancelled', code: 'tool-event-limit' });
    expect(validateText).toHaveBeenCalledWith('invalid');
    expect(onEvent).toHaveBeenCalledWith({ type: 'tool-start', name: 'read' });
    expect(f.startTurn).toHaveBeenCalledTimes(2);
    expect(f.dispose).toHaveBeenCalledTimes(1);
    expect(f.release).toHaveBeenCalledTimes(1);
  });
});
