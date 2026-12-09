import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES, type CliInstallState } from '@ptah-extension/shared';
import { createMockRpcService, rpcError, rpcSuccess } from '../../testing';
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

function setup(isElectron = true) {
  const rpc = createMockRpcService();
  TestBed.configureTestingModule({
    providers: [
      { provide: ClaudeRpcService, useValue: rpc },
      { provide: VSCodeService, useValue: { isElectron } },
    ],
  });
  return { rpc, service: TestBed.inject(CliSetupService) };
}

const push = (service: CliSetupService, payload: unknown) =>
  service.handleMessage({ type: MESSAGE_TYPES.CLI_INSTALL_PROGRESS, payload });

describe('CliSetupService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    TestBed.resetTestingModule();
    jest.useRealTimers();
  });

  it('starts an install with only the provider id and keeps the reply snapshot', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ ok: true, state: running }));
    await expect(service.install('claude-cli')).resolves.toEqual({ ok: true, state: running });
    expect(rpc.call).toHaveBeenCalledWith(
      'agent:installCli',
      { providerId: 'claude-cli' },
      { timeout: 15_000 },
    );
    expect(service.installState('claude-cli')()).toEqual(running);
  });

  it('passes typed refusals through and reports an RPC failure as unavailable', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValueOnce(rpcSuccess({ ok: false, reason: 'already-installed' }));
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

  it('applies progress pushes and never reopens a finished run', () => {
    const { service } = setup();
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

  it('drops malformed pushes and clips long lines', () => {
    const { service } = setup();
    push(service, { ...running, providerId: 'cursor-cli' });
    push(service, { ...running, status: 'weird' });
    expect(service.installState('claude-cli')()).toBeNull();
    const parsed = parseCliInstallState({
      ...running,
      lines: [{ stream: 'stdout', text: 'x'.repeat(900) }, { stream: 'bad', text: 'y' }],
      errorCode: 'not-a-code',
    });
    expect(parsed?.lines).toEqual([{ stream: 'stdout', text: 'x'.repeat(500) }]);
    expect(parsed?.errorCode).toBeUndefined();
  });

  it('keeps every host error code, kill-failed included', () => {
    for (const errorCode of ['spawn-failed', 'exit-nonzero', 'not-found-after-install', 'kill-failed']) {
      expect(parseCliInstallState({ ...running, status: 'failed', errorCode })?.errorCode).toBe(errorCode);
    }
  });

  it('cancels and opens sign-in through the typed methods', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValueOnce(rpcSuccess({ cancelled: true }));
    await expect(service.cancel('claude-cli')).resolves.toBe(true);
    rpc.call.mockResolvedValueOnce(rpcSuccess({ ok: false, reason: 'no-terminal' }));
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
    const check = jest.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true);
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

  it('releases watch timers on destroy', () => {
    const { service } = setup();
    service.watchSignIn('claude-cli', jest.fn().mockResolvedValue(false));
    expect(jest.getTimerCount()).toBe(1);
    TestBed.resetTestingModule();
    expect(jest.getTimerCount()).toBe(0);
    expect(service.signInWatch('claude-cli')()).toBe('watching');
  });
});
