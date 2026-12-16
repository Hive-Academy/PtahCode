/**
 * LocalNativeStrategy — unit specs.
 *
 * Configures Ollama providers ('ollama' or 'ollama-cloud') which speak the
 * Anthropic Messages API natively (no translation proxy). Key logic under
 * test:
 *   - Version guard: `OllamaModelDiscoveryService.checkVersion()` must return
 *     supported=true for the configure call to succeed. Unsupported version
 *     → configured=false with an upgrade hint (the "auth-required" analogue
 *     in the Ollama world).
 *   - Server unreachable: checkVersion throws → configured=false with a
 *     reachability hint.
 *   - Happy path: env vars set, active provider switched, dynamic model
 *     fetcher registered (local vs cloud variant selected by providerId).
 *   - Ollama Cloud API key branch:
 *       * key present → DIRECT mode: base URL flips to ollama.com, key becomes
 *         the auth token, daemon version check skipped, `cloudMetadata.refresh(key)`
 *         is invoked.
 *       * key present + custom baseUrl override → daemon path (escape hatch).
 *       * key absent → daemon path, `cloudMetadata.clearCache()` is invoked.
 *   - Cross-provider guard: LM Studio proxy stopped
 *     before configuring.
 *   - teardown() clears both caches.
 *
 * No retry / expiry logic exists in source (model listing errors are
 * explicitly non-fatal).
 *
 * Source-under-test:
 *   `libs/backend/agent-sdk/src/lib/auth/strategies/local-native.strategy.ts`
 */

import 'reflect-metadata';

