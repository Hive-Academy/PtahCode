import 'reflect-metadata';

import type { IBackgroundNativeRunner, BackgroundTargetRequest } from '@ptah-extension/agent-sdk';
import { WorkspaceScopeResolver, type ISettingsStore } from '@ptah-extension/settings-core';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { ProviderProfile } from '@ptah-extension/shared';
import type { ConfigManager, IAuthSecretsService, Logger } from '@ptah-extension/vscode-core';
import { createMockAuthSecretsService, createMockConfigManager } from '@ptah-extension/vscode-core/testing';
import type { ProviderModelsService } from '../provider-models.service';
import type { IOpenRouterAuthService } from '../providers/openrouter/openrouter-provider.types';
import { ActiveProviderResolver } from './active-provider-resolver';
import { BackgroundTargetResolver } from './background-target-resolver';
import type { CuratorProxyManager } from './curator-proxy-manager';
import { ProviderAuthResolver } from './provider-auth-resolver';
import { ProviderQuotaError } from './provider-quota.error';
import { ProviderQuotaStore } from './provider-quota.store';
import { WorkspaceLlmResolver } from './workspace-llm-resolver';
import type { WorkspaceProviderProfileResolver } from './workspace-provider-profile-resolver';

const workspaceRoot = '/curated';
const request: BackgroundTargetRequest = {
  providerId: 'openai-codex',
  role: 'memory-curator',
  model: 'pinned-model',
  scope: 'lane',
  workspaceRoot,
};

function harness(active = 'z-ai', credentials = 'both') {
  const logger = createMockLogger() as unknown as Logger;
  const values: Record<string, unknown> = {
    authMethod: 'thirdParty',
    anthropicProviderId: active,
    'provider.thirdParty.kimi-cli.selectedModel': 'workspace-kimi',
  };
  const settings = new WorkspaceScopeResolver({
    readGlobal: (key: string) => values[key],
    writeGlobal: async (key: string, value: unknown) => { values[key] = value; },
  } as unknown as ISettingsStore, {
    getActivePath: () => '/different-workspace',
    onDidChange: () => ({ dispose: () => undefined }),
  });
  const activeProvider = new ActiveProviderResolver(settings);
  const getModelTiers = jest.fn(() => ({}));
  const resolveEffectiveTiers = jest.fn((): { opus?: string; sonnet?: string; haiku?: string } => ({}));
  const getCachedModelIds = jest.fn((): string[] | null => null);
  const models = {
    resolveActiveProviderId: () => activeProvider.resolveActiveAuth().providerId,
    getModelTiers,
    resolveEffectiveTiers,
    getCachedModelIds,
  } as unknown as ProviderModelsService;
  const secrets = createMockAuthSecretsService({
    credentials: credentials === 'CLI only' ? {} : { apiKey: 'test-anthropic' },
    providerKeys: {
      'z-ai': 'test-zai', 'ollama-cloud': 'test-ollama', sakana: 'test-sakana',
      requesty: 'test-requesty', 'opencode-zen': 'test-zen', 'opencode-go': 'test-go',
    },
  });
  const config = createMockConfigManager();
  const ensureProxy = jest.fn(async () => ({ url: 'http://localhost:1', token: 'test-proxy' }));
  const quota = new ProviderQuotaStore();
  const providerAuth = new ProviderAuthResolver(
    logger, config as unknown as ConfigManager, secrets as unknown as IAuthSecretsService,
    models, { ensureProxy } as unknown as CuratorProxyManager,
    { isAuthenticated: async () => true } as unknown as IOpenRouterAuthService, quota,
  );
  const profileFor = (providerId: string, model: string): ProviderProfile => ({
    providerId, model, authEnv: { ANTHROPIC_AUTH_TOKEN: 'test-workspace' },
  });
  const profile = {
    buildProfileForPath: jest.fn(async (_path: string, model: string) =>
      profileFor(activeProvider.resolveActiveAuthForPath(_path).providerId, model)),
    getSetupCredentialProbe: () => ({
      hasAnthropicApiKey: async () => credentials !== 'CLI only',
      isClaudeCliConnected: async () => credentials !== 'API only',
    }),
    buildProfileForProvider: jest.fn(async (providerId: string, _path: string, model: string) => profileFor(providerId, model)),
    buildSetupProfile: jest.fn(async ({ providerId }: { providerId: string }, _path: string, model: string) => ({
      ok: true, profile: profileFor(providerId, model),
    })),
  };
  const workspace = new WorkspaceLlmResolver(
    logger, settings, activeProvider, profile as unknown as WorkspaceProviderProfileResolver, models, quota,
  );
  const availability = jest.fn((): ReturnType<IBackgroundNativeRunner['availability']> => 'available');
  const registry = {
    get: jest.fn((kind: IBackgroundNativeRunner['kind']): IBackgroundNativeRunner | undefined => ({
      kind, availability, run: jest.fn(), shutdown: jest.fn(),
    })),
  };
  const resolveAuth = jest.spyOn(providerAuth, 'resolve');
  const resolver = new BackgroundTargetResolver(providerAuth, workspace, models, logger, registry);
  return {
    resolver, workspace, providerAuth, profile, quota, settings, resolveAuth, secrets,
    resolveEffectiveTiers, getModelTiers, getCachedModelIds, logger, registry, availability,
  };
}

