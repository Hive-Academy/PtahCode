/**
 * ProviderModelsService — unit specs for scope-aware tier mappings.
 *
 * Behavioural contracts locked in here:
 *
 *   - `setModelTier(p, tier, modelId, 'mainAgent')`:
 *     - Persists to the scoped config key (`provider.<p>.mainAgent.modelTier.<tier>`)
 *     - Writes to `process.env[envVar]`
 *     - Writes to the service's `tierEnv[envVar]`
 *
 *   - `setModelTier(p, tier, modelId, 'cliAgent')`:
 *     - Persists to the scoped config key (`provider.<p>.cliAgent.modelTier.<tier>`)
 *     - Does NOT touch `process.env[envVar]`
 *     - Does NOT touch the service's `tierEnv[envVar]`
 *
 *   - `getModelTiers(p, 'mainAgent')` reads from the mainAgent scoped key.
 *     Falls back to the legacy unscoped key (`provider.<p>.modelTier.<tier>`)
 *     for backward-compatibility — no migration writes.
 *
 *   - `getModelTiers(p, 'cliAgent')` reads from the cliAgent scoped key ONLY.
 *     Does NOT fall back to legacy keys.
 *
 *   - `clearModelTier(p, tier, 'mainAgent')`:
 *     - Clears the scoped config key
 *     - Removes tierEnv[envVar]
 *
 *   - `clearModelTier(p, tier, 'cliAgent')`:
 *     - Clears the scoped config key
 *     - Does NOT remove tierEnv[envVar]
 *
 * Source-under-test:
 *   `libs/backend/agent-sdk/src/lib/provider-models.service.ts`
 */

import 'reflect-metadata';
import axios from 'axios';

import {
  createMockConfigManager,
  type MockConfigManager,
} from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  getAnthropicProvider,
  setCustomProviderEntries,
  clearCustomProviderEntries,
  getPtahCliLaneProvider,
  getDiscoveredContextWindow,
  type AuthEnv,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';

import {
  ProviderModelsService,
  credentialFingerprint,
} from './provider-models.service';
import { ModelListError } from './model-list-error';
import { ActiveProviderResolver } from './auth/active-provider-resolver';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';

function makeActiveProviderResolver(
  values: Record<string, unknown>,
): ActiveProviderResolver {
  const scope = {
    read: <T>(key: string): T | undefined => values[key] as T | undefined,
    isStored: (key: string): boolean => values[key] !== undefined,
  } as unknown as WorkspaceScopeResolver;
  return new ActiveProviderResolver(scope);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const PROVIDER = 'z-ai';

/** A persisted catalog record in the versioned shape `persistCatalog` writes. */
function liveCatalog(
  models: readonly unknown[],
  timestamp: number | null = Date.now(),
): Record<string, unknown> {
  return {
    schema: 2,
    origin: 'live',
    models,
    ...(timestamp !== null && { timestamp }),
  };
}

describe('Anthropic API lane catalog and tiers', () => {
  it('lists nothing without a key: unavailable with no-key', async () => {
    const { service } = makeService({});
    const result = await service.fetchModels('anthropic-api', null);
    expect(result).toEqual({
      models: [],
      totalCount: 0,
      source: 'unavailable',
      failureReason: 'no-key',
    });
    expect(getAnthropicProvider('anthropic-api')).toBeUndefined();
  });

  it.each([
    [undefined, 'http://127.0.0.1:8888/v1/models'],
    ['http://127.0.0.1:9000/', 'http://127.0.0.1:9000/v1/models'],
    ['http://localhost:9000/v1', 'http://localhost:9000/v1/models'],
  ])(
    'reads the Unsloth models from the chat address (%s)',
    async (set, url) => {
      const get = jest
        .spyOn(axios, 'get')
        .mockResolvedValue({ data: { data: [{ id: 'local' }] } });
      try {
        const { service } = makeService({
          configValues: { 'provider.unsloth-studio.baseUrl': set },
        });
        await service.fetchModels('unsloth-studio', 'sk-test');
        expect(get.mock.calls.map(([address]) => address)).toEqual([url]);
        expect(get.mock.calls[0][1]).toMatchObject({
          maxRedirects: 0,
          proxy: false,
        });
      } finally {
        get.mockRestore();
      }
    },
  );

  it.each([
    'http://models.example.test:8888',
    'http://127.0.0.1.example.test:8888',
    'http://127.0.0.1:8888@models.example.test',
    'not an address',
  ])('never sends the Unsloth key for a model list to %s', async (set) => {
    const get = jest.spyOn(axios, 'get');
    try {
      const { service } = makeService({
        configValues: { 'provider.unsloth-studio.baseUrl': set },
      });
      expect(
        await service.fetchModels('unsloth-studio', 'sk-test'),
      ).toMatchObject({ models: [], failureReason: 'no-live-source' });
      expect(get).not.toHaveBeenCalled();
    } finally {
      get.mockRestore();
    }
  });

  it('never answers with the models of another Unsloth server', async () => {
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValueOnce({ data: { data: [{ id: 'server-a' }] } })
      .mockRejectedValue(new Error('offline'));
    try {
      const { service, config } = makeService({});
      const ids = async () =>
        (await service.fetchModels('unsloth-studio', 'sk-test')).models.map(
          ({ id }) => id,
        );
      expect(await ids()).toEqual(['server-a']);
      expect(service.getCachedModelIds('unsloth-studio')).toEqual(['server-a']);

      await config.set(
        'provider.unsloth-studio.baseUrl',
        'http://127.0.0.1:9000',
      );
      expect(service.getCachedModelIds('unsloth-studio') ?? []).toEqual([]);
      // Neither the warm list nor the saved one belongs to this server.
      expect(await ids()).toEqual([]);

      await config.set('provider.unsloth-studio.baseUrl', undefined);
      expect(await ids()).toEqual(['server-a']);
      expect(service.getCachedModelIds('unsloth-studio')).toEqual(['server-a']);
    } finally {
      get.mockRestore();
    }
  });

  it('preserves a custom loopback provider versioned models endpoint', async () => {
    const id = 'custom-local';
    const baseUrl = 'http://127.0.0.1:8000/v1';
    const modelsEndpoint = baseUrl + '/models';
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValue({ data: { data: [{ id: 'local' }] } });
    try {
      setCustomProviderEntries([
        {
          id,
          name: 'Custom Local',
          lane: 'openai',
          baseUrl,
          modelsEndpoint,
          authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
          keyPrefix: '',
          helpUrl: '',
        },
      ]);
      const { service } = makeService({
        configValues: { [`provider.${id}.baseUrl`]: baseUrl },
      });
      await service.fetchModels(id, 'sk-test');
      expect(get.mock.calls.map(([url]) => url)).toEqual([modelsEndpoint]);
    } finally {
      clearCustomProviderEntries();
      get.mockRestore();
    }
  });

  it('keeps the list of the new Unsloth address when the old one answers late', async () => {
    let answerA!: (reply: object) => void;
    const get = jest
      .spyOn(axios, 'get')
      .mockReturnValueOnce(new Promise((resolve) => (answerA = resolve)))
      .mockResolvedValueOnce({ data: { data: [{ id: 'server-b' }] } });
    try {
      const { service, config } = makeService({});
      const late = service.fetchModels('unsloth-studio', 'sk-test');
      await config.set(
        'provider.unsloth-studio.baseUrl',
        'http://127.0.0.1:9000',
      );
      await expect(
        service.fetchModels('unsloth-studio', 'sk-test'),
      ).resolves.toMatchObject({
        source: 'live',
        models: [{ id: 'server-b' }],
      });
      answerA({ data: { data: [{ id: 'server-a' }] } });
      await expect(late).resolves.toMatchObject({
        source: 'unavailable',
        models: [],
      });
      expect(service.getCachedModelIds('unsloth-studio')).toEqual(['server-b']);
      expect(get).toHaveBeenCalledTimes(2);
    } finally {
      get.mockRestore();
    }
  });

  it('fetches the live list with the Anthropic key headers', async () => {
    const entry = getPtahCliLaneProvider('anthropic-api');
    expect(entry?.modelsEndpoint).toBe(
      'https://api.anthropic.com/v1/models?limit=1000',
    );
    expect(entry?.modelsAuthScheme).toBe('anthropic');
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        data: [
          {
            id: 'claude-opus-5-5',
            display_name: 'Claude Opus 5.5',
            type: 'model',
          },
        ],
        has_more: false,
      },
    });
    try {
      const { service } = makeService({});
      const result = await service.fetchModels('anthropic-api', 'sk-ant-test');
      expect(get).toHaveBeenCalledWith(
        'https://api.anthropic.com/v1/models?limit=1000',
        expect.objectContaining({
          timeout: 10_000,
          headers: expect.objectContaining({
            'x-api-key': 'sk-ant-test',
            'anthropic-version': '2023-06-01',
          }),
        }),
      );
      const headers = (get.mock.calls[0][1] as { headers: object }).headers;
      expect(headers).not.toHaveProperty('Authorization');
      expect(result.source).toBe('live');
      expect(result.models).toEqual([
        expect.objectContaining({
          id: 'claude-opus-5-5',
          name: 'Claude Opus 5.5',
          supportsToolUse: false,
          toolUseUnknown: true,
        }),
      ]);
    } finally {
      get.mockRestore();
    }
  });

  it('keeps the Bearer header for an endpoint provider without a scheme', async () => {
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValue({ data: { data: [{ id: 'glm-live' }] } });
    try {
      const { service } = makeService({});
      await service.fetchModels('z-ai', 'zai-key');
      const headers = (get.mock.calls[0][1] as { headers: object }).headers;
      expect(headers).toMatchObject({ Authorization: 'Bearer zai-key' });
      expect(headers).not.toHaveProperty('x-api-key');
      expect(headers).not.toHaveProperty('anthropic-version');
    } finally {
      get.mockRestore();
    }
  });

  it('persists scoped CLI tiers and uses lane defaults', async () => {
    const { service, config } = makeService({});
    const defaults = getPtahCliLaneProvider('anthropic-api')?.defaultTiers;
    expect(service.resolveEffectiveTiers('anthropic-api', {})).toMatchObject(
      defaults ?? {},
    );
    await service.setModelTier(
      'anthropic-api',
      'sonnet',
      'claude-sonnet-test',
      'cliAgent',
    );
    expect(config.set).toHaveBeenCalledWith(
      'provider.anthropic-api.cliAgent.modelTier.sonnet',
      'claude-sonnet-test',
    );
    expect(service.getModelTiers('anthropic-api', 'cliAgent').sonnet).toBe(
      'claude-sonnet-test',
    );
    await service.clearModelTier('anthropic-api', 'sonnet', 'cliAgent');
    expect(config.set).toHaveBeenCalledWith(
      'provider.anthropic-api.cliAgent.modelTier.sonnet',
      undefined,
    );
  });

  it('leaves the main-agent tier env untouched after a lane catalog load', async () => {
    const { service, authEnv } = makeService({ activeProvider: PROVIDER });
    await service.fetchModels('anthropic-api', null);
    service.reapplyTiersForWarmedCatalog('anthropic-api');
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBeUndefined();
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
  });
});

