import type { ProvidersSettingsSection } from '@ptah-extension/core';
import {
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  TEST_BACKGROUND_ADMISSION_AGREEMENT as agreement,
  decideBackgroundAdmission,
  decideRoleAdmission,
  toBackgroundMatrixProviderId,
  type BackgroundEligibilityResult,
  type BackgroundHostFacts,
  type BackgroundRole,
  type BackgroundRoleCell,
  type BackgroundRoleMatrix,
  type NormalizedProviderFacts,
} from '@ptah-extension/shared';
import {
  buildConsumerRows,
  decideConsumerAdmission,
  providerReadiness,
  type BackgroundConsumerRow,
  type ConsumerSources,
} from './provider-consumer-rows';

const roles = ['setup', 'memory-curator', 'enhancement'] as const satisfies readonly BackgroundRole[];
const deferredProviders = new Set<string>([agreement.providers.grok, agreement.providers.opencode]);
const availableHost = agreement.hosts[0];
const authenticated: NormalizedProviderFacts = {
  connection: 'connected',
  auth: 'authenticated',
  stale: false,
};

const factCases = agreement.authStates.flatMap(auth =>
  agreement.connections.flatMap(connection =>
    agreement.staleStates.map(stale => ({ auth, connection, stale })),
  ),
);
const cases = Object.values(agreement.providers).flatMap(providerId =>
  agreement.hosts.flatMap(host =>
    factCases.flatMap(facts =>
      agreement.savedPinStates.map(isSavedPin => ({ providerId, host, facts, isSavedPin })),
    ),
  ),
);

const ready = <T>(data: T): ProvidersSettingsSection<T> => ({ status: 'ready', data, error: null });

function sources(savedProvider = ''): ConsumerSources {
  const pair = { provider: savedProvider, model: 'example-model' };
  return {
    setup: ready({
      state: savedProvider
        ? { kind: 'set', pair }
        : { kind: 'unset', effective: { provider: 'openrouter', model: 'workspace-model' } },
      committed: savedProvider ? pair : null,
      commitSeq: 0,
    }),
    memory: ready({ curatorProvider: savedProvider, curatorModel: savedProvider ? pair.model : '' }),
    enhancement: ready({
      provider: savedProvider,
      model: savedProvider ? pair.model : 'inherit',
      timeoutMs: 120_000,
    }),
    intern: ready({}),
    voiceRefiner: ready({}),
  };
}

function eligibility(
  providerId: string,
  facts: NormalizedProviderFacts,
  host: BackgroundHostFacts,
  matrix: BackgroundRoleMatrix = BACKGROUND_ROLE_MATRIX,
): BackgroundEligibilityResult {
  const withHost = (roleCell: BackgroundRoleCell) => {
    const cell = matrix[roleCell][toBackgroundMatrixProviderId(providerId)];
    return cell ? { [providerId]: { cell, host } } : {};
  };
  return {
    cells: {
      'setup-tools': withHost('setup-tools'),
      'setup-tools-off': withHost('setup-tools-off'),
      'memory-curator': withHost('memory-curator'),
      enhancement: withHost('enhancement'),
      intern: withHost('intern'),
      'voice-refiner': withHost('voice-refiner'),
    },
    facts: { [providerId]: facts },
    roleCells: BACKGROUND_ROLE_CELLS,
    inherited: { setup: null, 'memory-curator': null, enhancement: null, intern: null, 'voice-refiner': null },
  };
}

function sharedDecision(
  role: BackgroundRole,
  providerId: string,
  facts: NormalizedProviderFacts,
  host: BackgroundHostFacts,
  isSavedPin: boolean,
  matrix: BackgroundRoleMatrix = BACKGROUND_ROLE_MATRIX,
) {
  const cells = BACKGROUND_ROLE_CELLS[role];
  return decideRoleAdmission(
    role,
    providerId,
    Object.fromEntries(cells.map(cell => [cell, matrix[cell][providerId]])),
    facts,
    Object.fromEntries(cells.map(cell => [cell, host])),
    isSavedPin,
  );
}

