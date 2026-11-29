/**
 * OAuthProxyStrategy — unit specs.
 *
 * Covers Kimi Code proxy setup and Codex native routing.
 * Teardown stops the Kimi proxy and clears provider auth caches.
 *
 * Source-under-test:
 *   `libs/backend/auth-providers/src/lib/auth/strategies/oauth-proxy.strategy.ts`
 */

import 'reflect-metadata';

import type { Logger, SentryService } from '@ptah-extension/vscode-core';
import type { AuthEnv } from '@ptah-extension/shared';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import { createMockSentryService } from '@ptah-extension/vscode-core/testing';

import { OAuthProxyStrategy } from './oauth-proxy.strategy';
import type { AuthConfigureContext } from '../auth-strategy.types';
import { authOperationContextSchema } from '../auth-strategy.types';
import type { ICodexAuthService } from '../../providers/codex/codex-provider.types';
import type { ITranslationProxy } from '../../translation';
import type {
  IKimiCodeAuthService,
  KimiCodeAuthStatus,
} from '../../providers/kimi-code/kimi-code-provider.types';
import { KIMI_CODE_PROXY_TOKEN_PLACEHOLDER } from '@ptah-extension/shared';
import type { ProviderModelsService } from '../../provider-models.service';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

function asLogger(mock: MockLogger): Logger {
  const surface: Partial<Logger> = mock;
  return surface as Logger;
}

function createMockCodexAuth(): jest.Mocked<ICodexAuthService> {
  return {
    getAccountUsageEligibility: jest.fn().mockResolvedValue('supported'),
    isAuthenticated: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    getHeaders: jest
      .fn<Promise<Record<string, string>>, []>()
      .mockResolvedValue({}),
    getApiEndpoint: jest.fn<string, []>().mockReturnValue(''),
    ensureTokensFresh: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    clearCache: jest.fn<void, []>(),
    getTokenStatus: jest
      .fn<Promise<{ authenticated: boolean; stale: boolean }>, []>()
      .mockResolvedValue({ authenticated: false, stale: false }),
    getSignInOutcome: jest.fn().mockResolvedValue('signed-out'),
    startWatchingAuthFile: jest.fn<void, []>(),
    stopWatchingAuthFile: jest.fn<void, []>(),
    listModels: jest.fn().mockResolvedValue([]),
  };
}

function kimiStatus(
  credentialSource: KimiCodeAuthStatus['credentialSource'],
  stale = false,
): KimiCodeAuthStatus {
  return {
    cliDetected: credentialSource === 'cli-login',
    loggedIn: credentialSource === 'cli-login',
    stale,
    hasApiKey: credentialSource === 'api-key',
    credentialSource,
  };
}

function createMockKimiCodeAuth(): jest.Mocked<IKimiCodeAuthService> {
  return {
    getStatus: jest
      .fn<Promise<KimiCodeAuthStatus>, []>()
      .mockResolvedValue(kimiStatus('none')),
    resolveRequestCredential: jest.fn(),
    ensureFresh: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    forceRefresh: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    isAuthenticated: jest.fn<Promise<boolean>, []>().mockResolvedValue(false),
    clearCache: jest.fn<void, []>(),
    startWatching: jest.fn<void, []>(),
    stopWatching: jest.fn<void, []>(),
  };
}

function createMockTranslationProxy(): jest.Mocked<ITranslationProxy> {
  return {
    start: jest
      .fn<Promise<{ port: number; url: string }>, []>()
      .mockResolvedValue({ port: 0, url: '' }),
    stop: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
    isRunning: jest.fn<boolean, []>().mockReturnValue(false),
    getUrl: jest.fn<string | undefined, []>().mockReturnValue(undefined),
  };
}

type ProviderModelsSurface = Pick<
  ProviderModelsService,
  'switchActiveProvider'
>;

function createMockProviderModels(): jest.Mocked<ProviderModelsSurface> {
  return { switchActiveProvider: jest.fn<void, [string]>() };
}

function makeContext(providerId: string): AuthConfigureContext {
  const authEnv: AuthEnv = {};
  return { providerId, authEnv };
}

interface Harness {
  strategy: OAuthProxyStrategy;
  logger: MockLogger;
  codexAuth: jest.Mocked<ICodexAuthService>;
  kimiCodeAuth: jest.Mocked<IKimiCodeAuthService>;
  kimiCodeProxy: jest.Mocked<ITranslationProxy>;
  providerModels: jest.Mocked<ProviderModelsSurface>;
}

