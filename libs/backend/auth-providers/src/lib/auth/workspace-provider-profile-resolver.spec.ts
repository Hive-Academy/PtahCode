/**
 * WorkspaceProviderProfileResolver — the per-workspace tier chain.
 *
 * TASK_2026_262 Batch 2, task 2.1. This class holds its own copy of the
 * `persisted ?? defaults` chain because it writes an ISOLATED snapshot rather
 * than the process-global `authEnv` — which is exactly why Batch 1's fix to
 * `ProviderModelsService.applyPersistedTiers` did not reach it, and why a
 * workspace pinned to a provider that declares no `defaultTiers` still sent the
 * bare word `'opus'` after the foreground chat path stopped doing so.
 *
 * These specs drive the REAL collaborators for the whole resolution chain —
 * `ProviderModelsService` reading a persisted catalogue off a mock
 * `ConfigManager`, the real `ModelResolver`, the real `ActiveProviderResolver`
 * — because every link that matters here is a link BETWEEN those objects. A
 * suite that stubbed `getLiveDerivedTiers` would assert that this file calls a
 * function, not that a workspace ends up on a servable model.
 *
 * Provider choices are deliberate and load-bearing:
 *   - `requesty`: `requiresProxy: false`, `authType: 'apiKey'`, and no
 *     `defaultTiers` — its own entry says "tiers come from the live model list
 *     instead" (`requesty-provider-entry.ts:19-23`). The direct third-party
 *     path, with no proxy in the way.
 *   - `z-ai`: declares all three `defaultTiers`. The precedence control,
 *     and the proof that removing the ladder's `defaultTiers` rung changed
 *     nothing.
 */

import 'reflect-metadata';
import { resolve } from 'node:path';
import { CodexHomeResolver } from '../providers/codex/codex-home-resolver';
import {
  normalizeCodexHomeKey,
  normalizeCodexWorkspaceKey,
} from '@ptah-extension/codex-runtime';
import type { SessionRuntimeIdentity } from '@ptah-extension/shared';

import {
  createMockConfigManager,
  createMockAuthSecretsService,
} from '@ptah-extension/vscode-core/testing';
import { createMockLogger } from '@ptah-extension/shared/testing';
import {
  CODEX_DEFAULT_TIERS,
  getAnthropicProvider,
  type AuthEnv,
  type ProviderAmbientClaudeStatus,
} from '@ptah-extension/shared';
import type {
  ConfigManager,
  IAuthSecretsService,
  Logger,
} from '@ptah-extension/vscode-core';
import type { WorkspaceScopeResolver } from '@ptah-extension/settings-core';

import {
  isConcreteModelId,
  isSetupModelIdForAuth,
  isTierAliasModelId,
  resolveDirectApiKey,
  WorkspaceProviderProfileResolver,
} from './workspace-provider-profile-resolver';
import { ProviderModelsService } from '../provider-models.service';
import { ModelResolver } from './model-resolver';
import { ActiveProviderResolver } from './active-provider-resolver';
import type { ProviderProxyPool } from './provider-proxy-pool';
import type { AuthManager } from './auth-manager';
import type { ActiveAuth } from './active-provider-resolver';
import type { IOpenRouterAuthService } from '../providers/openrouter';
import {
  AuthRequiredError,
  resetSharedAmbientEnvSeedForTests,
} from '@ptah-extension/agent-sdk';
import type { ActiveAuthEnvView } from '@ptah-extension/auth-providers-tokens';
/** An active auth view over a live env object the spec mutates in place. */
function liveView(env: AuthEnv): ActiveAuthEnvView {
  return { get: () => env, active: () => env, revision: () => 0 };
}

const WORKSPACE =
  process.platform === 'win32'
    ? 'D:/projects/pinned-workspace'
    : '/projects/pinned-workspace';

/** A router-shaped catalogue: the provider names the tiers itself. */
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

interface Harness {
  resolver: WorkspaceProviderProfileResolver;
  activeProviderResolver: ActiveProviderResolver;
  /** The process-global auth env. Nothing here may write it. */
  globalAuthEnv: AuthEnv;
  acquire: jest.Mock;
  configureAuthentication: jest.Mock;
  /** Mutable: what the shared AuthEnv is configured for. */
  shared: { auth: ActiveAuth | null };
  logger: ReturnType<typeof createMockLogger>;
  getProviderKey: IAuthSecretsService['getProviderKey'];
  /** The ambient Claude CLI login read. */
  ambientRead: jest.Mock<Promise<ProviderAmbientClaudeStatus>, []>;
}

function createHarness(opts: {
  /** Per-workspace settings, read through `readForPath`. */
  workspaceSettings?: Record<string, unknown>;
  /** Values on the mock ConfigManager (persisted catalogue, tier overrides). */
  configValues?: Record<string, unknown>;
  providerKeys?: Record<string, string>;
  /**
   * Whether `workspaceSettings` are the workspace's OWN overrides (default) or
   * only the app/global values it inherits.
   */
  ownOverride?: boolean;
  /** What the shared AuthEnv is configured for (`AuthManager`). */
  sharedAuth?: ActiveAuth | null;
  /** Workspace-scoped overrides by path, over `workspaceSettings` (mutable). */
  settingsByPath?: Record<string, Record<string, unknown>>;
  /** The Anthropic API key in SecretStorage (`authSecrets.getCredential('apiKey')`). */
  apiKey?: string;
  /** What the ambient Claude CLI login reader answers. */
  ambientState?: ProviderAmbientClaudeStatus['state'];
  /** Optional proxy auth service stubs for Setup pre-acquire checks. */
  openRouterAuth?: Partial<IOpenRouterAuthService>;
}): Harness {
  const mockLogger = createMockLogger();
  const logger = mockLogger as unknown as Logger;
  const config = createMockConfigManager({
    values: opts.configValues ?? {},
  }) as unknown as ConfigManager;
  const authSecrets = createMockAuthSecretsService({
    providerKeys: opts.providerKeys,
    credentials: opts.apiKey === undefined ? {} : { apiKey: opts.apiKey },
  }) as unknown as IAuthSecretsService;
  const ambientRead = jest.fn(async (): Promise<ProviderAmbientClaudeStatus> =>
    opts.ambientState === 'connected' || opts.ambientState === 'signed-out'
      ? { state: opts.ambientState, checkedAt: '2026-10-29T00:00:00.000Z' }
      : { state: 'unknown', reason: 'timeout', checkedAt: null },
  );

  const settings = opts.workspaceSettings ?? {};
  const readForPath = <T>(key: string, path: string): T | undefined =>
    (opts.settingsByPath?.[path]?.[key] ?? settings[key]) as T | undefined;
  const scope = {
    read: <T>(key: string): T | undefined => settings[key] as T | undefined,
    readForPath,
    isStored: (key: string): boolean => settings[key] !== undefined,
    isStoredForPath: (key: string, path: string): boolean =>
      readForPath(key, path) !== undefined,
    hasOverrideForPath: (key: string): boolean =>
      (opts.ownOverride ?? true) && key in settings,
  } as unknown as WorkspaceScopeResolver;

  const globalAuthEnv: AuthEnv = {};
  const activeProviderResolver = new ActiveProviderResolver(scope);
  const providerModels = new ProviderModelsService(
    logger,
    config,
    activeProviderResolver,
  );
  const modelResolver = new ModelResolver(logger, liveView(globalAuthEnv));

  const acquire = jest.fn(async () => ({
    baseUrl: 'http://127.0.0.1:51234',
    authToken: 'isolated-proxy-token',
  }));
  const proxyPool = { acquire } as unknown as ProviderProxyPool;
  const shared = { auth: opts.sharedAuth ?? null };
  const configureAuthentication = jest.fn();
  const authManager = {
    configureAuthentication,
    getConfiguredAuth: () => shared.auth,
  } as unknown as AuthManager;

  const resolver = new WorkspaceProviderProfileResolver(
    logger,
    config,
    authSecrets,
    providerModels,
    modelResolver,
    activeProviderResolver,
    authManager,
    proxyPool,
    new CodexHomeResolver('synthetic-codex-home'),
    { read: ambientRead },
    opts.openRouterAuth as IOpenRouterAuthService | undefined,
  );

  return {
    resolver,
    activeProviderResolver,
    globalAuthEnv,
    acquire,
    shared,
    configureAuthentication,
    logger: mockLogger,
    getProviderKey: authSecrets.getProviderKey,
    ambientRead,
  };
}

