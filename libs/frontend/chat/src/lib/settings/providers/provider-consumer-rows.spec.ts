import {
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  CONNECTION_DISPLAY_NAMES,
  TEST_BACKGROUND_ADMISSION_AGREEMENT,
  type BackgroundEligibilityResult,
  type BackgroundRoleMatrix,
  type NormalizedProviderFacts,
} from '@ptah-extension/shared';
import type { ProvidersBackgroundEligibilitySection, ProvidersSettingsSection } from '@ptah-extension/core';
import { connectionUsage, siblingHintConsumers } from './connection-usage';
import {
  BACKGROUND_ROLE_IDS,
  ENHANCEMENT_HELPER_COPY,
  PROVIDER_CONSUMER_IDS,
  buildConsumerRows,
  consumerPatch,
  decideConsumerAdmission,
  formatResolvedSummary,
  providerReadiness,
  setupModelIssue,
  toBackendEnhancementModel,
  toPickerModel,
  type ConsumerSources,
} from './provider-consumer-rows';

const ready = <T>(data: T): ProvidersSettingsSection<T> => ({ status: 'ready', data, error: null });
const route = { driverProviderId: 'openrouter', resolvedAuthModality: 'api-key' };
const workspacePair = { provider: 'openrouter', model: 'claude-sonnet' };
const sources = (): ConsumerSources => ({
  setup: ready({ state: { kind: 'unset', effective: workspacePair }, committed: null, commitSeq: 0 }),
  memory: ready({ curatorProvider: '', curatorModel: '' }),
  enhancement: ready({ provider: 'z-ai', model: 'inherit', timeoutMs: 120000 }),
  intern: ready({}),
  voiceRefiner: ready({}),
});


function eligibility(
  matrix: BackgroundRoleMatrix = BACKGROUND_ROLE_MATRIX,
  overrides: Record<string, Partial<NormalizedProviderFacts>> = {},
): BackgroundEligibilityResult {
  const providers = new Set(['anthropic', ...Object.values(matrix).flatMap(Object.keys)]);
  const facts = Object.fromEntries([...providers].map((id) => [id, {
    connection: 'connected',
    auth: 'authenticated',
    stale: false,
    ...overrides[id],
  } satisfies NormalizedProviderFacts]));
  const withHost = (cell: keyof BackgroundEligibilityResult['cells']) =>
    Object.fromEntries(Object.entries({
      ...matrix[cell],
      anthropic: matrix[cell]['claude-cli'],
    }).flatMap(([id, entry]) => entry ? [[id, {
      cell: entry,
      host: { runner: 'present', availability: 'available' } as const,
    }]] : []));
  return {
    cells: {
      'setup-tools': withHost('setup-tools'),
      'setup-tools-off': withHost('setup-tools-off'),
      'memory-curator': withHost('memory-curator'),
      enhancement: withHost('enhancement'),
      intern: withHost('intern'),
      'voice-refiner': withHost('voice-refiner'),
    },
    roleCells: BACKGROUND_ROLE_CELLS,
    facts,
    inherited: {
      setup: null,
      'memory-curator': null,
      enhancement: null,
      intern: null,
      'voice-refiner': null,
    },
  };
}

const available: ProvidersBackgroundEligibilitySection = {
  status: 'ready', data: eligibility(), error: null,
};