function consumerRow(
  role: BackgroundRole,
  providerId: string,
  data: BackgroundEligibilityResult,
  savedProvider = '',
): BackgroundConsumerRow {
  const row = buildConsumerRows(sources(savedProvider), null, () => null, ready(data), [providerId])
    .find(candidate => candidate.id === role);
  if (!row) throw new Error(`Missing consumer row for ${role}`);
  return row;
}

function pickerEnabled(row: BackgroundConsumerRow, providerId: string): boolean {
  return !row.unsupportedProviders.includes(providerId) && !row.omittedProviders.includes(providerId);
}

describe.each(roles)('%s when eligibility has no data', (role) => {
  it.each(['', 'anthropic', 'claude-cli', 'openrouter'])('keeps %j selectable and saveable', (providerId) => {
    expect(decideConsumerAdmission(role, providerId, null)).toMatchObject({
      selectable: true, saveable: true,
    });
  });

  it.each(['openai-codex', 'kimi-cli'])('requires eligibility for %s', (providerId) => {
    expect(decideConsumerAdmission(role, providerId, null)).toMatchObject({
      selectable: false, saveable: false,
    });
  });
});

it.each(['ready', 'loading'] as const)('keeps the native eligibility decision and Claude (API) route name when %s', (status) => {
  const data = eligibility('openai-codex', authenticated, availableHost);
  const route = { driverProviderId: 'anthropic', resolvedAuthModality: 'api-key' };
  const [, curator] = buildConsumerRows(sources(), route, () => null, {
    status,
    error: null,
    data: {
      ...data,
      facts: { ...data.facts, 'anthropic': authenticated },
      cells: {
        ...data.cells,
        'memory-curator': {
          ...data.cells['memory-curator'],
          ...eligibility('anthropic', authenticated, availableHost).cells['memory-curator'],
        },
      },
      inherited: { ...data.inherited, 'memory-curator': {
        providerId: 'anthropic', model: 'workspace-model', modelSource: 'tier',
      } },
    },
  });
  expect(pickerEnabled(curator, 'openai-codex')).toBe(true);
  expect(curator.inheritedProvider?.id).toBe('anthropic');
  expect(curator.inheritedProvider?.name).toContain('Claude (API)');
});

