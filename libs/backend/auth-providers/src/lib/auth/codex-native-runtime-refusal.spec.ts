import 'reflect-metadata';
import { isCodexNativeRuntimeRefusal } from '@ptah-extension/agent-sdk';
import {
  CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
  codexNativeRuntimeRequired,
  isNativeRuntimeAuthIntent,
} from './codex-native-runtime-refusal';
import { CuratorProxyManager } from './curator-proxy-manager';
import { OAuthProxyStrategy } from './strategies/oauth-proxy.strategy';

describe.each(['openai-codex', 'codex-api'] as const)('%s native ownership', (providerId) => {
  const context = { providerId, hostNativeCodex: true, reason: 'startup' as const };

  it('preserves the selected connection in the SDK refusal', () => {
    const error = codexNativeRuntimeRequired('Use App Server', providerId);
    expect(isCodexNativeRuntimeRefusal(error)).toBe(true);
    expect(error).toMatchObject({ providerId, recoveryHint: 'Use App Server' });
  });

  it('requires matching native intent and excludes the dispatch alias', () => {
    const other = providerId === 'codex-api' ? 'openai-codex' : 'codex-api';
    expect(isNativeRuntimeAuthIntent(providerId, context)).toBe(true);
    expect(isNativeRuntimeAuthIntent(other, context)).toBe(false);
    expect(isNativeRuntimeAuthIntent('codex', { ...context, providerId: 'codex' })).toBe(false);
  });

  it('leaves native auth to App Server and refuses legacy calls without probing credentials', async () => {
    const auth = { isAuthenticated: jest.fn(), clearCache: jest.fn() };
    const strategy = new OAuthProxyStrategy(auth as never);
    await expect(strategy.configure({ providerId, operationContext: context })).resolves.toEqual({
      configured: false,
      details: ['Codex authentication is owned by the native runtime.'],
    });
    for (const operationContext of [
      undefined,
      { ...context, hostNativeCodex: false },
      { ...context, reason: 'legacy-session-start' as const },
    ]) {
      await expect(strategy.configure({ providerId, operationContext })).resolves.toEqual({
        configured: false,
        details: [],
        errorMessage: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
      });
    }
    expect(auth.isAuthenticated).not.toHaveBeenCalled();
    expect(auth.clearCache).not.toHaveBeenCalled();
  });

  it('refuses curator proxy startup before touching any proxy', async () => {
    const proxy = { isRunning: jest.fn(), start: jest.fn() };
    const manager = new CuratorProxyManager({} as never, proxy as never, proxy as never);
    await expect(manager.ensureProxy(providerId)).rejects.toMatchObject({
      providerId,
      message: CODEX_NATIVE_RUNTIME_REQUIRED_MESSAGE,
    });
    expect(proxy.isRunning).not.toHaveBeenCalled();
    expect(proxy.start).not.toHaveBeenCalled();
  });
});
