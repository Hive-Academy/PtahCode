/**
 * PtahCliRegistry — Sakana per-agent translation-proxy lifecycle spec.
 *
 * Sakana is the first apiKey + requiresProxy provider reachable via ptah-cli.
 * `buildAuthEnv` (direct base URL) is NOT correct for it — the Anthropic-speaking
 * SDK must talk to a LOCAL proxy that translates to Sakana's OpenAI endpoint.
 * This spec proves the registry:
 *   (a) starts a FRESH per-agent SakanaTranslationProxy bound to the stored key
 *   (b) sets ANTHROPIC_BASE_URL to the proxy URL (NOT api.sakana.ai) +
 *       ANTHROPIC_AUTH_TOKEN to the proxy placeholder
 *   (c) stops the proxy when the spawn stream loop resolves
 *
 * Drives the REAL spawnAgent() up to the SDK queryFn() call, capturing the
 * `options.env` production code hands to the SDK.
 *
 * Source-under-test:
 *   libs/backend/cli-agent-runtime/src/lib/ptah-cli/ptah-cli-registry.ts
 */

import 'reflect-metadata';

import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import type { IAuthSecretsService } from '@ptah-extension/vscode-core';
import type {
  SdkModuleLoader,
  SdkMessageTransformer,
  SdkPermissionHandler,
  Options,
} from '@ptah-extension/agent-sdk';
import type { ProviderModelsService } from '@ptah-extension/auth-providers';
import type { PtahCliConfig, AuthEnv } from '@ptah-extension/shared';

const SAKANA_PROXY_URL = 'http://127.0.0.1:9876';

// Per-agent proxy double — start()/stop()/isRunning() tracked for assertions.
const proxyStart = jest.fn(async () => ({ port: 9876, url: SAKANA_PROXY_URL }));
const proxyStop = jest.fn(async () => undefined);
let proxyRunning = false;
const createSakanaProxyForKey = jest.fn((_apiKey: string, _logger: Logger) => {
  proxyRunning = false;
  return {
    start: jest.fn(async () => {
      proxyRunning = true;
      return proxyStart();
    }),
    stop: jest.fn(async () => {
      proxyRunning = false;
      return proxyStop();
    }),
    isRunning: jest.fn(() => proxyRunning),
    getUrl: jest.fn(() => (proxyRunning ? SAKANA_PROXY_URL : undefined)),
  };
});

jest.mock('@ptah-extension/auth-providers', () => {
  const actual = jest.requireActual('@ptah-extension/auth-providers');
  return {
    ...actual,
    createSakanaProxyForKey: (apiKey: string, logger: Logger) =>
      createSakanaProxyForKey(apiKey, logger),
  };
});

jest.mock('@ptah-extension/agent-sdk', () => {
  const actual = jest.requireActual('@ptah-extension/agent-sdk');
  return {
    ...actual,
    getAnthropicProvider: jest.fn(() => ({
      id: 'sakana',
      name: 'Sakana (Fugu)',
      baseUrl: 'https://api.sakana.ai/v1',
      authEnvVar: 'ANTHROPIC_AUTH_TOKEN',
      authType: 'apiKey',
      requiresProxy: true,
      isLocal: false,
      keyPrefix: '',
      helpUrl: '',
      description: '',
      keyPlaceholder: '',
      maskedKeyDisplay: '',
      defaultTiers: { sonnet: 'fugu', opus: 'fugu-ultra', haiku: 'fugu' },
    })),
    getProviderAuthEnvVar: jest.fn(() => 'ANTHROPIC_AUTH_TOKEN'),
    buildSafeEnv: jest.fn((env: unknown) => env),
  };
});

// Imported AFTER the mocks so the registry binds to the mocked module.
import { PtahCliRegistry } from './ptah-cli-registry';
import { PtahCliStreamLoop } from './helpers/ptah-cli-stream-loop.service';
import { createFakeSdkProcessSpawner } from './testing/fake-sdk-process-spawner';

async function* emptyStream(): AsyncGenerator<never, void, unknown> {
  // No messages — streamLoop.run resolves with exit code 0.
}

