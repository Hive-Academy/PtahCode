import type { ProvidersSettingsSection } from '@ptah-extension/core';
import {
  BACKGROUND_ROLE_IDS,
  BACKGROUND_UNSUPPORTED_PROVIDER_IDS,
  CURATOR_UNSUPPORTED_PROVIDER_IDS,
  ENHANCEMENT_HELPER_COPY,
  PROVIDER_CONSUMER_IDS,
  buildConsumerRows,
  consumerPatch,
  formatResolvedSummary,
  providerReadiness,
  setupInheritedProvider,
  setupModelIssue,
  toBackendEnhancementModel,
  toPickerModel,
  type ConsumerSources,
} from './provider-consumer-rows';

const ready = <T>(data: T): ProvidersSettingsSection<T> => ({ status: 'ready', data, error: null });
const route = { driverProviderId: 'anthropic', resolvedAuthModality: 'api-key' };
const workspacePair = { provider: 'anthropic', model: 'claude-sonnet' };
const sources = (): ConsumerSources => ({
  setup: ready({ state: { kind: 'unset', effective: workspacePair }, committed: null, commitSeq: 0 }),
  memory: ready({ curatorProvider: '', curatorModel: '' }),
  enhancement: ready({ provider: 'z-ai', model: 'inherit', timeoutMs: 120000 }),
});

