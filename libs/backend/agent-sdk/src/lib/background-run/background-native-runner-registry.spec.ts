import { BackgroundNativeRunnerRegistry } from './background-native-runner-registry';
import type { BackgroundRunRequest, IBackgroundNativeRunner } from './background-run.types';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

function request(providerId: string): BackgroundRunRequest {
  return {
    role: 'enhancement',
    providerId,
    model: '',
    scope: 'mainAgent',
    workspaceRoot: '/workspace',
    cwd: '/workspace',
    prompt: 'Enhance the text.',
    maxCorrections: 0,
    maxTurns: 1,
    maxToolEvents: 3,
    toolPolicy: 'none',
    ptahMcp: 'off',
    timeoutMs: 10_000,
    signal: new AbortController().signal,
  };
}

describe('BackgroundNativeRunnerRegistry', () => {
  const makeRegistry = () => {
    const warn = jest.fn();
    return { registry: new BackgroundNativeRunnerRegistry({ warn }), warn };
  };

  it('aborts two jobs, calls runner shutdown, and awaits all receipts', async () => {
    const { registry, warn } = makeRegistry();
    const codex = registry.openJob(request('openai-codex'));
    const acp = registry.openJob(request('kimi-cli'));
    const codexExit = deferred();
    const acpStop = deferred();
    const runnerStop = deferred();
    codex.addSettlement(codexExit.promise);
    acp.addSettlement(acpStop.promise);
    const runner: IBackgroundNativeRunner = {
      kind: 'provider-session',
      availability: () => 'available',
      run: jest.fn(),
      shutdown: jest.fn(() => runnerStop.promise),
    };
    registry.register(runner);

    const finished = jest.fn();
    const shutdown = registry.shutdownAll(5_000);
    void shutdown.then(finished);
    expect(registry.shutdownAll(5_000)).toBe(shutdown);
    expect(codex.signal.aborted).toBe(true);
    expect(acp.signal.aborted).toBe(true);
    expect(codex.classify()).toMatchObject({ cause: 'cancelled', code: 'host-shutting-down' });
    void codex.settle();
    void acp.settle();

    codexExit.resolve();
    await codex.settled;
    expect(runner.shutdown).toHaveBeenCalledTimes(1);
    expect(finished).not.toHaveBeenCalled();
    acpStop.resolve();
    await acp.settled;
    expect(finished).not.toHaveBeenCalled();
    runnerStop.resolve();
    await shutdown;
    expect(finished).toHaveBeenCalledTimes(1);
    expect(warn).not.toHaveBeenCalled();
  });

  it('allows a provider-session runner to admit additional providers before shutdown', async () => {
    const { registry } = makeRegistry();
    const runner: IBackgroundNativeRunner = {
      kind: 'provider-session',
      availability: provider => ['grok-cli', 'opencode-cli'].includes(provider) ? 'available' : 'not-admitted',
      run: jest.fn(),
      shutdown: jest.fn(),
    };
    expect(registry.get(runner.kind)).toBeUndefined();
    registry.register(runner);
    expect(registry.get(runner.kind)?.availability('grok-cli')).toBe('available');
    expect(registry.get(runner.kind)?.availability('opencode-cli')).toBe('available');
    registry.unregister(runner.kind);
    expect(registry.get(runner.kind)).toBeUndefined();

    const shutdown = registry.shutdownAll(100);
    expect(() => registry.openJob(request('kimi-cli'))).toThrow(
      expect.objectContaining({ cause: 'cancelled', code: 'host-shutting-down' }),
    );
    expect(() => registry.register(runner)).toThrow(
      expect.objectContaining({ cause: 'cancelled', code: 'host-shutting-down' }),
    );
    await shutdown;
  });

  it('logs a missed deadline with job, provider and pid and keeps settlement failed', async () => {
    const { registry, warn } = makeRegistry();
    const owner = registry.openJob(request(''));
    owner.setTarget({ providerId: 'openai-codex' });
    owner.setPid(123);
    const exited = deferred();
    owner.addSettlement(exited.promise);
    const settled = owner.settle();
    try {
      await expect(registry.shutdownAll(1)).rejects.toMatchObject({ code: 'settlement-timeout' });
      expect(warn).toHaveBeenCalledWith('settlement-timeout', {
        jobId: owner.jobId,
        providerId: 'openai-codex',
        pid: 123,
      });
      await expect(settled).rejects.toMatchObject({ code: 'settlement-timeout' });
    } finally {
      exited.resolve();
    }
    await expect(owner.settle()).rejects.toMatchObject({ code: 'settlement-timeout' });
  });

  it('reports rejected runner shutdowns using fixed metadata', async () => {
    const { registry, warn } = makeRegistry();
    registry.register({
      kind: 'codex-app-server',
      availability: () => 'available',
      run: jest.fn(),
      shutdown: jest.fn().mockRejectedValue(new Error('raw vendor details')),
    });

    await expect(registry.shutdownAll(100)).rejects.toMatchObject({
      name: 'BackgroundRunError',
      cause: 'unreachable',
      code: 'settlement-timeout',
    });
    expect(warn.mock.calls).toEqual([['settlement-timeout', { kind: 'codex-app-server' }]]);
  });

  it('forces cleanup at budget expiry even when the caller never starts settlement', async () => {
    const { registry } = makeRegistry();
    const owner = registry.openJob(request('openai-codex'));
    const close = jest.fn(() => new Promise<void>(() => undefined));
    owner.addCloser(close);
    const forceKill = jest.fn().mockResolvedValue(undefined);
    registry.register({
      kind: 'codex-app-server',
      availability: () => 'available',
      run: jest.fn(),
      shutdown: jest.fn().mockResolvedValue(undefined),
      forceKill,
    });

    await expect(registry.shutdownAll(1)).rejects.toMatchObject({ code: 'settlement-timeout' });
    expect(owner.signal.aborted).toBe(true);
    expect(close).toHaveBeenCalledTimes(1);
    expect(forceKill).toHaveBeenCalledTimes(1);
    await expect(owner.settle()).rejects.toMatchObject({ code: 'settlement-timeout' });
    expect(close).toHaveBeenCalledTimes(1);
  });
});
