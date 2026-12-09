/**
 * SdkModelService — model list composition tests.
 *
 * Covers the two ways the active provider used to bleed into a model picker:
 *  1. third-party auth surfacing Anthropic-only ids its proxy cannot serve
 *     (`claude-fable-5[1m]` / `opus[1m]`),
 *  2. the native Claude login being fetched under the ACTIVE provider's env.
 */

import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  CODEX_PROXY_TOKEN_PLACEHOLDER,
  type AuthEnv,
  type ProviderProfile,
} from '@ptah-extension/shared';
import { SdkModelService } from './sdk-model-service';
import type {
  ModelInfo,
  SpawnOptions,
  SpawnedProcess,
} from '../types/sdk-types/claude-sdk.types';
import type { SdkModuleLoader } from './sdk-module-loader';
import type { OffThreadProcessSpawner } from './off-thread-process-spawner';
import type { IModelResolver, IAuthEnvProvider } from '../auth-env.port';
import type { IStateStorage } from '@ptah-extension/platform-core';
import type { ActiveAuthEnvView } from '@ptah-extension/auth-providers-tokens';

type AuthMethod = 'claudeCli' | 'apiKey' | 'thirdParty';

/** The subset of the SDK query options these specs assert on. */
interface CapturedQueryOptions {
  env: Record<string, string | undefined>;
  stderr?: (data: string) => void;
  strictMcpConfig?: boolean;
  mcpServers?: Record<string, unknown>;
  skills?: string[] | 'all';
  spawnClaudeCodeProcess?: (options: SpawnOptions) => SpawnedProcess;
}

interface Harness {
  service: SdkModelService;
  getQueryFunction: jest.Mock;
  /** Env the SDK bridge was actually spawned with, per call. */
  spawnEnvs: Array<Record<string, string | undefined>>;
  /** Full options the SDK bridge was launched with, per call. */
  queryOptions: CapturedQueryOptions[];
  /**
   * The active entry the view returns. Specs mutate it in place to model a
   * changed configure without counting a revision.
   */
  authEnv: AuthEnv;
  /** Bump the view's revision, the way any publish to the store does. */
  republish: () => void;
  /** Make the view report no published entry, as before the first configure. */
  setActiveEntryMissing: (missing: boolean) => void;
  /** Swap the active auth method the way an auth strategy would. */
  setAuthMethod: (method: AuthMethod) => void;
  /** Swap the active provider the way a workspace switch would. */
  setProviderId: (providerId: string) => void;
  /** Make `resolveActiveAuth()` throw, the way a failing settings store does. */
  setAuthResolverError: (error: Error | undefined) => void;
  /** Records every call the service routes through `OffThreadProcessSpawner`. */
  offThreadSpawns: SpawnOptions[];
  /** The backing map of the in-memory `IStateStorage` this harness supplies. */
  state: Map<string, unknown>;
  logInfo: jest.Mock;
  logDebug: jest.Mock;
  logWarn: jest.Mock;
  logError: jest.Mock;
}

function makeHarness(opts: {
  authMethod: AuthMethod;
  authEnv?: AuthEnv;
  sdkModels: ModelInfo[];
  tiers?: Record<string, string>;
  /** Pre-seeded persisted state, shared across two harnesses to model a reboot. */
  state?: Map<string, unknown>;
}): Harness {
  const logger = {
    info: jest.fn(),
    debug: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;

  const spawnEnvs: Array<Record<string, string | undefined>> = [];
  const queryOptions: CapturedQueryOptions[] = [];

  const getQueryFunction = jest
    .fn()
    .mockResolvedValue((args: { options: CapturedQueryOptions }) => {
      spawnEnvs.push(args.options.env);
      queryOptions.push(args.options);
      return {
        supportedModels: async () => opts.sdkModels,
        close: () => undefined,
      };
    });
  const moduleLoader = {
    getCliJsPath: jest.fn().mockResolvedValue('/fake/cli.js'),
    getQueryFunction,
  } as unknown as SdkModuleLoader;

  const tiers = opts.tiers ?? {};
  const modelResolver: IModelResolver = {
    resolve: (model: string, envOverride?: AuthEnv) => {
      const tierKey =
        model === 'opus'
          ? 'ANTHROPIC_DEFAULT_OPUS_MODEL'
          : model === 'sonnet'
            ? 'ANTHROPIC_DEFAULT_SONNET_MODEL'
            : model === 'haiku'
              ? 'ANTHROPIC_DEFAULT_HAIKU_MODEL'
              : undefined;
      return (tierKey && envOverride?.[tierKey]) || tiers[model] || model;
    },
  } as unknown as IModelResolver;

  let authMethod = opts.authMethod;
  let providerId = 'anthropic';
  let authResolverError: Error | undefined;
  const authProvider = {
    resolveActiveAuth: () => {
      if (authResolverError) throw authResolverError;
      return { authMethod, providerId };
    },
  } as unknown as IAuthEnvProvider;

  const offThreadSpawns: SpawnOptions[] = [];
  const processSpawner = {
    spawn: (spawnOptions: SpawnOptions) => {
      offThreadSpawns.push(spawnOptions);
      return {} as SpawnedProcess;
    },
  } as unknown as OffThreadProcessSpawner;

  const authEnv: AuthEnv = opts.authEnv ?? {};
  let revision = 1;
  let activeEntryMissing = false;
  const activeAuthView: ActiveAuthEnvView = {
    get: () => (activeEntryMissing ? null : authEnv),
    active: () => (activeEntryMissing ? null : authEnv),
    revision: () => revision,
  };

  // An in-memory IStateStorage. Sharing the map between two harnesses is what
  // makes a "second boot" testable without a real backend.
  const state = opts.state ?? new Map<string, unknown>();
  const stateStorage: IStateStorage = {
    get: <T>(key: string, defaultValue?: T): T | undefined =>
      state.has(key) ? (state.get(key) as T) : defaultValue,
    update: async (key: string, value: unknown): Promise<void> => {
      if (value === undefined) state.delete(key);
      else state.set(key, JSON.parse(JSON.stringify(value)) as unknown);
    },
    keys: () => [...state.keys()],
  };

  return {
    service: new SdkModelService(
      logger,
      moduleLoader,
      activeAuthView,
      modelResolver,
      authProvider,
      processSpawner,
      stateStorage,
    ),
    getQueryFunction,
    spawnEnvs,
    queryOptions,
    authEnv,
    republish: () => {
      revision += 1;
    },
    setActiveEntryMissing: (missing: boolean) => {
      activeEntryMissing = missing;
    },
    setAuthMethod: (method: AuthMethod) => {
      authMethod = method;
    },
    setProviderId: (id: string) => {
      providerId = id;
    },
    setAuthResolverError: (error: Error | undefined) => {
      authResolverError = error;
    },
    offThreadSpawns,
    state,
    logInfo: logger.info as jest.Mock,
    logDebug: logger.debug as jest.Mock,
    logWarn: logger.warn as jest.Mock,
    logError: logger.error as jest.Mock,
  };
}

// The SDK bridge env is `{ ...process.env, ...authEnv }`, so an ANTHROPIC_*
// value the shell exports reaches every spawn env these specs assert on. A
// Ptah session exports `ANTHROPIC_BASE_URL=''` for a native Claude login, so
// each spec starts with those keys removed and gets them back afterwards.
let savedAnthropicEnv: Array<[string, string | undefined]> = [];
beforeEach(() => {
  savedAnthropicEnv = Object.keys(process.env)
    .filter((key) => key.startsWith('ANTHROPIC_'))
    .map((key) => [key, process.env[key]]);
  for (const [key] of savedAnthropicEnv) delete process.env[key];
});
afterEach(() => {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith('ANTHROPIC_')) delete process.env[key];
  }
  for (const [key, value] of savedAnthropicEnv) process.env[key] = value;
});