describe('provider consumer rows', () => {
  it('shows Setup first, followed by Memory curator, Enhancement and the separate Decision model', () => {
    expect(PROVIDER_CONSUMER_IDS).toEqual(['setup', 'memory-curator', 'enhancement']);
    expect(BACKGROUND_ROLE_IDS).toEqual(['setup', 'memory-curator', 'enhancement', 'decision']);
    const [setup, memory, enhancement] = buildConsumerRows(sources(), route, () => null);
    expect(setup).toMatchObject({
      name: 'Setup',
      retryKey: 'setup',
      helperCopy: 'Runs project analysis, skill review, agent generation and guidance during setup.',
      cellLabel: 'Workspace model: anthropic / claude-sonnet',
      tierLabel: 'Following workspace',
      provider: '',
      model: '',
    });
    expect(memory).toMatchObject({ name: 'Memory curator', retryKey: 'memory' });
    expect(enhancement).toEqual(expect.objectContaining({
      name: 'Enhancement',
      retryKey: 'enhancement',
      helperCopy: ENHANCEMENT_HELPER_COPY,
      provider: 'z-ai',
      model: '',
      providerFieldName: 'Enhancement provider',
      modelFieldName: 'Enhancement model',
    }));
  });

  it('uses the new setting keys for scope and shows an override', () => {
    const keys: string[] = [];
    const row = buildConsumerRows(sources(), route, (key) => {
      keys.push(key);
      return { scope: key.endsWith('.model') ? 'workspace' : 'global', hasOverride: key.endsWith('.model') };
    })[2];
    expect(keys).toEqual([
      'memory.curatorProvider', 'memory.curatorModel',
      'skills.enhancement.provider', 'skills.enhancement.model',
    ]);
    expect(row.modelScope).toBe('workspace');
    expect(row.scopeShown).toBe(true);
  });

  it('distinguishes unloaded and loaded sections', () => {
    const unloaded: ConsumerSources = {
      ...sources(),
      enhancement: { status: 'unloaded', data: null, error: null },
    };
    expect(buildConsumerRows(unloaded, route, () => null)[2]).toEqual(
      expect.objectContaining({ loaded: false, sectionStatus: 'unloaded' }),
    );
    expect(buildConsumerRows(sources(), route, () => null)[2].loaded).toBe(true);
  });

  it('round trips the inherit model sentinel in enhancement assignments', () => {
    expect(toPickerModel('inherit')).toBe('');
    expect(toBackendEnhancementModel('  ')).toBe('inherit');
    expect(toBackendEnhancementModel(' kimi ')).toBe('kimi');
    expect(consumerPatch('enhancement', 'z-ai', '')).toEqual({
      enhancement: { provider: 'z-ai', model: 'inherit' },
    });
    expect(consumerPatch('memory-curator', 'z-ai', 'kimi')).toEqual({
      memory: { curatorProvider: 'z-ai', curatorModel: 'kimi' },
    });
  });

  it('describes inherited and direct routes', () => {
    expect(formatResolvedSummary(null, '', '', 'haiku')).toContain('Active provider');
    const [, inherited, direct] = buildConsumerRows(sources(), route, () => null);
    expect(inherited.followsMain).toBe(true);
    expect(direct.followsMain).toBe(false);
    expect(direct.cellLabel).toContain('Z.AI (GLM)');
  });

  it('shows the tier alias for a provider whose runtime can customize the tier', () => {
    expect(formatResolvedSummary(null, 'claude-cli', '', 'haiku')).toBe(
      'Claude (Subscription) · Default (haiku tier)',
    );
  });

  it('shows the tier alias for a provider without a static tier mapping', () => {
    expect(formatResolvedSummary(null, 'custom-provider', '', 'haiku')).toBe(
      'custom-provider · Default (haiku tier)',
    );
  });

  it('shows an explicitly chosen model with the inherited Claude Subscription provider', () => {
    const subscriptionRoute = { driverProviderId: 'claude-cli', resolvedAuthModality: 'cli' };
    const [, curator] = buildConsumerRows(
      { ...sources(), memory: ready({ curatorProvider: '', curatorModel: 'claude-opus-4-6' }) },
      subscriptionRoute,
      () => null,
    );
    expect(curator.provider).toBe('');
    expect(curator.cellLabel).toBe('Follows main agent → Claude (Subscription) → claude-opus-4-6');
  });

  it('keeps provider readiness checks', () => {
    expect(providerReadiness('anthropic', [{ id: 'anthropic', status: 'connected' }], true)).toBeNull();
    expect(providerReadiness('', [], false)).toEqual(expect.objectContaining({ blocking: true }));
  });

  it('lists Codex as unsupported for Setup and Memory curator, and provider sessions for every role', () => {
    const sessions = ['antigravity-cli', 'copilot-cli', 'grok-cli', 'kimi-cli', 'opencode-cli'];
    expect(CURATOR_UNSUPPORTED_PROVIDER_IDS).toEqual(['openai-codex', ...sessions]);
    const [setup, curator, enhancement] = buildConsumerRows(sources(), route, () => null);
    expect(setup.unsupportedProviders).toBe(CURATOR_UNSUPPORTED_PROVIDER_IDS);
    expect(curator.unsupportedProviders).toEqual(['openai-codex', ...sessions]);
    expect(enhancement.unsupportedProviders).toEqual(sessions);
  });

  it('describes missing parts and offers clearing only for invalid Setup overrides', () => {
    const issue = { kind: 'invalid', cause: 'provider-missing', provider: null, model: 'custom-model' } as const;
    expect(setupModelIssue({ ...issue, source: 'setup' })).toMatchObject({
      action: 'provider',
      canUseWorkspace: true,
      message: 'Setup has no provider selected.',
    });
    expect(setupModelIssue({ ...issue, source: 'workspace' })).toMatchObject({
      action: 'provider',
      canUseWorkspace: false,
      message: 'The workspace model has no provider selected.',
    });
    expect(setupModelIssue({ ...issue, cause: 'provider-unsupported', provider: 'openai-codex', source: 'workspace' })).toMatchObject({
      action: 'provider',
      provider: 'openai-codex',
      message: expect.stringMatching(/Setup cannot run\. Choose Claude or another Anthropic-compatible provider\.$/),
    });
    // #1586: a retired id names its replacement; other unknown ids keep the generic wording.
    expect(setupModelIssue({ ...issue, cause: 'provider-unknown', provider: 'kimi-code', source: 'setup' })?.message).toBe(
      'Setup uses kimi-code, a retired provider id. Its replacement, Kimi Code, runs only as a chat provider, ' +
        'which Setup cannot use. Choose another provider.',
    );
    expect(setupModelIssue({ ...issue, cause: 'provider-unknown', provider: 'retired-vendor', source: 'setup' })?.message).toBe(
      'Setup uses retired-vendor, a provider that is no longer offered.',
    );
    const [row] = buildConsumerRows({
      ...sources(),
      setup: ready({ state: { ...issue, source: 'setup' }, committed: { provider: '', model: 'custom-model' }, commitSeq: 0 }),
    }, route, () => null);
    expect(row.cellLabel).toBe('(no provider) / custom-model');
  });

  it('has nothing usable to inherit for a workspace provider Setup cannot run or no longer offers (#1544)', () => {
    const codexRoute = { driverProviderId: 'openai-codex', resolvedAuthModality: 'api-key' };
    expect(
      setupInheritedProvider(
        { kind: 'invalid', source: 'workspace', cause: 'provider-unsupported', provider: 'openai-codex', model: null },
        codexRoute,
      ),
    ).toBeNull();
    expect(
      setupInheritedProvider(
        { kind: 'invalid', source: 'workspace', cause: 'provider-unknown', provider: 'retired-vendor', model: null },
        route,
      ),
    ).toBeNull();
    // A workspace provider that is merely missing a model is still usable to inherit.
    expect(
      setupInheritedProvider(
        { kind: 'invalid', source: 'workspace', cause: 'model-missing', provider: 'anthropic', model: null },
        route,
      ),
    ).toEqual({ id: 'anthropic', name: 'anthropic' });
  });

  it('blocks an unsupported provider even when it is connected, with no setup action', () => {
    const connected = [{ id: 'openai-codex', status: 'connected' }];
    expect(
      providerReadiness('openai-codex', connected, true, CURATOR_UNSUPPORTED_PROVIDER_IDS, 'Memory curator'),
    ).toEqual({
      message: 'Memory curator cannot run on OpenAI Codex. Choose another provider.',
      setupProviderId: null,
      providerDisplayName: 'OpenAI Codex',
      blocking: true,
    });
    // #1586: each row names itself, so the Enhancement row does not talk about memory curation.
    expect(
      providerReadiness('kimi-cli', [{ id: 'kimi-cli', status: 'connected' }], true, BACKGROUND_UNSUPPORTED_PROVIDER_IDS, 'Enhancement')
        ?.message,
    ).toBe('Enhancement cannot run on Kimi Code. Choose another provider.');
    // Without the list (other roles) a connected Codex stays ready.
    expect(providerReadiness('openai-codex', connected, true)).toBeNull();
    // #1586: a retired id names its replacement and offers no setup for the retired id.
    expect(
      providerReadiness('kimi-code', connected, true, CURATOR_UNSUPPORTED_PROVIDER_IDS, 'Memory curator'),
    ).toEqual(expect.objectContaining({
      message: 'kimi-code is a retired provider id. Memory curator cannot run on its replacement, Kimi Code. Choose another provider.',
      setupProviderId: null,
      blocking: true,
    }));
    // Following the main agent is not affected by the list.
    expect(providerReadiness('', [], true, CURATOR_UNSUPPORTED_PROVIDER_IDS)).toBeNull();
  });
});