// ---------------------------------------------------------------------------
// The behaviour change (TASK_2026_262 task 2.1)
// ---------------------------------------------------------------------------

describe('WorkspaceProviderProfileResolver — live-catalogue tiers', () => {
  it('resolves a workspace pinned to a no-defaultTiers provider to a real catalogue id', async () => {
    // The acceptance case. `requesty` declares no `defaultTiers`, the user has
    // pinned no model, and the chat asks for `'default'` — which used to leave
    // this resolver as the literal string `'opus'`.
    expect(getAnthropicProvider('requesty')?.defaultTiers).toBeUndefined();

    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
      configValues: {
        'provider.requesty.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
      providerKeys: { requesty: 'rq-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      '',
    );

    expect(profile?.model).toBe('anthropic/claude-opus-4.5');
    expect(profile?.authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
      'anthropic/claude-haiku-4.5',
    );
  });

  it('reaches the proxy path too — the snapshot is built the same way there', async () => {
    // `openrouter` is `requiresProxy: true`, so it takes the ProviderProxyPool
    // branch. Both branches call the same `applyProviderTiers`; this proves the
    // fix is not on one of them only.
    const { resolver, acquire } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'openrouter',
      },
      configValues: {
        'provider.openrouter.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(acquire).toHaveBeenCalled();
    expect(profile?.model).toBe('anthropic/claude-opus-4.5');
  });

  it('does not write the process-global auth env or process.env', async () => {
    // The whole reason this class exists. A snapshot that leaked would repoint
    // the user's other workspaces mid-conversation.
    const before = { ...process.env };
    const { resolver, globalAuthEnv } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
      configValues: {
        'provider.requesty.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
      providerKeys: { requesty: 'rq-key' },
    });

    await resolver.resolveProviderProfileForWorkspace(WORKSPACE, '');

    expect(globalAuthEnv).toEqual({});
    expect({ ...process.env }).toEqual(before);
  });

  it('lets a user tier outrank the catalogue, tier by tier', async () => {
    // Precedence identical to `applyPersistedTiers`: user > registry > live.
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
      configValues: {
        'provider.requesty.mainAgent.modelTier.opus': 'openai/gpt-5.3-codex',
        'provider.requesty.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
      providerKeys: { requesty: 'rq-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'opus',
    );

    expect(profile?.model).toBe('openai/gpt-5.3-codex');
    // The tiers the user did NOT pick still come from the catalogue.
    expect(profile?.authEnv.ANTHROPIC_DEFAULT_HAIKU_MODEL).toBe(
      'anthropic/claude-haiku-4.5',
    );
  });

  it('replaces a static default absent from the known catalogue', async () => {
    const expected = getAnthropicProvider('z-ai')?.defaultTiers?.opus;
    expect(expected).toBeTruthy();

    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      configValues: {
        'provider.z-ai.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
      providerKeys: { 'z-ai': 'zai-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.model).toBe('anthropic/claude-opus-4.5');
  });
});

// ---------------------------------------------------------------------------
// The post-fallback ladder, after the narrowing
// ---------------------------------------------------------------------------

describe('WorkspaceProviderProfileResolver — the post-fallback ladder', () => {
  it('carries a registry defaultTiers value through the SNAPSHOT, not through the ladder', async () => {
    // Why the ladder's `provider?.defaultTiers?.opus` rung was removed. It could
    // only fire when all three snapshot tier vars were empty — and
    // `applyProviderTiers` writes `persisted ?? defaults ?? derived` into them,
    // so an empty snapshot opus var means an empty `defaults.opus` too. This
    // case pins that the value arrives anyway, which is what makes the removal
    // a no-op rather than a regression.
    const expected = getAnthropicProvider('z-ai')?.defaultTiers?.opus;
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      providerKeys: { 'z-ai': 'zai-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.authEnv.ANTHROPIC_DEFAULT_OPUS_MODEL).toBe(expected);
    expect(profile?.model).toBe(expected);
  });

  it('still sends the tier word when nothing anywhere can name a model', async () => {
    // The residual TASK_2026_262 Q2 declined to turn into a failure channel:
    // no user tier, no `defaultTiers`, no catalogue ever fetched, and no
    // repository model list to fall back to. The profile still builds — a resolver that refused here would
    // take the workspace's chat down instead of letting the endpoint say why.
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
      providerKeys: { requesty: 'rq-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      '',
    );

    expect(profile?.model).toBe('opus');
  });

  it('leaves an explicitly requested model alone', async () => {
    // Not a tier alias, so nothing above the ladder and nothing in it applies.
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
      configValues: {
        'provider.requesty.modelCatalog': {
          schema: 2,
          origin: 'live',
          models: ROUTER_MODELS,
          timestamp: Date.now(),
        },
      },
      providerKeys: { requesty: 'rq-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'deepseek/deepseek-v3.2',
    );

    expect(profile?.model).toBe('deepseek/deepseek-v3.2');
  });
});

// ---------------------------------------------------------------------------
// Untouched guarantees
// ---------------------------------------------------------------------------

describe('WorkspaceProviderProfileResolver — chat sessions without an override', () => {
  it('builds a snapshot of the inherited app/global provider when the workspace has no override', async () => {
    const { resolver, globalAuthEnv } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      ownOverride: false,
      providerKeys: { 'z-ai': 'fake-zai-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.providerId).toBe('z-ai');
    expect(Object.values(profile?.authEnv ?? {})).toContain('fake-zai-key');
    expect(globalAuthEnv).toEqual({});
  });

  // The session env is `{ ...process.env, ...snapshot }`, and the globally
  // active provider (here another third-party provider) leaves its tier vars in `process.env`.
  // Every tier key must be PRESENT in the snapshot so it wins the spread, and
  // `undefined` (not '') so the runtime treats it as unset: it skips a
  // capability override only when the var is `undefined`, while '' is an empty
  // allowlist that disables every capability of the tier model.
  const AMBIENT_TIER_ENV: Record<string, string> = {
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'k3.1-pro',
    ANTHROPIC_DEFAULT_OPUS_MODEL_NAME: 'Kimi K3.1 Pro',
    ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION: 'Kimi description',
    ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES:
      'thinking,interleaved_thinking,effort,xhigh_effort,max_effort',
    ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES: 'thinking',
    ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES: 'thinking',
    ANTHROPIC_DEFAULT_SONNET_MODEL_NAME: 'Kimi sonnet label',
    ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION: 'Kimi haiku description',
  };
  const TIER_METADATA_KEYS = [
    'ANTHROPIC_DEFAULT_OPUS_MODEL_NAME',
    'ANTHROPIC_DEFAULT_OPUS_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_OPUS_MODEL_SUPPORTED_CAPABILITIES',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_NAME',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_SONNET_MODEL_SUPPORTED_CAPABILITIES',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_NAME',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_DESCRIPTION',
    'ANTHROPIC_DEFAULT_HAIKU_MODEL_SUPPORTED_CAPABILITIES',
  ];

  it('clears every undeclared tier metadata key so the global provider values cannot leak', async () => {
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      providerKeys: { 'z-ai': 'zai-key' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );
    const env = profile?.authEnv as Record<string, string | undefined>;
    expect(profile?.providerId).toBe('z-ai');

    for (const key of TIER_METADATA_KEYS) {
      expect(Object.prototype.hasOwnProperty.call(env, key)).toBe(true);
      expect(env[key]).toBeUndefined();
    }
    const sessionEnv = { ...AMBIENT_TIER_ENV, ...env };
    for (const key of TIER_METADATA_KEYS) {
      expect(sessionEnv[key]).toBeUndefined();
    }
    // The provider's own tier model still wins over the ambient one.
    expect(sessionEnv['ANTHROPIC_DEFAULT_OPUS_MODEL']).toBe(
      env['ANTHROPIC_DEFAULT_OPUS_MODEL'],
    );
    expect(sessionEnv['ANTHROPIC_DEFAULT_OPUS_MODEL']).not.toBe('k3.1-pro');
  });

  it('clears every tier key for a direct-Anthropic workspace', async () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'claudeCli' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );
    const env = profile?.authEnv as Record<string, string | undefined>;
    const sessionEnv = { ...AMBIENT_TIER_ENV, ...env };

    for (const key of [
      'ANTHROPIC_DEFAULT_OPUS_MODEL',
      'ANTHROPIC_DEFAULT_SONNET_MODEL',
      'ANTHROPIC_DEFAULT_HAIKU_MODEL',
      ...TIER_METADATA_KEYS,
    ]) {
      expect(Object.prototype.hasOwnProperty.call(env, key)).toBe(true);
      expect(sessionEnv[key]).toBeUndefined();
    }
  });

  it('pins an inherited proxy provider to the pooled proxy', async () => {
    const { resolver, acquire } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'lm-studio',
      },
      ownOverride: false,
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(acquire).toHaveBeenCalledWith(
      WORKSPACE,
      'lm-studio',
      expect.objectContaining({ id: 'lm-studio' }),
    );
    expect(profile?.authEnv.ANTHROPIC_BASE_URL).toBe('http://127.0.0.1:51234');
  });
});

describe('WorkspaceProviderProfileResolver — cross-workspace isolation', () => {
  it('a workspace-scoped save in workspace A does not change the snapshot of a session in workspace B', async () => {
    const WS_A = 'D:/projects/a';
    const WS_B = 'D:/projects/b';
    const settingsByPath: Record<string, Record<string, unknown>> = {
      [WS_A]: { authMethod: 'thirdParty', anthropicProviderId: 'openrouter' },
    };
    const { resolver, globalAuthEnv, shared } = createHarness({
      // B has no override: it inherits the global provider.
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      settingsByPath,
      providerKeys: {
        openrouter: 'or-key',
        'z-ai': 'zai-key',
        requesty: 'rq-key',
      },
      sharedAuth: { authMethod: 'thirdParty', providerId: 'openrouter' },
    });

    const sessionB = await resolver.resolveProviderProfileForWorkspace(
      WS_B,
      'default',
    );
    const authEnvB = { ...sessionB?.authEnv };
    expect(sessionB?.providerId).toBe('z-ai');

    // Workspace A saves a different provider for itself; the shared env is
    // re-initialized for the active workspace (A).
    settingsByPath[WS_A] = {
      authMethod: 'thirdParty',
      anthropicProviderId: 'requesty',
    };
    globalAuthEnv.ANTHROPIC_BASE_URL = 'https://router.requesty.ai';
    globalAuthEnv.ANTHROPIC_AUTH_TOKEN = 'rq-key';
    shared.auth = { authMethod: 'thirdParty', providerId: 'requesty' };

    // The session already running in B keeps its snapshot untouched...
    expect(sessionB?.authEnv).toEqual(authEnvB);
    // ...and B's next query (resume) resolves B's own provider again.
    const nextB = await resolver.resolveProviderProfileForWorkspace(
      WS_B,
      'default',
    );
    expect(nextB?.providerId).toBe('z-ai');
    expect(nextB?.authEnv).toEqual(authEnvB);
    const nextA = await resolver.resolveProviderProfileForWorkspace(
      WS_A,
      'default',
    );
    expect(nextA?.providerId).toBe('requesty');
  });
});

describe('WorkspaceProviderProfileResolver — no snapshot', () => {
  it.each([
    ['resolveProviderProfileForWorkspace', 'openai-codex'],
    ['buildProfileForPath', 'openai-codex'],
    ['resolveProviderProfileForWorkspace', 'codex-api'],
    ['buildProfileForPath', 'codex-api'],
  ] as const)(
    '%s rejects %s before a legacy SDK profile or shared env can be used',
    async (method, providerId) => {
      const h = createHarness({
        workspaceSettings: {
          authMethod: 'thirdParty',
          anthropicProviderId: providerId,
        },
        sharedAuth: { authMethod: 'thirdParty', providerId },
      });

      await expect(
        h.resolver[method](WORKSPACE, 'default'),
      ).rejects.toMatchObject({
        name: 'AuthRequiredError',
        providerId,
        message: 'Codex chat requires a host with the native Codex runtime.',
        recoveryHint:
          'Use the Ptah desktop app (Electron) with native Codex enabled.',
      });
      expect(h.acquire).not.toHaveBeenCalled();
    },
  );

  it('fails closed when the shared auth env serves a different provider', async () => {
    // Z.AI resolved, but no key is stored: no snapshot can be built.
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      sharedAuth: { authMethod: 'thirdParty', providerId: 'openrouter' },
    });

    const attempt = resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    await expect(attempt).rejects.toBeInstanceOf(AuthRequiredError);
    await expect(attempt).rejects.toMatchObject({ providerId: 'z-ai' });
  });

  it('fails closed when the shared auth env holds no configuration', async () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
      sharedAuth: null,
    });

    await expect(
      resolver.resolveProviderProfileForWorkspace(WORKSPACE, 'default'),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
    });
  });

  it('uses the shared auth env when it serves the same provider', async () => {
    // Direct API key resolved but none stored: the snapshot cannot be built,
    // and the shared env is configured for exactly this provider.
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
      sharedAuth: { authMethod: 'apiKey', providerId: 'anthropic' },
    });

    await expect(
      resolver.resolveProviderProfileForWorkspace(WORKSPACE, 'default'),
    ).resolves.toBeUndefined();
  });

  it('buildProfileForPath returns undefined without consulting the shared env', async () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
      sharedAuth: null,
    });

    await expect(
      resolver.buildProfileForPath(WORKSPACE, 'default'),
    ).resolves.toBeUndefined();
  });

  it('refuses an explicit apiKey without a stored key and names the auth method setting', async () => {
    const { resolver, ambientRead } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
      ambientState: 'connected',
      sharedAuth: null,
    });

    await expect(
      resolver.resolveProviderProfileForWorkspace(WORKSPACE, 'default'),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
      message:
        'Cannot start this session: the Anthropic API key is not ready. Add an API key, or choose the Claude CLI login in Settings > Providers > Main agent authentication.',
      recoveryHint:
        'Add an API key, or choose the Claude CLI login in Settings > Providers > Main agent authentication.',
    });
    // An explicit value is honoured: the login is never consulted.
    expect(ambientRead).not.toHaveBeenCalled();
  });
});

