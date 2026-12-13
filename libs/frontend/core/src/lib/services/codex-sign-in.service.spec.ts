import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { MESSAGE_TYPES, type AuthGetAuthStatusResponse, type CodexLoginState } from '@ptah-extension/shared';
import { createMockRpcService, rpcSuccess } from '../../testing';
import { AuthStateService } from './auth-state.service';
import { ClaudeRpcService, type RpcResult } from './claude-rpc.service';
import { CodexSignInService } from './codex-sign-in.service';
import { VSCodeService } from './vscode.service';

const running: CodexLoginState = { attemptId: 'one', mode: 'browser', status: 'running' };
const cancelled: CodexLoginState = { ...running, status: 'cancelled' };

const home = {
  homeAccount: 'signedOut', revision: 47, busy: false, installed: true,
  activeAccountConfirmed: false, ptahActivated: false,
} as const;

function setup(isElectron = true) {
  const rpc = createMockRpcService();
  const auth = {
    codexHome: signal<AuthGetAuthStatusResponse['codexHome']>(home),
    codexKey: () => ({ status: 'missing' }),
    refreshAuthStatus: jest.fn().mockResolvedValue(true),
  };
  TestBed.configureTestingModule({ providers: [
    { provide: ClaudeRpcService, useValue: rpc },
    { provide: VSCodeService, useValue: { isElectron } },
    { provide: AuthStateService, useValue: auth },
  ] });
  return { rpc, auth, service: TestBed.inject(CodexSignInService) };
}

function pending(service: CodexSignInService) {
  const request = service.pendingSwitch();
  if (!request) throw new Error('Expected a switch prompt');
  return request;
}