function makeService(opts: {
  geminiKey?: 'saved' | 'missing' | 'unreadable';
  configValues?: Record<string, unknown>;
  authEnv?: Partial<AuthEnv>;
  /**
   * Active main-agent provider (thirdParty). Defaults to PROVIDER unless
   * `configValues` sets `authMethod` itself. Env tier writes apply only to it.
   */
  activeProvider?: string;
}): {
  service: ProviderModelsService;
  config: MockConfigManager;
  authEnv: AuthEnv;
  logger: ReturnType<typeof createMockLogger>;
} {
  const logger = createMockLogger();
  const config = createMockConfigManager({ values: opts.configValues });
  const configValues = opts.configValues ?? {};
  const resolverValues =
    'authMethod' in configValues
      ? configValues
      : {
          authMethod: 'thirdParty',
          anthropicProviderId: opts.activeProvider ?? PROVIDER,
          ...configValues,
        };

  const service = new ProviderModelsService(
    logger as unknown as Logger,
    config as unknown as import('@ptah-extension/vscode-core').ConfigManager,
    makeActiveProviderResolver(resolverValues),
    { status: async () => ({ status: opts.geminiKey ?? 'saved' }) },
  );
  // The service's own tier state (#1715, B14d): read live, and pre-seeded
  // through the private field the service never reassigns.
  const authEnv = service['tierEnv'];
  Object.assign(authEnv, opts.authEnv ?? {});

  return { service, config, authEnv, logger };
}

// ---------------------------------------------------------------------------
// env isolation
// ---------------------------------------------------------------------------

const ENV_HAIKU = 'ANTHROPIC_DEFAULT_HAIKU_MODEL';
const ENV_SONNET = 'ANTHROPIC_DEFAULT_SONNET_MODEL';
const ENV_OPUS = 'ANTHROPIC_DEFAULT_OPUS_MODEL';

let savedEnv: Record<string, string | undefined>;

beforeEach(() => {
  savedEnv = {
    [ENV_HAIKU]: process.env[ENV_HAIKU],
    [ENV_SONNET]: process.env[ENV_SONNET],
    [ENV_OPUS]: process.env[ENV_OPUS],
  };
  delete process.env[ENV_HAIKU];
  delete process.env[ENV_SONNET];
  delete process.env[ENV_OPUS];
});

afterEach(() => {
  for (const [key, val] of Object.entries(savedEnv)) {
    if (val === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = val;
    }
  }
});

// ---------------------------------------------------------------------------
// Discovered context windows (no pricing required)
// ---------------------------------------------------------------------------

describe('ProviderModelsService.getCachedModelIds', () => {
  it('reads only a versioned live catalog, never a failed fetch', async () => {
    const { service } = makeService({});
    expect((await service.fetchModels('z-ai', null)).source).toBe(
      'unavailable',
    );
    expect(service.getCachedModelIds('z-ai')).toBeNull();

    const reloaded = makeService({
      configValues: {
        'provider.z-ai.modelCatalog': liveCatalog([
          { id: 'provider-live-id', name: 'Provider live id' },
        ]),
      },
    });
    expect(reloaded.service.getCachedModelIds('z-ai')).toEqual([
      'provider-live-id',
    ]);

    const preVersion = makeService({
      configValues: {
        'provider.z-ai.modelCatalog': {
          models: [{ id: 'static-row', name: 'Static row' }],
          timestamp: Date.now(),
        },
      },
    });
    expect(preVersion.service.getCachedModelIds('z-ai')).toBeNull();
  });
});