describe('WorkspaceProviderProfileResolver — default auth method', () => {
  // The default also counts `ANTHROPIC_API_KEY` as a key; keep the
  // developer's shell environment out of these cases.
  const envApiKey = process.env['ANTHROPIC_API_KEY'];
  beforeEach(() => {
    delete process.env['ANTHROPIC_API_KEY'];
    resetSharedAmbientEnvSeedForTests();
  });
  afterEach(() => {
    if (envApiKey === undefined) delete process.env['ANTHROPIC_API_KEY'];
    else process.env['ANTHROPIC_API_KEY'] = envApiKey;
    resetSharedAmbientEnvSeedForTests();
  });

  it.each([
    ['missing', {}],
    ['unknown', { authMethod: 'garbage' }],
  ])(
    'uses the connected Claude CLI login when the auth method is %s and no API key is stored',
    async (_label, workspaceSettings) => {
      const { resolver, ambientRead } = createHarness({
        workspaceSettings,
        ambientState: 'connected',
        sharedAuth: { authMethod: 'thirdParty', providerId: 'openrouter' },
      });

      const profile = await resolver.resolveProviderProfileForWorkspace(
        WORKSPACE,
        'default',
      );

      expect(ambientRead).not.toHaveBeenCalled();
      expect(profile?.providerId).toBe('claude-cli');
      expect(profile?.authEnv.ANTHROPIC_API_KEY).toBe('');
      expect(profile?.authEnv.ANTHROPIC_BASE_URL).toBe('');
      expect(profile?.model).toBe('default');
    },
  );

  it('keeps the API key when one is stored and the login is signed out', async () => {
    const { resolver, ambientRead } = createHarness({
      workspaceSettings: {},
      apiKey: 'test-stored-key',
      ambientState: 'signed-out',
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.authEnv.ANTHROPIC_API_KEY).toBe('test-stored-key');
    expect(ambientRead).toHaveBeenCalledTimes(1);
  });

  it('prefers a connected login over a stored API key', async () => {
    const { resolver } = createHarness({
      workspaceSettings: {},
      apiKey: 'test-stored-key',
      ambientState: 'connected',
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.providerId).toBe('claude-cli');
    expect(profile?.authEnv.ANTHROPIC_API_KEY).toBe('');
  });

  it.each(['signed-out', undefined] as const)(
    'builds the native Claude CLI profile without reading the login when no key is stored and the login is %s',
    async (ambientState) => {
      const { resolver, ambientRead } = createHarness({
        workspaceSettings: {},
        ambientState,
        sharedAuth: null,
      });

      const profile = await resolver.resolveProviderProfileForWorkspace(
        WORKSPACE,
        'default',
      );

      expect(profile?.providerId).toBe('claude-cli');
      expect(profile?.authEnv.ANTHROPIC_API_KEY).toBe('');
      expect(profile?.model).toBe('default');
      expect(ambientRead).not.toHaveBeenCalled();
    },
  );

  it('applies the default to buildProfileForPath too', async () => {
    const { resolver } = createHarness({
      workspaceSettings: {},
      ambientState: 'connected',
    });

    const profile = await resolver.buildProfileForPath(WORKSPACE, 'default');

    expect(profile?.providerId).toBe('claude-cli');
    expect(profile?.authEnv.ANTHROPIC_API_KEY).toBe('');
  });
});

describe('WorkspaceProviderProfileResolver — direct Anthropic', () => {
  it('keeps direct Anthropic on the SDK sentinel rather than deriving a tier for it', async () => {
    // `claudeCli` builds a deliberately empty snapshot, so `isDirectAnthropic`
    // holds and `'default'` is a valid model string all the way down. No
    // catalogue is consulted, because there is no third-party provider here.
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'claudeCli' },
    });

    const profile = await resolver.resolveProviderProfileForWorkspace(
      WORKSPACE,
      'default',
    );

    expect(profile?.providerId).toBe('claude-cli');
    expect(profile?.model).toBe('default');
  });
});