/** The list the SDK reports through a third-party translation proxy. */
const SDK_LIST_VIA_PROXY: ModelInfo[] = [
  { value: 'default', displayName: 'Default (recommended)', description: '' },
  { value: 'opus', displayName: 'gpt-5.6-luna', description: '' },
  { value: 'claude-fable-5[1m]', displayName: 'Fable', description: '' },
  { value: 'sonnet', displayName: 'gpt-5.6-terra', description: '' },
  { value: 'haiku', displayName: 'gpt-5.5', description: '' },
  { value: 'opus[1m]', displayName: 'Opus (1M context)', description: '' },
];

describe('SdkModelService', () => {
  describe('workspace profile catalog', () => {
    const profile = (
      authEnv: AuthEnv,
      providerId = 'proxy',
    ): ProviderProfile => ({
      providerId,
      authEnv,
      model: 'opus',
    });

    it('probes a direct Anthropic token profile with its own env', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        authEnv: { ANTHROPIC_AUTH_TOKEN: 'ambient-token' },
        sdkModels: [
          { value: 'profile-model', displayName: 'Profile', description: '' },
        ],
      });
      const nativeSpy = jest.spyOn(h.service, 'getNativeClaudeModels');

      const models = await h.service.getModelsForProviderProfile(
        profile(
          {
            ANTHROPIC_AUTH_TOKEN: 'profile-token',
          },
          'anthropic',
        ),
      );

      expect(models.map((model) => model.value)).toEqual(['profile-model']);
      expect(h.spawnEnvs).toHaveLength(1);
      expect(h.spawnEnvs[0]['ANTHROPIC_AUTH_TOKEN']).toBe('profile-token');
      expect(nativeSpy).not.toHaveBeenCalled();
    });

    it('uses the native catalog for a direct Anthropic profile without credentials', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: [
          { value: 'sdk-model', displayName: 'SDK', description: '' },
        ],
      });
      const nativeModels: ModelInfo[] = [
        { value: 'native-model', displayName: 'Native', description: '' },
      ];
      const nativeSpy = jest
        .spyOn(h.service, 'getNativeClaudeModels')
        .mockResolvedValue(nativeModels);

      const models = await h.service.getModelsForProviderProfile(
        profile({}, 'anthropic'),
      );

      expect(models).toEqual(nativeModels);
      expect(nativeSpy).toHaveBeenCalledTimes(1);
      expect(h.getQueryFunction).not.toHaveBeenCalled();
    });

    it('uses the isolated env and tier mapping without populating ambient caches', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: {
          ANTHROPIC_BASE_URL: 'http://ambient.invalid',
          ANTHROPIC_AUTH_TOKEN: 'ambient-token',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'ambient-model',
        },
        sdkModels: [{ value: 'opus', displayName: 'Opus', description: '' }],
      });
      const models = await h.service.getModelsForProviderProfile(
        profile({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:4455',
          ANTHROPIC_AUTH_TOKEN: 'profile-token',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'profile-model',
        }),
      );
      expect(h.spawnEnvs[0]['ANTHROPIC_AUTH_TOKEN']).toBe('profile-token');
      expect(h.spawnEnvs[0]['ANTHROPIC_BASE_URL']).toBe(
        'http://127.0.0.1:4455',
      );
      expect(models.map((model) => model.value)).toEqual(['profile-model']);
      expect(h.service.hasCachedModels()).toBe(false);
      expect(h.state.size).toBe(0);
    });

    it('never logs a profile credential echoed by stderr and a thrown error', async () => {
      const sentinel = 'sentinel-secret-credential';
      const h = makeHarness({ authMethod: 'thirdParty', sdkModels: [] });
      h.getQueryFunction.mockResolvedValue(
        (args: { options: CapturedQueryOptions }) => {
          args.options.stderr?.(`[ERROR] ${sentinel}`);
          return {
            supportedModels: async () => {
              throw new Error(`Failed with ${sentinel}`);
            },
            close: () => undefined,
          };
        },
      );
      await expect(
        h.service.getModelsForProviderProfile(
          profile({
            ANTHROPIC_BASE_URL: 'http://127.0.0.1:4455',
            ANTHROPIC_AUTH_TOKEN: sentinel,
          }),
        ),
      ).resolves.toEqual([]);
      for (const log of [h.logInfo, h.logDebug, h.logWarn, h.logError]) {
        expect(
          log.mock.calls
            .map((call: unknown[]) =>
              call
                .map((value) =>
                  value instanceof Error
                    ? value.message
                    : JSON.stringify(value),
                )
                .join(' '),
            )
            .join(' '),
        ).not.toContain(sentinel);
      }
      expect(h.logError).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(Error),
      );
    });

    it('never logs credentials echoed in successful SDK model metadata or tier mapping', async () => {
      const sentinel = 'sentinel-successful-catalog-credential';
      const h = makeHarness({
        authMethod: 'thirdParty',
        sdkModels: [
          { value: 'opus', displayName: `Opus ${sentinel}`, description: '' },
          {
            value: `claude-${sentinel}`,
            displayName: `Dropped ${sentinel}`,
            description: '',
          },
        ],
      });
      const models = await h.service.getModelsForProviderProfile(
        profile({
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:4455',
          ANTHROPIC_AUTH_TOKEN: sentinel,
          ANTHROPIC_DEFAULT_OPUS_MODEL: `mapped-${sentinel}`,
        }),
      );
      expect(models.map((model) => model.value)).toEqual([
        `mapped-${sentinel}`,
      ]);
      for (const log of [h.logDebug, h.logInfo, h.logWarn, h.logError]) {
        expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
      }
    });

    it('never logs credentials echoed in a successful direct API catalog', async () => {
      const sentinel = 'sentinel-direct-api-credential';
      const fetchSpy = jest.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(
          JSON.stringify({
            data: [
              { id: `claude-${sentinel}`, display_name: `Display ${sentinel}` },
            ],
          }),
          { status: 200 },
        ),
      );
      try {
        const h = makeHarness({ authMethod: 'apiKey', sdkModels: [] });
        const models = await h.service.getModelsForProviderProfile(
          profile(
            {
              ANTHROPIC_API_KEY: sentinel,
            },
            'anthropic',
          ),
        );
        expect(models.map((model) => model.value)).toEqual([
          `claude-${sentinel}`,
        ]);
        for (const log of [h.logDebug, h.logInfo, h.logWarn, h.logError]) {
          expect(JSON.stringify(log.mock.calls)).not.toContain(sentinel);
        }
      } finally {
        fetchSpy.mockRestore();
      }
    });

    it('deduplicates concurrent probes and caches by profile identity until invalidation', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        sdkModels: [{ value: 'opus', displayName: 'Opus', description: '' }],
      });
      const first = profile({
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:4455',
        ANTHROPIC_AUTH_TOKEN: 'first',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'one',
      });
      const second = profile({
        ...first.authEnv,
        ANTHROPIC_AUTH_TOKEN: 'second',
      });
      await Promise.all([
        h.service.getModelsForProviderProfile(first),
        h.service.getModelsForProviderProfile(first),
      ]);
      expect(h.getQueryFunction).toHaveBeenCalledTimes(1);
      await h.service.getModelsForProviderProfile(first);
      expect(h.getQueryFunction).toHaveBeenCalledTimes(1);
      await h.service.getModelsForProviderProfile(second);
      expect(h.getQueryFunction).toHaveBeenCalledTimes(2);
      h.service.invalidateForAuthChange();
      await h.service.getModelsForProviderProfile(first);
      expect(h.getQueryFunction).toHaveBeenCalledTimes(3);
    });
  });

  it('skips a stale Codex proxy model probe before loading the SDK query', async () => {
    const h = makeHarness({
      authMethod: 'thirdParty',
      authEnv: {
        ANTHROPIC_AUTH_TOKEN: CODEX_PROXY_TOKEN_PLACEHOLDER,
        ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306',
      },
      sdkModels: SDK_LIST_VIA_PROXY,
    });

    await expect(h.service.getSupportedModels()).resolves.toEqual([]);
    expect(h.getQueryFunction).not.toHaveBeenCalled();
    expect(h.spawnEnvs).toHaveLength(0);
    expect(h.queryOptions).toHaveLength(0);
  });

  describe('third-party tier mapping', () => {
    it('drops Anthropic-only ids the provider proxy cannot serve', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306' },
        sdkModels: SDK_LIST_VIA_PROXY,
        tiers: {
          opus: 'gpt-5.6-luna',
          sonnet: 'gpt-5.6-terra',
          haiku: 'gpt-5.5',
        },
      });

      const models = await h.service.getSupportedModels();

      expect(models.map((m) => m.value)).toEqual([
        'default',
        'gpt-5.6-luna',
        'gpt-5.6-terra',
        'gpt-5.5',
      ]);
      expect(models.map((m) => m.displayName)).not.toContain('Fable');
      expect(models.map((m) => m.displayName)).not.toContain(
        'Opus (1M context)',
      );
    });

    it('still collapses tiers that resolve to the same provider model', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306' },
        sdkModels: SDK_LIST_VIA_PROXY,
        tiers: {
          opus: 'gpt-5.4',
          sonnet: 'gpt-5.3-codex',
          haiku: 'gpt-5.4',
        },
      });

      const models = await h.service.getSupportedModels();

      expect(models.map((m) => m.value)).toEqual([
        'default',
        'gpt-5.4',
        'gpt-5.3-codex',
      ]);
    });
  });

  describe('claudeCli auth', () => {
    it('returns the SDK list untouched — Anthropic ids are valid there', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: [
          {
            value: 'opus[1m]',
            displayName: 'Opus (1M context)',
            description: '',
          },
          {
            value: 'claude-fable-5[1m]',
            displayName: 'Fable',
            description: '',
          },
        ],
      });

      const models = await h.service.getSupportedModels();

      expect(models.map((m) => m.value)).toEqual([
        'opus[1m]',
        'claude-fable-5[1m]',
      ]);
    });
  });

  describe('getNativeClaudeModels', () => {
    const PROXY_URL = 'http://127.0.0.1:58306';

    it('spawns the SDK bridge with the proxy env unset even when process.env carries it', async () => {
      const previous = process.env['ANTHROPIC_BASE_URL'];
      process.env['ANTHROPIC_BASE_URL'] = PROXY_URL;
      try {
        const h = makeHarness({
          authMethod: 'thirdParty',
          authEnv: {
            ANTHROPIC_BASE_URL: PROXY_URL,
            ANTHROPIC_AUTH_TOKEN: 'proxy-token',
            ANTHROPIC_DEFAULT_OPUS_MODEL: 'gpt-5.6-luna',
          },
          sdkModels: [
            {
              value: 'opus[1m]',
              displayName: 'Opus (1M context)',
              description: '',
            },
            {
              value: 'claude-fable-5[1m]',
              displayName: 'Fable',
              description: '',
            },
          ],
        });

        const models = await h.service.getNativeClaudeModels();

        expect(models.map((m) => m.displayName)).toEqual([
          'Opus (1M context)',
          'Fable',
        ]);
        expect(h.spawnEnvs).toHaveLength(1);
        expect(h.spawnEnvs[0]['ANTHROPIC_BASE_URL']).toBeUndefined();
        expect(h.spawnEnvs[0]['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
        expect(h.spawnEnvs[0]['ANTHROPIC_DEFAULT_OPUS_MODEL']).toBeUndefined();
      } finally {
        if (previous === undefined) delete process.env['ANTHROPIC_BASE_URL'];
        else process.env['ANTHROPIC_BASE_URL'] = previous;
      }
    });

    it('never applies third-party tier mapping to the native list', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: PROXY_URL },
        sdkModels: [
          { value: 'opus', displayName: 'Claude Opus 4.8', description: '' },
          {
            value: 'sonnet',
            displayName: 'Claude Sonnet 4.6',
            description: '',
          },
        ],
        tiers: { opus: 'gpt-5.6-luna', sonnet: 'gpt-5.6-terra' },
      });

      const models = await h.service.getNativeClaudeModels();

      expect(models.map((m) => m.value)).toEqual(['opus', 'sonnet']);
    });

    it('caches the native list across calls', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: PROXY_URL },
        sdkModels: [
          {
            value: 'opus[1m]',
            displayName: 'Opus (1M context)',
            description: '',
          },
        ],
      });

      await h.service.getNativeClaudeModels();
      await h.service.getNativeClaudeModels();

      expect(h.spawnEnvs).toHaveLength(1);
    });

    it('delegates to the shared cache when the native login is already active', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: [
          {
            value: 'opus[1m]',
            displayName: 'Opus (1M context)',
            description: '',
          },
        ],
      });

      await h.service.getSupportedModels();
      const models = await h.service.getNativeClaudeModels();

      expect(models.map((m) => m.value)).toEqual(['opus[1m]']);
      expect(h.spawnEnvs).toHaveLength(1);
    });
  });

  // -------------------------------------------------------------------------
  // TASK_2026_353 — one spawn per auth identity, and never on the caller's
  // thread. `config:models-list` took 7095 ms on its first call and was asked
  // six more times per boot (tmp/logs/log.log:753, 868, 1195, ...), with the
  // blocking spawn showing as 1803 ms / 1992 ms of `[event-loop] lag`.
  // -------------------------------------------------------------------------
  describe('catalog caching', () => {
    const ONE_MODEL: ModelInfo[] = [
      { value: 'opus[1m]', displayName: 'Opus (1M context)', description: '' },
    ];

    /**
     * An API-key harness that reaches the SDK bridge and caches what it finds.
     *
     * Two constraints, both from `fetchSupportedModelsInternal`: a local base
     * URL makes `fetchApiModels` skip `/v1/models` (no network from a unit
     * spec), and the model id must start with `claude-` or the result is
     * classified as the degraded API-key fallback and deliberately not cached.
     */
    function apiKeyHarnessOpts(apiKey: string) {
      return {
        authMethod: 'apiKey' as const,
        authEnv: {
          ANTHROPIC_API_KEY: apiKey,
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306',
        },
        sdkModels: [
          {
            value: 'claude-sonnet-4-5',
            displayName: 'Sonnet 4.5',
            description: '',
          },
        ],
      };
    }

    it('does not spawn the SDK bridge again for a second call', async () => {
      const h = makeHarness({ authMethod: 'claudeCli', sdkModels: ONE_MODEL });

      const first = await h.service.getSupportedModels();
      const second = await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(1);
      expect(second.map((m) => m.value)).toEqual(first.map((m) => m.value));
    });

    it('coalesces concurrent callers onto one spawn', async () => {
      const h = makeHarness({ authMethod: 'claudeCli', sdkModels: ONE_MODEL });

      await Promise.all([
        h.service.getSupportedModels(),
        h.service.getSupportedModels(),
        h.service.getSupportedModels(),
      ]);

      expect(h.spawnEnvs).toHaveLength(1);
    });

    it('re-fetches when the active auth method changes', async () => {
      const h = makeHarness({ authMethod: 'claudeCli', sdkModels: ONE_MODEL });

      await h.service.getSupportedModels();
      h.setAuthMethod('thirdParty');
      h.authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:58306';
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
    });

    it('re-fetches when the credential changes under the same auth method', async () => {
      const h = makeHarness(apiKeyHarnessOpts('sk-first'));

      await h.service.getSupportedModels();
      h.authEnv.ANTHROPIC_API_KEY = 'sk-second';
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
    });

    it('re-fetches when a tier remap changes under the same provider', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: {
          ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306',
          ANTHROPIC_DEFAULT_OPUS_MODEL: 'gpt-5.6-luna',
        },
        sdkModels: [
          { value: 'opus', displayName: 'gpt-5.6-luna', description: '' },
        ],
        tiers: { opus: 'gpt-5.6-luna' },
      });

      await h.service.getSupportedModels();
      h.authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL = 'gpt-5.7-luna';
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
    });

    it('re-fetches when only the active provider changes', async () => {
      // Two providers can present byte-identical AuthEnvs and still map tiers
      // differently, because `ModelResolver` falls back to the ACTIVE
      // provider's registry `defaultTiers`. An env-only key would let one
      // answer for the other.
      const h = makeHarness({ authMethod: 'claudeCli', sdkModels: ONE_MODEL });

      await h.service.getSupportedModels();
      h.setProviderId('claude-cli');
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
    });

    it('keeps the catalog when the same provider republishes identical values', async () => {
      // A loopback proxy key is never saved, so only the in-memory key counts.
      const h = makeHarness({
        authMethod: 'claudeCli',
        authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:49152' },
        sdkModels: ONE_MODEL,
      });

      await h.service.getSupportedModels();
      h.republish();
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(1);
    });

    it('probes under the newly published entry after a provider switch', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1111' },
        sdkModels: ONE_MODEL,
      });

      await h.service.getSupportedModels();
      h.setProviderId('openrouter');
      h.authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:2222';
      h.republish();
      await h.service.getSupportedModels();

      expect(h.spawnEnvs.map((env) => env['ANTHROPIC_BASE_URL'])).toEqual([
        'http://127.0.0.1:1111',
        'http://127.0.0.1:2222',
      ]);
    });

    it('treats a missing active entry exactly like an empty env', async () => {
      const missing = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: ONE_MODEL,
      });
      missing.setActiveEntryMissing(true);
      const empty = makeHarness({
        authMethod: 'claudeCli',
        authEnv: {},
        sdkModels: ONE_MODEL,
      });

      const fromMissing = await missing.service.getNativeClaudeModels();
      const fromEmpty = await empty.service.getNativeClaudeModels();

      expect(fromMissing).toEqual(fromEmpty);
      expect(missing.spawnEnvs).toEqual(empty.spawnEnvs);
    });

    // Judge round 1, TASK_2026_353. `reconfigureAuthIfChanged` used to call the
    // blanket `clearCache()`, so alternating between two workspaces paid a full
    // multi-second SDK-bridge spawn on every switch back.
    it('serves a provider revisited after a switch away — A → B → A is two fetches', async () => {
      const h = makeHarness({
        authMethod: 'thirdParty',
        authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:1111' },
        sdkModels: [
          { value: 'sonnet', displayName: 'Provider A', description: '' },
        ],
        tiers: { sonnet: 'model-a' },
      });

      // Workspace A.
      await h.service.getSupportedModels();

      // Switch to workspace B: a different provider on a different proxy port,
      // exactly what `reconfigureAuthIfChanged` reacts to.
      h.setProviderId('openrouter');
      h.authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:2222';
      // Every configure publishes to the active view and bumps its revision.
      h.republish();
      h.service.invalidateForAuthChange();
      await h.service.getSupportedModels();

      // Back to workspace A. Its catalog was never evicted.
      h.setProviderId('anthropic');
      h.authEnv.ANTHROPIC_BASE_URL = 'http://127.0.0.1:1111';
      h.republish();
      h.service.invalidateForAuthChange();
      const back = await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
      expect(back.map((m) => m.value)).toEqual(['model-a']);
    });

    it('re-fetches after clearCache()', async () => {
      const h = makeHarness({ authMethod: 'claudeCli', sdkModels: ONE_MODEL });

      await h.service.getSupportedModels();
      h.service.clearCache();
      await h.service.getSupportedModels();

      expect(h.spawnEnvs).toHaveLength(2);
    });

    it('reports hasCachedModels() per auth identity, not globally', async () => {
      const h = makeHarness(apiKeyHarnessOpts('sk-first'));

      expect(h.service.hasCachedModels()).toBe(false);
      await h.service.getSupportedModels();
      expect(h.service.hasCachedModels()).toBe(true);

      h.authEnv.ANTHROPIC_API_KEY = 'sk-second';
      expect(h.service.hasCachedModels()).toBe(false);
    });

    it('reports no applicable catalog for a session env on another endpoint', async () => {
      const h = makeHarness(apiKeyHarnessOpts('sk-first'));
      await h.service.getSupportedModels();

      // Same endpoint as the global auth (normalized): the catalog applies.
      expect(
        h.service.hasCachedModels({
          ANTHROPIC_BASE_URL: 'HTTP://127.0.0.1:58306/',
        }),
      ).toBe(true);
      // A workspace/profile on another provider (e.g. Z.AI while the global
      // catalog is Anthropic-proxy) must not be checked against it.
      expect(
        h.service.hasCachedModels({
          ANTHROPIC_BASE_URL: 'https://api.z.ai/api/anthropic',
        }),
      ).toBe(false);
    });
  });

  describe('off-thread bridge spawn', () => {
    it('hands the SDK a spawnClaudeCodeProcess backed by OffThreadProcessSpawner', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: [
          { value: 'sonnet', displayName: 'Sonnet', description: '' },
        ],
      });

      await h.service.getSupportedModels();

      const spawner = h.queryOptions[0]?.spawnClaudeCodeProcess;
      expect(typeof spawner).toBe('function');

      const spawnOptions = {
        command: 'claude',
        args: ['--print'],
        cwd: '/home/testuser',
        env: {},
        signal: new AbortController().signal,
      } as unknown as SpawnOptions;
      spawner?.(spawnOptions);

      expect(h.offThreadSpawns).toEqual([spawnOptions]);
    });
  });

  describe('capability isolation (TASK_2026_560, C5)', () => {
    it('probes with strict MCP config, no MCP servers and no skills', async () => {
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: [
          { value: 'sonnet', displayName: 'Sonnet', description: '' },
        ],
      });

      await h.service.getSupportedModels();

      expect(h.queryOptions).toHaveLength(1);
      expect(h.queryOptions[0]).toMatchObject({
        strictMcpConfig: true,
        mcpServers: {},
        skills: [],
      });
    });
  });
});