describe('ProviderModelsService — discovered context windows', () => {
  it.each([undefined, 'static', 'Provider', null])(
    'does not certify a dynamic fetcher capacity without declared provider evidence (%s)',
    async (source) => {
      const { service } = makeService({});
      const id = `undeclared-dynamic-418-${String(source)}`;
      service.registerDynamicFetcher(
        'anthropic',
        jest.fn().mockResolvedValue([
          {
            id,
            name: id,
            description: '',
            contextLength: 200000,
            supportsToolUse: true,
            ...(source !== undefined && { contextLengthSource: source }),
          },
        ]),
      );
      const { models } = await service.fetchModels('anthropic', null);
      expect(models[0].contextLength).toBe(200000);
      expect(models[0]).not.toHaveProperty('contextLengthSource');
      expect(getDiscoveredContextWindow(id, 'anthropic')).toBe(0);
    },
  );

  it('does not invent capacity evidence for a live row that reports no window', async () => {
    const modelId = 'glm-no-window-418';
    const get = jest
      .spyOn(axios, 'get')
      .mockResolvedValue({ data: { data: [{ id: modelId }] } });
    try {
      const { service, config } = makeService({});
      const live = await service.fetchModels('z-ai', 'test-key');
      expect(live.models[0].contextLength).toBe(0);
      expect(live.models[0]).not.toHaveProperty('contextLengthSource');
      const persisted = config.set.mock.calls.find(
        ([key]) => key === 'provider.z-ai.modelCatalog',
      )?.[1];
      const reloaded = makeService({
        configValues: { 'provider.z-ai.modelCatalog': persisted },
      });
      expect(reloaded.service.getCachedModelIds('z-ai')).toEqual([modelId]);
      const lookup: (model: string, provider?: string) => number =
        getDiscoveredContextWindow;
      expect(lookup(modelId, 'z-ai')).toBe(0);
    } finally {
      get.mockRestore();
    }
  });
  it('keeps declared provider evidence from a dynamic fetcher without pricing', async () => {
    const { service } = makeService({});
    const modelId = 'gpt-ctx-dynamic-fetch-414';
    expect(getDiscoveredContextWindow(modelId, 'codex')).toBe(0);
    service.registerDynamicFetcher('codex', async () => [
      {
        id: modelId,
        name: 'Discovered',
        description: '',
        contextLength: 400_000,
        contextLengthSource: 'provider',
        supportsToolUse: true,
      },
    ]);

    const live = await service.fetchModels('codex', null);
    expect(live.models[0]).toHaveProperty('contextLengthSource', 'provider');

    expect(getDiscoveredContextWindow(modelId, 'codex')).toBe(400_000);
    expect(getDiscoveredContextWindow(modelId, 'openrouter')).toBe(0);
  });

  it('withdraws capacity evidence a refreshed catalog no longer reports for that provider', async () => {
    const { service } = makeService({});
    const kept = 'gpt-ctx-refresh-kept-418';
    const withdrawn = 'gpt-ctx-refresh-withdrawn-418';
    const dropped = 'gpt-ctx-refresh-dropped-418';
    const model = (id: string, evidence: boolean) => ({
      id,
      name: id,
      description: '',
      contextLength: 400_000,
      ...(evidence && { contextLengthSource: 'provider' as const }),
      supportsToolUse: true,
    });
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce([
        model(kept, true),
        model(withdrawn, true),
        model(dropped, true),
      ])
      .mockResolvedValueOnce([model(kept, true), model(withdrawn, false)]);
    service.registerDynamicFetcher('refresh-provider-418', fetcher);
    service.registerDynamicFetcher('other-provider-418', async () => [
      model(dropped, true),
    ]);

    await service.fetchModels('refresh-provider-418', null);
    await service.fetchModels('other-provider-418', null);
    expect(getDiscoveredContextWindow(withdrawn, 'refresh-provider-418')).toBe(
      400_000,
    );
    service.clearCache('refresh-provider-418');
    await service.fetchModels('refresh-provider-418', null);

    expect(getDiscoveredContextWindow(kept, 'refresh-provider-418')).toBe(
      400_000,
    );
    expect(getDiscoveredContextWindow(withdrawn, 'refresh-provider-418')).toBe(
      0,
    );
    expect(getDiscoveredContextWindow(dropped, 'refresh-provider-418')).toBe(0);
    // Another provider's evidence for the same slug is not reconciled away.
    expect(getDiscoveredContextWindow(dropped, 'other-provider-418')).toBe(
      400_000,
    );
  });

  it('restores only valid provider capacity evidence from the persisted catalog', async () => {
    const models = [400000, 0, -1, NaN, Infinity].map(
      (contextLength, index) => ({
        id: `persisted-evidence-418-${index}`,
        name: 'Persisted',
        description: '',
        contextLength,
        contextLengthSource: 'provider',
        supportsToolUse: true,
      }),
    );
    const { service } = makeService({
      configValues: {
        'provider.z-ai.modelCatalog': liveCatalog(models),
      },
    });
    const restored = service.getPersistedCatalog('z-ai');
    expect(restored?.models).toHaveLength(5);
    expect(getDiscoveredContextWindow(models[0].id, 'z-ai')).toBe(400000);
    for (const model of models.slice(1))
      expect(getDiscoveredContextWindow(model.id, 'z-ai')).toBe(0);
  });

  it('a persisted row without provider evidence stays without capacity evidence', () => {
    const modelId = 'gpt-ctx-persisted-catalog-414';
    const { service } = makeService({
      configValues: {
        'provider.codex.modelCatalog': liveCatalog([
          {
            id: modelId,
            name: 'Persisted',
            description: '',
            contextLength: 272_000,
            supportsToolUse: true,
          },
        ]),
      },
    });
    expect(getDiscoveredContextWindow(modelId, 'codex')).toBe(0);

    service.getLiveDerivedTiers('codex');

    expect(getDiscoveredContextWindow(modelId, 'codex')).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// setModelTier — mainAgent scope
// ---------------------------------------------------------------------------

describe('ProviderModelsService — Requesty catalog shape', () => {
  it('reads tool support and per-token prices from the Requesty fields', async () => {
    const get = jest.spyOn(axios, 'get').mockResolvedValue({
      data: {
        data: [
          {
            id: 'openai/gpt-6-sol',
            context_window: 272000,
            supports_tool_calling: true,
            input_price: 0.000002,
            output_price: 0.000008,
            pricing: [
              {
                prompt_tokens_threshold: 0,
                input_price: 0.000002,
                output_price: 0.000008,
              },
            ],
          },
          {
            id: 'typesafe/jev-1.13.0',
            context_window: 64000,
            supports_tool_calling: false,
            input_price: 4.2e-8,
            output_price: 0,
            pricing: [],
          },
          {
            // OpenRouter shape: supported_parameters answers, even without tools.
            id: 'openrouter-shaped/no-tools',
            supported_parameters: ['temperature'],
            supports_tool_calling: true,
            pricing: { prompt: '0.000001', completion: '0.000003' },
          },
          {
            id: 'broken/non-finite-price',
            input_price: Infinity,
            output_price: Number.NaN,
          },
        ],
      },
    });
    try {
      const { service } = makeService({});
      const { models } = await service.fetchModels('requesty', 'test-key');
      const byId = new Map(models.map((m) => [m.id, m]));
      expect(byId.get('openai/gpt-6-sol')).toMatchObject({
        supportsToolUse: true,
        inputCostPerToken: 0.000002,
        outputCostPerToken: 0.000008,
      });
      expect(byId.get('typesafe/jev-1.13.0')).toMatchObject({
        supportsToolUse: false,
        inputCostPerToken: 4.2e-8,
        outputCostPerToken: 0,
      });
      expect(byId.get('openrouter-shaped/no-tools')).toMatchObject({
        supportsToolUse: false,
        inputCostPerToken: 0.000001,
        outputCostPerToken: 0.000003,
      });
      // A non-finite price is no price, so it never reaches the pricing map.
      const broken = byId.get('broken/non-finite-price');
      expect(broken).toBeDefined();
      expect(broken).not.toHaveProperty('inputCostPerToken');
      expect(broken).not.toHaveProperty('outputCostPerToken');
    } finally {
      get.mockRestore();
    }
  });
});

describe('ProviderModelsService.setModelTier', () => {
  describe('mainAgent scope', () => {
    it('never writes to process.env', async () => {
      // GitHub issue #1715: a tier is one provider's model mapping, and in the
      // global env it reached every unrelated child of this host.
      const { service } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'mainAgent');
      expect(process.env[ENV_HAIKU]).toBeUndefined();
    });

    it('shares Anthropic tier settings with the active CLI login', async () => {
      const { service, authEnv, config } = makeService({
        configValues: { authMethod: 'claudeCli' },
      });
      await service.setModelTier('anthropic', 'haiku', 'model-a', 'mainAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('model-a');
      await service.clearModelTier('anthropic', 'haiku', 'mainAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).not.toBe('model-a');
      await service.setModelTier('claude-cli', 'haiku', 'model-b', 'mainAgent');
      expect(config.set).toHaveBeenCalledWith(
        'provider.anthropic.mainAgent.modelTier.haiku',
        'model-b',
      );
    });

    it('writes to the service tier env', async () => {
      const { service, authEnv } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'mainAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('kimi-k2');
    });

    it('persists to the mainAgent-scoped config key', async () => {
      const { service, config } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'mainAgent');
      expect(config.set).toHaveBeenCalledWith(
        `provider.${PROVIDER}.mainAgent.modelTier.haiku`,
        'kimi-k2',
      );
    });
  });

  // TASK_2026_534 B2-2: "Connect only" saves tiers for a provider the running
  // main agent is not using; that must not change the running session.
  describe('mainAgent scope for a provider that is not active', () => {
    it('persists the tier but leaves process.env and authEnv untouched', async () => {
      const { service, config, authEnv } = makeService({
        activeProvider: 'openrouter',
        authEnv: { [ENV_HAIKU]: 'running-haiku' } as Partial<AuthEnv>,
      });
      process.env[ENV_HAIKU] = 'running-haiku';
      const envBefore = { ...process.env };
      const authEnvBefore = { ...authEnv };

      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'mainAgent');

      expect(config.set).toHaveBeenCalledWith(
        `provider.${PROVIDER}.mainAgent.modelTier.haiku`,
        'kimi-k2',
      );
      expect({ ...process.env }).toEqual(envBefore);
      expect({ ...authEnv }).toEqual(authEnvBefore);
    });

    it('applies the saved tier when that provider is activated', async () => {
      const values: Record<string, unknown> = {};
      const { service, config, authEnv } = makeService({
        activeProvider: 'openrouter',
        configValues: values,
      });
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'mainAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();
      // The value really landed in the store the activation path reads.
      expect(config.get(`provider.${PROVIDER}.mainAgent.modelTier.haiku`)).toBe(
        'kimi-k2',
      );

      // Auth reset -> strategy.configure -> switchActiveProvider(providerId).
      service.switchActiveProvider(PROVIDER);
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('kimi-k2');
      expect(process.env[ENV_HAIKU]).toBeUndefined();
    });

    it('clearing a non-active provider tier leaves the running authEnv entry', async () => {
      const { service, authEnv } = makeService({
        activeProvider: 'openrouter',
        authEnv: { [ENV_HAIKU]: 'running-haiku' } as Partial<AuthEnv>,
      });
      await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('running-haiku');
    });
  });

  describe('cliAgent scope', () => {
    it('does NOT write to process.env', async () => {
      const { service } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'cliAgent');
      expect(process.env[ENV_HAIKU]).toBeUndefined();
    });

    it('does NOT write to the service tier env', async () => {
      const { service, authEnv } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'cliAgent');
      expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();
    });

    it('persists to the cliAgent-scoped config key', async () => {
      const { service, config } = makeService({});
      await service.setModelTier(PROVIDER, 'haiku', 'kimi-k2', 'cliAgent');
      expect(config.set).toHaveBeenCalledWith(
        `provider.${PROVIDER}.cliAgent.modelTier.haiku`,
        'kimi-k2',
      );
    });

    it('uses separate config keys from mainAgent — no cross-scope contamination', async () => {
      const { service, config } = makeService({});
      await service.setModelTier(PROVIDER, 'sonnet', 'model-a', 'mainAgent');
      await service.setModelTier(PROVIDER, 'sonnet', 'model-b', 'cliAgent');

      const mainAgentCalls = config.set.mock.calls.filter(([key]) =>
        key.includes('mainAgent'),
      );
      const cliAgentCalls = config.set.mock.calls.filter(([key]) =>
        key.includes('cliAgent'),
      );

      expect(mainAgentCalls).toHaveLength(1);
      expect(mainAgentCalls[0][1]).toBe('model-a');
      expect(cliAgentCalls).toHaveLength(1);
      expect(cliAgentCalls[0][1]).toBe('model-b');
    });
  });

  // A direct tier edit must reach the per-scope env cache and the active auth
  // view the same way applyPersistedTiers does (register.ts wires both to
  // onTiersApplied): invalidate, then republish the carrier.
  describe('onTiersApplied after a direct edit', () => {
    function wireListeners(
      service: ProviderModelsService,
      authEnv: AuthEnv,
    ): { invalidate: jest.Mock; published: AuthEnv[] } {
      const invalidate = jest.fn();
      const published: AuthEnv[] = [];
      service.onTiersApplied(invalidate);
      service.onTiersApplied(() => published.push({ ...authEnv }));
      return { invalidate, published };
    }

    it('saving M2 after M1 invalidates the resolver and publishes M2', async () => {
      const { service, authEnv } = makeService({});
      const { invalidate, published } = wireListeners(service, authEnv);

      await service.setModelTier(PROVIDER, 'sonnet', 'model-m1', 'mainAgent');
      await service.setModelTier(PROVIDER, 'sonnet', 'model-m2', 'mainAgent');

      expect(invalidate).toHaveBeenCalledTimes(2);
      expect(published.at(-1)?.[ENV_SONNET as keyof AuthEnv]).toBe('model-m2');
    });

    it('clearing a tier invalidates the resolver and publishes the cleared carrier', async () => {
      const { service, authEnv } = makeService({});
      const { invalidate, published } = wireListeners(service, authEnv);

      await service.setModelTier(PROVIDER, 'haiku', 'model-m1', 'mainAgent');
      await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');

      expect(invalidate).toHaveBeenCalledTimes(2);
      expect(published.at(-1)?.[ENV_HAIKU as keyof AuthEnv]).not.toBe(
        'model-m1',
      );
    });

    it('a cliAgent or inactive-provider edit invalidates but leaves the carrier', async () => {
      const { service, authEnv } = makeService({
        activeProvider: 'openrouter',
      });
      const { invalidate, published } = wireListeners(service, authEnv);

      await service.setModelTier(PROVIDER, 'haiku', 'model-x', 'mainAgent');
      await service.setModelTier(PROVIDER, 'haiku', 'model-y', 'cliAgent');

      expect(invalidate).toHaveBeenCalledTimes(2);
      expect(published.at(-1)?.[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();
    });
  });
});

// ---------------------------------------------------------------------------
// getModelTiers — scope routing and legacy fallback
// ---------------------------------------------------------------------------

describe('ProviderModelsService.getModelTiers', () => {
  it('mainAgent scope reads from the mainAgent key', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.mainAgent.modelTier.haiku`]: 'kimi-main',
      },
    });

    const tiers = service.getModelTiers(PROVIDER, 'mainAgent');
    expect(tiers.haiku).toBe('kimi-main');
  });

  it('cliAgent scope reads from the cliAgent key', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.cliAgent.modelTier.haiku`]: 'kimi-cli',
      },
    });

    const tiers = service.getModelTiers(PROVIDER, 'cliAgent');
    expect(tiers.haiku).toBe('kimi-cli');
  });

  it('mainAgent scope falls back to legacy unscoped key when scoped key is absent', () => {
    const { service } = makeService({
      configValues: {
        // Legacy key — written by a version before scope was introduced
        [`provider.${PROVIDER}.modelTier.sonnet`]: 'claude-3.5-sonnet-legacy',
      },
    });

    const tiers = service.getModelTiers(PROVIDER, 'mainAgent');
    expect(tiers.sonnet).toBe('claude-3.5-sonnet-legacy');
  });

  it('cliAgent scope does NOT fall back to the legacy key', () => {
    const { service } = makeService({
      configValues: {
        // Only legacy key present — cliAgent should NOT see it
        [`provider.${PROVIDER}.modelTier.sonnet`]: 'claude-3.5-sonnet-legacy',
      },
    });

    const tiers = service.getModelTiers(PROVIDER, 'cliAgent');
    expect(tiers.sonnet).toBeNull();
  });

  it('mainAgent scoped key takes precedence over the legacy key', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.mainAgent.modelTier.opus`]: 'model-scoped',
        [`provider.${PROVIDER}.modelTier.opus`]: 'model-legacy',
      },
    });

    const tiers = service.getModelTiers(PROVIDER, 'mainAgent');
    expect(tiers.opus).toBe('model-scoped');
  });

  it('returns null for a tier when no config key exists', () => {
    const { service } = makeService({});
    const tiers = service.getModelTiers(PROVIDER, 'mainAgent');
    expect(tiers.haiku).toBeNull();
    expect(tiers.sonnet).toBeNull();
    expect(tiers.opus).toBeNull();
  });

  it('mainAgent and cliAgent tiers are fully independent', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.mainAgent.modelTier.haiku`]: 'main-haiku',
        [`provider.${PROVIDER}.cliAgent.modelTier.haiku`]: 'cli-haiku',
      },
    });

    const mainTiers = service.getModelTiers(PROVIDER, 'mainAgent');
    const cliTiers = service.getModelTiers(PROVIDER, 'cliAgent');

    expect(mainTiers.haiku).toBe('main-haiku');
    expect(cliTiers.haiku).toBe('cli-haiku');
  });
});

// ---------------------------------------------------------------------------
// clearModelTier — scope isolation
// ---------------------------------------------------------------------------

// PR 581 review: a mainAgent clear must also clear the legacy unscoped key
// that getPersistedTierValue falls back to, or activation restores the tier.
describe('ProviderModelsService.clearModelTier — legacy fallback key', () => {
  const LEGACY = 'provider.openrouter.modelTier.haiku';

  it('clears the legacy key so getModelTiers and applyPersistedTiers do not restore the tier', async () => {
    const { service, config } = makeService({
      activeProvider: 'openrouter',
      configValues: { [LEGACY]: 'legacy-haiku' },
    });
    expect(service.getModelTiers('openrouter', 'mainAgent').haiku).toBe(
      'legacy-haiku',
    );

    await service.clearModelTier('openrouter', 'haiku', 'mainAgent');

    expect(config.get(LEGACY)).toBeUndefined();
    expect(service.getModelTiers('openrouter', 'mainAgent').haiku).toBeNull();
    // Activation path: openrouter has no registry defaults and no catalogue.
    service.switchActiveProvider('openrouter');
    expect(process.env[ENV_HAIKU]).toBeUndefined();
  });

  it('cliAgent clears never touch the legacy mainAgent key', async () => {
    const { service, config } = makeService({
      activeProvider: 'openrouter',
      configValues: { [LEGACY]: 'legacy-haiku' },
    });
    await service.clearModelTier('openrouter', 'haiku', 'cliAgent');
    expect(config.get(LEGACY)).toBe('legacy-haiku');
    expect(config.set).not.toHaveBeenCalledWith(LEGACY, undefined);
  });
});