describe('resolveExecutionProfile', () => {
  const input = {
    workspacePath: WORKSPACE,
    requestedModel: 'gpt-6-sol',
    hostCapabilities: { nativeCodex: true },
    consumer: 'chat' as const,
  };
  const home = new CodexHomeResolver('synthetic-codex-home').path;
  const identity: SessionRuntimeIdentity = {
    version: 1,
    sessionId: 'native-session' as SessionRuntimeIdentity['sessionId'],
    runtime: 'codex-app-server',
    providerId: 'openai-codex',
    workspaceId: WORKSPACE,
    codex: { normalizedHome: normalizeCodexHomeKey(home, process.platform) },
  };
  function nativeHarness(providerId = 'openai-codex') {
    return createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: providerId,
      },
    });
  }

  it.each(['openai-codex', 'codex-api'])('seeds %s without materializing a saved key', async (providerId) => {
    const sentinel = 'sentinel-codex-secret';
    const { resolver, getProviderKey } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: providerId,
      },
      providerKeys: { codex: sentinel },
    });
    const execution = await resolver.resolveExecutionProfile(input);
    expect(execution).toMatchObject({
      runtime: 'codex-app-server',
      seed: { providerId },
    });
    expect(getProviderKey).not.toHaveBeenCalled();
    expect(JSON.stringify(execution)).not.toContain(sentinel);
  });

  it.each([
    ['apiKey', 'anthropic', 'claude-cli'],
    ['claudeCli', 'claude-cli', 'anthropic'],
    ['apiKey', 'anthropic', undefined],
    ['claudeCli', 'claude-cli', undefined],
  ] as const)(
    'resumes under %s (%s) with stored provider %s',
    async (authMethod, providerId, stored) => {
      const { resolver } = createHarness({
        workspaceSettings: { authMethod },
        apiKey: 'sk-ant-stored',
        ambientState: 'connected',
      });
      await expect(
        resolver.resolveExecutionProfile({
          ...input,
          requestedModel: 'default',
          existingIdentity: {
            version: 1,
            sessionId: 'stored-claude' as SessionRuntimeIdentity['sessionId'],
            runtime: 'claude-sdk',
            // The session reader synthesizes claude-cli for unstamped rows.
            providerId: stored ?? 'claude-cli',
            workspaceId: WORKSPACE,
          },
        }),
      ).resolves.toMatchObject({
        runtime: 'claude-sdk',
        providerProfile: { providerId },
      });
    },
  );

  it('keeps a pinned Claude CLI login free of local provider placeholders', async () => {
    const { resolver } = createHarness({ ambientState: 'connected' });
    const expected = {
      providerId: 'claude-cli',
      authEnv: {
        ANTHROPIC_API_KEY: '',
        ANTHROPIC_AUTH_TOKEN: '',
        ANTHROPIC_BASE_URL: '',
      },
    };
    await expect(
      resolver.buildProfileForProvider('claude-cli', WORKSPACE, 'default'),
    ).resolves.toMatchObject(expected);
    await expect(
      resolver.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: 'claude-cli' },
        WORKSPACE,
        'claude-sonnet-4-6',
      ),
    ).resolves.toMatchObject({ ok: true, profile: expected });
  });

  it('refuses a stored Claude session when the workspace now selects Codex', async () => {
    const h = nativeHarness();
    const storedClaude: SessionRuntimeIdentity = {
      version: 1,
      sessionId: 'stored-claude' as SessionRuntimeIdentity['sessionId'],
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      workspaceId: WORKSPACE,
    };

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: storedClaude,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
      kind: 'provider-mismatch',
      message: expect.stringContaining(
        'This session runs on Claude (API); this workspace now uses Codex (subscription).',
      ),
      recoveryHint:
        'Restore Claude (API) for this workspace in Settings, or start a new session on Codex (subscription).',
    });
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('does not offer a fresh session on a main-chat-only provider for a gateway mismatch', async () => {
    const h = nativeHarness('antigravity-cli');
    const storedClaude: SessionRuntimeIdentity = {
      version: 1,
      sessionId: 'stored-claude' as SessionRuntimeIdentity['sessionId'],
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      workspaceId: WORKSPACE,
    };

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        consumer: 'gateway',
        existingIdentity: storedClaude,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
      kind: 'provider-mismatch',
      message: expect.stringContaining(
        'This session runs on Claude (API); this workspace now uses Antigravity (subscription).',
      ),
      recoveryHint: 'Restore Claude (API) for this workspace in Settings.',
    });
  });

  it('does not offer a fresh Codex session on a gateway host without native Codex gateway support', async () => {
    const h = nativeHarness('openai-codex');
    const storedClaude: SessionRuntimeIdentity = {
      version: 1,
      sessionId: 'stored-claude' as SessionRuntimeIdentity['sessionId'],
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      workspaceId: WORKSPACE,
    };

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        consumer: 'gateway',
        hostCapabilities: { nativeCodex: true },
        existingIdentity: storedClaude,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
      kind: 'provider-mismatch',
      recoveryHint: 'Restore Claude (API) for this workspace in Settings.',
    });
  });

  it('offers a fresh Codex session on a gateway host that does have native Codex gateway support', async () => {
    const h = nativeHarness('openai-codex');
    const storedClaude: SessionRuntimeIdentity = {
      version: 1,
      sessionId: 'stored-claude' as SessionRuntimeIdentity['sessionId'],
      runtime: 'claude-sdk',
      providerId: 'anthropic',
      workspaceId: WORKSPACE,
    };

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        consumer: 'gateway',
        hostCapabilities: { nativeCodex: false, nativeCodexGateway: true },
        existingIdentity: storedClaude,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'anthropic',
      kind: 'provider-mismatch',
      recoveryHint:
        'Restore Claude (API) for this workspace in Settings, or start a new session on Codex (subscription).',
    });
  });

  it('refuses a stored legacy Codex identity without a proxy profile', async () => {
    const h = nativeHarness('z-ai');
    const storedLegacyCodex: SessionRuntimeIdentity = {
      version: 1,
      sessionId: 'stored-codex' as SessionRuntimeIdentity['sessionId'],
      runtime: 'claude-sdk',
      providerId: 'openai-codex',
      workspaceId: WORKSPACE,
    };

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: storedLegacyCodex,
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'openai-codex',
      message: 'Codex chat requires a host with the native Codex runtime.',
    });
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('refuses a new Codex session on a host without native support', async () => {
    const h = nativeHarness();

    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        hostCapabilities: { nativeCodex: false },
      }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      providerId: 'openai-codex',
      message: 'Codex chat requires a host with the native Codex runtime.',
    });
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it.each(['chat'] as const)(
    'returns a credential-free %s seed without materialization',
    async (consumer) => {
      const h = nativeHarness();
      const buildProfile = jest.spyOn(h.resolver, 'buildProfile' as never);
      h.globalAuthEnv.ANTHROPIC_AUTH_TOKEN = 'global-token';
      const before = { ...h.globalAuthEnv };
      const processBefore = { ...process.env };
      await expect(
        h.resolver.resolveExecutionProfile({ ...input, consumer }),
      ).resolves.toEqual({
        runtime: 'codex-app-server',
        seed: {
          providerId: 'openai-codex',
          consumer,
          workspacePath: WORKSPACE,
          home,
          normalizedHome: identity.codex?.normalizedHome,
          model: input.requestedModel,
          existingIdentity: undefined,
        },
      });
      expect(buildProfile).not.toHaveBeenCalled();
      expect(h.acquire).not.toHaveBeenCalled();
      expect(h.configureAuthentication).not.toHaveBeenCalled();
      expect(h.globalAuthEnv).toEqual(before);
      expect(process.env).toEqual(processBefore);
    },
  );

  it('selects native Codex for a gateway turn with the gateway capability and Codex provider', async () => {
    const { resolver } = nativeHarness();
    await expect(
      resolver.resolveExecutionProfile({
        ...input,
        consumer: 'gateway',
        hostCapabilities: { nativeCodex: false, nativeCodexGateway: true },
      }),
    ).resolves.toEqual({
      runtime: 'codex-app-server',
      seed: {
        providerId: 'openai-codex',
        consumer: 'gateway',
        workspacePath: WORKSPACE,
        home,
        normalizedHome: identity.codex?.normalizedHome,
        model: input.requestedModel,
        existingIdentity: undefined,
      },
    });
  });

  it.each([
    {
      name: 'gateway with only the gateway capability',
      consumer: 'gateway',
      hostCapabilities: { nativeCodex: false, nativeCodexGateway: true },
      allowed: true,
    },
    {
      name: 'gateway with only the chat capability',
      consumer: 'gateway',
      hostCapabilities: { nativeCodex: true },
      allowed: false,
    },
    {
      name: 'chat with the chat capability',
      consumer: 'chat',
      hostCapabilities: { nativeCodex: true },
      allowed: true,
    },
    {
      name: 'chat with only the gateway capability',
      consumer: 'chat',
      hostCapabilities: { nativeCodex: false, nativeCodexGateway: true },
      allowed: false,
    },
    {
      name: 'lane with both capabilities',
      consumer: 'lane',
      hostCapabilities: { nativeCodex: true, nativeCodexGateway: true },
      allowed: false,
    },
  ] as const)(
    'resumes native Codex for $name only when allowed',
    async ({ consumer, hostCapabilities, allowed }) => {
      const h = nativeHarness();
      const request = {
        ...input,
        consumer,
        hostCapabilities,
        existingIdentity: identity,
      };
      const profile = h.resolver.resolveExecutionProfile(request);
      if (allowed) {
        await expect(profile).resolves.toMatchObject({
          runtime: 'codex-app-server',
          seed: { consumer, existingIdentity: identity },
        });
      } else {
        await expect(profile).rejects.toBeInstanceOf(AuthRequiredError);
        await expect(profile).rejects.toThrow(
          'This session requires a host with native Codex support.',
        );
      }
    },
  );

  it.each([
    {
      name: 'rejects a gateway Codex turn with only chat capability',
      consumer: 'gateway' as const,
      hostCapabilities: { nativeCodex: true },
      providerId: 'openai-codex',
      allowedLegacy: false,
    },
    {
      name: 'rejects a chat Codex turn with only gateway capability',
      consumer: 'chat' as const,
      hostCapabilities: { nativeCodex: false, nativeCodexGateway: true },
      providerId: 'openai-codex',
      allowedLegacy: false,
    },
    {
      name: 'rejects a Codex lane turn without native chat capability',
      consumer: 'lane' as const,
      hostCapabilities: { nativeCodex: true, nativeCodexGateway: true },
      providerId: 'openai-codex',
      allowedLegacy: false,
    },
    {
      name: 'keeps a gateway turn on Claude when the provider is not Codex',
      consumer: 'gateway' as const,
      hostCapabilities: { nativeCodex: true, nativeCodexGateway: true },
      providerId: 'z-ai',
      allowedLegacy: true,
    },
  ])(
    '$name',
    async ({ consumer, hostCapabilities, providerId, allowedLegacy }) => {
      const h = nativeHarness(providerId);
      const active = jest.spyOn(
        h.activeProviderResolver,
        'resolveActiveAuthForPath',
      );
      const legacy = jest
        .spyOn(h.resolver, 'resolveProviderProfileForWorkspace')
        .mockResolvedValue(undefined);
      const profile = h.resolver.resolveExecutionProfile({
        ...input,
        consumer,
        hostCapabilities,
      });
      if (allowedLegacy) {
        await expect(profile).resolves.toEqual({
          runtime: 'claude-sdk',
          model: input.requestedModel,
          providerProfile: undefined,
        });
        expect(legacy).toHaveBeenCalledWith(WORKSPACE, input.requestedModel);
      } else {
        await expect(profile).rejects.toThrow(
          'Codex chat requires a host with the native Codex runtime.',
        );
        expect(legacy).not.toHaveBeenCalled();
        expect(h.acquire).not.toHaveBeenCalled();
      }
      expect(active).toHaveBeenCalledWith(WORKSPACE);
    },
  );

  it('keeps the API connection pinned on resume under ChatGPT', async () => {
    const h = nativeHarness();
    await expect(h.resolver.resolveExecutionProfile({
      ...input,
      existingIdentity: { ...identity, providerId: 'codex-api' },
    })).resolves.toMatchObject({ seed: { providerId: 'codex-api' } });
    expect(h.getProviderKey).not.toHaveBeenCalled();
    expect(h.configureAuthentication).not.toHaveBeenCalled();
  });

  it('rejects unsupported API execution without a legacy credential lookup', async () => {
    const h = nativeHarness('codex-api');
    await expect(h.resolver.resolveExecutionProfile({
      ...input,
      hostCapabilities: { nativeCodex: false },
    })).rejects.toMatchObject({ providerId: 'codex-api' });
    expect(h.getProviderKey).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('resumes after a workspace provider switch without reading the active provider', async () => {
    const h = nativeHarness('z-ai');
    const active = jest.spyOn(
      h.activeProviderResolver,
      'resolveActiveAuthForPath',
    );
    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: identity,
      }),
    ).resolves.toMatchObject({ runtime: 'codex-app-server' });
    expect(active).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
    expect(h.configureAuthentication).not.toHaveBeenCalled();
  });

  it.each([
    ['gpt-6-sol', 'gpt-6-sol'],
    [' gpt-6-sol ', 'gpt-6-sol'],
    ['gpt-7-nova', 'gpt-7-nova'],
    [' unknown-model ', 'unknown-model'],
    ['GPT-6-SOL', 'GPT-6-SOL'],
    ['claude-sonnet-4.5', 'claude-sonnet-4.5'],
    ['opus', CODEX_DEFAULT_TIERS.opus],
    ['sonnet', CODEX_DEFAULT_TIERS.sonnet],
    ['haiku', CODEX_DEFAULT_TIERS.haiku],
    [' OPUS ', CODEX_DEFAULT_TIERS.opus],
    ['Sonnet', CODEX_DEFAULT_TIERS.sonnet],
    ['HAIKU', CODEX_DEFAULT_TIERS.haiku],
  ])(
    'resolves native model %s to %s without a substitution',
    async (requestedModel, model) => {
      const { resolver } = nativeHarness();
      const result = await resolver.resolveExecutionProfile({
        ...input,
        requestedModel,
      });
      expect(result).toMatchObject({ seed: { model } });
      expect(result).not.toHaveProperty('modelSubstitution');
    },
  );

  it.each(['default', ''])(
    'uses the opus tier for %p on start and resume',
    async (requestedModel) => {
      const { resolver } = nativeHarness();
      const used = CODEX_DEFAULT_TIERS.opus;
      for (const existingIdentity of [undefined, identity]) {
        await expect(
          resolver.resolveExecutionProfile({
            ...input,
            requestedModel,
            existingIdentity,
          }),
        ).resolves.toMatchObject({
          seed: { model: used },
          modelSubstitution: {
            requested: requestedModel,
            used,
            reason: 'not-in-catalog',
          },
        });
      }
    },
  );

  it.each(['', 'relative-private-workspace'])(
    'refuses invalid current or stored workspace %p without exposing it',
    async (invalid) => {
      const h = nativeHarness();
      const buildProfile = jest.spyOn(h.resolver, 'buildProfile' as never);
      for (const overrides of [
        { workspacePath: invalid },
        { workspacePath: invalid, existingIdentity: identity },
        { existingIdentity: { ...identity, workspaceId: invalid } },
      ]) {
        await expect(
          h.resolver.resolveExecutionProfile({ ...input, ...overrides }),
        ).rejects.toMatchObject({
          constructor: AuthRequiredError,
          message: 'Cannot use native Codex session: workspaceId is invalid.',
        });
      }
      expect(buildProfile).not.toHaveBeenCalled();
      expect(h.acquire).not.toHaveBeenCalled();
      expect(h.configureAuthentication).not.toHaveBeenCalled();
    },
  );

  it('accepts a workspace identity persisted through the shared helper', async () => {
    const { resolver } = nativeHarness();
    await expect(
      resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: {
          ...identity,
          workspaceId: normalizeCodexWorkspaceKey(WORKSPACE, process.platform),
        },
      }),
    ).resolves.toMatchObject({ runtime: 'codex-app-server' });
  });

  const workspaceVariants =
    process.platform === 'win32'
      ? [
          WORKSPACE.toUpperCase(),
          WORKSPACE.toLowerCase(),
          WORKSPACE.replace(/\//g, '\\'),
          `${WORKSPACE}/`,
        ]
      : [`${WORKSPACE}/`];
  it.each(workspaceVariants)(
    'normalizes both workspace identity paths: %s',
    async (variant) => {
      const { resolver } = nativeHarness();
      for (const [workspacePath, workspaceId] of [
        [WORKSPACE, variant],
        [variant, WORKSPACE],
      ]) {
        await expect(
          resolver.resolveExecutionProfile({
            ...input,
            workspacePath,
            existingIdentity: { ...identity, workspaceId },
          }),
        ).resolves.toMatchObject({ runtime: 'codex-app-server' });
      }
    },
  );

  it('normalizes the stored home before comparing it', async () => {
    const { resolver } = nativeHarness();
    const storedHome =
      process.platform === 'win32' ? `${home.toUpperCase()}/` : `${home}/`;
    await expect(
      resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: {
          ...identity,
          codex: { normalizedHome: storedHome },
        },
      }),
    ).resolves.toMatchObject({ runtime: 'codex-app-server' });
  });

  it('refuses an invalid stored home with a typed authentication error', async () => {
    const { resolver } = nativeHarness();
    await expect(
      resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: {
          ...identity,
          codex: { normalizedHome: 'relative-home' },
        },
      }),
    ).rejects.toBeInstanceOf(AuthRequiredError);
  });

  it('preserves a matching native identity', async () => {
    const { resolver } = nativeHarness();
    const result = await resolver.resolveExecutionProfile({
      ...input,
      existingIdentity: identity,
    });
    expect(result.runtime).toBe('codex-app-server');
    if (result.runtime === 'codex-app-server')
      expect(result.seed.existingIdentity).toBe(identity);
  });

  it('refuses a native identity on a non-native host without falling back', async () => {
    const h = nativeHarness();
    const legacy = jest.spyOn(h.resolver, 'resolveProviderProfileForWorkspace');
    await expect(
      h.resolver.resolveExecutionProfile({
        ...input,
        existingIdentity: identity,
        hostCapabilities: { nativeCodex: false },
      }),
    ).rejects.toBeInstanceOf(AuthRequiredError);
    expect(legacy).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it.each([
    ['providerId', { ...identity, providerId: 'other' }],
    ['workspaceId', { ...identity, workspaceId: resolve('other-workspace') }],
    [
      'normalizedHome',
      { ...identity, codex: { normalizedHome: resolve('other-home') } },
    ],
  ] as const)(
    'refuses a %s mismatch before materialization',
    async (field, existingIdentity) => {
      const h = nativeHarness();
      const buildProfile = jest.spyOn(h.resolver, 'buildProfile' as never);
      await expect(
        h.resolver.resolveExecutionProfile({ ...input, existingIdentity }),
      ).rejects.toThrow(field);
      expect(buildProfile).not.toHaveBeenCalled();
      expect(h.acquire).not.toHaveBeenCalled();
    },
  );

  it.each([
    { hostCapabilities: { nativeCodex: false } },
    {
      existingIdentity: {
        version: 1,
        sessionId: identity.sessionId,
        runtime: 'claude-sdk',
        providerId: 'openai-codex',
        workspaceId: WORKSPACE,
      } as SessionRuntimeIdentity,
    },
  ])('rejects Codex when native selection is disabled', async (overrides) => {
    const h = nativeHarness();
    const legacy = jest.spyOn(h.resolver, 'resolveProviderProfileForWorkspace');
    await expect(
      h.resolver.resolveExecutionProfile({ ...input, ...overrides }),
    ).rejects.toMatchObject({
      name: 'AuthRequiredError',
      message: 'Codex chat requires a host with the native Codex runtime.',
      providerId: 'openai-codex',
      recoveryHint:
        'Use the Ptah desktop app (Electron) with native Codex enabled.',
    });
    expect(legacy).not.toHaveBeenCalled();
    expect(h.acquire).not.toHaveBeenCalled();
  });

  it('checks a stored model only on the Claude branch', async () => {
    const { resolver } = nativeHarness('z-ai');
    const stored = jest
      .spyOn(resolver, 'resolveStoredModel')
      .mockReturnValue('default');
    const legacy = jest
      .spyOn(resolver, 'resolveProviderProfileForWorkspace')
      .mockResolvedValue(undefined);
    await expect(
      resolver.resolveExecutionProfile({
        ...input,
        requestedModelIsStored: true,
        hostCapabilities: { nativeCodex: false },
      }),
    ).resolves.toEqual({
      runtime: 'claude-sdk',
      model: 'default',
      providerProfile: undefined,
    });
    expect(stored).toHaveBeenCalledWith(WORKSPACE, input.requestedModel);
    expect(legacy).toHaveBeenCalledWith(WORKSPACE, 'default');

    stored.mockClear();
    const native = nativeHarness();
    const nativeStored = jest.spyOn(native.resolver, 'resolveStoredModel');
    await expect(
      native.resolver.resolveExecutionProfile({
        ...input,
        requestedModelIsStored: true,
      }),
    ).resolves.toMatchObject({
      runtime: 'codex-app-server',
      seed: { model: input.requestedModel },
    });
    expect(nativeStored).not.toHaveBeenCalled();
  });

  it('keeps other providers on the legacy path and preserves its refusal', async () => {
    const { resolver } = nativeHarness('missing-provider');
    await expect(
      resolver.resolveExecutionProfile(input),
    ).rejects.toBeInstanceOf(AuthRequiredError);
  });
});