interface SpawnHarness {
  registry: PtahCliRegistry;
  logger: ReturnType<typeof createMockLogger>;
  getCapturedEnv: () => AuthEnv | undefined;
  queryFn: jest.Mock;
  getCliJsPath: jest.Mock;
}

function buildHarness(config: PtahCliConfig): SpawnHarness {
  const logger = createMockLogger();

  let capturedEnv: AuthEnv | undefined;
  const queryFn = jest.fn((args: { options?: Options }) => {
    capturedEnv = args.options?.env as AuthEnv | undefined;
    return emptyStream();
  });

  const getCliJsPath = jest.fn().mockResolvedValue(undefined);
  const moduleLoader = {
    getQueryFunction: jest.fn().mockResolvedValue(queryFn),
    getCliJsPath,
  } as unknown as SdkModuleLoader;

  const messageTransformer = {
    createIsolated: jest.fn().mockReturnValue({
      transform: jest.fn().mockReturnValue([]),
    }),
  } as unknown as SdkMessageTransformer;

  const permissionHandler = {
    getPermissionLevel: jest.fn().mockReturnValue('yolo'),
    createCallback: jest.fn(),
  } as unknown as SdkPermissionHandler;

  const authSecrets = {
    getProviderKey: jest.fn().mockResolvedValue('sakana-stored-key'),
  } as unknown as IAuthSecretsService;

  const providerModels = {
    resolveEffectiveTiers: jest.fn(specTierPreferences),
    getCachedModelIds: jest.fn(() => null),
    getModelTiers: jest.fn().mockReturnValue({
      sonnet: null,
      opus: null,
      haiku: null,
    }),
  } as unknown as ProviderModelsService;

  const configPersistence = {
    loadConfigs: jest.fn().mockReturnValue([config]),
  } as unknown as never;

  const spawnOptionsService = {
    assembleSpawnOptions: jest.fn().mockResolvedValue({
      builtinPolicy: { disallowedTools: [], deniedSkillNames: [] },
      mcpServers: {},
      hooks: undefined,
      autoCompact: {},
      systemPromptMode: 'append',
      systemPromptContent: undefined,
    }),
  } as unknown as never;

  const configManager = {
    get: jest.fn(() => undefined),
  } as unknown as never;

  const registry = new PtahCliRegistry(
    logger as unknown as Logger,
    authSecrets,
    moduleLoader,
    messageTransformer,
    permissionHandler,
    null as never,
    null as never,
    null as never,
    providerModels,
    configPersistence,
    spawnOptionsService,
    null as never,
    configManager,
    createFakeSdkProcessSpawner(),
  );

  return {
    registry,
    logger,
    getCapturedEnv: () => capturedEnv,
    queryFn,
    getCliJsPath,
  };
}

const SAKANA_CONFIG: PtahCliConfig = {
  id: 'pc-sakana-001',
  name: 'Sakana Agent',
  providerId: 'sakana',
  enabled: true,
  tierMappings: undefined,
  updatedAt: 0,
};

/**
 * Stand-in for `ProviderModelsService.resolveEffectiveTiers` with no live
 * catalogue on hand: the caller's tier, else the provider's preference (read
 * from the provider lookup this spec mocks).
 */
function specTierPreferences(
  providerId: string,
  user: Partial<Record<'sonnet' | 'opus' | 'haiku', string | null | undefined>>,
): Partial<Record<'sonnet' | 'opus' | 'haiku', string>> {
  const { getAnthropicProvider } = jest.requireMock<
    typeof import('@ptah-extension/agent-sdk')
  >('@ptah-extension/agent-sdk');
  const preferred = getAnthropicProvider(providerId)?.defaultTiers;
  const pick = (tier: 'sonnet' | 'opus' | 'haiku'): string | undefined =>
    user[tier] || preferred?.[tier];
  return { sonnet: pick('sonnet'), opus: pick('opus'), haiku: pick('haiku') };
}