describe('ProviderModelsService.clearModelTier', () => {
  it('mainAgent scope clears the scoped config key', async () => {
    const { service, config } = makeService({});
    await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');
    expect(config.set).toHaveBeenCalledWith(
      `provider.${PROVIDER}.mainAgent.modelTier.haiku`,
      undefined,
    );
  });

  // Review round 2, N3 asked that a cleared override leave BOTH env stores on
  // the provider default, because the next SDK launch spread `process.env`
  // first. Since GitHub issue #1715 the carrier is the only store a tier
  // reaches, so each of these now also pins that the value the *user* has in
  // their shell is left exactly as it was.
  it('mainAgent scope on the active provider falls back to the registry default in the carrier', async () => {
    const fallback = getAnthropicProvider(PROVIDER)?.defaultTiers?.haiku;
    expect(fallback).toBeTruthy();
    const { service, authEnv } = makeService({
      authEnv: { [ENV_HAIKU]: 'old-override' } as Partial<AuthEnv>,
    });
    process.env[ENV_HAIKU] = 'user-own-value';
    await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe(fallback);
    expect(process.env[ENV_HAIKU]).toBe('user-own-value');
  });

  it('mainAgent scope falls back to the live tier when the known catalogue lacks the registry default', async () => {
    const { service, authEnv } = makeService({
      authEnv: { [ENV_HAIKU]: 'old-override' } as Partial<AuthEnv>,
    });
    jest.spyOn(service, 'getCachedModelIds').mockReturnValue(['live-haiku']);
    jest.spyOn(service, 'getLiveDerivedTiers').mockReturnValue({
      haiku: 'live-haiku',
    });
    process.env[ENV_HAIKU] = 'user-own-value';
    await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('live-haiku');
    expect(process.env[ENV_HAIKU]).toBe('user-own-value');
  });

  it('mainAgent scope on an active provider with no default removes the tier from the carrier only', async () => {
    const provider = 'openrouter';
    expect(getAnthropicProvider(provider)?.defaultTiers?.haiku).toBeUndefined();
    const { service, authEnv } = makeService({
      activeProvider: provider,
      authEnv: { [ENV_HAIKU]: 'old-override' } as Partial<AuthEnv>,
    });
    process.env[ENV_HAIKU] = 'user-own-value';
    await service.clearModelTier(provider, 'haiku', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();
    // The removal branch used to `delete process.env[envVar]` here. The only
    // thing it could still delete is a value the user set themselves.
    expect(process.env[ENV_HAIKU]).toBe('user-own-value');
  });

  it('mainAgent scope on a provider that is not active leaves both env stores alone', async () => {
    const { service, authEnv } = makeService({
      activeProvider: 'openrouter',
      authEnv: { [ENV_HAIKU]: 'running-model' } as Partial<AuthEnv>,
    });
    process.env[ENV_HAIKU] = 'running-model';
    await service.clearModelTier(PROVIDER, 'haiku', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('running-model');
    expect(process.env[ENV_HAIKU]).toBe('running-model');
  });

  it('cliAgent scope clears the scoped config key', async () => {
    const { service, config } = makeService({});
    await service.clearModelTier(PROVIDER, 'haiku', 'cliAgent');
    expect(config.set).toHaveBeenCalledWith(
      `provider.${PROVIDER}.cliAgent.modelTier.haiku`,
      undefined,
    );
  });

  it('cliAgent scope does NOT remove authEnv entry', async () => {
    const { service, authEnv } = makeService({
      authEnv: { [ENV_HAIKU]: 'main-model' } as Partial<AuthEnv>,
    });
    await service.clearModelTier(PROVIDER, 'haiku', 'cliAgent');
    // Main agent's authEnv must be untouched when clearing a CLI sub-agent tier
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('main-model');
  });
});

// ---------------------------------------------------------------------------
// Scenario: the original bug — cliAgent tier leaking into process.env
// ---------------------------------------------------------------------------

describe('Bug repro: cliAgent tier must not contaminate process.env / authEnv', () => {
  it('does not leak cliAgent haiku override into process.env when applyPersistedTiers runs for the main agent', async () => {
    // Step 1: start with a clean env — the beforeEach already deleted the
    // tier vars, but assert explicitly to make the bug visible if it regresses.
    expect(process.env[ENV_HAIKU]).toBeUndefined();

    // This makeService() call supplies a real-style config: the CLI agent has
    // stored a tier under cliAgent scope, but mainAgent has nothing.
    const { service, authEnv } = makeService({
      configValues: {
        [`provider.z-ai.cliAgent.modelTier.haiku`]: 'kimi-k2.6:cloud',
        // No mainAgent scoped key and no legacy key → mainAgent sees null
      },
    });

    // Step 2: UI sets a CLI sub-agent tier.
    await service.setModelTier('z-ai', 'haiku', 'kimi-k2.6:cloud', 'cliAgent');

    // Step 3: process.env must be untouched (this was the bug — it used to be written).
    expect(process.env[ENV_HAIKU]).toBeUndefined();
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();

    // Step 4: simulate main agent boot on Anthropic-direct ('anthropic' is not in
    // ANTHROPIC_PROVIDERS so getAnthropicProvider returns undefined → providerDefaults
    // is empty → no tier env vars should be set).
    service.applyPersistedTiers('anthropic', 'mainAgent');

    // Step 5: process.env must still be undefined — NOT the CLI agent's kimi
    // model. Since GitHub issue #1715 no tier write reaches `process.env` at
    // all, so this now holds for a stronger reason than the scope guard.
    expect(process.env[ENV_HAIKU]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// Scenario: same provider, different scopes coexist independently
// ---------------------------------------------------------------------------

describe('Same-provider, different scopes coexist', () => {
  it('mainAgent and cliAgent tiers for the same provider do not interfere with each other', async () => {
    const { service, authEnv } = makeService({});

    // Write different models to each scope for the same provider.
    await service.setModelTier(PROVIDER, 'haiku', 'main-model', 'mainAgent');
    await service.setModelTier(PROVIDER, 'haiku', 'cli-model', 'cliAgent');

    // After the cliAgent write, the carrier must still reflect the mainAgent
    // value — and neither write may reach the global env.
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('main-model');
    expect(process.env[ENV_HAIKU]).toBeUndefined();

    // Reading back — each scope returns its own value.
    const mainTiers = service.getModelTiers(PROVIDER, 'mainAgent');
    const cliTiers = service.getModelTiers(PROVIDER, 'cliAgent');

    expect(mainTiers.haiku).toBe('main-model');
    expect(cliTiers.haiku).toBe('cli-model');
  });
});

// ---------------------------------------------------------------------------
// Scenario: legacy-key fallback scope boundary
// ---------------------------------------------------------------------------

describe('Legacy-key fallback only applies to mainAgent scope', () => {
  it('mainAgent falls back to the pre-scope legacy key', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.modelTier.haiku`]: 'old-model',
      },
    });

    const mainTiers = service.getModelTiers(PROVIDER, 'mainAgent');
    expect(mainTiers.haiku).toBe('old-model');
  });

  it('cliAgent does NOT fall back to the pre-scope legacy key (no cross-scope leak)', () => {
    const { service } = makeService({
      configValues: {
        [`provider.${PROVIDER}.modelTier.haiku`]: 'old-model',
      },
    });

    const cliTiers = service.getModelTiers(PROVIDER, 'cliAgent');
    expect(cliTiers.haiku).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Scenario: clear scoping — cliAgent clear must not remove mainAgent env entry
// ---------------------------------------------------------------------------

describe('clearModelTier scope isolation', () => {
  it('clearing cliAgent tier after a mainAgent set does not remove the carrier entry', async () => {
    const { service, authEnv } = makeService({});

    // Main agent sets its tier (carrier only, since issue #1715).
    await service.setModelTier(PROVIDER, 'haiku', 'main-model', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('main-model');

    // CLI agent clears its own tier (must not touch the main agent's).
    await service.clearModelTier(PROVIDER, 'haiku', 'cliAgent');

    // Main agent's runtime tier must survive.
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('main-model');
    expect(process.env[ENV_HAIKU]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// clearAllTierEnvVars
// ---------------------------------------------------------------------------

describe('ProviderModelsService.clearAllTierEnvVars', () => {
  it('deletes all tier values from the authEnv carrier', async () => {
    const { service, authEnv } = makeService({});
    await service.setModelTier(PROVIDER, 'haiku', 'h-model', 'mainAgent');
    await service.setModelTier(PROVIDER, 'sonnet', 's-model', 'mainAgent');
    await service.setModelTier(PROVIDER, 'opus', 'o-model', 'mainAgent');

    service.clearAllTierEnvVars();

    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBeUndefined();
    expect(authEnv[ENV_SONNET as keyof AuthEnv]).toBeUndefined();
    expect(authEnv[ENV_OPUS as keyof AuthEnv]).toBeUndefined();
  });

  it('leaves the user’s own tier variables in process.env alone', async () => {
    // The approved half of O-2 removal 1: with nothing writing the tier
    // globals, the only thing this loop could still delete is a value the
    // user exported in their own shell.
    const { service } = makeService({});
    process.env[ENV_HAIKU] = 'user-own-haiku';
    process.env[ENV_SONNET] = 'user-own-sonnet';
    process.env[ENV_OPUS] = 'user-own-opus';

    service.clearAllTierEnvVars();

    expect(process.env[ENV_HAIKU]).toBe('user-own-haiku');
    expect(process.env[ENV_SONNET]).toBe('user-own-sonnet');
    expect(process.env[ENV_OPUS]).toBe('user-own-opus');
  });
});

// ---------------------------------------------------------------------------
// switchActiveProvider
// ---------------------------------------------------------------------------

describe('ProviderModelsService.switchActiveProvider', () => {
  it('clears existing tier values then applies the new provider mainAgent tiers', async () => {
    const { service, authEnv } = makeService({
      configValues: {
        'provider.openrouter.mainAgent.modelTier.haiku': 'openrouter-haiku',
      },
    });

    // Seed the carrier with a previous provider's mapping.
    await service.setModelTier(PROVIDER, 'haiku', 'zai-haiku', 'mainAgent');
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('zai-haiku');

    service.switchActiveProvider('openrouter');

    // Should reflect the new provider's persisted mainAgent tier — the
    // cross-provider isolation TASK_2026_265 is about, which is why
    // `clearAllTierEnvVars` keeps its carrier half.
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe('openrouter-haiku');
    expect(process.env[ENV_HAIKU]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// resolveActiveProviderId
// ---------------------------------------------------------------------------

describe('ProviderModelsService.resolveActiveProviderId', () => {
  it('returns the anthropic-direct provider id for apiKey auth method', () => {
    const { service } = makeService({
      configValues: { authMethod: 'apiKey' },
    });
    expect(service.resolveActiveProviderId()).toBe('anthropic');
  });

  it('returns the CLI connection id for claudeCli', () => {
    const { service } = makeService({
      configValues: { authMethod: 'claudeCli' },
    });
    expect(service.resolveActiveProviderId()).toBe('claude-cli');
  });

  it('returns the configured anthropicProviderId for thirdParty auth method', () => {
    const { service } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
    });
    expect(service.resolveActiveProviderId()).toBe('z-ai');
  });

  it('falls back to the CLI login for unknown auth methods', () => {
    const { service } = makeService({
      configValues: { authMethod: 'something-else' },
    });
    expect(service.resolveActiveProviderId()).toBe('claude-cli');
  });
});

// ---------------------------------------------------------------------------
// clearCache
// ---------------------------------------------------------------------------

describe('ProviderModelsService.clearCache', () => {
  it('clears cache for a specific provider when an id is passed', () => {
    const { service } = makeService({});
    expect(() => service.clearCache('z-ai')).not.toThrow();
  });

  it('clears all caches when no id is passed', () => {
    const { service } = makeService({});
    expect(() => service.clearCache()).not.toThrow();
  });

  const SAVED_KEY = 'provider.claude-cli.modelCatalog';
  const savedRow = {
    id: 'previous-account-model',
    name: 'Previous account model',
    description: '',
    contextLength: 200000,
    supportsToolUse: true,
  };

  it('detaches in-flight CLI discovery when the Gemini API catalogue is cleared', async () => {
    const { service } = makeService({});
    let release!: (rows: (typeof savedRow)[]) => void;
    const pending = new Promise<(typeof savedRow)[]>((resolve) => {
      release = resolve;
    });
    const discover = jest
      .fn()
      .mockReturnValueOnce(pending)
      .mockResolvedValueOnce([{ ...savedRow, id: 'fresh' }]);
    service.registerDynamicFetcher('antigravity-cli', discover);
    const stale = service.fetchModels('antigravity-cli', null);
    service.clearCache('gemini-api');
    const fresh = service.fetchModels('gemini-api', null);
    release([savedRow]);
    await Promise.all([stale, fresh]);
    expect(discover).toHaveBeenCalledTimes(2);
    expect(service.getCachedModelIds('antigravity-cli')).toEqual(['fresh']);
    expect(service.getPersistedCatalog('gemini-api')?.models[0].id).toBe(
      'fresh',
    );
  });

  it('hides the saved catalog at once and after a failed deletion', async () => {
    const { service, config } = makeService({
      configValues: { [SAVED_KEY]: liveCatalog([savedRow]) },
    });
    service.registerDynamicFetcher('claude-cli', async () => {
      throw Object.assign(new Error('offline'), { code: 'ECONNRESET' });
    });
    expect(service.getCachedModelIds('claude-cli')).toEqual([
      'previous-account-model',
    ]);
    config.set.mockRejectedValueOnce(new Error('disk full'));

    service.clearCache('claude-cli');
    // Before the deferred deletion runs.
    expect(service.getCachedModelIds('claude-cli')).toBeNull();
    await new Promise((resolve) => setImmediate(resolve));

    // The deletion failed, so the record is still on disk; it stays unread.
    expect(config.get(SAVED_KEY)).toBeTruthy();
    expect(service.getCachedModelIds('claude-cli')).toBeNull();
    const result = await service.fetchModels('claude-cli', null);
    expect(result.source).toBe('unavailable');
    expect(service.getCachedModelIds('claude-cli')).toBeNull();
  });

  it('reads saved catalogs again once a new live list is saved', async () => {
    const { service } = makeService({
      configValues: { [SAVED_KEY]: liveCatalog([savedRow]) },
    });
    let fail = false;
    service.registerDynamicFetcher('claude-cli', async () => {
      if (fail) throw new Error('offline');
      return [{ ...savedRow, id: 'new-account-model' }];
    });
    service.clearCache('claude-cli');
    await service.fetchModels('claude-cli', null);
    await new Promise((resolve) => setImmediate(resolve));

    fail = true;
    service.clearCache();
    const result = await service.fetchModels('claude-cli', null);
    expect(result.source).toBe('persisted');
    expect(result.models.map((m) => m.id)).toEqual(['new-account-model']);
  });

  it.each([
    ['for the provider', 'claude-cli'],
    ['for every provider', undefined],
  ])(
    'a list request in flight during a clear %s writes nothing',
    async (_label, clearId) => {
      const { service, config } = makeService({});
      let release!: (rows: (typeof savedRow)[]) => void;
      service.registerDynamicFetcher(
        'claude-cli',
        () =>
          new Promise((resolve) => {
            release = resolve;
          }),
      );
      const pending = service.fetchModels('claude-cli', null);
      await new Promise((resolve) => setImmediate(resolve));
      service.clearCache(clearId);
      release([savedRow]);
      await pending;
      await new Promise((resolve) => setImmediate(resolve));

      expect(service.getCachedModelIds('claude-cli')).toBeNull();
      expect(config.set).not.toHaveBeenCalledWith(
        SAVED_KEY,
        expect.objectContaining({ origin: 'live' }),
      );
    },
  );
});

describe('ProviderModelsService credential-scoped catalog reads', () => {
  const REQUESTY_KEY = 'provider.requesty.modelCatalog';

  it('answers a scoped read only from the list of that credential', () => {
    const { service } = makeService({
      configValues: {
        [REQUESTY_KEY]: {
          ...liveCatalog([{ id: 'key-a-model', name: 'Key A model' }]),
          credential: credentialFingerprint('key-a'),
        },
      },
    });

    expect(service.getCachedModelIds('requesty', { apiKey: 'key-a' })).toEqual([
      'key-a-model',
    ]);
    expect(
      service.getCachedModelIds('requesty', { apiKey: 'key-b' }),
    ).toBeNull();
    expect(
      service.resolveEffectiveTiers('requesty', {}, { apiKey: 'key-b' }),
    ).toEqual({ sonnet: undefined, opus: undefined, haiku: undefined });
  });
});

// ---------------------------------------------------------------------------
// registerDynamicFetcher
// ---------------------------------------------------------------------------

describe('ProviderModelsService.registerDynamicFetcher', () => {
  it('shares one Antigravity discovery, cache and tiers while preserving Gemini API selection and effort', async () => {
    const { service, config, authEnv } = makeService({
      activeProvider: 'gemini-api',
    });
    const row = {
      id: 'gemini-test',
      name: 'Gemini test',
      description: '',
      contextLength: 8192,
      supportsToolUse: true,
      capabilities: ['thinking', 'effort'] as const,
    };
    const discover = jest
      .fn()
      .mockResolvedValue([
        row,
        { ...row, id: 'text-only', supportsToolUse: false },
      ]);
    service.registerDynamicFetcher('antigravity-cli', discover);
    const [api, cli] = await Promise.all([
      service.fetchModels('gemini-api', null, true),
      service.fetchModels('antigravity-cli', null),
    ]);
    expect(api).toMatchObject({ models: [row], totalCount: 2, source: 'live' });
    expect(cli.models).toHaveLength(2);
    expect(await service.fetchModels('gemini-api', null)).toEqual(cli);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(discover).toHaveBeenCalledWith();
    expect(config.set).toHaveBeenCalledTimes(1);
    expect(service.getPersistedCatalog('gemini-api')?.models).toEqual(
      cli.models,
    );
    expect(service.getCachedModelIds('gemini-api')).toEqual([
      row.id,
      'text-only',
    ]);
    expect(service.resolveEffectiveTiers('gemini-api', {})).toEqual(
      service.resolveEffectiveTiers('antigravity-cli', {}),
    );
    await service.setModelTier('antigravity-cli', 'opus', row.id, 'mainAgent');
    expect(service.getModelTiers('gemini-api', 'mainAgent').opus).toBe(row.id);
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort',
    );
    expect(service.resolveActiveProviderId()).toBe('gemini-api');
    service.clearCache('gemini-api');
    expect(service.getCachedModelIds('antigravity-cli')).toBeNull();
    expect(service.getPersistedCatalog('gemini-api')).toBeNull();
  });

  it('never lets a fetcher registered under gemini-api fill the CLI catalogue', async () => {
    const { service } = makeService({});
    const cli = jest
      .fn()
      .mockResolvedValue([{ id: 'cli-model', name: 'CLI model' }]);
    const api = jest
      .fn()
      .mockResolvedValue([{ id: 'api-only', name: 'API only' }]);
    service.registerDynamicFetcher('antigravity-cli', cli);
    service.registerDynamicFetcher('gemini-api', api);
    const list = await service.fetchModels('gemini-api', null);
    expect(api).not.toHaveBeenCalled();
    expect(list.models.map((m) => m.id)).toEqual(['cli-model']);
    expect(
      (await service.fetchModels('antigravity-cli', null)).models.map(
        (m) => m.id,
      ),
    ).toEqual(['cli-model']);
  });

  it('returns the saved shared catalogue only to the API caller when agy is signed out', async () => {
    const { service } = makeService({
      configValues: {
        'provider.antigravity-cli.modelCatalog': liveCatalog([
          { id: 'gemini-test', name: 'Gemini test' },
        ]),
      },
    });
    const discover = jest
      .fn()
      .mockRejectedValue(new ModelListError('not-signed-in'));
    service.registerDynamicFetcher('antigravity-cli', discover);
    const [api, cli] = await Promise.all([
      service.fetchModels('gemini-api', null),
      service.fetchModels('antigravity-cli', null),
    ]);
    expect(discover).toHaveBeenCalledTimes(1);
    expect(api).toMatchObject({
      models: [{ id: 'gemini-test' }],
      totalCount: 1,
      source: 'persisted',
      savedAt: expect.any(Number),
      failureReason: 'no-live-source',
    });
    expect(cli).toMatchObject({
      models: [],
      source: 'unavailable',
      failureReason: 'not-signed-in',
    });
  });

  it('reports no live source without a saved catalogue when agy is signed out', async () => {
    const { service } = makeService({});
    service.registerDynamicFetcher('antigravity-cli', jest.fn(), {
      signedIn: async () => false,
    });
    await expect(service.fetchModels('gemini-api', null)).resolves.toEqual({
      models: [],
      totalCount: 0,
      source: 'unavailable',
      failureReason: 'no-live-source',
    });
  });

  it('requires a saved Gemini key before shared discovery', async () => {
    const { service } = makeService({ geminiKey: 'missing' });
    const discover = jest.fn();
    service.registerDynamicFetcher('antigravity-cli', discover);
    await expect(service.fetchModels('gemini-api', null)).resolves.toEqual({
      models: [],
      totalCount: 0,
      source: 'unavailable',
      failureReason: 'no-key',
    });
    expect(discover).not.toHaveBeenCalled();
  });

  it('keeps failed native discovery credential-free and reports only a classified failure', async () => {
    const { service, config, logger } = makeService({
      activeProvider: 'gemini-api',
    });
    const sentinel = 'SENTINEL_GEMINI_KEY';
    const missing = await service.fetchModels('gemini-api', sentinel);
    expect(missing).toMatchObject({
      source: 'unavailable',
      models: [],
      failureReason: 'no-live-source',
    });
    const discover = jest.fn().mockRejectedValue(new Error(sentinel));
    service.registerDynamicFetcher('antigravity-cli', discover);
    const result = await service.fetchModels('gemini-api', sentinel);
    expect(discover).toHaveBeenCalledWith();
    expect(result).toMatchObject({
      source: 'unavailable',
      models: [],
      failureReason: 'unexpected',
    });
    expect(service.resolveActiveProviderId()).toBe('gemini-api');
    expect(config.set).not.toHaveBeenCalled();
    expect(
      JSON.stringify([
        missing,
        result,
        service.activeTierEnv(),
        logger.debug.mock.calls,
        logger.info.mock.calls,
        logger.warn.mock.calls,
        logger.error.mock.calls,
      ]),
    ).not.toContain(sentinel);
  });

  it('registers a fetcher and uses it when fetchModels is called for that provider', async () => {
    const { service } = makeService({});
    const fetcher = jest.fn().mockResolvedValue([
      {
        id: 'dyn-model',
        name: 'Dynamic Model',
        description: '',
        contextLength: 8192,
        supportsToolUse: true,
      },
    ]);

    service.registerDynamicFetcher('z-ai', fetcher);

    const result = await service.fetchModels('z-ai', null);

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(result.source).toBe('live');
    expect(result.models).toHaveLength(1);
    expect(result.models[0].id).toBe('dyn-model');
  });

  it('does not cache or persist an empty dynamic result, and reports it as empty', async () => {
    // This consumer caches and persists any NON-EMPTY result as a live
    // catalog for the full cache TTL. An empty result is `empty`: no list, no
    // invented rows, and the cache stays cold so the next call retries live.
    const { service, config } = makeService({});
    const fetcher = jest.fn().mockResolvedValue([]);
    service.registerDynamicFetcher('z-ai', fetcher);

    const result = await service.fetchModels('z-ai', null);
    await Promise.resolve();

    expect(result).toMatchObject({
      models: [],
      source: 'unavailable',
      failureReason: 'empty',
    });
    expect(config.set).not.toHaveBeenCalled();

    // No cache entry was written for the failure: the second call goes back
    // to the live fetcher instead of serving the failure for the TTL.
    await service.fetchModels('z-ai', null);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// persisted model catalog — fallback when a live fetch is unavailable
// ---------------------------------------------------------------------------

describe('ProviderModelsService persisted model catalog', () => {
  const CATALOG_KEY = 'provider.claude-cli.modelCatalog';

  it('reads the current Pi connection on every request, including tool-only pickers', async () => {
    const { service, config } = makeService({});
    const row = {
      id: 'local-model',
      name: 'Local',
      description: '',
      contextLength: 8192,
      supportsToolUse: false,
      toolUseUnknown: true,
    };
    const fetcher = jest
      .fn()
      .mockResolvedValueOnce([row])
      .mockResolvedValueOnce([]);
    service.registerDynamicFetcher('ptah-pi', fetcher);
    expect(await service.fetchModels('ptah-pi', null, true)).toMatchObject({
      models: [row],
      source: 'live',
    });
    expect(await service.fetchModels('ptah-pi', null)).toMatchObject({
      models: [],
      source: 'unavailable',
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(config.set).not.toHaveBeenCalled();
  });

  it('persists the catalog a dynamic fetcher returns', async () => {
    const { service, config } = makeService({});
    service.registerDynamicFetcher('claude-cli', async () => [
      {
        id: 'opus[1m]',
        name: 'Opus (1M context)',
        description: '',
        contextLength: 1000000,
        supportsToolUse: true,
      },
    ]);

    await service.fetchModels('claude-cli', null);
    // persistCatalog is fire-and-forget — let the microtask queue drain.
    await Promise.resolve();

    expect(config.set).toHaveBeenCalledWith(
      CATALOG_KEY,
      expect.objectContaining({
        schema: 2,
        origin: 'live',
        models: [expect.objectContaining({ id: 'opus[1m]' })],
        timestamp: expect.any(Number),
      }),
    );
  });

  it('falls back to the persisted live catalog when the live fetch fails', async () => {
    const savedAt = Date.now() - 1000;
    const { service } = makeService({
      configValues: {
        [CATALOG_KEY]: liveCatalog(
          [
            {
              id: 'opus[1m]',
              name: 'Opus (1M context)',
              description: '',
              contextLength: 1000000,
              supportsToolUse: true,
            },
            {
              id: 'claude-fable-5[1m]',
              name: 'Fable',
              description: '',
              contextLength: 1000000,
              supportsToolUse: true,
            },
          ],
          savedAt,
        ),
      },
    });
    service.registerDynamicFetcher('claude-cli', async () => {
      throw new Error('SDK bridge unavailable');
    });

    const result = await service.fetchModels('claude-cli', null);

    expect(result.models.map((m) => m.id)).toEqual([
      'opus[1m]',
      'claude-fable-5[1m]',
    ]);
    expect(result).toMatchObject({
      source: 'persisted',
      failureReason: 'unexpected',
      savedAt,
    });
  });

  it.each([
    ['older than 30 days', Date.now() - 31 * 24 * 60 * 60 * 1000],
    ['without a timestamp', null],
  ])(
    'ignores a persisted catalog %s: unavailable',
    async (_case, timestamp) => {
      const { service } = makeService({
        configValues: {
          [CATALOG_KEY]: liveCatalog(
            [
              {
                id: 'retired-model',
                name: 'Retired',
                description: '',
                contextLength: 0,
                supportsToolUse: true,
              },
            ],
            timestamp,
          ),
        },
      });
      service.registerDynamicFetcher('claude-cli', async () => {
        throw new Error('SDK bridge unavailable');
      });

      const result = await service.fetchModels('claude-cli', null);

      expect(result.source).toBe('unavailable');
      expect(result.models).toEqual([]);
    },
  );

  it('is unavailable when nothing is persisted', async () => {
    const { service } = makeService({});
    service.registerDynamicFetcher('claude-cli', async () => {
      throw new Error('SDK bridge unavailable');
    });

    const result = await service.fetchModels('claude-cli', null);

    expect(result).toEqual({
      models: [],
      totalCount: 0,
      source: 'unavailable',
      failureReason: 'unexpected',
    });
  });

  it('ignores a malformed persisted catalog rather than serving junk', async () => {
    const { service } = makeService({
      configValues: {
        [CATALOG_KEY]: liveCatalog([{ nope: true }, 'garbage']),
      },
    });
    service.registerDynamicFetcher('claude-cli', async () => {
      throw new Error('SDK bridge unavailable');
    });

    const result = await service.fetchModels('claude-cli', null);

    expect(result.source).toBe('unavailable');
    expect(result.models).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// live-catalogue tier derivation (TASK_2026_262)
// ---------------------------------------------------------------------------

/**
 * The third link in the tier chain: `userTiers ?? defaultTiers ?? liveDerived`.
 *
 * `openrouter`, `lm-studio` and `requesty` declare no `defaultTiers`, so before
 * this `applyPersistedTiers` ran for them and legitimately wrote nothing —
 * `followup-a-report.md:126-128` documents exactly that — and the chat path's
 * `'default'` reached the endpoint as the bare word `'opus'`. What these lock
 * in is not just "it now writes something" but the three things that make
 * writing something safe:
 *
 *   - precedence: a user's pick and a verified registry map both outrank the
 *     derivation, which is only ever consulted for a hole they left;
 *   - the read is synchronous, because `ModelResolver.resolve` is;
 *   - every failure of the out-of-band refresh — cold cache, offline local
 *     server, no key — is silent, non-throwing and leaves the previous state.
 */
describe('ProviderModelsService live-catalog tier derivation', () => {
  describe('resolveEffectiveTiers', () => {
    const staticOpus = getAnthropicProvider('z-ai')?.defaultTiers?.opus;

    it('keeps a static default when no catalogue is known', () => {
      const { service } = makeService({});
      expect(service.resolveEffectiveTiers('z-ai', {}).opus).toBe(staticOpus);
    });

    it('keeps a static default present in the known catalogue', () => {
      const { service } = makeService({});
      jest.spyOn(service, 'getCachedModelIds').mockReturnValue([staticOpus!]);
      expect(service.resolveEffectiveTiers('z-ai', {}).opus).toBe(staticOpus);
    });

    it('ignores one trailing context suffix on either side', () => {
      const { service } = makeService({});
      jest
        .spyOn(service, 'getCachedModelIds')
        .mockReturnValue([`${staticOpus}[1m]`]);
      expect(service.resolveEffectiveTiers('z-ai', {}).opus).toBe(staticOpus);
    });

    it('uses the live tier when the known catalogue lacks the static default', () => {
      const { service } = makeService({});
      jest.spyOn(service, 'getCachedModelIds').mockReturnValue(['live-opus']);
      jest.spyOn(service, 'getLiveDerivedTiers').mockReturnValue({
        opus: 'live-opus',
      });
      expect(service.resolveEffectiveTiers('z-ai', {}).opus).toBe('live-opus');
    });

    it('keeps a static default when no live tier can replace it', () => {
      const { service } = makeService({});
      jest.spyOn(service, 'getCachedModelIds').mockReturnValue(['other']);
      jest.spyOn(service, 'getLiveDerivedTiers').mockReturnValue({});
      expect(service.resolveEffectiveTiers('z-ai', {}).opus).toBe(staticOpus);
    });

    it('keeps tier preferences for providers with filtered catalogues', () => {
      const { service } = makeService({});
      const read = jest.spyOn(service, 'getCachedModelIds');
      const expected = getAnthropicProvider('openai-codex')?.defaultTiers?.opus;
      expect(service.resolveEffectiveTiers('openai-codex', {}).opus).toBe(
        expected,
      );
      expect(read).not.toHaveBeenCalled();
    });

    it('checks OpenCode preferences against its live catalog', () => {
      const { service } = makeService({});
      const read = jest
        .spyOn(service, 'getCachedModelIds')
        .mockReturnValue(['kimi-k3-1', 'glm-5.3']);
      expect(service.resolveEffectiveTiers('opencode-go', {}).opus).toBe(
        'kimi-k3-1',
      );
      expect(read).toHaveBeenCalledWith('opencode-go', undefined);
    });

    it('prefers the closest same-family live id over the derived tier', () => {
      const { service, logger } = makeService({});
      jest
        .spyOn(service, 'getCachedModelIds')
        .mockReturnValue(['claude-sonnet-5-1', 'claude-sonnet-6', 'other']);
      jest
        .spyOn(service, 'getLiveDerivedTiers')
        .mockReturnValue({ sonnet: 'other' });
      expect(service.resolveEffectiveTiers('opencode-zen', {}).sonnet).toBe(
        'claude-sonnet-5-1',
      );
      expect(logger.warn).toHaveBeenCalledWith(
        '[provider-auth] tier preference not in live catalog',
        {
          providerId: 'opencode-zen',
          tier: 'sonnet',
          preferred: getAnthropicProvider('opencode-zen')?.defaultTiers?.sonnet,
          resolved: 'claude-sonnet-5-1',
          rule: 'family',
        },
      );
    });

    it('lets a non-empty user tier win', () => {
      const { service } = makeService({});
      expect(
        service.resolveEffectiveTiers('z-ai', { opus: 'user-opus' }).opus,
      ).toBe('user-opus');
    });

    it('warns once per provider and tier across repeated calls', () => {
      // The warn-once set is per process; sakana is used by no other tier
      // case in this file.
      const { service, logger } = makeService({});
      jest.spyOn(service, 'getCachedModelIds').mockReturnValue(['live-sonnet']);
      jest.spyOn(service, 'getLiveDerivedTiers').mockReturnValue({
        sonnet: 'live-sonnet',
      });
      service.resolveEffectiveTiers('sakana', {});
      service.resolveEffectiveTiers('sakana', {});
      const warned = logger.warn.mock.calls.filter(
        ([message, context]) =>
          message === '[provider-auth] tier preference not in live catalog' &&
          (context as { tier?: string }).tier === 'sonnet',
      );
      expect(warned).toEqual([
        [
          '[provider-auth] tier preference not in live catalog',
          {
            providerId: 'sakana',
            tier: 'sonnet',
            preferred: getPtahCliLaneProvider('sakana')?.defaultTiers?.sonnet,
            resolved: 'live-sonnet',
            rule: 'derived',
          },
        ],
      ]);
    });
  });
  /** Catalogue shape a router returns: it names the tiers itself. */
  const ROUTER_MODELS = [
    {
      id: 'anthropic/claude-opus-4.5',
      name: 'Claude Opus 4.5',
      description: 'Frontier model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
    {
      id: 'anthropic/claude-sonnet-4.5',
      name: 'Claude Sonnet 4.5',
      description: 'Balanced model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
    {
      id: 'anthropic/claude-haiku-4.5',
      name: 'Claude Haiku 4.5',
      description: 'Fast model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
  ];

  /** Catalogue shape a local server returns: no tier words, uniform metadata. */
  const LOCAL_MODELS = [
    {
      id: 'qwen3-coder-30b',
      name: 'Qwen3 Coder 30B',
      description: '',
      contextLength: 4096,
      supportsToolUse: false,
    },
    {
      id: 'gemma-3-12b',
      name: 'Gemma 3 12B',
      description: '',
      contextLength: 4096,
      supportsToolUse: false,
    },
  ];

  /** Let the fire-and-forget refresh, and everything it awaits, settle. */
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };

  afterEach(() => {
    for (const tier of ['OPUS', 'SONNET', 'HAIKU']) {
      delete process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL_NAME`];
      delete process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL_DESCRIPTION`];
      delete process.env[
        `ANTHROPIC_DEFAULT_${tier}_MODEL_SUPPORTED_CAPABILITIES`
      ];
    }
  });

  it('writes real catalogue ids where a no-defaultTiers provider previously wrote nothing', async () => {
    // The Task 1.3 acceptance case, and the user-visible bug: `openrouter`
    // active, nothing selected. `resolve('default')` recurses to `'opus'` and
    // reads ANTHROPIC_DEFAULT_OPUS_MODEL — which used to be unset.
    const { service, authEnv } = makeService({
      configValues: {
        'provider.openrouter.modelCatalog': liveCatalog(ROUTER_MODELS),
      },
    });

    service.applyPersistedTiers('openrouter', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(
      'anthropic/claude-opus-4.5',
    );
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
      'anthropic/claude-sonnet-4.5',
    );
    expect(authEnv[ENV_HAIKU as keyof AuthEnv]).toBe(
      'anthropic/claude-haiku-4.5',
    );
    await settle();
  });

  it('reads the catalogue synchronously — the value is there before any await', () => {
    // Load-bearing. `ModelResolver.resolve` returns `string` and is called
    // from per-message hot paths, so a tier that only appears after a
    // microtask is a tier that is not there when the message is built.
    const { service, authEnv } = makeService({
      configValues: {
        'provider.openrouter.modelCatalog': liveCatalog(ROUTER_MODELS),
      },
    });

    service.applyPersistedTiers('openrouter', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeDefined();
  });

  it('lets a user pick outrank the live catalogue', async () => {
    const { service, authEnv } = makeService({
      configValues: {
        'provider.openrouter.mainAgent.modelTier.opus': 'openai/gpt-5.3-codex',
        'provider.openrouter.modelCatalog': liveCatalog(ROUTER_MODELS),
      },
    });

    service.applyPersistedTiers('openrouter', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('openai/gpt-5.3-codex');
    // The tiers the user did NOT pick still come from the catalogue.
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
      'anthropic/claude-haiku-4.5',
    );
    await settle();
  });

  it('replaces a tier preference absent from the known live catalogue', async () => {
    const expected = getAnthropicProvider(PROVIDER)?.defaultTiers?.opus;
    expect(expected).toBeTruthy();

    const { service, authEnv } = makeService({
      configValues: {
        [`provider.${PROVIDER}.modelCatalog`]: liveCatalog(ROUTER_MODELS),
      },
    });

    service.applyPersistedTiers(PROVIDER, 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(
      'anthropic/claude-opus-4.5',
    );
    await settle();
  });

  it('labels a live-derived tier from the same catalogue it was derived from', async () => {
    // `applyTierMetadata` used to look only in the in-memory cache, which is
    // cold on the very run where the persisted catalogue does the work — the
    // picker would have shown the raw id.
    const { service, authEnv } = makeService({
      configValues: {
        'provider.openrouter.modelCatalog': liveCatalog(ROUTER_MODELS),
      },
    });

    service.applyPersistedTiers('openrouter', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME).toBe('Claude Haiku 4.5');
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION).toBe(
      'Fast model',
    );
    await settle();
  });

  it('writes no capability var for a provider that declares none', async () => {
    const { service, authEnv } = makeService({});

    service.applyPersistedTiers('z-ai', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeTruthy();
    expect(
      authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES,
    ).toBeUndefined();
    expect(
      authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES,
    ).toBeUndefined();
    expect(
      authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES,
    ).toBeUndefined();
    await settle();
  });

  it('does not relabel tiers when no catalogue exists', async () => {
    // Labels come only from a list the provider returned; with none on hand
    // `_NAME` / `_DESCRIPTION` stay unset.
    const { service, authEnv } = makeService({});

    service.applyPersistedTiers('z-ai', 'mainAgent');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeTruthy();
    for (const tier of ['OPUS', 'SONNET', 'HAIKU'] as const) {
      expect(authEnv[`ANTHROPIC_DEFAULT_${tier}_MODEL_NAME`]).toBeUndefined();
      expect(
        authEnv[`ANTHROPIC_DEFAULT_${tier}_MODEL_DESCRIPTION`],
      ).toBeUndefined();
    }
    await settle();
  });

  it('recovers from a cold cache: nothing persisted, then the refresh lands', async () => {
    // The fresh-install case (R1). Nothing is cached and nothing is persisted,
    // so the synchronous pass writes nothing — and then the out-of-band fetch
    // makes the second pass succeed without anyone asking again.
    const { service, authEnv } = makeService({});

    service.switchActiveProvider('lm-studio');
    // Registered on the statement AFTER switchActiveProvider, exactly as
    // `local-proxy.strategy.ts:101-102` does it.
    service.registerDynamicFetcher('lm-studio', async () => LOCAL_MODELS);

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();

    await settle();

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gemma-3-12b');
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gemma-3-12b');
  });

  it('survives an offline local server without throwing or writing a guess', async () => {
    // LM Studio not running: the fetcher throws, `fetchModels` swallows it and
    // returns an empty list. The defined outcome is "unchanged", not a
    // fabricated id and not an unhandled rejection.
    const { service, authEnv } = makeService({});
    service.registerDynamicFetcher('lm-studio', async () => {
      throw new Error('connect ECONNREFUSED 127.0.0.1:1234');
    });

    expect(() => service.switchActiveProvider('lm-studio')).not.toThrow();
    await settle();

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(process.env[ENV_OPUS]).toBeUndefined();
  });

  it('fetches at most once per activation, and not at all when nothing is missing', async () => {
    // Bounded work. The refresh re-applies the tiers when it lands, and that
    // re-application must not schedule a refresh of its own.
    const fetcher = jest.fn().mockResolvedValue(LOCAL_MODELS);
    const { service } = makeService({});
    service.switchActiveProvider('lm-studio');
    service.registerDynamicFetcher('lm-studio', fetcher);
    await settle();

    expect(fetcher).toHaveBeenCalledTimes(1);

    // Everything resolves now, so a second activation asks for nothing.
    service.switchActiveProvider('lm-studio');
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('does not reach for a catalogue for a provider that has no route to one', async () => {
    // `anthropic` is not a registry entry and has no fetcher. The refresh must
    // notice and return, not call `fetchModels` and eat an "Unknown provider".
    const { service } = makeService({});
    expect(() =>
      service.applyPersistedTiers('anthropic', 'mainAgent'),
    ).not.toThrow();
    await settle();
    expect(process.env[ENV_OPUS]).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// reapplyTiersForWarmedCatalog — the catalogue somebody else fetched
// ---------------------------------------------------------------------------

/**
 * TASK_2026_262 residual hole 3, closed after Batch 3's error-channel scope was
 * cancelled.
 *
 * `applyPersistedTiers` derives from the catalogue on hand at the moment it
 * runs, and it runs at provider activation. `fetchModels` — which is all
 * `provider:listModels` does — warms both catalogue caches and writes no tier
 * env var. The gap that leaves is not hypothetical: a user whose local server
 * was down during activation, or whose activation-time refresh had not landed,
 * opens the model picker, sees a full catalogue, sends a message, and still
 * gets the bare tier word at the endpoint, because nothing re-ran the
 * derivation. Before this, only another provider activation cleared it — an
 * auth flow the user has no reason to re-enter.
 *
 * What these lock in is not "it now re-applies" but the three guards that make
 * re-applying safe, since the method runs off a UI action rather than an auth
 * flow:
 *
 *   - it never writes for a provider that is not the active one, because
 *     `applyPersistedTiers` writes process-global env and the picker is the one
 *     place a user routinely inspects a provider they are not using;
 *   - it writes nothing while the env vars already hold what the derivation
 *     selects, and a user's explicit pick outranks the derivation even when
 *     it does write;
 *   - it does not turn a picker open into a second network round trip.
 */
describe('ProviderModelsService.reapplyTiersForWarmedCatalog', () => {
  /** A local server's catalogue: no tier words, uniform metadata. */
  const LOCAL_MODELS = [
    {
      id: 'qwen3-coder-30b',
      name: 'Qwen3 Coder 30B',
      description: '',
      contextLength: 4096,
      supportsToolUse: false,
    },
    {
      id: 'gemma-3-12b',
      name: 'Gemma 3 12B',
      description: '',
      contextLength: 4096,
      supportsToolUse: false,
    },
  ];

  /** A router's catalogue: it names the tiers itself. */
  const ROUTER_MODELS = [
    {
      id: 'anthropic/claude-opus-4.5',
      name: 'Claude Opus 4.5',
      description: 'Frontier model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
    {
      id: 'anthropic/claude-sonnet-4.5',
      name: 'Claude Sonnet 4.5',
      description: 'Balanced model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
    {
      id: 'anthropic/claude-haiku-4.5',
      name: 'Claude Haiku 4.5',
      description: 'Fast model',
      contextLength: 200_000,
      supportsToolUse: true,
    },
  ];

  /** Let the fire-and-forget refresh, and everything it awaits, settle. */
  const settle = async (): Promise<void> => {
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
  };

  afterEach(() => {
    for (const tier of ['OPUS', 'SONNET', 'HAIKU']) {
      delete process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL_NAME`];
      delete process.env[`ANTHROPIC_DEFAULT_${tier}_MODEL_DESCRIPTION`];
      delete process.env[
        `ANTHROPIC_DEFAULT_${tier}_MODEL_SUPPORTED_CAPABILITIES`
      ];
    }
  });

  it('fills the tiers a picker fetch made derivable, where activation could not', async () => {
    // The residual hole end to end, in the shape a user actually meets it:
    // LM Studio's inference endpoint is up but `/v1/models` is not when the
    // provider is activated, so the activation-time refresh fetches nothing
    // and every tier stays unset. Nothing retries on a timer, by design. The
    // user then opens the model picker — which succeeds, because by now the
    // server is answering — and before this the env stayed empty anyway.
    let modelsEndpointUp = false;
    const { service, authEnv } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'lm-studio',
      },
    });
    // A dynamic fetcher stands in for the picker's HTTP call: `fetchModels`
    // warms `modelCache` and persists the catalogue identically on both of its
    // live routes, and this one needs no axios mock.
    service.registerDynamicFetcher('lm-studio', async () => {
      if (!modelsEndpointUp) {
        throw new Error('connect ECONNREFUSED 127.0.0.1:1234');
      }
      return LOCAL_MODELS;
    });

    service.switchActiveProvider('lm-studio');
    await settle();
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();

    modelsEndpointUp = true;
    await service.fetchModels('lm-studio', null);
    service.reapplyTiersForWarmedCatalog('lm-studio');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gemma-3-12b');
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('gemma-3-12b');
    expect(authEnv[ENV_SONNET as keyof AuthEnv]).toBe('gemma-3-12b');
    await settle();
  });

  it('refuses to write for a provider that is not the active one', async () => {
    // The guard the picker makes necessary. `applyPersistedTiers` takes a
    // provider id and writes process-global env; it does not check activeness.
    // Browsing LM Studio's models while OpenRouter is the active provider must
    // not repoint the OpenRouter session at ids OpenRouter cannot serve — a
    // silent wrong-model send, which is strictly worse than the 404 this
    // carrier exists to remove.
    const { service, authEnv } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openrouter',
      },
    });
    service.registerDynamicFetcher('lm-studio', async () => LOCAL_MODELS);

    service.switchActiveProvider('openrouter');
    await settle();
    // OpenRouter declares no `defaultTiers` and has no catalogue here, so the
    // active provider genuinely HAS a hole — only the activeness guard is
    // standing between LM Studio's ids and it.
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();

    await service.fetchModels('lm-studio', null);
    service.reapplyTiersForWarmedCatalog('lm-studio');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBeUndefined();
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBeUndefined();
    expect(process.env[ENV_OPUS]).toBeUndefined();
    await settle();
  });

  it('leaves a user pick alone and fills only around it', async () => {
    // The precedence contract, `userTiers ?? providerDefaults ?? liveDerived`,
    // holds on this trigger too — and twice over: the pick is never reached,
    // and `applyPersistedTiers` would rank it above the derivation if it were.
    const { service, authEnv } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openrouter',
        'provider.openrouter.mainAgent.modelTier.opus': 'openai/gpt-5.3-codex',
      },
    });
    // Activation runs with nothing to derive from — no key, so the
    // `modelsEndpoint` route yields nothing and no catalogue is cached. The
    // user's pick lands; the two tiers they did not pick do not.
    service.switchActiveProvider('openrouter');
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('openai/gpt-5.3-codex');
    await settle();
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBeUndefined();

    service.registerDynamicFetcher('openrouter', async () => ROUTER_MODELS);
    await service.fetchModels('openrouter', 'sk-or-test');
    service.reapplyTiersForWarmedCatalog('openrouter');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('openai/gpt-5.3-codex');
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe(
      'anthropic/claude-sonnet-4.5',
    );
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
      'anthropic/claude-haiku-4.5',
    );
    await settle();
  });

  it('declines silently when there is no hole to fill', async () => {
    // The picker is opened often and every re-application re-derives, re-writes
    // three env vars and re-resolves their display metadata. A configuration
    // that already resolves has nothing to gain from any of it, so the method
    // returns before it acts — observable as the absence of the one line it
    // logs when it does act.
    //
    // Stated plainly because it is a weaker guarantee than the other two: this
    // guard is a cheap exit, not a safety property. `applyPersistedTiers` is
    // idempotent over a resolved configuration, so removing this guard would
    // waste work rather than corrupt anything.
    const { service, authEnv, logger } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'lm-studio',
      },
    });
    service.registerDynamicFetcher('lm-studio', async () => LOCAL_MODELS);

    service.switchActiveProvider('lm-studio');
    await settle();
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gemma-3-12b');

    logger.debug.mockClear();
    service.reapplyTiersForWarmedCatalog('lm-studio');
    await settle();

    expect(logger.debug).not.toHaveBeenCalledWith(
      expect.stringContaining('re-applying tiers'),
      expect.anything(),
    );
  });

  it('does not turn a picker open into a second round trip when nothing was warmed', async () => {
    // The catalogue came back empty, so the derivation still has nothing to
    // work from. Re-applying regardless would find the same hole and schedule
    // ANOTHER out-of-band fetch — a network call that cannot succeed where the
    // one the user just triggered did not.
    const fetcher = jest.fn().mockResolvedValue([]);
    const { service } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'lm-studio',
      },
    });
    service.registerDynamicFetcher('lm-studio', fetcher);

    service.switchActiveProvider('lm-studio');
    await settle();
    expect(fetcher).toHaveBeenCalledTimes(1);

    await service.fetchModels('lm-studio', null);
    expect(fetcher).toHaveBeenCalledTimes(2);

    service.reapplyTiersForWarmedCatalog('lm-studio');
    await settle();

    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('swallows its own failure rather than throwing into the RPC handler', () => {
    // It hangs off `provider:listModels`, whose handler re-throws anything it
    // does not recognise. A settings read that fails must not turn a
    // successful model list into an RPC failure.
    const logger = createMockLogger();
    const config = createMockConfigManager({ values: {} });
    // An unreadable store fails every lookup, including the stored-value check.
    const unreadable = (): never => {
      throw new Error('settings store unreadable');
    };
    const throwingScope = {
      read: unreadable,
      isStored: unreadable,
    } as unknown as WorkspaceScopeResolver;

    const service = new ProviderModelsService(
      logger as unknown as Logger,
      config as unknown as import('@ptah-extension/vscode-core').ConfigManager,
      new ActiveProviderResolver(throwingScope),
    );

    expect(() =>
      service.reapplyTiersForWarmedCatalog('openrouter'),
    ).not.toThrow();
    expect(
      service.activeTierEnv().ANTHROPIC_DEFAULT_OPUS_MODEL,
    ).toBeUndefined();
  });

  it('replaces a tier preference the warmed catalog retired', async () => {
    // The hole the old guard left: on a cold start `resolveEffectiveTiers`
    // keeps the static default (no catalogue is known), so activation wrote
    // it into all three tier env vars — and the old guard then returned early
    // for exactly that state, so the default survived the pick that proved it
    // absent. Z.AI's opus default (`glm-5.3`) is retired from the
    // warmed catalogue. The surviving same-family model takes precedence
    // over the explicitly named Opus candidate.
    const { service, authEnv } = makeService({
      configValues: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
    });
    service.switchActiveProvider('z-ai');
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.3');
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('glm-5.2');
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('glm-5.3-flash');

    service.registerDynamicFetcher('z-ai', async () => [
      {
        id: 'glm-5.2',
        name: 'GLM 5.2',
        description: '',
        contextLength: 262144,
        supportsToolUse: true,
      },
      {
        id: 'glm-5.3-flash',
        name: 'GLM 5.3 Flash',
        description: '',
        contextLength: 1048576,
        supportsToolUse: true,
      },
      {
        id: 'glm-opus-next',
        name: 'GLM Opus Next',
        description: '',
        contextLength: 524288,
        supportsToolUse: true,
      },
    ]);
    await service.fetchModels('z-ai', null);
    service.reapplyTiersForWarmedCatalog('z-ai');

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('glm-5.2');
    // Defaults the catalog still contains are left exactly as they were.
    expect(authEnv.ANTHROPIC_DEFAULT_SONNET_MODEL).toBe('glm-5.2');
    expect(authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe('glm-5.3-flash');
    expect(authEnv[ENV_OPUS as keyof AuthEnv]).toBe('glm-5.2');
    await settle();
  });
});