describe.each(roles)('%s admission agreement', role => {
  it.each(cases)(
    '$providerId with $host.runner/$host.availability, $facts.connection/$facts.auth, stale=$facts.stale, saved pin=$isSavedPin',
    ({ providerId, host, facts, isSavedPin }) => {
      const data = eligibility(providerId, facts, host);
      const row = consumerRow(role, providerId, data, isSavedPin ? providerId : '');
      const renderer = decideConsumerAdmission(role, providerId, data, isSavedPin);
      const shared = sharedDecision(role, providerId, facts, host, isSavedPin);

      // The shared fixture enumerates facts; Phase 1 provides the expected outcome for them.
      const deferred = deferredProviders.has(providerId);
      const available = !deferred && providerId !== agreement.providers.unknown &&
        host.runner === 'present' && host.availability === 'available';
      const dispatchable = available &&
        facts.connection === 'connected' && facts.auth !== 'signed-out' && !facts.stale;
      const savedPinDisplay = isSavedPin && available && (
        facts.connection === 'disconnected' || (facts.auth !== 'signed-out' && facts.stale)
      );
      const selectable = dispatchable || savedPinDisplay;

      expect({
        pickerEnabled: pickerEnabled(row, providerId),
        rendererSelectable: renderer.selectable,
        rendererSaveable: renderer.saveable,
        rendererDispatchable: renderer.dispatchable,
        sharedSelectable: shared.selectable,
        sharedSaveable: shared.saveable,
        sharedDispatchable: shared.dispatchable,
      }).toEqual({
        pickerEnabled: selectable,
        rendererSelectable: selectable,
        rendererSaveable: dispatchable,
        rendererDispatchable: dispatchable,
        sharedSelectable: selectable,
        sharedSaveable: dispatchable,
        sharedDispatchable: dispatchable,
      });

      if (savedPinDisplay) {
        const cause = facts.connection === 'disconnected' ? 'disconnected' : 'stale-credentials';
        const warning = cause === 'disconnected'
          ? 'the provider is disconnected'
          : 'the provider credentials have expired';
        expect(row.provider).toBe(providerId);
        expect(row.readiness?.cause).toBe(cause);
        expect(row.providerNotices[providerId]).toContain(warning);
      }
      if (deferred) {
        expect(row.omittedProviders).not.toContain(providerId);
        expect(row.unsupportedProviders).toContain(providerId);
        expect(row.excludedProviderReasons[providerId]).toBe('planned for a later phase');
        expect(renderer.reasonKey).toBe('deferred-provider');
        expect(shared.reasonKey).toBe('deferred-provider');
      }
    },
  );

  it('applies the mixed-role matrix for Kimi', () => {
    const providerId = agreement.providers.kimi;
    const matrix = agreement.mixedRoleMatrix;
    const data = eligibility(providerId, authenticated, availableHost, matrix);
    const row = consumerRow(role, providerId, data);
    const renderer = decideConsumerAdmission(role, providerId, data);
    const shared = sharedDecision(role, providerId, authenticated, availableHost, false, matrix);
    const admitted = role !== 'enhancement';

    expect({
      pickerEnabled: pickerEnabled(row, providerId),
      saveable: renderer.saveable,
      dispatchable: shared.dispatchable,
    }).toEqual({ pickerEnabled: admitted, saveable: admitted, dispatchable: admitted });
    if (role === 'enhancement') {
      expect(row.excludedProviderReasons[providerId]).toBe('this provider is unavailable for this role');
      expect(renderer.cause).toBe('approved-exception');
      expect(shared.cause).toBe('approved-exception');
    }
  });

  it.each([
    { api: true, cli: false },
    { api: false, cli: true },
    { api: true, cli: true },
    { api: false, cli: false },
  ])('resolves only saved bare Claude pins across connections (API=$api, CLI=$cli)', ({ api, cli }) => {
    const signedOut: NormalizedProviderFacts = { ...authenticated, auth: 'signed-out' };
    const data = eligibility('claude-cli', cli ? authenticated : signedOut, availableHost);
    const apiData = eligibility('anthropic', api ? authenticated : signedOut, availableHost);
    const both = {
      ...data,
      facts: { ...data.facts, ...apiData.facts },
      cells: {
        'setup-tools': { ...data.cells['setup-tools'], ...apiData.cells['setup-tools'] },
        'setup-tools-off': { ...data.cells['setup-tools-off'], ...apiData.cells['setup-tools-off'] },
        'memory-curator': { ...data.cells['memory-curator'], ...apiData.cells['memory-curator'] },
        enhancement: { ...data.cells.enhancement, ...apiData.cells.enhancement },
        intern: { ...data.cells.intern, ...apiData.cells.intern },
        'voice-refiner': { ...data.cells['voice-refiner'], ...apiData.cells['voice-refiner'] },
      },
    };

    for (const active of ['anthropic', 'claude-cli']) {
      const workspace = {
        ...both,
        inherited: {
          ...both.inherited,
          [role]: { providerId: active, model: 'example-model', modelSource: 'workspace' },
        },
      };
      const saved = consumerRow(role, 'anthropic', workspace, 'anthropic');
      expect(saved.readiness?.cause).toBe(api || cli ? undefined : 'signed-out');
      expect(pickerEnabled(saved, 'anthropic')).toBe(api || cli);
      expect(providerReadiness(role, 'anthropic', workspace, true, active)).toEqual(saved.readiness);
      expect(decideConsumerAdmission(role, 'anthropic', workspace, true).dispatchable).toBe(api || cli);
    }

    for (const [providerId, connected] of [['apiKey', api], ['claudeCli', cli], ['claude-cli', cli]] as const) {
      const saved = consumerRow(role, providerId, both, providerId);
      expect(saved.readiness?.cause).toBe(connected ? undefined : 'signed-out');
      expect(decideConsumerAdmission(role, providerId, both, true).dispatchable).toBe(connected);
    }

    for (const [providerId, connected] of [['anthropic', api], ['claude-cli', cli]] as const) {
      const inherited = consumerRow(role, providerId, {
        ...both,
        inherited: {
          ...both.inherited,
          [role]: { providerId, model: 'example-model', modelSource: 'workspace' },
        },
      });
      expect(inherited.inheritedId).toBe(providerId);
      expect(inherited.inheritedProvider?.id).toBe(connected ? providerId : undefined);
      expect(pickerEnabled(inherited, providerId)).toBe(connected);
      expect(decideConsumerAdmission(role, providerId, both).dispatchable).toBe(connected);
    }

    if (!api && !cli) {
      const unavailable = {
        ...both,
        facts: { ...both.facts, anthropic: { ...signedOut, connection: 'disconnected' as const } },
      };
      expect(decideConsumerAdmission(role, 'anthropic', unavailable, true, 'anthropic')).toMatchObject({
        cause: 'disconnected', selectable: true, saveable: false,
      });
      expect(decideConsumerAdmission(role, 'anthropic', unavailable, true, 'claude-cli').cause).toBe('signed-out');
    }

    if (cli) {
      const dataWithCliCheck: BackgroundEligibilityResult = {
        ...both,
        facts: {
          'claude-cli': { ...authenticated, auth: 'checked-on-open' },
          anthropic: api ? authenticated : { ...signedOut, connection: 'disconnected' },
        },
      };
      for (const active of ['anthropic', 'claude-cli']) {
        const decision = decideConsumerAdmission(role, 'anthropic', dataWithCliCheck, true, active);
        expect(decision.saveable).toBe(true);
        expect(decision.disclosures.includes('checked-on-open')).toBe(!api || active === 'claude-cli');
      }
      expect(decideConsumerAdmission(role, 'anthropic', dataWithCliCheck).selectable).toBe(api);
    }
  });

  it('allows a checked-on-open Kimi pin before a run-time auth recheck refuses dispatch', () => {
    const providerId = agreement.providers.kimi;
    const facts = { ...authenticated, auth: agreement.authStates[1] };
    const data = eligibility(providerId, facts, availableHost);
    const row = consumerRow(role, providerId, data);

    expect(pickerEnabled(row, providerId)).toBe(true);
    expect(row.providerNotices[providerId]).toContain('Sign-in is checked when the job starts.');
    expect(decideConsumerAdmission(role, providerId, data).saveable).toBe(true);
    expect(sharedDecision(role, providerId, facts, availableHost, false).dispatchable).toBe(true);
    expect(sharedDecision(role, providerId, { ...facts, auth: 'signed-out' }, availableHost, true))
      .toMatchObject({ dispatchable: false, cause: 'signed-out' });
  });
});