// ===========================================================================
// Cross-boot catalog persistence — TASK_2026_383 Batch 11.1.
//
// The in-memory map only covers repeats within one boot, so the FIRST
// `config:models-list` of every launch paid a full SDK-bridge spawn (1175 ms
// median). These specs pin the memo, its fingerprint keying, and its refusal
// to trust a corrupt entry.
// ===========================================================================
describe('SdkModelService — persisted catalog', () => {
  const MODELS: ModelInfo[] = [
    { value: 'opus', displayName: 'Opus', description: '' },
    { value: 'sonnet', displayName: 'Sonnet', description: '' },
  ];

  it('answers the first call of a second boot without spawning the SDK bridge', async () => {
    const state = new Map<string, unknown>();

    const first = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await first.service.getSupportedModels();
    expect(first.spawnEnvs).toHaveLength(1);

    // A fresh service over the same storage is the next launch.
    const second = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    const models = await second.service.getSupportedModels();

    expect(second.spawnEnvs).toHaveLength(0);
    expect(models.map((m) => m.value)).toEqual(['opus', 'sonnet']);
  });

  it('restores resolvedModel from a saved catalog', async () => {
    const state = new Map<string, unknown>();
    const rows = [{ ...MODELS[0], resolvedModel: 'claude-opus-5' }];
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: rows,
      state,
    }).service.getSupportedModels();
    const second = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: rows,
      state,
    });
    expect((await second.service.getSupportedModels())[0].resolvedModel).toBe(
      'claude-opus-5',
    );
    expect(second.spawnEnvs).toHaveLength(0);
  });

  it('keeps an ephemeral loopback catalog in memory without saving it', async () => {
    const h = makeHarness({
      authMethod: 'claudeCli',
      authEnv: { ANTHROPIC_BASE_URL: 'http://127.0.0.1:49152' },
      sdkModels: MODELS,
    });
    expect(await h.service.getSupportedModels()).toEqual(MODELS);
    expect(await h.service.getSupportedModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(1);
    expect(h.state.has('ptah.sdk.modelCatalog')).toBe(false);
  });

  it.each(['http://127.0.0.1:11434', 'http://localhost:11434'])(
    'persists and restores the fixed Ollama endpoint %s',
    async (baseUrl) => {
      const state = new Map<string, unknown>();
      const authEnv = { ANTHROPIC_BASE_URL: baseUrl };
      await makeHarness({
        authMethod: 'claudeCli',
        authEnv,
        sdkModels: MODELS,
        state,
      }).service.getSupportedModels();
      const second = makeHarness({
        authMethod: 'claudeCli',
        authEnv,
        sdkModels: MODELS,
        state,
      });
      expect(await second.service.getSupportedModels()).toEqual(MODELS);
      expect(second.spawnEnvs).toHaveLength(0);
    },
  );

  it('removes old dead keys on the next good persist and keeps good keys', async () => {
    const state = new Map<string, unknown>();
    state.set('ptah.sdk.modelCatalog', {
      'method=claudeCli|provider=old|ANTHROPIC_BASE_URL=http://127.0.0.1:49152':
        MODELS,
      'method=claudeCli|provider=ollama|ANTHROPIC_BASE_URL=http://127.0.0.1:11434':
        MODELS,
    });
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();
    const keys = Object.keys(
      state.get('ptah.sdk.modelCatalog') as Record<string, unknown>,
    );
    expect(keys).toHaveLength(2);
    expect(keys.some((key) => key.includes(':49152'))).toBe(false);
    expect(keys.some((key) => key.includes(':11434'))).toBe(true);
  });

  it('keys the saved catalog without the per-process view revision', async () => {
    const state = new Map<string, unknown>();
    const authEnv = { ANTHROPIC_BASE_URL: 'https://api.example.com' };
    await makeHarness({
      authMethod: 'claudeCli',
      authEnv,
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();
    const keys = Object.keys(
      state.get('ptah.sdk.modelCatalog') as Record<string, unknown>,
    );
    expect(keys.some((key) => key.includes('rev='))).toBe(false);

    const second = makeHarness({
      authMethod: 'claudeCli',
      authEnv,
      sdkModels: MODELS,
      state,
    });
    second.republish();
    second.republish();
    expect(await second.service.getSupportedModels()).toEqual(MODELS);
    expect(second.spawnEnvs).toHaveLength(0);
  });

  it('persists and restores a non-loopback provider endpoint', async () => {
    const state = new Map<string, unknown>();
    const authEnv = { ANTHROPIC_BASE_URL: 'https://api.example.com' };
    await makeHarness({
      authMethod: 'claudeCli',
      authEnv,
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();
    const second = makeHarness({
      authMethod: 'claudeCli',
      authEnv,
      sdkModels: MODELS,
      state,
    });
    expect(await second.service.getSupportedModels()).toEqual(MODELS);
    expect(second.spawnEnvs).toHaveLength(0);
  });

  it('does not let one auth identity answer for another', async () => {
    const state = new Map<string, unknown>();

    const first = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await first.service.getSupportedModels();

    // Different credential => different fingerprint => a miss by construction.
    const second = makeHarness({
      authMethod: 'apiKey',
      authEnv: { ANTHROPIC_API_KEY: 'sk-different' },
      sdkModels: MODELS,
      state,
    });
    second.setProviderId('other-provider');
    // An API-key identity first asks /v1/models. Answer it locally: a real
    // request to api.anthropic.com waits up to its own 5 s abort, the same
    // as Jest's default test timeout, so a slow network failed this test.
    const fetchSpy = jest
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(new Response(null, { status: 401 }));
    try {
      await second.service.getSupportedModels().catch(() => undefined);
      expect(fetchSpy).toHaveBeenCalledTimes(1);
    } finally {
      fetchSpy.mockRestore();
    }

    expect(
      second.spawnEnvs.length + second.offThreadSpawns.length,
    ).toBeGreaterThan(0);
  });

  it('ignores a corrupt persisted entry instead of repairing it', async () => {
    const state = new Map<string, unknown>();
    const seeded = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await seeded.service.getSupportedModels();

    // Corrupt every entry in place, keeping the store's own shape intact.
    const store = state.get('ptah.sdk.modelCatalog') as Record<string, unknown>;
    for (const key of Object.keys(store)) store[key] = [{ value: 42 }];

    const next = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    const models = await next.service.getSupportedModels();

    // Fetched, not served from the corrupt entry.
    expect(next.spawnEnvs).toHaveLength(1);
    expect(models.map((m) => m.value)).toEqual(['opus', 'sonnet']);
  });

  it('drops the persisted copy on clearCache()', async () => {
    const state = new Map<string, unknown>();
    const h = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await h.service.getSupportedModels();
    expect(state.has('ptah.sdk.modelCatalog')).toBe(true);

    h.service.clearCache();

    expect(state.has('ptah.sdk.modelCatalog')).toBe(false);
  });

  it('keeps the persisted copy across an auth change', async () => {
    const state = new Map<string, unknown>();
    const h = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await h.service.getSupportedModels();

    // Per-identity keying already isolates the catalogs; wiping them on every
    // provider switch is the A -> B -> A defect TASK_2026_353 removed.
    h.service.invalidateForAuthChange();

    expect(state.has('ptah.sdk.modelCatalog')).toBe(true);
  });
});

describe('SdkModelService — persisted catalog record and live reads', () => {
  const MODELS: ModelInfo[] = [
    { value: 'opus', displayName: 'Opus', description: '' },
  ];
  const DAY_MS = 24 * 60 * 60 * 1000;

  afterEach(() => jest.restoreAllMocks());

  /** The one saved entry of a store that holds exactly one key. */
  function onlyEntry(state: Map<string, unknown>): Record<string, unknown> {
    const store = state.get('ptah.sdk.modelCatalog') as Record<string, unknown>;
    const values = Object.values(store);
    expect(values).toHaveLength(1);
    return values[0] as Record<string, unknown>;
  }

  it('stamps each saved entry with schema 2, origin live and savedAt', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const h = makeHarness({ authMethod: 'claudeCli', sdkModels: MODELS });
    await h.service.getSupportedModels();
    expect(onlyEntry(h.state)).toEqual({
      schema: 2,
      origin: 'live',
      savedAt: 1_700_000_000_000,
      models: MODELS,
    });
  });

  it('ignores an unstamped entry written by an older release', async () => {
    const state = new Map<string, unknown>();
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();
    const store = state.get('ptah.sdk.modelCatalog') as Record<string, unknown>;
    for (const key of Object.keys(store)) store[key] = MODELS;

    const next = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await next.service.getSupportedModels();
    expect(next.spawnEnvs).toHaveLength(1);
  });

  it.each([
    { origin: 'static', schema: 2 },
    { origin: 'live', schema: 1 },
  ])(
    'ignores an entry with origin $origin and schema $schema',
    async (stamp) => {
      const state = new Map<string, unknown>();
      await makeHarness({
        authMethod: 'claudeCli',
        sdkModels: MODELS,
        state,
      }).service.getSupportedModels();
      Object.assign(onlyEntry(state), stamp);

      const next = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: MODELS,
        state,
      });
      await next.service.getSupportedModels();
      expect(next.spawnEnvs).toHaveLength(1);
    },
  );

  it('serves an entry up to 30 days old and ignores an older one', async () => {
    const savedAt = 1_700_000_000_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(savedAt);
    const state = new Map<string, unknown>();
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();

    now.mockReturnValue(savedAt + 30 * DAY_MS);
    const within = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    expect(await within.service.getSupportedModels()).toEqual(MODELS);
    expect(within.spawnEnvs).toHaveLength(0);
    within.service.clearCache();

    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();
    now.mockReturnValue(savedAt + 30 * DAY_MS + 30 * DAY_MS + 1);
    const tooOld = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    await tooOld.service.getSupportedModels();
    expect(tooOld.spawnEnvs).toHaveLength(1);
  });

  it('getLiveSupportedModels fetches instead of answering from restored rows', async () => {
    const state = new Map<string, unknown>();
    const saved: ModelInfo[] = [
      { value: 'old', displayName: 'Old', description: '' },
    ];
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: saved,
      state,
    }).service.getSupportedModels();

    const h = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    });
    expect(await h.service.getSupportedModels()).toEqual(saved);
    expect(h.spawnEnvs).toHaveLength(0);

    expect(await h.service.getLiveSupportedModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(1);
    // Fetched live this boot: served from memory, no second spawn.
    expect(await h.service.getLiveSupportedModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(1);
  });

  it('getLiveSupportedModels answers [] (not the restored rows) when the live fetch fails', async () => {
    const state = new Map<string, unknown>();
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();

    const h = makeHarness({ authMethod: 'claudeCli', sdkModels: [], state });
    expect(await h.service.getSupportedModels()).toEqual(MODELS);
    expect(await h.service.getLiveSupportedModels()).toEqual([]);
  });

  it('getLiveNativeClaudeModels fetches instead of answering from the restored native entry', async () => {
    const authEnv = { ANTHROPIC_BASE_URL: 'http://127.0.0.1:58306' };
    const state = new Map<string, unknown>();
    const saved: ModelInfo[] = [
      { value: 'old', displayName: 'Old', description: '' },
    ];
    await makeHarness({
      authMethod: 'thirdParty',
      authEnv,
      sdkModels: saved,
      state,
    }).service.getNativeClaudeModels();

    const h = makeHarness({
      authMethod: 'thirdParty',
      authEnv,
      sdkModels: MODELS,
      state,
    });
    expect(await h.service.getNativeClaudeModels()).toEqual(saved);
    expect(h.spawnEnvs).toHaveLength(0);
    expect(await h.service.getLiveNativeClaudeModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(1);
  });

  it('serves the revalidated entry to the live read without a second spawn', async () => {
    jest.useFakeTimers();
    try {
      const state = new Map<string, unknown>();
      await makeHarness({
        authMethod: 'claudeCli',
        sdkModels: MODELS,
        state,
      }).service.getSupportedModels();
      const h = makeHarness({
        authMethod: 'claudeCli',
        sdkModels: MODELS,
        state,
      });
      await h.service.getSupportedModels();
      await jest.advanceTimersByTimeAsync(10_000);
      expect(h.spawnEnvs).toHaveLength(1);
      expect(await h.service.getLiveSupportedModels()).toEqual(MODELS);
      expect(h.spawnEnvs).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('SdkModelService — background catalog revalidation', () => {
  const saved: ModelInfo[] = [
    { value: 'opus', displayName: 'Opus', description: '' },
  ];
  const fresh: ModelInfo[] = [
    { value: 'fable', displayName: 'Fable', description: '' },
  ];

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  async function boot(models: ModelInfo[] = saved) {
    const state = new Map<string, unknown>();
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: saved,
      state,
    }).service.getSupportedModels();
    const h = makeHarness({
      authMethod: 'claudeCli',
      sdkModels: models,
      state,
    });
    return h;
  }

  it('returns persisted rows immediately and schedules one probe', async () => {
    const h = await boot(fresh);
    expect(await h.service.getSupportedModels()).toEqual(saved);
    expect(await h.service.getSupportedModels()).toEqual(saved);
    expect(h.spawnEnvs).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.spawnEnvs).toHaveLength(1);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.spawnEnvs).toHaveLength(1);
  });

  it('schedules the probe when hasCachedModels() restores the rows', async () => {
    const h = await boot(fresh);
    expect(h.service.hasCachedModels()).toBe(true);
    expect(await h.service.getSupportedModels()).toEqual(saved);
    expect(h.spawnEnvs).toHaveLength(0);
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.spawnEnvs).toHaveLength(1);
    expect(await h.service.getSupportedModels()).toEqual(fresh);
  });

  it('replaces the memory and persisted catalog when rows change', async () => {
    const h = await boot(fresh);
    await h.service.getSupportedModels();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await h.service.getSupportedModels()).toEqual(fresh);
    expect(JSON.stringify(h.state.get('ptah.sdk.modelCatalog'))).toContain(
      'fable',
    );
  });

  it('does not rewrite an equal catalog', async () => {
    const h = await boot();
    const before = h.state.get('ptah.sdk.modelCatalog');
    await h.service.getSupportedModels();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.state.get('ptah.sdk.modelCatalog')).toBe(before);
  });

  it('treats live-only SDK fields as unchanged without a write', async () => {
    const live = [{ ...saved[0], futureSdkField: 'extra' }];
    const h = await boot(live);
    const write = jest.spyOn(h.state, 'set');
    await h.service.getSupportedModels();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(write).not.toHaveBeenCalled();
    expect(h.logDebug).toHaveBeenCalledWith(
      '[SdkModelService] Revalidated model catalog unchanged',
    );
    expect(h.logInfo).not.toHaveBeenCalledWith(
      '[SdkModelService] Revalidated model catalog changed',
      expect.anything(),
    );
  });

  it.each([
    { live: [{ ...saved[0], resolvedModel: 'claude-opus-5' }] },
    { live: [{ ...saved[0], displayName: 'Opus Updated' }] },
  ])('replaces and persists a changed persisted field', async ({ live }) => {
    const h = await boot(live);
    const write = jest.spyOn(h.state, 'set');
    await h.service.getSupportedModels();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(await h.service.getSupportedModels()).toEqual(live);
    expect(write).toHaveBeenCalledTimes(1);
    expect(h.logInfo).toHaveBeenCalledWith(
      '[SdkModelService] Revalidated model catalog changed',
      expect.anything(),
    );
  });

  it('retains saved rows after an empty or failed probe', async () => {
    for (const models of [[], saved]) {
      const h = await boot(models);
      await h.service.getSupportedModels();
      if (models.length)
        h.getQueryFunction.mockRejectedValueOnce(new Error('offline'));
      await jest.advanceTimersByTimeAsync(10_000);
      expect(await h.service.getSupportedModels()).toEqual(saved);
    }
  });

  it('cancels a queued probe when cleared', async () => {
    const h = await boot(fresh);
    await h.service.getSupportedModels();
    h.service.clearCache();
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.spawnEnvs).toHaveLength(0);
  });

  it('skips a probe when auth changes before it runs', async () => {
    const h = await boot(fresh);
    await h.service.getSupportedModels();
    h.setProviderId('other-provider');
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.spawnEnvs).toHaveLength(0);
    expect(JSON.stringify(h.state.get('ptah.sdk.modelCatalog'))).not.toContain(
      'fable',
    );
  });

  it('logs a revalidation failure instead of rejecting when the auth resolver throws', async () => {
    // The timer call site drops the returned promise
    // (`void this.revalidateCatalog(key)`), so a throw from the
    // auth-fingerprint guard OUTSIDE the try would be an unhandled rejection.
    // Inside the try it is just a failed refresh: one warn line, and the
    // saved rows stay where the restore left them.
    const h = await boot(fresh);
    await h.service.getSupportedModels();
    h.setAuthResolverError(new Error('settings store unreadable'));
    await jest.advanceTimersByTimeAsync(10_000);
    expect(h.logWarn).toHaveBeenCalledWith(
      '[SdkModelService] Model catalog revalidation failed',
      expect.objectContaining({ error: 'settings store unreadable' }),
    );
    h.setAuthResolverError(undefined);
    expect(await h.service.getSupportedModels()).toEqual(saved);
  });

  it('keeps the saved catalog when the probe degrades to API-key tier slots', async () => {
    // The revalidation runs `fetchSupportedModelsInternal(key, false)`, whose
    // persist guard exists so a degraded API-key fallback (the SDK tier
    // slots, whose values do not start with `claude-`) is never cached. With
    // `persist === false` that guard is bypassed, and a non-empty result would
    // replace a good restored catalog in memory AND in the persisted store.
    // The degraded result must be discarded on that path: an empty result is
    // ignored by `revalidateCatalog`.
    const state = new Map<string, unknown>();
    const restored: ModelInfo[] = [
      {
        value: 'claude-sonnet-4-5',
        displayName: 'Sonnet 4.5',
        description: '',
      },
    ];
    // Boot with a good API-key catalog: no credentials in the env, so
    // `/v1/models` yields nothing and the SDK list (claude- ids) is kept.
    await makeHarness({
      authMethod: 'apiKey',
      sdkModels: restored,
      state,
    }).service.getSupportedModels();

    // Second boot: the same identity now sees the SDK degrade to bare tier
    // slots. The restored catalog must survive the revalidation probe.
    const h = makeHarness({
      authMethod: 'apiKey',
      sdkModels: [
        { value: 'opus', displayName: 'Opus', description: '' },
        { value: 'sonnet', displayName: 'Sonnet', description: '' },
      ],
      state,
    });
    expect(await h.service.getSupportedModels()).toEqual(restored);

    await jest.advanceTimersByTimeAsync(10_000);

    expect(await h.service.getSupportedModels()).toEqual(restored);
    expect(JSON.stringify(h.state.get('ptah.sdk.modelCatalog'))).toContain(
      'claude-sonnet-4-5',
    );
    expect(JSON.stringify(h.state.get('ptah.sdk.modelCatalog'))).not.toContain(
      '"value":"opus"',
    );
    expect(h.logInfo).not.toHaveBeenCalledWith(
      '[SdkModelService] Revalidated model catalog changed',
      expect.anything(),
    );
    expect(h.logWarn).toHaveBeenCalledWith(
      '[SdkModelService] Discarding the degraded API-key fallback on the revalidation path',
      { authMethod: 'apiKey' },
    );
  });
});