describe('CodexSignInService', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => { TestBed.resetTestingModule(); jest.useRealTimers(); });

  it.each(['apiKey', 'unknown'] as const)('binds B to a single confirmed %s request', async homeAccount => {
    const { auth, rpc, service } = setup();
    auth.codexHome.set({ ...home, homeAccount });
    await service.start();
    const first = pending(service);
    service.dismissSwitch();
    await service.confirmSwitch(first, { expectedRevision: 47, confirmation: 'B' });
    expect(rpc.call).not.toHaveBeenCalled();
    await service.restart('device');
    expect(rpc.call).not.toHaveBeenCalled();
    const request = pending(service);
    rpc.call.mockResolvedValue(rpcSuccess({ success: true, state: running }));
    await service.confirmSwitch(request, { expectedRevision: 47, confirmation: 'B' });
    await service.confirmSwitch(request, { expectedRevision: 47, confirmation: 'B' });
    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(rpc.call).toHaveBeenCalledWith('auth:codexLogin',
      { expectedRevision: 47, confirmation: 'B', mode: 'device', restart: true }, { timeout: 15_000 });
  });

  it('never reuses consent across revisions or sends B for ChatGPT', async () => {
    const { auth, rpc, service } = setup();
    auth.codexHome.set({ ...home, homeAccount: 'apiKey' });
    await service.start();
    auth.codexHome.set({ ...home, homeAccount: 'apiKey', revision: 48 });
    await service.confirmSwitch(pending(service), { expectedRevision: 47, confirmation: 'B' });
    expect(rpc.call).not.toHaveBeenCalled();
    expect(service.signInIssue()).toBe('confirmation-required');
    auth.codexHome.set({ ...home, homeAccount: 'chatgpt', revision: 49 });
    rpc.call.mockResolvedValue(rpcSuccess({ success: true, state: running }));
    await service.start();
    expect(rpc.call).toHaveBeenCalledWith('auth:codexLogin',
      { expectedRevision: 49, mode: 'browser', restart: false }, { timeout: 15_000 });
  });

  it('fails closed without a snapshot, while busy or when the server is missing', async () => {
    const { auth, rpc, service } = setup();
    auth.codexHome.set(undefined);
    await service.start();
    expect(auth.refreshAuthStatus).toHaveBeenCalled();
    expect(service.signInIssue()).toBe('unavailable');
    auth.codexHome.set({ ...home, busy: true });
    await service.start();
    expect(service.signInIssue()).toBe('busy');
    auth.codexHome.set({ ...home, installed: false, homeAccount: 'unknown' });
    await service.start();
    expect(service.signInIssue()).toBe('unavailable');
    auth.codexHome.set(home);
    await service.recheckHome();
    expect(service.signInIssue()).toBeNull();
    expect(rpc.call).not.toHaveBeenCalled();
  });

  it.each(['busy', 'confirmation-required'] as const)('refreshes on %s without replacing a live attempt', async reason => {
    const { auth, rpc, service } = setup();
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: running });
    rpc.call.mockResolvedValue(rpcSuccess({ success: false, reason, error: 'SENTINEL' }));
    await service.restart();
    expect(service.state()).toEqual(running);
    expect(service.signInIssue()).toBe(reason);
    expect(auth.refreshAuthStatus).toHaveBeenCalledTimes(1);
    expect(rpc.call).toHaveBeenCalledTimes(1);
    expect(JSON.stringify([service.state(), service.signInIssue(), rpc.call.mock.calls])).not.toContain('SENTINEL');
  });

  it('keeps a new device push that arrives before the restart response', async () => {
    const { rpc, service } = setup();
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: running });
    const device = { ...running, attemptId: 'two', mode: 'device' };
    rpc.call.mockResolvedValue(rpcSuccess({ success: true, state: device }));
    const restart = service.restart('device');
    const next = { ...device, status: 'awaiting-user', userCode: 'TEST-CODE' };
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: next });
    await restart;
    expect(service.state()).toEqual(next);
  });

  it('keeps cancelled from a failed start response as information state', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ success: false, state: cancelled }));
    await service.start();
    expect(service.state()).toEqual(cancelled);
    expect(rpc.call).toHaveBeenCalledWith('auth:codexLogin', { mode: 'browser', restart: false, expectedRevision: 47 }, { timeout: 15_000 });
  });

  it('keeps a push cancelled against a late running response', async () => {
    const { rpc, service } = setup();
    let resolve!: (value: RpcResult<never>) => void;
    rpc.call.mockReturnValue(new Promise<RpcResult<never>>((r) => { resolve = r; }));
    const pending = service.start();
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: cancelled });
    resolve(rpcSuccess({ success: true, state: running }) as RpcResult<never>);
    await pending;
    expect(service.state()).toEqual(cancelled);
  });

  it('ends cancelled when the push follows a running response', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ success: true, state: running }));
    await service.start();
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: cancelled });
    expect(service.state()).toEqual(cancelled);
    expect(service.nothingSeen()).toBe(false);
    jest.advanceTimersByTime(20_000);
    expect(service.nothingSeen()).toBe(false);
  });

  it('maps a no-state failed response to local failed', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ success: false }));
    await service.start();
    expect(service.state()?.status).toBe('failed');
    expect(service.state()?.errorCode).toBeUndefined();
  });

  it('sets the one nothing-seen timer and releases it on destruction', async () => {
    const { rpc, service } = setup();
    rpc.call.mockResolvedValue(rpcSuccess({ success: true, state: running }));
    await service.start();
    jest.advanceTimersByTime(20_000);
    expect(service.nothingSeen()).toBe(true);
    TestBed.resetTestingModule();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('refreshes auth after success, cancels through RPC, and is inert outside Electron', async () => {
    const { rpc, auth, service } = setup();
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: { ...running, status: 'succeeded' } });
    expect(auth.refreshAuthStatus).toHaveBeenCalledTimes(1);
    rpc.call.mockResolvedValue(rpcSuccess({ cancelled: true }));
    await service.cancel();
    expect(rpc.call).toHaveBeenCalledWith('auth:codexLoginCancel', {}, { timeout: 15_000 });
    TestBed.resetTestingModule();
    const outside = setup(false);
    await outside.service.start();
    await outside.service.cancel();
    expect(outside.rpc.call).not.toHaveBeenCalled();
  });

  it('exposes a failed confirmation and retries the auth read', async () => {
    const { service, auth } = setup();
    auth.refreshAuthStatus.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
    service.handleMessage({ type: MESSAGE_TYPES.AUTH_CODEX_LOGIN_STATUS, payload: { ...running, status: 'succeeded' } });
    await Promise.resolve();
    expect(service.refreshFailed()).toBe(true);
    expect(service.confirmation()).toBe('failed');
    await service.checkAuthStatus();
    expect(service.refreshFailed()).toBe(false);
    expect(service.confirmation()).toBe('confirmed');
    expect(auth.refreshAuthStatus).toHaveBeenCalledTimes(2);
  });
});