import type {
  Logger,
  ConfigManager,
  SentryService,
  IAuthSecretsService,
} from '@ptah-extension/vscode-core';
import {
  createMockLogger,
  type MockLogger,
} from '@ptah-extension/shared/testing';
import {
  createMockConfigManager,
  createMockAuthSecretsService,
  createMockSentryService,
  type MockConfigManager,
  type MockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';

import { LocalNativeStrategy } from './local-native.strategy';
import type { AuthConfigureContext } from '../auth-strategy.types';
import type { OllamaModelDiscoveryService } from '../../providers/local/ollama-model-discovery.service';
import type { OllamaCloudMetadataService } from '../../providers/local/ollama-cloud-metadata.service';
import type { LocalModelTranslationProxy } from '../../providers/local/local-model-translation-proxy';
import type {
  ProviderModelsService,
  DynamicModelFetcher,
} from '../../provider-models.service';
import type { ProviderModelInfo } from '@ptah-extension/shared';
import { OLLAMA_AUTH_TOKEN_PLACEHOLDER } from '../../providers/local';
import { OLLAMA_CLOUD_DIRECT_BASE_URL } from '@ptah-extension/shared';

// ---------------------------------------------------------------------------
// Typed mock helpers
// ---------------------------------------------------------------------------

function asLogger(mock: MockLogger): Logger {
  return mock as unknown as Logger;
}
function asConfig(mock: MockConfigManager): ConfigManager {
  return mock as unknown as ConfigManager;
}

type DiscoverySurface = Pick<
  OllamaModelDiscoveryService,
  'checkVersion' | 'listLocalModels' | 'listCloudModels' | 'clearCache'
>;

function createMockDiscovery(): jest.Mocked<DiscoverySurface> {
  return {
    // Signature: (providerId?: string) → default 'ollama'.
    checkVersion: jest
      .fn<Promise<{ version: string; supported: boolean }>, [string?]>()
      .mockResolvedValue({ version: '0.14.0', supported: true }),
    listLocalModels: jest
      .fn<Promise<ProviderModelInfo[]>, []>()
      .mockResolvedValue([]),
    listCloudModels: jest
      .fn<Promise<ProviderModelInfo[]>, []>()
      .mockResolvedValue([]),
    clearCache: jest.fn<void, []>(),
  };
}

type CloudMetadataSurface = Pick<
  OllamaCloudMetadataService,
  'refresh' | 'clearCache'
>;

function createMockCloudMetadata(): jest.Mocked<CloudMetadataSurface> {
  return {
    refresh: jest.fn<Promise<void>, [string]>().mockResolvedValue(undefined),
    clearCache: jest.fn<void, []>(),
  };
}

interface LmStudioProxySurface {
  isRunning(): boolean;
  stop(): Promise<void>;
}
function createMockLmStudioProxy(): jest.Mocked<LmStudioProxySurface> {
  return {
    isRunning: jest.fn<boolean, []>().mockReturnValue(false),
    stop: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  };
}

type ProviderModelsSurface = Pick<
  ProviderModelsService,
  'switchActiveProvider' | 'registerDynamicFetcher'
>;

function createMockProviderModels(): jest.Mocked<ProviderModelsSurface> {
  return {
    switchActiveProvider: jest.fn<void, [string]>(),
    registerDynamicFetcher: jest.fn<void, [string, DynamicModelFetcher]>(),
  };
}

function makeContext(providerId: string): AuthConfigureContext {
  return { providerId };
}

interface Harness {
  strategy: LocalNativeStrategy;
  logger: MockLogger;
  config: MockConfigManager;
  discovery: jest.Mocked<DiscoverySurface>;
  cloudMetadata: jest.Mocked<CloudMetadataSurface>;
  lmStudioProxy: jest.Mocked<LmStudioProxySurface>;
  authSecrets: MockAuthSecretsService;
  providerModels: jest.Mocked<ProviderModelsSurface>;
}

function makeStrategy(
  options: {
    config?: Record<string, unknown>;
    providerKeys?: Record<string, string>;
  } = {},
): Harness {
  const logger = createMockLogger();
  const config = createMockConfigManager({ values: options.config });
  const discovery = createMockDiscovery();
  const cloudMetadata = createMockCloudMetadata();
  const lmStudioProxy = createMockLmStudioProxy();
  const authSecrets = createMockAuthSecretsService({
    providerKeys: options.providerKeys,
  });
  const providerModels = createMockProviderModels();
  const sentry = createMockSentryService();

  const strategy = new LocalNativeStrategy(
    asLogger(logger),
    asConfig(config),
    discovery as unknown as OllamaModelDiscoveryService,
    providerModels as unknown as ProviderModelsService,
    lmStudioProxy as unknown as LocalModelTranslationProxy,
    cloudMetadata as unknown as OllamaCloudMetadataService,
    authSecrets as unknown as IAuthSecretsService,
    sentry as unknown as SentryService,
  );

  return {
    strategy,
    logger,
    config,
    discovery,
    cloudMetadata,
    lmStudioProxy,
    authSecrets,
    providerModels,
  };
}

describe('LocalNativeStrategy', () => {
  const ENV_VARS = ['ANTHROPIC_BASE_URL', 'ANTHROPIC_AUTH_TOKEN'] as const;
  /** The real shell values, so a developer's own exports survive the run. */
  let savedEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    savedEnv = Object.fromEntries(ENV_VARS.map((v) => [v, process.env[v]]));
    // Clean slate, so the "not written globally" assertions hold on a machine
    // whose shell exports one of these for real.
    for (const v of ENV_VARS) delete process.env[v];
  });

  afterEach(() => {
    for (const v of ENV_VARS) {
      const saved = savedEnv[v];
      if (saved === undefined) delete process.env[v];
      else process.env[v] = saved;
    }
    jest.clearAllMocks();
  });

  it('exposes the documented strategy name', () => {
    const { strategy } = makeStrategy();
    expect(strategy.name).toBe('LocalNativeStrategy');
  });

  // -------------------------------------------------------------------------
  // Happy path (local Ollama)
  // -------------------------------------------------------------------------

  describe('configure() — happy path (Ollama)', () => {
    it('sets native Anthropic env vars, switches provider, registers local fetcher', async () => {
      const harness = makeStrategy();
      harness.discovery.checkVersion.mockResolvedValueOnce({
        version: '0.14.5',
        supported: true,
      });

      // The user's own shell values, which this configure must not disturb
      // (GitHub issue #1715). Before B6 the daemon branch overwrote both.
      process.env['ANTHROPIC_BASE_URL'] = 'https://user-own.invalid';
      process.env['ANTHROPIC_AUTH_TOKEN'] = 'user-own-token';

      const ctx = makeContext('ollama');
      const result = await harness.strategy.configure(ctx);

      // Pulls base URL from the registry (no custom override seeded).
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeTruthy();
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        OLLAMA_AUTH_TOKEN_PLACEHOLDER,
      );
      // Returned as well as mirrored into the carrier.
      expect(result.providerEnv).toEqual({
        ANTHROPIC_BASE_URL: result.providerEnv?.ANTHROPIC_BASE_URL,
        ANTHROPIC_AUTH_TOKEN: OLLAMA_AUTH_TOKEN_PLACEHOLDER,
      });
      // ...and the user's globals are untouched.
      expect(process.env['ANTHROPIC_BASE_URL']).toBe(
        'https://user-own.invalid',
      );
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBe('user-own-token');

      expect(harness.providerModels.switchActiveProvider).toHaveBeenCalledWith(
        'ollama',
      );
      const [registeredId, fetcher] =
        harness.providerModels.registerDynamicFetcher.mock.calls[0];
      expect(registeredId).toBe('ollama');
      // During configure() the source also invokes listLocalModels once for
      // the (non-fatal) availability probe. Record the call count there and
      // assert the fetcher adds exactly one additional call to the same spy.
      const preFetchCallCount =
        harness.discovery.listLocalModels.mock.calls.length;
      await fetcher();
      expect(harness.discovery.listLocalModels.mock.calls.length).toBe(
        preFetchCallCount + 1,
      );
      expect(harness.discovery.listCloudModels).not.toHaveBeenCalled();

      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('Ollama (Anthropic-native at');
    });

    it('uses a custom base URL from settings when provided', async () => {
      const harness = makeStrategy({
        config: { 'provider.ollama.baseUrl': 'http://my-ollama:11434' },
      });

      const ctx = makeContext('ollama');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://my-ollama:11434',
      );
      expect(harness.discovery.checkVersion).toHaveBeenCalledWith('ollama');
    });

    // Reproduces the doubled "/v1/v1" path found while setting up a custom
    // local provider: the Claude Agent SDK always appends `/v1/messages` to
    // `ANTHROPIC_BASE_URL`, so a base URL override the user saved WITH a
    // trailing `/v1` must have that segment stripped before it reaches the
    // SDK.
    it('strips a trailing /v1 segment from a custom base URL override', async () => {
      const harness = makeStrategy({
        config: { 'provider.ollama.baseUrl': 'http://my-ollama:11434/v1' },
      });

      const ctx = makeContext('ollama');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://my-ollama:11434',
      );
    });

    it('stops the running LM Studio proxy before configuring', async () => {
      const harness = makeStrategy();
      harness.lmStudioProxy.isRunning.mockReturnValue(true);

      await harness.strategy.configure(makeContext('ollama'));

      expect(harness.lmStudioProxy.stop).toHaveBeenCalledTimes(1);
    });
  });

  // -------------------------------------------------------------------------
  // Ollama Cloud branch
  // -------------------------------------------------------------------------

  describe('configure() — Ollama Cloud branch', () => {
    it('API key present → DIRECT mode: ollama.com base URL, key as auth token, no daemon checks', async () => {
      const harness = makeStrategy({
        providerKeys: { 'ollama-cloud': 'oc_key_abc' },
      });

      const ctx = makeContext('ollama-cloud');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        OLLAMA_CLOUD_DIRECT_BASE_URL,
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe('oc_key_abc');
      // ...on `providerEnv` only. `oc_key_abc` is the user's real ollama.com
      // key; the former global write exported it to every spawned child
      // process and left it in the environment where a later third-party
      // configuration could take it as that provider's bearer token (#1715).
      expect(process.env['ANTHROPIC_BASE_URL']).toBeUndefined();
      expect(process.env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();

      // Direct mode has no local-daemon dependency.
      expect(harness.discovery.checkVersion).not.toHaveBeenCalled();

      const [registeredId, fetcher] =
        harness.providerModels.registerDynamicFetcher.mock.calls[0];
      expect(registeredId).toBe('ollama-cloud');
      const preFetchCallCount =
        harness.discovery.listCloudModels.mock.calls.length;
      await fetcher();
      expect(harness.discovery.listCloudModels.mock.calls.length).toBe(
        preFetchCallCount + 1,
      );

      // Key-present branch → metadata refresh fires.
      expect(harness.cloudMetadata.refresh).toHaveBeenCalledWith('oc_key_abc');
      expect(harness.cloudMetadata.clearCache).not.toHaveBeenCalled();

      expect(result.configured).toBe(true);
      expect(result.details[0]).toContain('direct at');
    });

    it('API key present + custom baseUrl override → daemon path (escape hatch)', async () => {
      const harness = makeStrategy({
        config: {
          'provider.ollama-cloud.baseUrl': 'http://127.0.0.1:11435',
        },
        providerKeys: { 'ollama-cloud': 'oc_key_abc' },
      });

      const ctx = makeContext('ollama-cloud');
      const result = await harness.strategy.configure(ctx);

      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBe(
        'http://127.0.0.1:11435',
      );
      expect(result.providerEnv?.ANTHROPIC_AUTH_TOKEN).toBe(
        OLLAMA_AUTH_TOKEN_PLACEHOLDER,
      );
      expect(harness.discovery.checkVersion).toHaveBeenCalledWith(
        'ollama-cloud',
      );
      // Daemon path still refreshes metadata with the stored key.
      expect(harness.cloudMetadata.refresh).toHaveBeenCalledWith('oc_key_abc');
      expect(result.configured).toBe(true);
    });

    it('clears cloud metadata cache when no API key is stored (key-absent branch)', async () => {
      const harness = makeStrategy({ providerKeys: {} });

      await harness.strategy.configure(makeContext('ollama-cloud'));

      expect(harness.cloudMetadata.refresh).not.toHaveBeenCalled();
      expect(harness.cloudMetadata.clearCache).toHaveBeenCalledTimes(1);
    });

    it('warns (non-fatal) when cloud has zero models but still reports success', async () => {
      const harness = makeStrategy({ providerKeys: {} });
      harness.discovery.listCloudModels.mockResolvedValueOnce([]);

      const result = await harness.strategy.configure(
        makeContext('ollama-cloud'),
      );

      expect(result.configured).toBe(true);
      expect(harness.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('no cloud models found'),
      );
    });
  });

  // -------------------------------------------------------------------------
  // Negative paths (auth-required analogues)
  // -------------------------------------------------------------------------

  describe('configure() — version + reachability negative paths', () => {
    it('unsupported Ollama version → upgrade hint, no env vars set', async () => {
      const harness = makeStrategy();
      harness.discovery.checkVersion.mockResolvedValueOnce({
        version: '0.13.0',
        supported: false,
      });

      const ctx = makeContext('ollama');
      const result = await harness.strategy.configure(ctx);

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('v0.13.0');
      expect(result.errorMessage).toContain('v0.14.0+');

      // No provider switch / fetcher registration / env mutation on failure.
      expect(
        harness.providerModels.switchActiveProvider,
      ).not.toHaveBeenCalled();
      expect(
        harness.providerModels.registerDynamicFetcher,
      ).not.toHaveBeenCalled();
      expect(result.providerEnv?.ANTHROPIC_BASE_URL).toBeUndefined();
    });

    it('checkVersion throws (server unreachable) → reachability hint', async () => {
      const harness = makeStrategy();
      harness.discovery.checkVersion.mockRejectedValueOnce(
        new Error('ECONNREFUSED'),
      );

      const result = await harness.strategy.configure(makeContext('ollama'));

      expect(result.configured).toBe(false);
      expect(result.errorMessage).toContain('is not reachable at');
    });

    it('treats model listing errors as non-fatal — still reports configured=true', async () => {
      const harness = makeStrategy();
      harness.discovery.listLocalModels.mockRejectedValueOnce(
        new Error('tags endpoint flaky'),
      );

      const result = await harness.strategy.configure(makeContext('ollama'));

      expect(result.configured).toBe(true);
      expect(harness.logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Failed to list Ollama models'),
      );
    });
  });

  // -------------------------------------------------------------------------
  // teardown()
  // -------------------------------------------------------------------------

  describe('teardown()', () => {
    it('clears both the discovery and cloud metadata caches', async () => {
      const harness = makeStrategy();

      await harness.strategy.teardown();

      expect(harness.discovery.clearCache).toHaveBeenCalledTimes(1);
      expect(harness.cloudMetadata.clearCache).toHaveBeenCalledTimes(1);
    });
  });
});