describe('SdkModelService — getLiveApiModels', () => {
  const realFetch = global.fetch;
  afterEach(() => {
    global.fetch = realFetch;
  });

  function withFetch(impl: () => Promise<Response>): jest.Mock {
    const mock = jest.fn(impl);
    global.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  function apiKeyHarness(): Harness {
    return makeHarness({
      authMethod: 'apiKey',
      authEnv: { ANTHROPIC_API_KEY: 'fixture-key' },
      sdkModels: [],
    });
  }

  it.each([
    [401, 'auth-rejected'],
    [403, 'auth-rejected'],
    [500, 'http-error'],
  ] as const)('maps HTTP %s to %s', async (status, reason) => {
    withFetch(async () => new Response('{}', { status }));
    await expect(apiKeyHarness().service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason,
    });
  });

  it('maps a connection failure to network and a timeout to timeout', async () => {
    const h = apiKeyHarness();
    withFetch(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(h.service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'network',
    });
    withFetch(async () => {
      throw new DOMException('The operation timed out.', 'TimeoutError');
    });
    await expect(h.service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'timeout',
    });
  });

  it('maps a body without data to bad-response and no Claude rows to empty', async () => {
    const h = apiKeyHarness();
    withFetch(async () => new Response('{"nope":1}', { status: 200 }));
    await expect(h.service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'bad-response',
    });
    withFetch(
      async () =>
        new Response('{"data":[{"id":"other-model"}]}', { status: 200 }),
    );
    await expect(h.service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'empty',
    });
  });

  it('returns the Claude rows of a good response', async () => {
    withFetch(
      async () =>
        new Response(
          '{"data":[{"id":"claude-opus-9","display_name":"Opus 9"}]}',
          { status: 200 },
        ),
    );
    await expect(apiKeyHarness().service.getLiveApiModels()).resolves.toEqual({
      ok: true,
      models: [
        { value: 'claude-opus-9', displayName: 'Opus 9', description: '' },
      ],
    });
  });

  it('reports no-key without calling /v1/models when no credential is set', async () => {
    const fetchMock = withFetch(async () => new Response('{}'));
    const h = makeHarness({ authMethod: 'apiKey', sdkModels: [] });
    await expect(h.service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'no-key',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('SdkModelService — CodeRabbit round 1 (PR #1478)', () => {
  const realFetch = global.fetch;
  const MODELS: ModelInfo[] = [
    { value: 'opus', displayName: 'Opus', description: '' },
  ];
  const HOUR_MS = 60 * 60 * 1000;
  const DAY_MS = 24 * HOUR_MS;

  afterEach(() => {
    global.fetch = realFetch;
    jest.restoreAllMocks();
  });

  function withFetch(
    impl: (url: string) => Promise<Response>,
  ): jest.Mock<Promise<Response>, [string]> {
    const mock = jest.fn(impl);
    global.fetch = mock as unknown as typeof fetch;
    return mock;
  }

  function apiKeyHarness(): Harness {
    return makeHarness({
      authMethod: 'apiKey',
      authEnv: { ANTHROPIC_API_KEY: 'fixture-key' },
      sdkModels: [],
    });
  }

  const page = (body: unknown): Response =>
    new Response(JSON.stringify(body), { status: 200 });

  it('/v1/models follows has_more with after_id and returns every page', async () => {
    const fetchMock = withFetch(async (url) =>
      url.includes('after_id=')
        ? page({ data: [{ id: 'claude-b' }], has_more: false })
        : page({
            data: [{ id: 'claude-a' }],
            has_more: true,
            last_id: 'claude-a',
          }),
    );
    const read = await apiKeyHarness().service.getLiveApiModels();
    expect(read).toEqual({
      ok: true,
      models: [
        { value: 'claude-a', displayName: 'claude-a', description: '' },
        { value: 'claude-b', displayName: 'claude-b', description: '' },
      ],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][0]).toBe(
      'https://api.anthropic.com/v1/models?limit=100&after_id=claude-a',
    );
  });

  it.each([
    ['an empty cursor', ''],
    ['a repeated cursor', 'claude-a'],
  ])('/v1/models rejects %s as bad-response', async (_label, next) => {
    let call = 0;
    withFetch(async () =>
      call++ === 0
        ? page({
            data: [{ id: 'claude-a' }],
            has_more: true,
            last_id: 'claude-a',
          })
        : page({ data: [{ id: 'claude-b' }], has_more: true, last_id: next }),
    );
    await expect(apiKeyHarness().service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'bad-response',
    });
  });

  it('/v1/models classifies a JSON null body as bad-response, not network', async () => {
    withFetch(async () => new Response('null', { status: 200 }));
    await expect(apiKeyHarness().service.getLiveApiModels()).resolves.toEqual({
      ok: false,
      reason: 'bad-response',
    });
  });

  it('/v1/models keeps only string metadata', async () => {
    withFetch(async () =>
      page({ data: [{ id: 'claude-test', display_name: 17, created_at: 5 }] }),
    );
    await expect(apiKeyHarness().service.getLiveApiModels()).resolves.toEqual({
      ok: true,
      models: [
        { value: 'claude-test', displayName: 'claude-test', description: '' },
      ],
    });
  });

  it('a /v1/models response that lands after an auth change is not cached', async () => {
    const h = apiKeyHarness();
    let release: (r: Response) => void = () => undefined;
    const fetchMock = withFetch(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const first = h.service.getLiveApiModels();
    await Promise.resolve();
    h.service.invalidateForAuthChange();
    release(page({ data: [{ id: 'claude-old-account' }] }));
    await first;

    fetchMock.mockImplementation(async () =>
      page({ data: [{ id: 'claude-new-account' }] }),
    );
    const second = await h.service.getLiveApiModels();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(second).toEqual({
      ok: true,
      models: [
        {
          value: 'claude-new-account',
          displayName: 'claude-new-account',
          description: '',
        },
      ],
    });
  });

  it('a live read refetches a memory entry older than the live-read limit', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
    const h = makeHarness({ authMethod: 'claudeCli', sdkModels: MODELS });
    await h.service.getLiveSupportedModels();
    expect(h.spawnEnvs).toHaveLength(1);
    now.mockReturnValue(1_700_000_000_000 + HOUR_MS / 2);
    await h.service.getLiveSupportedModels();
    expect(h.spawnEnvs).toHaveLength(1);
    now.mockReturnValue(1_700_000_000_000 + 2 * HOUR_MS);
    await h.service.getLiveSupportedModels();
    expect(h.spawnEnvs).toHaveLength(2);
  });

  it('a restored entry expires in memory once it passes the 30-day limit', async () => {
    const savedAt = 1_700_000_000_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(savedAt);
    const state = new Map<string, unknown>();
    await makeHarness({
      authMethod: 'claudeCli',
      sdkModels: MODELS,
      state,
    }).service.getSupportedModels();

    now.mockReturnValue(savedAt + 30 * DAY_MS - HOUR_MS);
    const h = makeHarness({ authMethod: 'claudeCli', sdkModels: [], state });
    expect(await h.service.getSupportedModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(0);

    now.mockReturnValue(savedAt + 30 * DAY_MS + HOUR_MS);
    expect(h.service.hasCachedModels()).toBe(false);
    expect(await h.service.getSupportedModels()).toEqual([]);
    expect(h.spawnEnvs).toHaveLength(1);
    // Cancels the revalidation the restore scheduled.
    h.service.clearCache();
  });

  it('a live read probes with the env its cache key was taken from', async () => {
    const h = makeHarness({ authMethod: 'claudeCli', sdkModels: MODELS });
    const read = h.service.getLiveSupportedModels();
    // A workspace switch mutates the shared env while the probe starts.
    h.authEnv.ANTHROPIC_BASE_URL = 'https://other.example';
    // The identity moved: the caller gets nothing to publish.
    expect(await read).toEqual([]);
    expect(h.spawnEnvs[0]?.['ANTHROPIC_BASE_URL']).toBeUndefined();
    // The first identity's catalog was cached under its own key.
    delete h.authEnv.ANTHROPIC_BASE_URL;
    expect(await h.service.getLiveSupportedModels()).toEqual(MODELS);
    expect(h.spawnEnvs).toHaveLength(1);
  });
});
