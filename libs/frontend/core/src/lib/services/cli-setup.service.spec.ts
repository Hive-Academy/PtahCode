import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES, type CliInstallState } from '@ptah-extension/shared';
import { createMockRpcService, rpcError, rpcSuccess } from '../../testing';
import { AppStateManager } from './app-state.service';
import { ClaudeRpcService } from './claude-rpc.service';
import { CliSetupService, parseCliInstallState } from './cli-setup.service';
import { VSCodeService } from './vscode.service';

const running: CliInstallState = {
  providerId: 'claude-cli',
  runId: 'run-1',
  status: 'running',
  startedAt: 100,
  lines: [{ stream: 'stdout', text: 'Downloading' }],
};

function setup(isElectron = true, canInstall = true, canSignIn = true) {
  const rpc = createMockRpcService();
  const connected = signal(true);
  rpc.call.mockResolvedValue(rpcSuccess({ state: null }));
  TestBed.configureTestingModule({
    providers: [
      { provide: AppStateManager, useValue: { isConnected: connected } },
      { provide: ClaudeRpcService, useValue: rpc },
      {
        provide: VSCodeService,
        useValue: {
          isElectron,
          isAvailableRemotely: (method: string) =>
            method === 'agent:openCliSignIn' ? canSignIn : canInstall,
          isConnected: signal(true),
        },
      },
    ],
  });
  const service = TestBed.inject(CliSetupService);
  return { rpc, service, connected };
}

async function setupAvailable() {
  const context = setup();
  TestBed.flushEffects();
  await Promise.resolve();
  return context;
}

const push = (service: CliSetupService, payload: unknown) =>
  service.handleMessage({ type: MESSAGE_TYPES.CLI_INSTALL_PROGRESS, payload });