function makeStrategy(): Harness {
  const logger = createMockLogger();
  const codexAuth = createMockCodexAuth();
  const kimiCodeAuth = createMockKimiCodeAuth();
  const kimiCodeProxy = createMockTranslationProxy();
  const providerModels = createMockProviderModels();
  const providerModelsSurface: Partial<ProviderModelsService> = providerModels;
  const sentry = createMockSentryService();

  const strategy = new OAuthProxyStrategy(
    asLogger(logger),
    codexAuth,
    providerModelsSurface as ProviderModelsService,
    sentry as SentryService,
    kimiCodeAuth,
    kimiCodeProxy,
  );

  return {
    strategy,
    logger,
    codexAuth,
    kimiCodeAuth,
    kimiCodeProxy,
    providerModels,
  };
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
  // Kimi Code branch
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
        expect(harness.codexAuth.ensureTokensFresh).not.toHaveBeenCalled();
        expect(harness.codexAuth.startWatchingAuthFile).not.toHaveBeenCalled();
        expect(harness.codexAuth.stopWatchingAuthFile).not.toHaveBeenCalled();
        expect(harness.codexAuth.clearCache).not.toHaveBeenCalled();
        expect(
          harness.providerModels.switchActiveProvider,
        ).not.toHaveBeenCalled();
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
      expect(harness.codexAuth.ensureTokensFresh).not.toHaveBeenCalled();
      expect(harness.codexAuth.startWatchingAuthFile).not.toHaveBeenCalled();
      expect(harness.providerModels.switchActiveProvider).not.toHaveBeenCalled();
    });

    it('rejects Codex with no operation context', async () => {
      const harness = makeStrategy();
      await expect(harness.strategy.configure(makeContext('openai-codex')))
        .resolves.toMatchObject({
          configured: false,
          errorMessage:
            'Codex chat requires a host with the native Codex runtime.',
        });
    });
  });

  // -------------------------------------------------------------------------
  // Kimi Code branch
  // -------------------------------------------------------------------------

  describe('Kimi Code flow', () => {
    it.each(['cli-login', 'api-key'] as const)(
      'with credential source %s: starts the Kimi proxy and points the SDK at it',
      async (source) => {
        const harness = makeStrategy();
        harness.kimiCodeAuth.getStatus.mockResolvedValue(kimiStatus(source));
        harness.kimiCodeProxy.start.mockResolvedValueOnce({
          port: 9400,
          url: 'http://127.0.0.1:9400',
        });
        process.env['ANTHROPIC_API_KEY'] = 'fake-stale-direct-key';
        const context = makeContext('kimi-code');

        const result = await harness.strategy.configure(context);

        expect(result.configured).toBe(true);
        expect(result.details[0]).toContain(
          source === 'cli-login' ? 'Kimi Code CLI sign-in' : 'Kimi Code API key',
        );
        expect(harness.kimiCodeAuth.startWatching).toHaveBeenCalledTimes(1);
        expect(harness.kimiCodeAuth.ensureFresh).toHaveBeenCalledTimes(1);
        expect(context.authEnv.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:9400');
        expect(context.authEnv.ANTHROPIC_AUTH_TOKEN).toBe(
          KIMI_CODE_PROXY_TOKEN_PLACEHOLDER,
        );
        expect(context.authEnv.ANTHROPIC_API_KEY).toBe('');
        expect(process.env['ANTHROPIC_API_KEY']).toBeUndefined();
        expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
          'kimi-code',
        );
        expect(JSON.stringify(result)).not.toContain('fake-stale-direct-key');
      },
    );

    it('returns a sign-in message and starts no proxy with neither login nor key', async () => {
      const harness = makeStrategy();
      const context = makeContext('kimi-code');

      const result = await harness.strategy.configure(context);

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('kimi login');
      expect(harness.kimiCodeProxy.start).not.toHaveBeenCalled();
      expect(context.authEnv.ANTHROPIC_BASE_URL).toBeUndefined();
      // The watcher stays on so a later `kimi login` re-initializes.
      expect(harness.kimiCodeAuth.startWatching).toHaveBeenCalled();
    });

    it('names the expired CLI login when the refresh was rejected', async () => {
      const harness = makeStrategy();
      harness.kimiCodeAuth.getStatus.mockResolvedValue(kimiStatus('none', true));

      const result = await harness.strategy.configure(makeContext('kimi-code'));

      expect(result.errorMessage).toContain('expired');
    });

    it('reports a proxy start failure with fixed copy', async () => {
      const harness = makeStrategy();
      harness.kimiCodeAuth.getStatus.mockResolvedValue(kimiStatus('cli-login'));
      harness.kimiCodeProxy.start.mockRejectedValueOnce(new Error('EADDRINUSE'));

      const result = await harness.strategy.configure(makeContext('kimi-code'));

      expect(result).toEqual({
        configured: false,
        details: [],
        errorMessage:
          'Failed to start Kimi Code proxy. Check if a local port is available.',
      });
    });

    it('switching to Codex stops the Kimi proxy and its watcher', async () => {
      const harness = makeStrategy();
      harness.kimiCodeProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('openai-codex'));

      expect(harness.kimiCodeProxy.stop).toHaveBeenCalledTimes(1);
      expect(harness.kimiCodeAuth.stopWatching).toHaveBeenCalled();
    });

    it('configuring Kimi stops the Codex auth watcher', async () => {
      const harness = makeStrategy();

      await harness.strategy.configure(makeContext('kimi-code'));

      expect(harness.codexAuth.stopWatchingAuthFile).toHaveBeenCalled();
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

    it('stops the Kimi proxy and watcher and clears the Kimi cache', async () => {
      const harness = makeStrategy();
      harness.kimiCodeProxy.isRunning.mockReturnValue(true);

      await harness.strategy.teardown();

      expect(harness.kimiCodeProxy.stop).toHaveBeenCalledTimes(1);
      expect(harness.kimiCodeAuth.stopWatching).toHaveBeenCalled();
      expect(harness.kimiCodeAuth.clearCache).toHaveBeenCalledTimes(1);
    });

    it('skips stopping proxies that are not running but still clears codex cache', async () => {
      const harness = makeStrategy();

      await harness.strategy.teardown();

      expect(harness.codexAuth.clearCache).toHaveBeenCalledTimes(1);
    });
  });
});
