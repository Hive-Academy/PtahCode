// The cli-agent-runtime barrel reaches the workspace-intelligence tree-sitter
// loader, whose `wasm-bundle-dir` reads `import.meta.url` (unparseable under
// CommonJS ts-jest). This spec never parses, so the module is stubbed.
jest.mock('../../../../workspace-intelligence/src/ast/wasm-bundle-dir', () => ({
  BUNDLE_DIR: '',
  resolveWasmPath: (filename: string) => filename,
}));

import 'reflect-metadata';
import type { Logger, RpcHandler, WebviewManager } from '@ptah-extension/vscode-core';
import { RpcUserError } from '@ptah-extension/vscode-core';
import type { CliInstallRunner, CliSignInLauncher } from '@ptah-extension/cli-agent-runtime';
import { MESSAGE_TYPES, type CliInstallState } from '@ptah-extension/shared';
import { CliSetupRpcHandlers } from './cli-setup-rpc.handlers';
import type { AuthRpcHandlers } from './auth-rpc.handlers';

type Method = (params: unknown) => Promise<unknown>;

function setup() {
  const methods = new Map<string, Method>();
  const rpcHandler = {
    registerMethod: jest.fn((name: string, fn: Method) => methods.set(name, fn)),
  };
  const state: CliInstallState = {
    providerId: 'kimi-cli',
    runId: 'r1',
    status: 'running',
    startedAt: 1,
    lines: [],
  };
  let listener: ((s: CliInstallState) => void) | undefined;
  const runner = {
    start: jest.fn(async (_id: string, onState: (s: CliInstallState) => void) => {
      listener = onState;
      onState(state);
      return { ok: true as const, state };
    }),
    cancel: jest.fn(async () => true),
    getState: jest.fn(() => state),
  };
  const launcher = { open: jest.fn(async () => ({ ok: true as const })) };
  const webviewManager = { broadcastMessage: jest.fn(async () => undefined) };
  const logger = { error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() };
  const authHandlers = { invalidateAuthStatusCache: jest.fn() };
  const handlers = new CliSetupRpcHandlers(
    logger as unknown as Logger,
    rpcHandler as unknown as RpcHandler,
    runner as unknown as CliInstallRunner,
    launcher as unknown as CliSignInLauncher,
    webviewManager as unknown as WebviewManager,
    authHandlers as unknown as AuthRpcHandlers,
  );
  handlers.register();
  const call = (name: string, params: unknown) => {
    const fn = methods.get(name);
    if (!fn) throw new Error(`${name} not registered`);
    return fn(params);
  };
  return {
    call,
    runner,
    launcher,
    webviewManager,
    logger,
    authHandlers,
    state,
    emit: (s: CliInstallState) => listener?.(s),
  };
}

describe('CliSetupRpcHandlers', () => {
  it('registers exactly its four methods', () => {
    const t = setup();
    expect(CliSetupRpcHandlers.METHODS).toEqual([
      'agent:installCli',
      'agent:cancelCliInstall',
      'agent:getCliInstallState',
      'agent:openCliSignIn',
    ]);
    for (const method of CliSetupRpcHandlers.METHODS) {
      expect(() => t.call(method, { providerId: 'kimi-cli' })).not.toThrow();
    }
  });

  it.each([...CliSetupRpcHandlers.METHODS])('%s rejects an unknown id, extra keys and non-objects', async (method) => {
    const t = setup();
    for (const bad of [
      { providerId: 'cursor-cli' },
      { providerId: 'kimi-cli', command: 'rm -rf /' },
      { providerId: 'kimi-cli', scriptUrl: 'https://evil.example/x.sh' },
      {},
      null,
      undefined,
      'kimi-cli',
    ]) {
      await expect(t.call(method, bad)).rejects.toBeInstanceOf(RpcUserError);
    }
    expect(t.runner.start).not.toHaveBeenCalled();
    expect(t.runner.cancel).not.toHaveBeenCalled();
    expect(t.launcher.open).not.toHaveBeenCalled();
  });

  it('agent:installCli starts the runner and broadcasts every state change', async () => {
    const t = setup();
    await expect(t.call('agent:installCli', { providerId: 'kimi-cli' })).resolves.toEqual({ ok: true, state: t.state });
    expect(t.runner.start).toHaveBeenCalledWith('kimi-cli', expect.any(Function));
    const done: CliInstallState = { ...t.state, status: 'succeeded', exitCode: 0 };
    t.emit(done);
    expect(t.webviewManager.broadcastMessage.mock.calls).toEqual([
      [MESSAGE_TYPES.CLI_INSTALL_PROGRESS, t.state],
      [MESSAGE_TYPES.CLI_INSTALL_PROGRESS, done],
    ]);
  });

  it('invalidates the auth status cache only when an install finishes', async () => {
    const t = setup();
    await t.call('agent:installCli', { providerId: 'kimi-cli' });
    expect(t.authHandlers.invalidateAuthStatusCache).not.toHaveBeenCalled();
    t.emit({ ...t.state, status: 'failed', exitCode: 1, errorCode: 'exit-nonzero' });
    expect(t.authHandlers.invalidateAuthStatusCache).toHaveBeenCalledTimes(1);
    t.emit({ ...t.state, status: 'succeeded', exitCode: 0 });
    expect(t.authHandlers.invalidateAuthStatusCache).toHaveBeenCalledTimes(2);
  });

  it('a failed broadcast is only logged', async () => {
    const t = setup();
    t.webviewManager.broadcastMessage.mockRejectedValueOnce(new Error('no window'));
    await expect(t.call('agent:installCli', { providerId: 'kimi-cli' })).resolves.toMatchObject({ ok: true });
    await Promise.resolve();
    await Promise.resolve();
    expect(t.logger.warn).toHaveBeenCalledWith(
      '[cli-setup] install kimi-cli progress broadcast failed',
      expect.any(Error),
    );
  });

  it('a runner that throws answers unavailable', async () => {
    const t = setup();
    t.runner.start.mockRejectedValueOnce(new Error('boom'));
    await expect(t.call('agent:installCli', { providerId: 'claude-cli' })).resolves.toEqual({ ok: false, reason: 'unavailable' });
  });

  it('cancel, state and sign-in delegate with the parsed id', async () => {
    const t = setup();
    await expect(t.call('agent:cancelCliInstall', { providerId: 'copilot-cli' })).resolves.toEqual({ cancelled: true });
    expect(t.runner.cancel).toHaveBeenCalledWith('copilot-cli');
    // An unconfirmed kill is reported, not hidden.
    t.runner.cancel.mockResolvedValueOnce(false);
    await expect(t.call('agent:cancelCliInstall', { providerId: 'copilot-cli' })).resolves.toEqual({ cancelled: false });
    await expect(t.call('agent:getCliInstallState', { providerId: 'kimi-cli' })).resolves.toEqual({ state: t.state });
    await expect(t.call('agent:openCliSignIn', { providerId: 'antigravity-cli' })).resolves.toEqual({ ok: true });
    expect(t.launcher.open).toHaveBeenCalledWith('antigravity-cli');
  });

  it('a launcher that throws answers launch-failed', async () => {
    const t = setup();
    t.launcher.open.mockRejectedValueOnce(new Error('detection broke'));
    await expect(t.call('agent:openCliSignIn', { providerId: 'kimi-cli' })).resolves.toEqual({ ok: false, reason: 'launch-failed' });
  });
});