describe('CliSetupService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('keeps installation but never calls a host-only sign-in method', async () => {
    const { service, rpc } = setup(true, true, false);
    TestBed.flushEffects();
    await Promise.resolve();
    expect(service.available).toBe(true);
    expect(service.signInAvailable).toBe(false);
    rpc.call.mockClear();
    await service.openSignIn('claude-cli');
    expect(rpc.call).not.toHaveBeenCalled();
    await service.install('claude-cli');
    expect(rpc.call).toHaveBeenCalledWith(
      'agent:installCli',
      { providerId: 'claude-cli' },
      { timeout: 15000 },
    );
  });
  it('starts an install with only the provider id and keeps the reply snapshot', async () => {
    const { rpc, service } = await setupAvailable();
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true, state: running }));
    await expect(service.install('claude-cli')).resolves.toEqual({
      ok: true,
      state: running,
    });
    expect(rpc.call).toHaveBeenCalledWith(
      'agent:installCli',
      { providerId: 'claude-cli' },
      { timeout: 15_000 },
    );
    expect(service.installState('claude-cli')()).toEqual(running);
  });

  it('passes typed refusals through and reports an RPC failure as unavailable', async () => {
    const { rpc, service } = await setupAvailable();
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ok: false, reason: 'already-installed' }),
    );
    await expect(service.install('kimi-cli')).resolves.toEqual({
      ok: false,
      reason: 'already-installed',
    });
    rpc.call.mockResolvedValueOnce(rpcError('boom'));
    await expect(service.install('kimi-cli')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(service.installState('kimi-cli')()).toBeNull();
  });

  it('probes once on connect and accepts a null snapshot as capability evidence', async () => {
    const { service, rpc, connected } = setup();
    connected.set(false);
    TestBed.flushEffects();
    expect(rpc.call).not.toHaveBeenCalled();
    connected.set(true);
    TestBed.flushEffects();
    expect(service.available).toBe(false);
    await Promise.resolve();
    expect(service.available).toBe(true);
    TestBed.flushEffects();
    expect(rpc.call.mock.calls).toEqual([
      [
        'agent:getCliInstallState',
        { providerId: 'claude-cli' },
        { timeout: 15_000 },
      ],
    ]);
    connected.set(false);
    expect(service.available).toBe(false);
  });

  it('keeps a proven capability after a later read fails', async () => {
    const { service, rpc } = setup();
    TestBed.flushEffects();
    await Promise.resolve();
    expect(service.available).toBe(true);
    rpc.call.mockResolvedValueOnce(rpcError('timeout'));
    await service.refreshState('claude-cli');
    expect(service.available).toBe(true);
  });

  it('keeps progress that arrives before the capability probe settles', async () => {
    const { service } = setup();
    TestBed.flushEffects();
    push(service, running);
    await Promise.resolve();
    expect(service.installState('claude-cli')()).toEqual(running);
  });

  it('keeps Install unavailable for a missing method and retries on refresh', async () => {
    const { service, rpc } = setup();
    rpc.call.mockResolvedValueOnce(rpcError('missing method'));
    TestBed.flushEffects();
    await Promise.resolve();
    expect(service.available).toBe(false);
    await expect(service.install('claude-cli')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    await service.refreshState('claude-cli');
    expect(service.available).toBe(true);
  });

  it('ignores a successful probe from a disconnected host after reconnect', async () => {
    const { service, rpc, connected } = setup();
    let finish: () => void = () => {
      throw new Error('probe did not start');
    };
    rpc.call.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = () => {
            resolve(rpcSuccess({ state: running }));
          };
        }),
    );
    TestBed.flushEffects();
    connected.set(false);
    TestBed.flushEffects();
    connected.set(true);
    rpc.call.mockResolvedValueOnce(rpcError('missing method'));
    TestBed.flushEffects();
    finish();
    await Promise.resolve();
    expect(service.available).toBe(false);
    expect(service.installState('claude-cli')()).toBeNull();
  });

  it('never probes or installs when the host does not allow it', async () => {
    const { service, rpc } = setup(true, false);
    TestBed.flushEffects();
    await service.refreshState('claude-cli');
    await expect(service.install('claude-cli')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(service.available).toBe(false);
    expect(rpc.call).not.toHaveBeenCalled();
  });

  it('does nothing outside Electron', async () => {
    const { rpc, service } = setup(false);
    expect(service.available).toBe(false);
    await expect(service.install('claude-cli')).resolves.toEqual({
      ok: false,
      reason: 'unavailable',
    });
    push(service, running);
    expect(service.installState('claude-cli')()).toBeNull();
    expect(rpc.call).not.toHaveBeenCalled();
  });

  it('applies progress pushes and never reopens a finished run', async () => {
    const { service } = await setupAvailable();
    push(service, running);
    const done = { ...running, status: 'succeeded', exitCode: 0, endedAt: 200 };
    push(service, done);
    push(service, running);
    expect(service.installState('claude-cli')()).toEqual(done);
    push(service, { ...running, runId: 'old', startedAt: 50 });
    expect(service.installState('claude-cli')()?.runId).toBe('run-1');
    push(service, { ...running, runId: 'run-2', startedAt: 300 });
    expect(service.installState('claude-cli')()?.runId).toBe('run-2');
  });

  it('drops malformed pushes and clips long lines', async () => {
    const { service } = await setupAvailable();
    push(service, { ...running, providerId: 'cursor-cli' });
    push(service, { ...running, status: 'weird' });
    expect(service.installState('claude-cli')()).toBeNull();
    const parsed = parseCliInstallState({
      ...running,
      lines: [
        { stream: 'stdout', text: 'x'.repeat(900) },
        { stream: 'bad', text: 'y' },
      ],
      errorCode: 'not-a-code',
    });
    expect(parsed?.lines).toEqual([
      { stream: 'stdout', text: 'x'.repeat(500) },
    ]);
    expect(parsed?.errorCode).toBeUndefined();
  });

  it('keeps every host error code, kill-failed included', () => {
    for (const errorCode of [
      'spawn-failed',
      'exit-nonzero',
      'not-found-after-install',
      'kill-failed',
    ]) {
      expect(
        parseCliInstallState({ ...running, status: 'failed', errorCode })
          ?.errorCode,
      ).toBe(errorCode);
    }
  });

  it('cancels and opens sign-in through the typed methods', async () => {
    const { rpc, service } = await setupAvailable();
    rpc.call.mockResolvedValueOnce(rpcSuccess({ cancelled: true }));
    await expect(service.cancel('claude-cli')).resolves.toBe(true);
    rpc.call.mockResolvedValueOnce(
      rpcSuccess({ ok: false, reason: 'no-terminal' }),
    );
    await expect(service.openSignIn('copilot-cli')).resolves.toEqual({
      ok: false,
      reason: 'no-terminal',
    });
    expect(rpc.call).toHaveBeenLastCalledWith(
      'agent:openCliSignIn',
      { providerId: 'copilot-cli' },
      { timeout: 15_000 },
    );
  });

  it('re-reads the host snapshot on refresh', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ state: running }));
    await service.refreshState('claude-cli');
    expect(service.installState('claude-cli')()).toEqual(running);
  });

  it('watches sign-in every 5 s and stops on success', async () => {
    const { service } = setup();
    const check = jest
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    service.watchSignIn('claude-cli', check);
    expect(service.signInWatch('claude-cli')()).toBe('watching');
    await jest.advanceTimersByTimeAsync(5_000);
    expect(check).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(5_000);
    expect(service.signInWatch('claude-cli')()).toBe('signed-in');
    await jest.advanceTimersByTimeAsync(30_000);
    expect(check).toHaveBeenCalledTimes(2);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('gives up after 5 minutes and keeps one timer per provider', async () => {
    const { service } = setup();
    await jest.advanceTimersByTimeAsync(0);
    const first = jest.fn().mockResolvedValue(false);
    const second = jest.fn().mockResolvedValue(false);
    service.watchSignIn('kimi-cli', first);
    service.watchSignIn('kimi-cli', second);
    expect(jest.getTimerCount()).toBe(1);
    await jest.advanceTimersByTimeAsync(5 * 60_000);
    expect(first).not.toHaveBeenCalled();
    expect(second.mock.calls.length).toBeLessThanOrEqual(60);
    expect(service.signInWatch('kimi-cli')()).toBe('timed-out');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('releases watch timers on destroy', async () => {
    const { service } = setup();
    await jest.advanceTimersByTimeAsync(0);
    service.watchSignIn('claude-cli', jest.fn().mockResolvedValue(false));
    expect(jest.getTimerCount()).toBe(1);
    TestBed.resetTestingModule();
    expect(jest.getTimerCount()).toBe(0);
    expect(service.signInWatch('claude-cli')()).toBe('watching');
  });

  it('retries failed capability probes with bounded backoff and stops on disconnect or destroy', async () => {
    const { service, rpc, connected } = setup();
    rpc.call
      .mockResolvedValueOnce(rpcError('timeout'))
      .mockResolvedValueOnce(rpcError('timeout'))
      .mockResolvedValueOnce(rpcSuccess({ state: null }));
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(service.available).toBe(false);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(1);

    await jest.advanceTimersByTimeAsync(999);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(1);
    expect(rpc.call).toHaveBeenCalledTimes(2);
    expect(service.available).toBe(false);

    await jest.advanceTimersByTimeAsync(2_000);
    expect(rpc.call).toHaveBeenCalledTimes(3);
    expect(service.available).toBe(true);
    expect(jest.getTimerCount()).toBe(0);

    // Bounded at 3 retries after the initial failure, and clears on disconnect/destroy.
    connected.set(false);
    TestBed.flushEffects();
    rpc.call.mockResolvedValue(rpcError('timeout'));
    connected.set(true);
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(rpc.call).toHaveBeenCalledTimes(4);
    await jest.advanceTimersByTimeAsync(1_000);
    await jest.advanceTimersByTimeAsync(2_000);
    await jest.advanceTimersByTimeAsync(4_000);
    await jest.advanceTimersByTimeAsync(20_000);
    expect(rpc.call).toHaveBeenCalledTimes(7);
    expect(jest.getTimerCount()).toBe(0);

    // Stops scheduled retry immediately on disconnect and destroy.
    connected.set(false);
    TestBed.flushEffects();
    connected.set(true);
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.getTimerCount()).toBe(1);
    connected.set(false);
    TestBed.flushEffects();
    expect(jest.getTimerCount()).toBe(0);

    connected.set(true);
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(jest.getTimerCount()).toBe(1);
    TestBed.resetTestingModule();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('refreshes non-claude running snapshots after disconnect and reconnect', async () => {
    const { service, rpc, connected } = await setupAvailable();
    const codexRunning: CliInstallState = {
      ...running,
      providerId: 'openai-codex',
      runId: 'codex-run',
    };
    push(service, codexRunning);
    expect(service.installState('openai-codex')()).toEqual(codexRunning);

    connected.set(false);
    TestBed.flushEffects();
    rpc.call.mockImplementation(async () => rpcSuccess({ state: null }));
    connected.set(true);
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(rpc.call).toHaveBeenCalledWith(
      'agent:getCliInstallState',
      { providerId: 'openai-codex' },
      { timeout: 15_000 },
    );
    expect(service.installState('openai-codex')()).toBeNull();
  });

  it('R7: refreshes other running providers when refreshState proves capability during a probe retry wait', async () => {
    const { service, rpc, connected } = await setupAvailable();
    const codexRunning: CliInstallState = {
      ...running,
      providerId: 'openai-codex',
      runId: 'codex-run',
    };
    push(service, codexRunning);
    expect(service.installState('openai-codex')()).toEqual(codexRunning);

    connected.set(false);
    TestBed.flushEffects();
    rpc.call.mockImplementation(async (_method: string, args: unknown) => {
      const providerId = (args as { providerId?: string })?.providerId;
      if (providerId === 'claude-cli') return rpcError('timeout');
      return rpcSuccess({ state: null });
    });
    connected.set(true);
    TestBed.flushEffects();
    await jest.advanceTimersByTimeAsync(0);
    expect(service.available).toBe(false);
    expect(jest.getTimerCount()).toBe(1);

    const refreshed = await service.refreshState('kimi-cli');
    expect(refreshed).toBe(true);
    expect(service.available).toBe(true);
    expect(jest.getTimerCount()).toBe(0);
    await jest.advanceTimersByTimeAsync(0);

    expect(rpc.call).toHaveBeenCalledWith(
      'agent:getCliInstallState',
      { providerId: 'openai-codex' },
      { timeout: 15_000 },
    );
    expect(service.installState('openai-codex')()).toBeNull();
  });
});