describe('PtahCliRegistry.spawnAgent — Sakana proxy lifecycle', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    proxyStart.mockClear();
    proxyStop.mockClear();
    createSakanaProxyForKey.mockClear();
    proxyRunning = false;
  });

  it('starts a fresh per-agent Sakana proxy bound to the stored key', async () => {
    const harness = buildHarness(SAKANA_CONFIG);

    const result = await harness.registry.spawnAgent(
      SAKANA_CONFIG.id,
      'do work',
    );

    expect('status' in result).toBe(false);
    expect(createSakanaProxyForKey).toHaveBeenCalledTimes(1);
    expect(createSakanaProxyForKey.mock.calls[0][0]).toBe('sakana-stored-key');
    expect(proxyStart).toHaveBeenCalledTimes(1);
  });

  it('points ANTHROPIC_BASE_URL at the proxy URL (NOT api.sakana.ai) with the placeholder token', async () => {
    const harness = buildHarness(SAKANA_CONFIG);

    await harness.registry.spawnAgent(SAKANA_CONFIG.id, 'do work');

    const env = harness.getCapturedEnv();
    expect(env?.ANTHROPIC_BASE_URL).toBe(SAKANA_PROXY_URL);
    expect(env?.ANTHROPIC_BASE_URL).not.toContain('api.sakana.ai');
    expect(env?.ANTHROPIC_AUTH_TOKEN).toBe('sakana-proxy-token');
  });

  it('checks the original resume owner before the SDK query and cleans up on refusal', async () => {
    const harness = buildHarness(SAKANA_CONFIG);
    const checkResumeOwner = jest.fn(() => {
      throw new Error('Ptah watchdog paused new work.');
    });

    await expect(
      harness.registry.spawnAgent(SAKANA_CONFIG.id, 'fresh handoff', {
        checkResumeOwner,
      }),
    ).rejects.toThrow('Ptah watchdog paused new work.');

    expect(checkResumeOwner).toHaveBeenCalledTimes(1);
    expect(harness.getCapturedEnv()).toBeUndefined();
    expect(proxyStop).toHaveBeenCalledTimes(1);
  });

  it.each([undefined, 'session-1'])(
    'never sends the query after a stop during setup and releases the proxy (resume: %s)',
    async (resumeSessionId) => {
      const harness = buildHarness(SAKANA_CONFIG);
      let stopped = false;
      // The last await of the setup: a stop here is the latest one possible.
      harness.getCliJsPath.mockImplementationOnce(async () => {
        stopped = true;
        return undefined;
      });

      await expect(
        harness.registry.spawnAgent(SAKANA_CONFIG.id, 'do work', {
          resumeSessionId,
          checkSpawnActive: () => {
            if (stopped) throw new Error('Spawn stopped before launch: a');
          },
        }),
      ).rejects.toThrow('Spawn stopped before launch: a');

      expect(harness.queryFn).not.toHaveBeenCalled();
      expect(proxyStop).toHaveBeenCalledTimes(1);
    },
  );

  it('stops the proxy when the spawn stream loop resolves', async () => {
    const harness = buildHarness(SAKANA_CONFIG);

    const result = await harness.registry.spawnAgent(
      SAKANA_CONFIG.id,
      'do work',
    );
    expect('status' in result).toBe(false);

    // streamLoop.run resolves on the microtask queue after spawn returns.
    await new Promise((resolve) => setImmediate(resolve));

    expect(proxyStop).toHaveBeenCalledTimes(1);
  });

  it.each([new Error('stream failed'), 'stream failed'])(
    'logs a rejected stream loop, fails pending turns and stops the proxy (%p)',
    async (error: unknown) => {
      let rejectStream!: (reason: unknown) => void;
      jest.spyOn(PtahCliStreamLoop.prototype, 'run').mockReturnValueOnce(
        new Promise<number>((_resolve, reject) => {
          rejectStream = reject;
        }),
      );
      const harness = buildHarness(SAKANA_CONFIG);
      const result = await harness.registry.spawnAgent(
        SAKANA_CONFIG.id,
        'do work',
      );
      if ('status' in result) throw new Error(result.message);
      const continuation = await result.handle.continue?.('follow-up');
      if (!continuation) throw new Error('Expected a continuation handle');

      rejectStream(error);

      await expect(result.handle.done).resolves.toBe(1);
      await expect(continuation.done).resolves.toBe(1);
      expect(harness.logger.error).toHaveBeenCalledWith(
        '[PtahCliRegistry] spawnAgent stream loop error: stream failed',
      );
      expect(proxyStop).toHaveBeenCalledTimes(1);
    },
  );
});
