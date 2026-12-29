import {
  TEST_BACKGROUND_ADMISSION_AGREEMENT,
  decideBackgroundAdmission,
  decideRoleAdmission,
  mapBackgroundAdmissionCause,
  type BackgroundAdmissionCause,
  type BackgroundHostFacts,
  type NormalizedProviderFacts,
} from './background-admission';
import {
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  getBackgroundRoleCell,
  type BackgroundRole,
  type MatrixCell,
} from './background-role-matrix';

const AGREEMENT = TEST_BACKGROUND_ADMISSION_AGREEMENT;
const PROVIDER = AGREEMENT.providers.kimi;
const AVAILABLE = AGREEMENT.hosts[0];
const AUTHENTICATED = {
  connection: 'connected',
  auth: 'authenticated',
  stale: false,
} as const satisfies NormalizedProviderFacts;

const MAPPING = {
  'phase-not-shipped': {
    router: { cause: 'phase-not-shipped' },
    curator: { status: 'stalled', reason: 'unsupported-provider' },
    enhancement: 'runtime-unavailable',
    setup: { status: 'unavailable', cause: 'runtime-unavailable' },
  },
  'deferred-provider': {
    router: { cause: 'deferred-provider' },
    curator: { status: 'stalled', reason: 'unsupported-provider' },
    enhancement: 'runtime-unavailable',
    setup: { status: 'unavailable', cause: 'deferred-provider' },
  },
  'approved-exception': {
    router: { cause: 'role-exception' },
    curator: { status: 'stalled', reason: 'unsupported-provider' },
    enhancement: 'runtime-unavailable',
    setup: { status: 'unavailable', cause: 'role-exception' },
  },
  'unsupported-on-host': {
    router: { cause: 'unsupported-on-host' },
    curator: { status: 'stalled', reason: 'unsupported-provider' },
    enhancement: 'runtime-unavailable',
    setup: { status: 'unavailable', cause: 'runtime-unavailable' },
  },
  'not-installed': {
    router: { cause: 'not-installed' },
    curator: { status: 'stalled', reason: 'unsupported-provider' },
    enhancement: 'runtime-unavailable',
    setup: { status: 'unavailable', cause: 'not-installed' },
  },
  disconnected: {
    router: { cause: 'unreachable', code: 'disconnected' },
    curator: { status: 'stalled', reason: 'provider-unreachable' },
    enhancement: 'PROVIDER_UNREACHABLE',
    setup: { status: 'unavailable', cause: 'runtime-unavailable' },
  },
  'signed-out': {
    router: { cause: 'auth', code: 'signed-out' },
    curator: { status: 'auth' },
    enhancement: 'sign-in',
    setup: { status: 'invalid', cause: 'not-signed-in' },
  },
  'stale-credentials': {
    router: { cause: 'auth', code: 'stale-credentials' },
    curator: { status: 'auth' },
    enhancement: 'sign-in',
    setup: { status: 'invalid', cause: 'not-signed-in' },
  },
} as const satisfies Record<BackgroundAdmissionCause, unknown>;

describe('background admission cause mapping', () => {
  const causes = Object.keys(MAPPING) as BackgroundAdmissionCause[];
  it.each(causes)('maps %s to its router, curator, Enhancement and Setup outcomes', (cause) => {
    expect(mapBackgroundAdmissionCause(cause)).toEqual(MAPPING[cause]);
  });
});

const STATUS_CASES = [
  { cell: BACKGROUND_ROLE_MATRIX['setup-tools']['claude-cli'], matrixCause: undefined },
  { cell: BACKGROUND_ROLE_MATRIX['setup-tools-off'][PROVIDER], matrixCause: undefined },
  { cell: BACKGROUND_ROLE_MATRIX.enhancement['copilot-cli'], matrixCause: undefined },
  { cell: BACKGROUND_ROLE_MATRIX.enhancement['grok-cli'], matrixCause: 'deferred-provider' },
  { cell: AGREEMENT.mixedRoleMatrix.enhancement[PROVIDER], matrixCause: 'approved-exception' },
] as const satisfies readonly {
  cell: MatrixCell | undefined;
  matrixCause: BackgroundAdmissionCause | undefined;
}[];

const FACT_CASES = AGREEMENT.authStates.flatMap((auth) =>
  AGREEMENT.staleStates.flatMap((stale) =>
    AGREEMENT.connections.map((connection) => ({ auth, stale, connection })),
  ),
);

const REFUSALS = {
  connection: { connected: undefined, disconnected: 'disconnected' },
  auth: { authenticated: undefined, 'checked-on-open': undefined, 'signed-out': 'signed-out' },
} as const;

const HOST_CASES: Readonly<Record<BackgroundHostFacts['runner'], Record<
  BackgroundHostFacts['availability'], BackgroundAdmissionCause | undefined
>>> = {
  present: { available: undefined, 'not-admitted': 'unsupported-on-host', 'not-installed': 'not-installed' },
  absent: { available: 'unsupported-on-host', 'not-admitted': 'unsupported-on-host', 'not-installed': 'not-installed' },
};