// ---------------------------------------------------------------------------
// per-tier display metadata env vars
// ---------------------------------------------------------------------------

describe('ProviderModelsService tier metadata env vars', () => {
  const ENV_OPUS_NAME = 'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME';
  const ENV_OPUS_DESC = 'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION';
  const ENV_OPUS_CAPS = 'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES';

  afterEach(() => {
    delete process.env[ENV_OPUS_NAME];
    delete process.env[ENV_OPUS_DESC];
    delete process.env[ENV_OPUS_CAPS];
  });

  it('publishes the provider model label and description alongside the id', async () => {
    const { service, authEnv } = makeService({
      activeProvider: 'openai-codex',
    });
    service.registerDynamicFetcher('openai-codex', async () => [
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6 Luna',
        description: 'Most capable Codex model',
        contextLength: 400000,
        supportsToolUse: true,
      },
    ]);
    await service.fetchModels('openai-codex', null);

    await service.setModelTier(
      'openai-codex',
      'opus',
      'gpt-5.6-luna',
      'mainAgent',
    );

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe('gpt-5.6-luna');
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME).toBe('GPT-5.6 Luna');
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION).toBe(
      'Most capable Codex model',
    );
  });

  it('omits the capability allowlist when the provider declares none', async () => {
    const { service, authEnv } = makeService({
      activeProvider: 'openai-codex',
    });
    service.registerDynamicFetcher('openai-codex', async () => [
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6 Luna',
        description: '',
        contextLength: 400000,
        supportsToolUse: true,
      },
    ]);
    await service.fetchModels('openai-codex', null);

    await service.setModelTier(
      'openai-codex',
      'opus',
      'gpt-5.6-luna',
      'mainAgent',
    );

    // Setting it would tell the SDK every unlisted capability is unsupported.
    expect(
      authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES,
    ).toBeUndefined();
    expect(process.env[ENV_OPUS_CAPS]).toBeUndefined();
  });

  it('emits a comma-separated allowlist when the provider does declare capabilities', async () => {
    const { service, authEnv } = makeService({
      activeProvider: 'openai-codex',
    });
    service.registerDynamicFetcher('openai-codex', async () => [
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6 Luna',
        description: '',
        contextLength: 400000,
        supportsToolUse: true,
        capabilities: ['thinking', 'effort'] as const,
      },
    ]);
    await service.fetchModels('openai-codex', null);

    await service.setModelTier(
      'openai-codex',
      'opus',
      'gpt-5.6-luna',
      'mainAgent',
    );

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES).toBe(
      'thinking,effort',
    );
  });

  it('clearAllTierEnvVars clears the metadata vars too', async () => {
    const { service, authEnv } = makeService({
      activeProvider: 'openai-codex',
    });
    service.registerDynamicFetcher('openai-codex', async () => [
      {
        id: 'gpt-5.6-luna',
        name: 'GPT-5.6 Luna',
        description: 'Most capable Codex model',
        contextLength: 400000,
        supportsToolUse: true,
      },
    ]);
    await service.fetchModels('openai-codex', null);
    await service.setModelTier(
      'openai-codex',
      'opus',
      'gpt-5.6-luna',
      'mainAgent',
    );

    service.clearAllTierEnvVars();

    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_NAME).toBeUndefined();
    expect(authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION).toBeUndefined();
    expect(process.env[ENV_OPUS_NAME]).toBeUndefined();
    expect(process.env[ENV_OPUS_DESC]).toBeUndefined();
  });
});