describe('provider consumer rows', () => {
  it.each([
    ['openai-codex', CONNECTION_DISPLAY_NAMES['openai-codex']],
    ['codex-api', CONNECTION_DISPLAY_NAMES['codex-api']],
    ['gemini-api', CONNECTION_DISPLAY_NAMES['gemini-api']],
    ['antigravity-cli', CONNECTION_DISPLAY_NAMES['antigravity-cli']],
    ['other', ' · OAuth'],
  ] as const)('labels inherited %s by provider id', (id, label) => {
    const driver = { driverProviderId: id, resolvedAuthModality: 'oauth' };
    const connections = [{ id }];
    const [, memory] = buildConsumerRows(sources(), driver, () => null, available, undefined, connections);
    expect(memory.resolvedSummary).toContain(`${label} →`);
    expect(formatResolvedSummary(driver, '', '', 'haiku', connections)).toBe(memory.resolvedSummary);
  });

  it('moves only main and its follower while the curator, Setup and named agent stay pinned', () => {
    const pin = 'gemini-api';
    const pair = { provider: pin, model: 'gemini-test' };
    const snapshot = (driverProviderId: string) => {
      const [setup, curator, enhancement] = buildConsumerRows({
        setup: ready({ state: { kind: 'set', pair }, committed: pair, commitSeq: 1 }),
        memory: ready({ curatorProvider: pin, curatorModel: pair.model }),
        enhancement: ready({ provider: '', model: 'inherit', timeoutMs: 120000 }),
        intern: ready({}),
        voiceRefiner: ready({}),
      }, { driverProviderId }, () => null, available);
      const usage = connectionUsage({
        mainProviderId: driverProviderId,
        curatorProvider: curator.provider,
        enhancementProvider: enhancement.provider,
        cliAgents: [{ id: 'review', name: 'Review', providerId: pin }],
        systemClis: { detectedClis: [], disabledClis: [] },
      });
      expect(setup.cellLabel).toBe('Antigravity (API) / gemini-test');
      expect(curator.cellLabel).toBe('Antigravity (API) · gemini-test');
      expect(enhancement.followsMain).toBe(true);
      return { usage, enhancement, hints: siblingHintConsumers(usage, pin, setup.provider) };
    };
    const before = snapshot(pin);
    expect(before.hints).toHaveLength(5);
    expect(before.enhancement.cellLabel).toContain('Antigravity (API)');
    const after = snapshot('antigravity-cli');
    expect(after.hints).toHaveLength(3);
    expect(after.enhancement.cellLabel).toContain('Antigravity (subscription)');
    expect(after.usage.byProvider[pin].map(({ id }) => id)).toEqual(['memory-curator', 'ptah-cli:review']);
    expect(after.usage.byProvider['antigravity-cli'].map(({ id }) => id)).toEqual(['main-agent', 'enhancement']);
  });

  it.each([
    ['gemini-api', 'antigravity-cli'],
    ['antigravity-cli', 'gemini-api'],
  ])('keeps a blocked %s pin separate from a ready %s main', (pin, driverProviderId) => {
    const data = eligibility(BACKGROUND_ROLE_MATRIX, { [pin]: { auth: 'signed-out' } });
    const [, curator] = buildConsumerRows({
      ...sources(), memory: ready({ curatorProvider: pin, curatorModel: 'saved' }),
    }, { driverProviderId }, () => null, { ...available, data });
    expect(curator.fallbackProvider).toBeNull();
    expect(curator.readiness?.setupProviderId).toBe(pin);
    expect(curator.cellLabel).not.toContain('Follows main');
  });

  it('shows Setup first, followed by Memory curator, Enhancement and the separate Decision model', () => {
    expect(PROVIDER_CONSUMER_IDS).toEqual([
      'setup', 'memory-curator', 'enhancement', 'intern', 'voice-refiner',
    ]);
    expect(BACKGROUND_ROLE_IDS).toEqual([
      'setup', 'memory-curator', 'enhancement', 'intern', 'voice-refiner', 'decision',
    ]);
    const [setup, memory, enhancement] = buildConsumerRows(sources(), route, () => null, available);
    expect(setup).toMatchObject({
      name: 'Setup',
      retryKey: 'setup',
      helperCopy: 'Runs project analysis, skill review, agent generation and guidance during setup.',
      cellLabel: 'Workspace model: OpenRouter / claude-sonnet',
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
    }, available)[2];
    expect(keys).toEqual([
      'memory.curatorProvider', 'memory.curatorModel',
      'skills.enhancement.provider', 'skills.enhancement.model',
      'training.intern.provider', 'training.intern.model',
      'voice.refiner.provider', 'voice.refiner.model',
    ]);
    expect(row.modelScope).toBe('workspace');
    expect(row.scopeShown).toBe(true);
  });

  it('distinguishes unloaded and loaded sections', () => {
    const unloaded: ConsumerSources = {
      ...sources(),
      enhancement: { status: 'unloaded', data: null, error: null },
    };
    expect(buildConsumerRows(unloaded, route, () => null, available)[2]).toEqual(
      expect.objectContaining({ loaded: false, sectionStatus: 'unloaded' }),
    );
    expect(buildConsumerRows(sources(), route, () => null, available)[2].loaded).toBe(true);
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

  it('builds Intern and Voice refiner rows from their own keys and patches', () => {
    const rows = buildConsumerRows({
      ...sources(),
      intern: ready({ provider: 'ollama', model: 'qwen3:8b' }),
      voiceRefiner: ready({}),
    }, route, () => null, available);
    const intern = rows.find((row) => row.id === 'intern');
    const voice = rows.find((row) => row.id === 'voice-refiner');
    expect(rows.map((row) => row.id)).toEqual([...PROVIDER_CONSUMER_IDS]);
    expect(intern).toMatchObject({
      name: 'Intern', retryKey: 'intern', provider: 'ollama', model: 'qwen3:8b', loaded: true,
    });
    expect(voice).toMatchObject({
      name: 'Voice refiner', retryKey: 'voiceRefiner', provider: '', model: '', followsMain: true,
    });
    expect(consumerPatch('intern', 'ollama', '')).toEqual({ intern: { provider: 'ollama', model: '' } });
    expect(consumerPatch('voice-refiner', 'z-ai', 'kimi')).toEqual({
      voiceRefiner: { provider: 'z-ai', model: 'kimi' },
    });
  });

  it('does not throw when the eligibility payload has no cell for a newer role', () => {
    const data = eligibility();
    const { intern: _intern, 'voice-refiner': _voice, ...cells } = data.cells;
    const legacy = { ...data, cells } as BackgroundEligibilityResult;
    const rows = buildConsumerRows(sources(), route, () => null, { ...available, data: legacy });
    expect(rows.map((row) => row.id)).toContain('intern');
    expect(decideConsumerAdmission('intern', 'anthropic', legacy).dispatchable).toBe(false);
  });

  it('describes inherited and direct routes', () => {
    expect(formatResolvedSummary(null, '', '', 'haiku')).toContain('Active provider');
    const [, inherited, direct] = buildConsumerRows(sources(), route, () => null, available);
    expect(inherited.followsMain).toBe(true);
    expect(direct.followsMain).toBe(false);
    expect(direct.cellLabel).toContain('Z.AI (GLM)');
  });

  it('shows the tier alias for a provider whose runtime can customize the tier', () => {
    expect(formatResolvedSummary(null, 'claude-cli', '', 'haiku')).toBe(
      'Claude (subscription) · Default (haiku tier)',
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
      available,
    );
    expect(curator.provider).toBe('');
    expect(curator.cellLabel).toBe('Follows main agent → Claude (subscription) → claude-opus-4-6');
  });

  it('derives role-specific disabled reasons and disclosures from the RPC cells', () => {
    const data = eligibility(TEST_BACKGROUND_ADMISSION_AGREEMENT.mixedRoleMatrix, {
      'kimi-cli': { auth: 'checked-on-open' },
    });
    const [setup, curator, enhancement] = buildConsumerRows(sources(), route, () => null, {
      ...available, data,
    });
    expect(setup.unsupportedProviders).not.toContain('kimi-cli');
    expect(curator.unsupportedProviders).not.toContain('kimi-cli');
    expect(enhancement.excludedProviderReasons['kimi-cli']).toBe('this provider is unavailable for this role');
    expect(enhancement.excludedProviderReasons['grok-cli']).toBe('planned for a later phase');
    expect(enhancement.excludedProviderReasons['opencode-cli']).toBe('planned for a later phase');
    expect(setup.providerNotices['kimi-cli']).toEqual(expect.arrayContaining([
      expect.stringContaining('Ptah refuses every edit, command and mode change it asks for'),
      expect.stringContaining('keeps its own local history'),
      'Sign-in is checked when the job starts.',
    ]));
    expect(setup.providerNotices['copilot-cli']).toContain('Not verified on a real install.');
    expect(setup.providerNotices['openai-codex']).toEqual([
      expect.stringContaining('automatic mode with no permission gating'),
      'Setup’s tools-off steps run with no tools.',
    ]);
    expect(decideConsumerAdmission('setup', 'kimi-cli', data).saveable).toBe(true);
  });

  it('shows the tools-off disclosure for native ACP Enhancement', () => {
    const data = eligibility(BACKGROUND_ROLE_MATRIX);
    const [, , enhancement] = buildConsumerRows(sources(), route, () => null, { ...available, data });
    for (const provider of ['kimi-cli', 'antigravity-cli', 'gemini-api']) {
      expect(enhancement.providerNotices[provider]).toEqual([
        expect.stringContaining('keeps its own local history'),
        expect.stringContaining('Ptah refuses every edit, command and mode change it asks for'),
      ]);
    }
    expect(enhancement.providerNotices['openai-codex']).toBeUndefined();
  });

  it('uses both Setup cells when one blocks the role', () => {
    const data = eligibility(TEST_BACKGROUND_ADMISSION_AGREEMENT.mixedSetupMatrix);
    expect(decideConsumerAdmission('setup', 'kimi-cli', data)).toMatchObject({
      selectable: false, saveable: false, blockingCell: 'setup-tools-off',
    });
    expect(decideConsumerAdmission('memory-curator', 'kimi-cli', data).selectable).toBe(true);
  });

  it('keeps a stale pin visible and gives signed-out options their reason', () => {
    const data = eligibility(BACKGROUND_ROLE_MATRIX, {
      'openai-codex': { stale: true },
      'kimi-cli': { auth: 'signed-out' },
    });
    const [setup, curator] = buildConsumerRows({
      ...sources(), memory: ready({ curatorProvider: 'openai-codex', curatorModel: 'saved' }),
    }, route, () => null, { ...available, data });
    expect(setup.omittedProviders).toContain('openai-codex');
    expect(setup.excludedProviderReasons['kimi-cli']).toContain('signed out');
    expect(curator.omittedProviders).not.toContain('openai-codex');
    expect(curator).toMatchObject({
      provider: 'openai-codex', model: 'saved', readiness: { cause: 'stale-credentials' },
    });
    expect(decideConsumerAdmission('memory-curator', 'openai-codex', data, true)).toMatchObject({
      selectable: true, saveable: false,
    });
  });

  it('suggests the Kimi replacement only when eligible for the role', () => {
    const data = eligibility(TEST_BACKGROUND_ADMISSION_AGREEMENT.mixedRoleMatrix);
    expect(providerReadiness('setup', 'kimi-code', data, true)?.message).toContain('Choose Kimi Code');
    expect(providerReadiness('enhancement', 'kimi-code', data, true)?.message).not.toContain('Kimi Code');
    expect(setupModelIssue({
      kind: 'invalid', cause: 'provider-unknown', provider: 'kimi-code', model: 'saved', source: 'setup',
    }, data)?.message).toContain('Choose Kimi Code');
  });

  it('describes typed Setup issues, including remaining cooldown', () => {
    const issue = { kind: 'invalid', cause: 'provider-missing', provider: null, model: 'saved' } as const;
    expect(setupModelIssue({ ...issue, source: 'setup' }, available.data)).toMatchObject({
      action: 'provider', canUseWorkspace: true, message: 'Setup has no provider selected.',
    });
    expect(setupModelIssue({
      kind: 'unavailable', cause: 'cooling-down', retryAfterMs: 2300,
      source: 'workspace', provider: 'openai-codex', model: null,
    }, available.data)).toMatchObject({
      action: 'retry', canUseWorkspace: false, message: expect.stringContaining('Retry in 3 s'),
    });
  });

  it('uses the RPC inherited native pair and shows its cause if ineligible', () => {
    const data = eligibility(BACKGROUND_ROLE_MATRIX, { 'openai-codex': { auth: 'signed-out' } });
    const inherited = { providerId: 'openai-codex', model: 'codex-model', modelSource: 'tier' } as const;
    const [, curator] = buildConsumerRows(sources(), route, () => null, {
      ...available, data: { ...data, inherited: { ...data.inherited, 'memory-curator': inherited } },
    });
    expect(curator.resolvedSummary).toContain('Codex (subscription)');
    expect(curator.resolvedSummary).toContain('codex-model');
    expect(curator.inheritedProvider).toBeNull();
    expect(curator.readiness?.cause).toBe('signed-out');
  });

  it('admits saved and inherited API targets when the CLI is signed out', () => {
    const data = eligibility(BACKGROUND_ROLE_MATRIX, { 'claude-cli': { auth: 'signed-out' } });
    const target = { providerId: 'anthropic', model: 'claude-sonnet', modelSource: 'workspace' } as const;
    const [, curator, enhancement] = buildConsumerRows({
      ...sources(), memory: ready({ curatorProvider: 'anthropic', curatorModel: 'saved' }),
      enhancement: ready({ provider: '', model: 'inherit', timeoutMs: 120000 }),
    }, route, () => null, {
      ...available, data: { ...data, inherited: { ...data.inherited, enhancement: target } },
    });
    for (const role of PROVIDER_CONSUMER_IDS) {
      expect(decideConsumerAdmission(role, 'anthropic', data, true).dispatchable).toBe(true);
      expect(decideConsumerAdmission(role, 'claude-cli', data, true).dispatchable).toBe(false);
    }
    expect(curator).toMatchObject({ provider: 'anthropic', model: 'saved', readiness: null });
    expect(enhancement).toMatchObject({ inheritedProvider: { id: 'anthropic' }, readiness: null });
    expect(enhancement.resolvedSummary).toContain('Claude (API)');
    expect(enhancement.resolvedSummary).toContain('claude-sonnet');
  });

  it('fails closed on an eligibility RPC error while preserving a saved pin', () => {
    const [, curator] = buildConsumerRows({
      ...sources(), memory: ready({ curatorProvider: 'openai-codex', curatorModel: 'saved' }),
    }, route, () => null, {
      status: 'error', data: null, error: 'Could not check availability.',
    }, ['kimi-cli', 'openai-codex']);
    expect(curator.provider).toBe('openai-codex');
    expect(curator.excludedProviderReasons['kimi-cli']).toBe('could not check availability');
    expect(curator.readiness?.message).toContain('could not check availability');
  });
});