describe('decideBackgroundAdmission', () => {
  it.each(STATUS_CASES)('evaluates auth, staleness, connection, host, installation and saved pins for $cell.status', ({
    cell,
    matrixCause,
  }) => {
    expect(cell).toBeDefined();
    for (const host of AGREEMENT.hosts) {
      for (const facts of FACT_CASES) {
        for (const isSavedPin of AGREEMENT.savedPinStates) {
          const decision = decideBackgroundAdmission({
            role: 'enhancement',
            providerId: PROVIDER,
            cell,
            host,
            facts,
            isSavedPin,
          });
          const cause = matrixCause ?? HOST_CASES[host.runner][host.availability] ??
            REFUSALS.connection[facts.connection] ?? REFUSALS.auth[facts.auth] ??
            (facts.stale ? 'stale-credentials' : undefined);
          const admitted = cause === undefined;
          const showSavedPin = isSavedPin && ['stale-credentials', 'disconnected'].includes(cause ?? '');

          expect({
            cause: decision.cause,
            reasonKey: decision.reasonKey,
            selectable: decision.selectable,
            saveable: decision.saveable,
            dispatchable: decision.dispatchable,
          }).toEqual({
            cause,
            reasonKey: cause,
            selectable: admitted || showSavedPin,
            saveable: admitted,
            dispatchable: admitted,
          });
          expect(decision.disclosures.includes('checked-on-open')).toBe(
            admitted && facts.auth === 'checked-on-open',
          );
        }
      }
    }
  });

  it('keeps concurrent notices separate from refusals', () => {
    const base = {
      role: 'setup-tools-off',
      providerId: 'copilot-cli',
      cell: BACKGROUND_ROLE_MATRIX['setup-tools-off']['copilot-cli'],
      host: AVAILABLE,
      isSavedPin: false,
    } as const;

    const admitted = decideBackgroundAdmission({
      ...base,
      facts: { ...AUTHENTICATED, auth: 'checked-on-open' },
    });
    const disclosures = ['vendor-retains-history', 'tools-off-reads-workspace', 'not-verified'];
    expect(admitted.disclosures).toEqual([...disclosures, 'checked-on-open']);
    expect(admitted.cause).toBeUndefined();
    expect(admitted.reasonKey).toBeUndefined();

    const blocked = decideBackgroundAdmission({
      ...base,
      facts: { ...AUTHENTICATED, auth: 'signed-out' },
    });
    expect(blocked.cause).toBe('signed-out');
    expect(blocked.disclosures).toEqual(disclosures);
  });

  it('refuses an unshipped phase and an unknown provider', () => {
    const base = {
      role: 'setup-tools',
      host: AVAILABLE,
      facts: AUTHENTICATED,
      isSavedPin: false,
    } as const;
    expect(decideBackgroundAdmission({
      ...base,
      providerId: PROVIDER,
      cell: getBackgroundRoleCell(base.role, PROVIDER),
      phaseShipped: false,
    }).cause).toBe('phase-not-shipped');
    expect(decideBackgroundAdmission({
      ...base,
      providerId: AGREEMENT.providers.unknown,
      cell: getBackgroundRoleCell(base.role, AGREEMENT.providers.unknown),
    }).cause).toBe('unsupported-on-host');
  });
});

describe('decideRoleAdmission', () => {
  const host = {
    'setup-tools': AVAILABLE,
    'setup-tools-off': AVAILABLE,
    'memory-curator': AVAILABLE,
    enhancement: AVAILABLE,
    intern: AVAILABLE,
    'voice-refiner': AVAILABLE,
  };
  const roles = Object.keys(BACKGROUND_ROLE_CELLS) as BackgroundRole[];
  const mixed = AGREEMENT.mixedRoleMatrix;
  const cellByRole = {
    'setup-tools': mixed['setup-tools'][PROVIDER],
    'setup-tools-off': mixed['setup-tools-off'][PROVIDER],
    'memory-curator': mixed['memory-curator'][PROVIDER],
    enhancement: mixed.enhancement[PROVIDER],
    intern: mixed.intern[PROVIDER],
    'voice-refiner': mixed['voice-refiner'][PROVIDER],
  };

  it.each(roles)('preserves the role-local status and unions disclosures for %s', (role) => {
    const decision = decideRoleAdmission(role, PROVIDER, cellByRole, AUTHENTICATED, host, false);
    if (role === 'enhancement') {
      expect(decision).toMatchObject({
        selectable: false,
        saveable: false,
        dispatchable: false,
        cause: 'approved-exception',
        blockingCell: 'enhancement',
      });
    } else {
      expect(decision).toMatchObject({ selectable: true, saveable: true, dispatchable: true });
      expect(decision.blockingCell).toBeUndefined();
    }
    if (role === 'setup') {
      expect(decision.disclosures).toEqual([
        'native-automatic-mode',
        'vendor-retains-history',
        'tools-off-reads-workspace',
      ]);
    }
  });

  it('requires both Setup cells for the pin and names the blocking cell', () => {
    const cells = {
      ...cellByRole,
      'setup-tools-off': AGREEMENT.mixedSetupMatrix['setup-tools-off'][PROVIDER],
    };
    expect(decideRoleAdmission('setup', PROVIDER, cells, AUTHENTICATED, host, false)).toMatchObject({
      selectable: false,
      saveable: false,
      dispatchable: false,
      blockingCell: 'setup-tools-off',
      cause: 'approved-exception',
    });
    expect(decideBackgroundAdmission({
      role: 'setup-tools',
      providerId: PROVIDER,
      cell: cells['setup-tools'],
      host: host['setup-tools'],
      facts: AUTHENTICATED,
      isSavedPin: false,
    }).dispatchable).toBe(true);
  });
});