describe('BackgroundTargetResolver', () => {
  describe.each(['memory-curator', 'enhancement'] as const)('%s saved connections', (role) => {
    it.each([
      ['anthropic', 'API only', 'anthropic'],
      ['anthropic', 'CLI only', 'claude-cli'],
      ['anthropic', 'both', 'claude-cli'],
      ['apiKey', 'API only', 'anthropic'],
      ['apiKey', 'CLI only', null],
      ['apiKey', 'both', 'anthropic'],
      ['claude-cli', 'API only', null],
      ['claude-cli', 'CLI only', 'claude-cli'],
      ['claude-cli', 'both', 'claude-cli'],
    ] as const)('resolves %s with %s', async (pin, credentials, providerId) => {
      const { resolver, settings, resolveAuth } = harness('z-ai', credentials);
      await settings.writeForPath('authMethod', workspaceRoot, 'claudeCli');
      const target = resolver.resolveTarget({ ...request, role, providerId: pin, model: 'sonnet' });
      if (!providerId) {
        await expect(target).rejects.toMatchObject({ cause: 'auth' });
        expect(resolveAuth).not.toHaveBeenCalled();
        return;
      }
      await expect(target).resolves.toMatchObject({ providerId, model: 'sonnet' });
      expect(resolveAuth).toHaveBeenCalledWith(providerId, 'lane');
    });
  });

  it('checks the recorded owner quota for CLI pins and dispatch, retaining CLI cooldowns', async () => {
    const { resolver, quota, settings, workspace, getModelTiers } = harness();
    await settings.writeForPath('authMethod', workspaceRoot, 'claudeCli');
    const pin = { providerId: 'claude-cli', model: 'sonnet' };
    const target = await resolver.resolveTarget({ ...request, ...pin });
    expect(getModelTiers).toHaveBeenCalledWith('anthropic', 'lane');
    await expect(resolver.resolveTarget({ ...request, providerId: 'claudeCli', model: 'sonnet' }))
      .resolves.toMatchObject({ providerId: 'claude-cli' });
    quota.recordRateLimit('anthropic', '90');
    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider: 'claude-cli', model: 'sonnet' }))
      .resolves.toMatchObject({ state: { cause: 'cooling-down', provider: 'claude-cli' } });
    await expect(resolver.assertTargetDispatchable(target)).rejects.toBeInstanceOf(ProviderQuotaError);
    await expect(resolver.resolveTarget({ ...request, ...pin })).rejects.toBeInstanceOf(ProviderQuotaError);
    quota.recordSuccess('anthropic');
    quota.recordRateLimit('claude-cli', '90');
    await expect(workspace.resolveBackgroundForPath('setup', workspaceRoot, 'mainAgent', 'sonnet'))
      .resolves.toMatchObject({ snapshot: { providerId: 'claude-cli', cooldownMs: expect.any(Number) } });
  });

  it('rejects a pinned ambient SDK target if the foreground provider has changed', async () => {
    const { resolver, settings } = harness('z-ai');
    const target = await resolver.resolveTarget({ ...request, providerId: 'z-ai' });
    expect(target.auth).toBeNull();
    const assertCurrent = target.assertAmbientProviderCurrent;
    expect(assertCurrent).toEqual(expect.any(Function));
    expect(assertCurrent).not.toThrow();

    await settings.write('anthropicProviderId', 'ollama-cloud', 'app');
    expect(assertCurrent).toThrow(expect.objectContaining({
      name: 'BackgroundRunError', cause: 'auth', code: 'active-provider-changed', providerId: 'z-ai',
    }));
  });

  it.each([
    ['openai-codex', 'codex-app-server'], ['kimi-cli', 'provider-session'],
    ['antigravity-cli', 'provider-session'], ['copilot-cli', 'provider-session'],
    ['gemini-api', 'provider-session'], ['codex-api', 'codex-app-server'],
  ])('routes %s to %s without SDK auth and preserves the pin', async (providerId, runtime) => {
    const { resolver, resolveAuth, profile, secrets } = harness();
    const target = await resolver.resolveTarget({ ...request, providerId });
    expect(secrets.getProviderKey).not.toHaveBeenCalled();
    expect(secrets.hasProviderKey).not.toHaveBeenCalled();
    expect(target).toEqual({
      providerId, runtime, model: 'pinned-model', modelSource: 'pinned', authSource: 'pinned', scope: 'lane',
    });
    expect(Object.isFrozen(target)).toBe(true);
    expect(resolveAuth).not.toHaveBeenCalled();
    expect(profile.buildProfileForProvider).not.toHaveBeenCalled();
  });

  it.each([
    ['gemini-api', 'antigravity-cli'],
    ['codex-api', 'openai-codex'],
  ])('keeps %s as the Setup and dispatch target while sharing %s tiers', async (provider, catalogue) => {
    const { resolver, getModelTiers, resolveEffectiveTiers, getCachedModelIds, availability, quota, resolveAuth } = harness();
    const model = 'native-test';
    getCachedModelIds.mockReturnValue([model]);
    resolveEffectiveTiers.mockReturnValue({ opus: model });
    quota.recordRateLimit(catalogue, '90');
    const target = await resolver.resolveTarget({ ...request, providerId: provider, model: '' });
    expect(target).toMatchObject({ providerId: provider, model, modelSource: 'tier' });
    expect(getModelTiers).toHaveBeenCalledWith(catalogue, 'lane');
    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider, model }))
      .resolves.toMatchObject({ kind: 'ready-native', target: { providerId: provider, model } });
    expect(availability).toHaveBeenCalledWith(provider);
    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider, model: 'retired' }))
      .resolves.toMatchObject({ state: { provider, model: 'retired', cause: 'model-stale' } });
    quota.recordSuccess(catalogue);
    quota.recordRateLimit(provider, '90');
    await expect(resolver.assertTargetDispatchable(target)).rejects.toBeInstanceOf(ProviderQuotaError);
    expect(resolveAuth).not.toHaveBeenCalled();
  });

  it('inherits from the supplied root and shares the effective pair with the workspace preview', async () => {
    const { resolver, settings, workspace } = harness();
    await settings.writeForPath('anthropicProviderId', workspaceRoot, 'kimi-cli');
    const internal = jest.spyOn(workspace, 'resolveBackgroundForPath');
    await expect(resolver.resolveInheritedTarget('memory-curator', workspaceRoot)).resolves.toEqual({
      providerId: 'kimi-cli', model: 'workspace-kimi', modelSource: 'workspace',
    });
    const preview = await resolver.resolveWorkspaceTarget('memory-curator', workspaceRoot);
    expect(internal).toHaveBeenCalledTimes(1);
    const target = await resolver.resolveTarget({ ...request, providerId: ' ', model: '', scope: 'mainAgent' });
    expect(preview).toEqual({ kind: 'ready-native', target });
    expect(target).toMatchObject({
      providerId: 'kimi-cli', model: 'workspace-kimi', modelSource: 'workspace', authSource: 'inherited-workspace',
    });
    await expect(resolver.resolveFallbackTarget('memory-curator', workspaceRoot))
      .resolves.toEqual({ ...target, authSource: 'fallback-active' });
  });

  it('selects a scoped tier before the workspace model and uses the native runtime default when blank', async () => {
    const { resolver, getModelTiers, resolveEffectiveTiers } = harness();
    resolveEffectiveTiers.mockReturnValueOnce({ sonnet: 'lane-kimi' });
    await expect(resolver.resolveTarget({ ...request, providerId: 'kimi-cli', model: '' }))
      .resolves.toMatchObject({ model: 'lane-kimi', modelSource: 'tier' });
    expect(getModelTiers).toHaveBeenCalledWith('kimi-cli', 'lane');
    await expect(resolver.resolveTarget({ ...request, model: '' }))
      .resolves.toMatchObject({ model: '', modelSource: 'runtime-default' });
  });

  it('resolves model-only native Setup without turning it into a saved provider pin', async () => {
    const { resolver } = harness('kimi-cli');
    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider: null, model: 'setup-kimi' }))
      .resolves.toMatchObject({
        kind: 'ready-native',
        saved: { provider: null, model: 'setup-kimi', provenance: 'set' },
        target: { providerId: 'kimi-cli', model: 'setup-kimi', modelSource: 'pinned', authSource: 'inherited-workspace' },
      });
  });

  it('revalidates saved secondary models when switching from Codex to Anthropic', async () => {
    const { resolver, settings, resolveEffectiveTiers, profile } = harness('openai-codex');
    const foreignModel = 'gpt-6.1-sol';
    await settings.writeForPath('provider.apiKey.selectedModel', workspaceRoot, foreignModel);
    await settings.writeForPath('skills.enhancement.model', workspaceRoot, foreignModel);
    await settings.writeForPath('authMethod', workspaceRoot, 'apiKey');

    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider: null, model: null }))
      .resolves.toMatchObject({
        kind: 'state', state: {
          kind: 'invalid', cause: 'model-stale', source: 'workspace',
          provider: 'anthropic', model: foreignModel,
        },
      });
    expect(profile.buildSetupProfile).not.toHaveBeenCalled();

    resolveEffectiveTiers.mockReturnValue({ opus: foreignModel, sonnet: 'sonnet' });
    await expect(resolver.resolveInheritedTarget('enhancement', workspaceRoot)).resolves.toEqual({
      providerId: 'anthropic', model: 'sonnet', modelSource: 'tier', rejectedModel: foreignModel,
    });
    await expect(resolver.resolveTarget({ ...request, providerId: '', model: foreignModel }))
      .resolves.toMatchObject({ providerId: 'anthropic', model: 'sonnet', modelSource: 'tier' });
  });

  it('skips a saved model missing from the pinned provider catalogue', async () => {
    const { resolver, getCachedModelIds, resolveEffectiveTiers } = harness('kimi-cli');
    getCachedModelIds.mockReturnValue(['kimi-model']);
    resolveEffectiveTiers.mockReturnValue({ sonnet: 'kimi-model' });
    await expect(resolver.resolveTarget({ ...request, providerId: 'kimi-cli' }))
      .resolves.toMatchObject({ model: 'kimi-model', modelSource: 'tier' });
  });

  it('carries and logs a pinned model the cached catalogue does not offer', async () => {
    const { resolver, getCachedModelIds, resolveEffectiveTiers, logger } = harness('kimi-cli');
    getCachedModelIds.mockReturnValue(['kimi-model']);
    resolveEffectiveTiers.mockReturnValue({ sonnet: 'kimi-model' });
    const target = await resolver.resolveTarget({ ...request, providerId: 'kimi-cli', role: 'enhancement' });
    expect(target).toMatchObject({ model: 'kimi-model', modelSource: 'tier', rejectedModel: 'pinned-model' });
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining('not offered by kimi-cli'), {
      providerId: 'kimi-cli', role: 'enhancement', rejectedModel: 'pinned-model',
      model: 'kimi-model', modelSource: 'tier',
    });
  });

  it('resolves a saved inherited SDK tier alias against the catalogue before considering fallback tiers', async () => {
    const { resolver, settings, getCachedModelIds, resolveEffectiveTiers } = harness('z-ai');
    await settings.writeForPath('skills.enhancement.model', workspaceRoot, 'haiku');
    getCachedModelIds.mockReturnValue(['sdk-opus', 'sdk-haiku']);
    resolveEffectiveTiers.mockReturnValue({ opus: 'sdk-opus', haiku: 'sdk-haiku' });

    await expect(resolver.resolveInheritedTarget('enhancement', workspaceRoot)).resolves.toEqual({
      providerId: 'z-ai', model: 'sdk-haiku', modelSource: 'pinned',
    });
    await expect(resolver.resolveTarget({ ...request, role: 'enhancement', providerId: '', model: 'haiku' }))
      .resolves.toMatchObject({ providerId: 'z-ai', model: 'sdk-haiku', modelSource: 'pinned' });
  });

  it.each([
    ['', ['sdk-opus', 'sdk-haiku'], 'sdk-haiku'],
    ['', ['sdk-opus'], 'sdk-opus'],
    ['retired-model', ['sdk-opus', 'sdk-haiku'], 'sdk-opus'],
  ] as Array<[string, string[], string]>)('validates the pinned-provider Enhancement model %j', async (model, ids, expected) => {
    const { resolver, getCachedModelIds, resolveEffectiveTiers } = harness('z-ai');
    getCachedModelIds.mockReturnValue(ids);
    resolveEffectiveTiers.mockReturnValue({ opus: 'sdk-opus', haiku: 'sdk-haiku' });

    await expect(resolver.resolveTarget({ ...request, role: 'enhancement', providerId: 'z-ai', model }))
      .resolves.toMatchObject({ model: expected, modelSource: 'tier' });
  });

  it('keeps the strict SDK Setup snapshot with the supplied model-only pin', async () => {
    const { resolver, profile, workspace } = harness();
    const build = jest.spyOn(workspace, 'resolveBackgroundSetupSdk');
    const pin = { provider: null, model: 'setup-model' };
    const result = await resolver.resolveSetupTarget(workspaceRoot, pin);
    expect(result.kind).toBe('ready-sdk');
    if (result.kind !== 'ready-sdk') return;
    expect(profile.buildSetupProfile).toHaveBeenCalledTimes(1);
    expect(result.saved).toEqual({ ...pin, provenance: 'set' });
    expect(result.target).toMatchObject({ model: pin.model, modelSource: 'pinned', auth: result.snapshot.auth });
    const original = await build.mock.results[0].value;
    expect(original).toHaveProperty('snapshot');
    if ('snapshot' in original) {
      expect(Object.isFrozen(original.snapshot.auth)).toBe(false);
      expect(Object.isFrozen(original.snapshot.auth.env)).toBe(false);
      expect(result.target.auth).not.toBe(original.snapshot.auth);
      expect(result.target.auth?.env).not.toBe(original.snapshot.auth.env);
    }
    expect(Object.isFrozen(result.target.auth)).toBe(true);
    expect(Object.isFrozen(result.target.auth?.env)).toBe(true);
  });

  it('checks quota before SDK auth, availability or validation and rechecks only the dispatched provider', async () => {
    const { resolver, quota, resolveAuth, availability } = harness();
    const target = await resolver.resolveTarget(request);
    quota.recordRateLimit(target.providerId, '90');
    await expect(resolver.assertTargetDispatchable(target)).rejects.toBeInstanceOf(ProviderQuotaError);
    await expect(resolver.resolveTarget(request)).rejects.toBeInstanceOf(ProviderQuotaError);
    await expect(resolver.resolveSetupTarget(workspaceRoot, { provider: target.providerId, model: null }))
      .resolves.toMatchObject({
        kind: 'state',
        state: { kind: 'unavailable', cause: 'cooling-down', provider: target.providerId, retryAfterMs: expect.any(Number) },
      });
    expect(resolveAuth).not.toHaveBeenCalled();
    expect(availability).not.toHaveBeenCalled();
  });

  it('keeps deferred, stale, missing, uninstalled and unavailable Setup states distinct', async () => {
    const { resolver, availability, getCachedModelIds, registry } = harness();
    const resolve = (provider: string, model: string | null) => resolver.resolveSetupTarget(workspaceRoot, { provider, model });
    await expect(resolve('grok-cli', 'model')).resolves.toMatchObject({ state: { cause: 'deferred-provider' } });
    await expect(resolve('kimi-cli', null)).resolves.toMatchObject({ state: { cause: 'model-missing' } });
    getCachedModelIds.mockReturnValueOnce(['other']);
    await expect(resolve('kimi-cli', 'model')).resolves.toMatchObject({ state: { cause: 'model-stale' } });
    availability.mockReturnValueOnce('not-installed');
    await expect(resolve('kimi-cli', 'model')).resolves.toMatchObject({ state: { cause: 'not-installed' } });
    registry.get.mockReturnValueOnce(undefined);
    await expect(resolve('kimi-cli', 'model')).resolves.toMatchObject({ state: { cause: 'runtime-unavailable' } });
  });

  it.each([
    'claude-cli', 'z-ai', 'openrouter', 'ollama',
    'ollama-cloud', 'lm-studio', 'sakana', 'requesty', 'opencode-zen', 'opencode-go',
  ])('captures the same SDK auth as resolve() for %s', async (providerId) => {
    const { resolver, providerAuth, resolveAuth } = harness('kimi-cli');
    const expected = await providerAuth.resolve(providerId, 'lane');
    resolveAuth.mockClear();
    const target = await resolver.resolveTarget({ ...request, providerId });
    expect(target.providerId).toBe(providerId);
    expect(target.auth).toEqual(expected);
    expect(resolveAuth).toHaveBeenCalledTimes(1);
    if (target.auth) {
      expect(Object.isFrozen(target.auth)).toBe(true);
      expect(Object.isFrozen(target.auth.env)).toBe(true);
    }
  });

  it('returns the isolated workspace SDK snapshot from a single build', async () => {
    const { resolver, profile } = harness();
    const result = await resolver.resolveWorkspaceTarget('enhancement', workspaceRoot);
    expect(result.kind).toBe('ready-sdk');
    if (result.kind !== 'ready-sdk') return;
    expect(profile.buildProfileForProvider).toHaveBeenCalledTimes(1);
    expect(result.target.auth).toEqual(result.snapshot.auth);
  });

  it('freezes a copy of inherited SDK auth and its env without mutating the snapshot', async () => {
    const { resolver, workspace } = harness();
    const auth = { env: {} };
    const snapshot = { providerId: 'claude-cli', model: 'sonnet', auth };
    jest.spyOn(workspace, 'resolveBackgroundForPath').mockResolvedValueOnce({
      kind: 'sdk', snapshot, model: snapshot.model, modelSource: 'workspace',
    });
    const result = await resolver.resolveWorkspaceTarget('enhancement', workspaceRoot);
    expect(result.target.auth).toEqual(auth);
    expect(result.target.auth).not.toBe(auth);
    expect(result.target.auth?.env).not.toBe(auth.env);
    expect(Object.isFrozen(result.target.auth)).toBe(true);
    expect(Object.isFrozen(result.target.auth?.env)).toBe(true);
    expect(Object.isFrozen(auth)).toBe(false);
    expect(Object.isFrozen(auth.env)).toBe(false);
  });

  it('checks a pre-aborted signal on every entry point and suppresses the abort reason', async () => {
    const { resolver, resolveAuth, profile, registry } = harness();
    const signal = AbortSignal.abort('unsafe-reason');
    const outcomes = [
      resolver.resolveTarget(request, signal),
      resolver.resolveWorkspaceTarget('enhancement', workspaceRoot, signal),
      resolver.resolveFallbackTarget('memory-curator', workspaceRoot, signal),
      resolver.resolveSetupTarget(workspaceRoot, { provider: 'kimi-cli', model: 'model' }, signal),
    ];
    for (const outcome of outcomes) {
      await expect(outcome).rejects.toMatchObject({ cause: 'cancelled', message: 'The background run was cancelled.' });
    }
    expect(resolveAuth).not.toHaveBeenCalled();
    expect(profile.buildProfileForProvider).not.toHaveBeenCalled();
    expect(registry.get).not.toHaveBeenCalled();
  });

  it('discards late workspace auth without starting a profile build', async () => {
    const { resolver, workspace, profile } = harness();
    const controller = new AbortController();
    let finish!: () => void;
    const started = new Promise<void>((ready) => {
      jest.spyOn(workspace, 'resolveBackgroundWorkspaceAuth').mockImplementation(
        () => new Promise((resolve) => {
          finish = () => resolve({ authMethod: 'thirdParty', providerId: 'z-ai' });
          ready();
        }),
      );
    });
    const resolution = resolver.resolveFallbackTarget('memory-curator', workspaceRoot, controller.signal);
    await started;
    controller.abort();
    finish();
    await expect(resolution).rejects.toMatchObject({ cause: 'cancelled' });
    expect(profile.buildProfileForProvider).not.toHaveBeenCalled();
  });

  it('rejects promptly during SDK auth and discards a late provider error', async () => {
    const { resolver, resolveAuth } = harness();
    const controller = new AbortController();
    let fail!: () => void;
    const started = new Promise<void>((ready) => {
      resolveAuth.mockImplementationOnce(() => new Promise((_resolve, reject) => {
        fail = () => reject(new Error('unsafe-provider-error'));
        ready();
      }));
    });
    const resolution = resolver.resolveTarget({ ...request, providerId: 'openrouter' }, controller.signal);
    await started;
    controller.abort();
    await expect(resolution).rejects.toMatchObject({ cause: 'cancelled' });
    fail();
  });
});