describe('WorkspaceProviderProfileResolver — resolveStoredModel', () => {
  const CODEX = {
    authMethod: 'thirdParty',
    anthropicProviderId: 'openai-codex',
  };
  const FALLBACK_LOG =
    '[WorkspaceProviderProfileResolver] Stored model belongs to another provider — using the workspace provider default';
  const catalog = (ids: string[]) => ({
    schema: 2,
    origin: 'live',
    models: ids.map((id) => ({ id, name: id })),
    timestamp: Date.now(),
  });

  it('replaces a Codex id on Claude CLI with the default and logs it', () => {
    // The M3 case: Codex -> Claude must not send `gpt-6-luna` to Anthropic.
    const { resolver, logger } = createHarness({
      workspaceSettings: { authMethod: 'claudeCli' },
      configValues: {
        'provider.openai-codex.modelCatalog': catalog(['gpt-6-luna']),
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-6-luna')).toBe(
      'default',
    );
    expect(logger.info).toHaveBeenCalledWith(FALLBACK_LOG, {
      storedModel: 'gpt-6-luna',
      providerId: 'claude-cli',
      workspacePath: WORKSPACE,
    });
  });

  it('replaces an id from another provider cached catalogue on direct Anthropic', () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
      configValues: {
        'provider.openai-codex.modelCatalog': catalog(['gpt-7-nova']),
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-7-nova')).toBe(
      'default',
    );
  });

  it('replaces a Codex id on another third-party provider that does not offer it', () => {
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'z-ai',
      },
      configValues: {
        'provider.openai-codex.modelCatalog': catalog(['gpt-6-luna']),
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-6-luna')).toBe(
      'default',
    );
  });

  it('keeps a Claude id without logging', () => {
    const { resolver, logger } = createHarness({
      workspaceSettings: { authMethod: 'apiKey' },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'claude-opus-5-5')).toBe(
      'claude-opus-5-5',
    );
    expect(logger.info).not.toHaveBeenCalledWith(
      FALLBACK_LOG,
      expect.anything(),
    );
  });

  it('keeps a Claude id regardless of case', () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'claudeCli' },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'Claude-Opus-5-5')).toBe(
      'Claude-Opus-5-5',
    );
  });

  it.each([
    ['claudeCli', 'opus[1m]'],
    ['claudeCli', 'sonnet[1m]'],
    ['claudeCli', 'opusplan'],
    ['apiKey', 'opus[1m]'],
    ['apiKey', 'Sonnet[1M]'],
  ])('keeps the SDK alias on %s: %s', (authMethod, alias) => {
    const { resolver } = createHarness({ workspaceSettings: { authMethod } });

    expect(resolver.resolveStoredModel(WORKSPACE, alias)).toBe(alias);
  });

  it.each(['default', 'opus', 'Sonnet', 'haiku'])(
    'keeps the alias %s on a third-party provider',
    (alias) => {
      const { resolver } = createHarness({ workspaceSettings: CODEX });

      expect(resolver.resolveStoredModel(WORKSPACE, alias)).toBe(alias);
    },
  );

  it('maps an empty stored model to default, as before', () => {
    const { resolver } = createHarness({
      workspaceSettings: { authMethod: 'claudeCli' },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, '')).toBe('default');
  });

  it('uses only catalogues on hand, never a repository model list', () => {
    const { resolver } = createHarness({
      workspaceSettings: CODEX,
      configValues: {
        'provider.openai-codex.modelCatalog': catalog(['gpt-7-nova']),
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-7-nova')).toBe(
      'gpt-7-nova',
    );
    // No catalogue on hand lists it, so no provider claims it: it is kept
    // and the vendor answers it.
    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-6-luna')).toBe(
      'gpt-6-luna',
    );
  });

  it.each([
    ['openrouter', 'my-org/custom-model'],
    ['ollama', 'qwen3-coder:32b'],
  ])(
    'keeps a custom %s id missing from the cached catalogue',
    (providerId, model) => {
      const { resolver, logger } = createHarness({
        workspaceSettings: {
          authMethod: 'thirdParty',
          anthropicProviderId: providerId,
        },
        configValues: {
          [`provider.${providerId}.modelCatalog`]: catalog(['listed/model']),
        },
      });

      expect(resolver.resolveStoredModel(WORKSPACE, model)).toBe(model);
      expect(logger.info).not.toHaveBeenCalledWith(
        FALLBACK_LOG,
        expect.anything(),
      );
    },
  );

  it('passes the stored model through when no provider knows it', () => {
    const { resolver } = createHarness({
      workspaceSettings: {
        authMethod: 'thirdParty',
        anthropicProviderId: 'requesty',
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'any/model-id')).toBe(
      'any/model-id',
    );
  });

  it('checks against the provider of the given workspace, not the global one', () => {
    const { resolver } = createHarness({
      workspaceSettings: CODEX,
      settingsByPath: { [WORKSPACE]: { authMethod: 'claudeCli' } },
      configValues: {
        'provider.openai-codex.modelCatalog': catalog(['gpt-6-luna']),
      },
    });

    expect(resolver.resolveStoredModel(WORKSPACE, 'gpt-6-luna')).toBe(
      'default',
    );
    expect(resolver.resolveStoredModel('D:/projects/other', 'gpt-6-luna')).toBe(
      'gpt-6-luna',
    );
  });
});

