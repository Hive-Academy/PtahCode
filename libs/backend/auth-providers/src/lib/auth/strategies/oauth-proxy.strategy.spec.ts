/**
 * OAuthProxyStrategy — unit specs.
 *
 * Covers Codex native routing and teardown of its auth cache.
 *
 * Source-under-test:
 *   `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
 */

import 'reflect-metadata';

import type { AuthEnv } from '@ptah-extension/shared';

import { OAuthProxyStrategy } from './oauth-proxy.strategy';
import type { AuthConfigureContext } from '../auth-strategy.types';
import { authOperationContextSchema } from '../auth-strategy.types';
import type { ICodexAuthService } from '../../providers/codex/codex-provider.types';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

function createMockCodexAuth(): jest.Mocked<ICodexAuthService> {
  return {
    getAccountUsageEligibility: jest.fn().mockResolvedValue('supported'),
    isAuthenticated: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    clearCache: jest.fn<void, []>(),
    getTokenStatus: jest
      .fn<Promise<{ authenticated: boolean; stale: boolean }>, []>()
      .mockResolvedValue({ authenticated: false, stale: false }),
    getSignInOutcome: jest.fn().mockResolvedValue('signed-out'),
    startWatchingAuthFile: jest.fn<void, []>(),
    stopWatchingAuthFile: jest.fn<void, []>(),
  };
}

function makeContext(providerId: string): AuthConfigureContext {
  const authEnv: AuthEnv = {};
  return { providerId, authEnv };
}

interface Harness {
  strategy: OAuthProxyStrategy;
  codexAuth: jest.Mocked<ICodexAuthService>;
}

function makeStrategy(): Harness {
  const codexAuth = createMockCodexAuth();
  return { strategy: new OAuthProxyStrategy(codexAuth), codexAuth };
}

describe('OAuthProxyStrategy', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
    jest.clearAllMocks();
  });

  it('exposes the documented strategy name', () => {
    const { strategy } = makeStrategy();
    expect(strategy.name).toBe('OAuthProxyStrategy');
  });

  // -------------------------------------------------------------------------
  // OpenAI Codex branch
  // -------------------------------------------------------------------------

  describe('OpenAI Codex flow', () => {
    it.each(['startup', 'provider-selection', 'reauth', 'auth-file-changed'])(
      'native %s leaves Claude auth, proxies, watchers and models untouched',
      async (reason) => {
        const harness = makeStrategy();
        const authEnv: AuthEnv = {
          ANTHROPIC_API_KEY: 'test-claude-key',
          ANTHROPIC_AUTH_TOKEN: 'test-claude-token',
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:9321',
        };
        Object.assign(process.env, authEnv);
        const envBefore = { ...process.env };
        const authBefore = { ...authEnv };

        const result = await harness.strategy.configure({
          providerId: 'openai-codex',
          authEnv,
          operationContext: authOperationContextSchema.parse({
            providerId: 'openai-codex',
            hostNativeCodex: true,
            reason,
            normalizedHome: 'D:/codex-test-home',
          }),
        });

        expect(result).toEqual({
          configured: false,
          details: ['Codex authentication is owned by the native runtime.'],
        });
        expect(authEnv).toEqual(authBefore);
        expect(process.env).toEqual(envBefore);
        expect(harness.codexAuth.isAuthenticated).not.toHaveBeenCalled();
        expect(harness.codexAuth.startWatchingAuthFile).not.toHaveBeenCalled();
        expect(harness.codexAuth.stopWatchingAuthFile).not.toHaveBeenCalled();
        expect(harness.codexAuth.clearCache).not.toHaveBeenCalled();
      },
    );

    it.each([
      { reason: 'startup', hostNativeCodex: false },
      { reason: 'provider-selection', hostNativeCodex: false },
      { reason: 'reauth', hostNativeCodex: false },
      { reason: 'auth-file-changed', hostNativeCodex: false },
      { reason: 'legacy-session-start', hostNativeCodex: true },
      { reason: 'legacy-session-start', hostNativeCodex: false },
      { reason: 'startup' },
    ])('rejects non-native Codex configuration for %j', async (operation) => {
      const harness = makeStrategy();
      const context = makeContext('openai-codex');
      context.operationContext = authOperationContextSchema.parse({
        providerId: 'openai-codex',
        ...operation,
      });
      const envBefore = { ...process.env };
      const authBefore = { ...context.authEnv };

      await expect(harness.strategy.configure(context)).resolves.toEqual({
        configured: false,
        details: [],
        errorMessage:
          'Codex chat requires a host with the native Codex runtime.',
      });
      expect(context.authEnv).toEqual(authBefore);
      expect(process.env).toEqual(envBefore);
      expect(harness.codexAuth.isAuthenticated).not.toHaveBeenCalled();
      expect(harness.codexAuth.startWatchingAuthFile).not.toHaveBeenCalled();
    });

    it('rejects Codex with no operation context', async () => {
      const harness = makeStrategy();
      await expect(
        harness.strategy.configure(makeContext('openai-codex')),
      ).resolves.toMatchObject({
        configured: false,
        errorMessage:
          'Codex chat requires a host with the native Codex runtime.',
      });
    });
  });

  // -------------------------------------------------------------------------
  // teardown()
  // -------------------------------------------------------------------------

  describe('teardown()', () => {
    it('clears the Codex auth cache during teardown', async () => {
      const harness = makeStrategy();

      await harness.strategy.teardown();

      expect(harness.codexAuth.clearCache).toHaveBeenCalledTimes(1);
    });

    it('stops the Codex auth watcher during teardown', async () => {
      const harness = makeStrategy();
      await harness.strategy.teardown();
      expect(harness.codexAuth.stopWatchingAuthFile).toHaveBeenCalledTimes(1);
    });
  });
});