it('blocks a Setup pin and names the tools-off cell when only the tools-on cell can dispatch', () => {
  const providerId = agreement.providers.kimi;
  const matrix = agreement.mixedSetupMatrix;
  const data = eligibility(providerId, authenticated, availableHost, matrix);
  const row = consumerRow('setup', providerId, data);

  for (const roleCell of BACKGROUND_ROLE_CELLS.setup) {
    const dispatch = decideBackgroundAdmission({
      role: roleCell,
      providerId,
      cell: matrix[roleCell][providerId],
      facts: authenticated,
      host: availableHost,
      isSavedPin: false,
    });
    expect({ cell: roleCell, dispatchable: dispatch.dispatchable }).toEqual({
      cell: roleCell, dispatchable: roleCell === 'setup-tools',
    });
  }

  expect(pickerEnabled(row, providerId)).toBe(false);
  expect(row.excludedProviderReasons[providerId]).toBe('this provider is unavailable for this role');
  const refused = {
    selectable: false,
    saveable: false,
    dispatchable: false,
    cause: 'approved-exception',
    blockingCell: 'setup-tools-off',
  };
  expect(decideConsumerAdmission('setup', providerId, data)).toMatchObject(refused);
  expect(sharedDecision('setup', providerId, authenticated, availableHost, false, matrix))
    .toMatchObject(refused);
});