describe('WorkspaceProviderProfileResolver — Setup profile builder', () => {
  const savedEnvKey = process.env['ANTHROPIC_API_KEY'];

  beforeEach(() => {
    delete process.env['ANTHROPIC_API_KEY'];
    resetSharedAmbientEnvSeedForTests();
  });

  afterEach(() => {
    if (savedEnvKey === undefined) {
      delete process.env['ANTHROPIC_API_KEY'];
    } else {
      process.env['ANTHROPIC_API_KEY'] = savedEnvKey;
    }
    resetSharedAmbientEnvSeedForTests();
  });

  describe('resolveDirectApiKey & isConcreteModelId', () => {
    it('prefers stored apiKey over env, accepts env-only ANTHROPIC_API_KEY, and returns null when neither exists', async () => {
      const emptySecrets = createMockAuthSecretsService({
        credentials: {},
      }) as unknown as IAuthSecretsService;
      expect(await resolveDirectApiKey(emptySecrets)).toBeNull();

      process.env['ANTHROPIC_API_KEY'] = '  sk-ant-env  ';
      resetSharedAmbientEnvSeedForTests();
      expect(await resolveDirectApiKey(emptySecrets)).toBe('sk-ant-env');

      const storedSecrets = createMockAuthSecretsService({
        credentials: { apiKey: '  sk-ant-stored  ' },
      }) as unknown as IAuthSecretsService;
      expect(await resolveDirectApiKey(storedSecrets)).toBe('sk-ant-stored');
    });

    it('rejects empty strings and tier aliases as non-concrete model IDs', () => {
      for (const bad of [
        null,
        undefined,
        '',
        '   ',
        'default',
        'DEFAULT',
        'opus',
        'Sonnet',
        'HAIKU',
      ]) {
        expect(isConcreteModelId(bad)).toBe(false);
      }
      expect(isConcreteModelId('claude-sonnet-4-6')).toBe(true);
      expect(isConcreteModelId('glm-5.2')).toBe(true);
    });

    it('admits a bare tier alias as a Setup model only for direct Anthropic (#1546)', () => {
      for (const alias of ['default', 'opus', 'Sonnet', 'HAIKU']) {
        expect(isTierAliasModelId(alias)).toBe(true);
        expect(isSetupModelIdForAuth(alias, 'claudeCli')).toBe(true);
        expect(isSetupModelIdForAuth(alias, 'apiKey')).toBe(true);
        expect(isSetupModelIdForAuth(alias, 'thirdParty')).toBe(false);
      }
      for (const empty of [null, undefined, '', '   ']) {
        expect(isTierAliasModelId(empty)).toBe(false);
        expect(isSetupModelIdForAuth(empty, 'claudeCli')).toBe(false);
      }
      expect(isTierAliasModelId('claude-sonnet-4-6')).toBe(false);
      expect(isSetupModelIdForAuth('glm-5.2', 'thirdParty')).toBe(true);
    });
  });

  describe('direct Anthropic (apiKey and claudeCli)', () => {
    it('builds isolated apiKey profile from env-only ANTHROPIC_API_KEY and aligns probe with builder', async () => {
      process.env['ANTHROPIC_API_KEY'] = 'sk-ant-env-only';
      resetSharedAmbientEnvSeedForTests();
      const { resolver } = createHarness({ ambientState: 'signed-out' });

      expect(
        await resolver.getSetupCredentialProbe().hasAnthropicApiKey(),
      ).toBe(true);

      const res = await resolver.buildSetupProfile(
        { authMethod: 'apiKey', providerId: 'anthropic' },
        WORKSPACE,
        'claude-sonnet-4-6',
      );
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.profile.providerId).toBe('anthropic');
        expect(res.profile.model).toBe('claude-sonnet-4-6');
        expect(res.profile.authEnv.ANTHROPIC_API_KEY).toBe('sk-ant-env-only');
        expect(res.profile.authEnv.ANTHROPIC_AUTH_TOKEN).toBe('');
        expect(res.profile.authEnv.ANTHROPIC_BASE_URL).toBe('');
      }
    });

    it.each([
      ['claudeCli', 'sonnet', 'sonnet'],
      ['claudeCli', 'Opus', 'opus'],
      ['claudeCli', 'default', 'default'],
      ['apiKey', 'haiku', 'haiku'],
    ] as const)(
      'builds a direct %s Setup profile for bare alias %s, sent as %s (#1546)',
      async (authMethod, alias, model) => {
        const { resolver } = createHarness({
          ambientState: authMethod === 'claudeCli' ? 'connected' : 'signed-out',
          apiKey: authMethod === 'apiKey' ? 'sk-ant-stored' : undefined,
        });
        const providerId = authMethod === 'claudeCli' ? 'claude-cli' : 'anthropic';
        const res = await resolver.buildSetupProfile(
          { authMethod, providerId },
          WORKSPACE,
          alias,
        );
        expect(res).toMatchObject({
          ok: true,
          profile: { providerId, model },
        });
      },
    );

    it('returns invalid/not-signed-in when direct apiKey is missing from both secrets and env', async () => {
      const { resolver } = createHarness({ ambientState: 'connected' });

      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'apiKey', providerId: 'anthropic' },
          WORKSPACE,
          'claude-sonnet-4-6',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'not-signed-in',
      });
    });

    it('requires connected Claude CLI for claudeCli and rejects signed-out/unknown', async () => {
      const connectedH = createHarness({ ambientState: 'connected' });
      const ok = await connectedH.resolver.buildSetupProfile(
        { authMethod: 'claudeCli', providerId: 'claude-cli' },
        WORKSPACE,
        'claude-sonnet-4-6',
      );
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect(ok.profile.providerId).toBe('claude-cli');
        expect(ok.profile.model).toBe('claude-sonnet-4-6');
        expect(ok.profile.authEnv.ANTHROPIC_API_KEY).toBe('');
        expect(ok.profile.authEnv.ANTHROPIC_AUTH_TOKEN).toBe('');
        expect(ok.profile.authEnv.ANTHROPIC_BASE_URL).toBe('');
      }

      const signedOutH = createHarness({
        ambientState: 'signed-out',
        apiKey: 'sk-ant-stored',
      });
      await expect(
        signedOutH.resolver.buildSetupProfile(
          { authMethod: 'claudeCli', providerId: 'claude-cli' },
          WORKSPACE,
          'claude-sonnet-4-6',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'not-signed-in',
      });
    });
  });

  describe('proxy providers — pre-acquire credential check vs startup failure', () => {
    it('classifies missing OpenRouter key as invalid/not-signed-in without calling proxyPool.acquire', async () => {
      const { resolver, acquire } = createHarness({
        openRouterAuth: { isAuthenticated: jest.fn(async () => false) },
      });

      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'openrouter' },
          WORKSPACE,
          'anthropic/claude-sonnet-4.5',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'not-signed-in',
      });
      expect(acquire).not.toHaveBeenCalled();
    });

    it('classifies missing Sakana key as invalid/not-signed-in without calling proxyPool.acquire', async () => {
      const { resolver, acquire } = createHarness({});

      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'sakana' },
          WORKSPACE,
          'fugu',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'not-signed-in',
      });
      expect(acquire).not.toHaveBeenCalled();
    });

    it('classifies proxyPool.acquire returning undefined or throwing as unavailable/provider-unavailable when credentials exist', async () => {
      const undefinedH = createHarness({
        openRouterAuth: { isAuthenticated: jest.fn(async () => true) },
      });
      undefinedH.acquire.mockResolvedValueOnce(undefined);

      await expect(
        undefinedH.resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'openrouter' },
          WORKSPACE,
          'gpt-5.4',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'unavailable',
        cause: 'provider-unavailable',
      });
      expect(undefinedH.acquire).toHaveBeenCalledTimes(1);

      const throwH = createHarness({
        openRouterAuth: { isAuthenticated: jest.fn(async () => true) },
      });
      throwH.acquire.mockRejectedValueOnce(new Error('EADDRINUSE'));

      await expect(
        throwH.resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'openrouter' },
          WORKSPACE,
          'anthropic/claude-sonnet-4.5',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'unavailable',
        cause: 'provider-unavailable',
      });
      expect(throwH.acquire).toHaveBeenCalledTimes(1);
    });

    it('allows keyless local proxy (lm-studio) through to proxyPool.acquire', async () => {
      const { resolver, acquire } = createHarness({});
      const res = await resolver.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: 'lm-studio' },
        WORKSPACE,
        'local-qwen-32b',
      );
      expect(acquire).toHaveBeenCalledTimes(1);
      expect(res.ok).toBe(true);
      if (res.ok) {
        expect(res.profile.model).toBe('local-qwen-32b');
      }
    });
  });

  describe('third-party direct, unsupported/unknown providers, and concrete model invariant', () => {
    it('requires stored key for third-party direct providers and allows keyless ollama', async () => {
      const missingKey = createHarness({});
      await expect(
        missingKey.resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'z-ai' },
          WORKSPACE,
          'glm-5.2',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'not-signed-in',
      });

      const ollama = createHarness({});
      const ollamaRes = await ollama.resolver.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: 'ollama' },
        WORKSPACE,
        'devstral',
      );
      expect(ollamaRes.ok).toBe(true);
      if (ollamaRes.ok) {
        expect(ollamaRes.profile.model).toBe('devstral');
        expect(ollamaRes.profile.providerId).toBe('ollama');
      }
    });

    it('keeps the Gemini key out of generic setup profiles', async () => {
      const sentinel = 'sentinel-setup-secret';
      const { resolver, getProviderKey } = createHarness({
        providerKeys: { antigravity: sentinel },
      });
      const result = await resolver.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: 'gemini-api' },
        WORKSPACE,
        'gemini-3',
      );
      expect(result).toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'provider-unsupported',
      });
      expect(getProviderKey).not.toHaveBeenCalled();
      expect(JSON.stringify(result)).not.toContain(sentinel);
    });

    it('rejects unsupported and unknown providers with typed causes', async () => {
      const { resolver, acquire } = createHarness({});
      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'openai-codex' },
          WORKSPACE,
          'gpt-5.4',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'provider-unsupported',
      });
      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'antigravity-cli' },
          WORKSPACE,
          'gemini-3',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'provider-unsupported',
      });
      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'no-such-provider' },
          WORKSPACE,
          'some-model',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'provider-unknown',
      });
      expect(acquire).not.toHaveBeenCalled();
    });

    it('rejects tier aliases and models that ModelResolver would silently rewrite at dispatch boundary', async () => {
      const { resolver } = createHarness({
        providerKeys: { 'z-ai': 'zai-key' },
      });

      for (const alias of ['default', 'opus', 'sonnet', 'haiku']) {
        await expect(
          resolver.buildSetupProfile(
            { authMethod: 'thirdParty', providerId: 'z-ai' },
            WORKSPACE,
            alias,
          ),
        ).resolves.toEqual({
          ok: false,
          kind: 'invalid',
          cause: 'model-stale',
        });
      }

      // `claude-sonnet-4-5` on Z.AI would be rewritten to `glm-5.2` by ModelResolver.resolve.
      await expect(
        resolver.buildSetupProfile(
          { authMethod: 'thirdParty', providerId: 'z-ai' },
          WORKSPACE,
          'claude-sonnet-4-5',
        ),
      ).resolves.toEqual({
        ok: false,
        kind: 'invalid',
        cause: 'model-stale',
      });

      // Concrete Z.AI model is preserved verbatim without rewriting.
      const ok = await resolver.buildSetupProfile(
        { authMethod: 'thirdParty', providerId: 'z-ai' },
        WORKSPACE,
        'glm-5.2',
      );
      expect(ok.ok).toBe(true);
      if (ok.ok) {
        expect(ok.profile.model).toBe('glm-5.2');
      }
    });
  });
});
