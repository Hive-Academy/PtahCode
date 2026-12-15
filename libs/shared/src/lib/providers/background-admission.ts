import {
  BACKGROUND_ROLES_SHIPPED,
  BACKGROUND_ROLE_CELLS,
  BACKGROUND_ROLE_MATRIX,
  type BackgroundDisclosureKey,
  type BackgroundRole,
  type BackgroundRoleCell,
  type BackgroundRoleMatrix,
  type MatrixCell,
} from './background-role-matrix';
import { CLAUDE_CLI_PROVIDER_ID } from './claude-connection-ids';

export interface BackgroundHostFacts {
  readonly runner: 'present' | 'absent';
  readonly availability: 'available' | 'not-admitted' | 'not-installed';
}

export interface NormalizedProviderFacts {
  readonly connection: 'connected' | 'disconnected';
  readonly auth: 'authenticated' | 'checked-on-open' | 'signed-out';
  readonly stale: boolean;
}

const BACKGROUND_ADMISSION_CAUSES = [
  'phase-not-shipped',
  'deferred-provider',
  'approved-exception',
  'unsupported-on-host',
  'not-installed',
  'disconnected',
  'signed-out',
  'stale-credentials',
] as const;

export type BackgroundAdmissionCause = (typeof BACKGROUND_ADMISSION_CAUSES)[number];

const backgroundRoleCells = Object.values(BACKGROUND_ROLE_CELLS).flat();

export function parseBackgroundAdmissionCause(value: unknown): BackgroundAdmissionCause | undefined {
  return BACKGROUND_ADMISSION_CAUSES.find((cause) => cause === value);
}

export function parseBackgroundRoleCell(value: unknown): BackgroundRoleCell | undefined {
  return backgroundRoleCells.find((cell) => cell === value);
}

/** Identifies admission details on a deliberate background pin save refusal. */
export const BACKGROUND_PIN_SAVE_REFUSAL = Symbol('background-pin-save-refusal');

export interface BackgroundPinSaveRefusal {
  readonly [BACKGROUND_PIN_SAVE_REFUSAL]: true;
  readonly cause: BackgroundAdmissionCause;
  readonly blockingCell?: BackgroundRoleCell;
}

export interface BackgroundAdmissionInput {
  readonly role: BackgroundRoleCell;
  readonly providerId: string;
  readonly cell: MatrixCell | undefined;
  readonly host: BackgroundHostFacts | undefined;
  readonly facts: NormalizedProviderFacts;
  readonly isSavedPin: boolean;
  readonly phaseShipped?: boolean;
}

export interface BackgroundAdmissionDecision {
  readonly selectable: boolean;
  readonly saveable: boolean;
  readonly dispatchable: boolean;
  readonly cause?: BackgroundAdmissionCause;
  readonly reasonKey?: BackgroundAdmissionCause;
  readonly disclosures: readonly BackgroundDisclosureKey[];
}

export interface BackgroundRoleAdmissionDecision extends BackgroundAdmissionDecision {
  readonly blockingCell?: BackgroundRoleCell;
}

function admissionCause({
  cell,
  host,
  facts,
  phaseShipped = BACKGROUND_ROLES_SHIPPED,
}: BackgroundAdmissionInput): BackgroundAdmissionCause | undefined {
  if (!phaseShipped) return 'phase-not-shipped';
  if (cell?.status === 'deferred') return 'deferred-provider';
  if (cell?.status === 'approved-exception') return 'approved-exception';
  if (!cell) return 'unsupported-on-host';
  if (host?.availability === 'not-installed') return 'not-installed';
  if (host?.runner !== 'present' || host.availability !== 'available') {
    return 'unsupported-on-host';
  }
  if (facts.connection === 'disconnected') return 'disconnected';
  if (facts.auth === 'signed-out') return 'signed-out';
  if (facts.stale) return 'stale-credentials';
  return undefined;
}

export function decideBackgroundAdmission(
  input: BackgroundAdmissionInput,
): BackgroundAdmissionDecision {
  const cause = admissionCause(input);
  const disclosures = [...(input.cell?.disclosures ?? [])];
  if (!cause && input.facts.auth === 'checked-on-open') {
    disclosures.push('checked-on-open');
  }
  const admitted = cause === undefined;
  const showSavedPin = input.isSavedPin &&
    (cause === 'disconnected' || cause === 'stale-credentials');

  return {
    selectable: admitted || showSavedPin,
    saveable: admitted,
    dispatchable: admitted,
    ...(cause ? { cause, reasonKey: cause } : {}),
    disclosures,
  };
}

export function decideRoleAdmission(
  role: BackgroundRole,
  providerId: string,
  cells: Readonly<Partial<Record<BackgroundRoleCell, MatrixCell>>>,
  facts: NormalizedProviderFacts,
  host: Readonly<Partial<Record<BackgroundRoleCell, BackgroundHostFacts>>>,
  isSavedPin: boolean,
): BackgroundRoleAdmissionDecision {
  const disclosures = new Set<BackgroundDisclosureKey>();
  let selectable = true;
  let saveable = true;
  let dispatchable = true;
  let blockingCell: BackgroundRoleCell | undefined;
  let cause: BackgroundAdmissionCause | undefined;

  for (const roleCell of BACKGROUND_ROLE_CELLS[role]) {
    const decision = decideBackgroundAdmission({
      role: roleCell,
      providerId,
      cell: cells[roleCell],
      host: host[roleCell],
      facts,
      isSavedPin,
    });
    selectable &&= decision.selectable;
    saveable &&= decision.saveable;
    dispatchable &&= decision.dispatchable;
    if (blockingCell === undefined && decision.cause !== undefined) {
      blockingCell = roleCell;
      cause = decision.cause;
    }
    for (const disclosure of decision.disclosures) {
      disclosures.add(disclosure);
    }
  }

  return {
    selectable,
    saveable,
    dispatchable,
    ...(cause ? { cause, reasonKey: cause, blockingCell } : {}),
    disclosures: [...disclosures],
  };
}

const UNSUPPORTED_CURATOR = {
  status: 'stalled',
  reason: 'unsupported-provider',
} as const;

/** Translate each shared refusal to the corresponding consumer outcomes. */
export function mapBackgroundAdmissionCause(cause: BackgroundAdmissionCause) {
  switch (cause) {
    case 'phase-not-shipped':
    case 'unsupported-on-host':
      return {
        router: { cause },
        curator: UNSUPPORTED_CURATOR,
        enhancement: 'runtime-unavailable',
        setup: { status: 'unavailable', cause: 'runtime-unavailable' },
      } as const;
    case 'deferred-provider':
    case 'not-installed':
      return {
        router: { cause },
        curator: UNSUPPORTED_CURATOR,
        enhancement: 'runtime-unavailable',
        setup: { status: 'unavailable', cause },
      } as const;
    case 'approved-exception':
      return {
        router: { cause: 'role-exception' },
        curator: UNSUPPORTED_CURATOR,
        enhancement: 'runtime-unavailable',
        setup: { status: 'unavailable', cause: 'role-exception' },
      } as const;
    case 'disconnected':
      return {
        router: { cause: 'unreachable', code: 'disconnected' },
        curator: { status: 'stalled', reason: 'provider-unreachable' },
        enhancement: 'PROVIDER_UNREACHABLE',
        setup: { status: 'unavailable', cause: 'runtime-unavailable' },
      } as const;
    case 'signed-out':
    case 'stale-credentials':
      return {
        router: { cause: 'auth', code: cause },
        curator: { status: 'auth' },
        enhancement: 'sign-in',
        setup: { status: 'invalid', cause: 'not-signed-in' },
      } as const;
  }
}

/**
 * Cross-project admission agreement fixture for specs. The B1 file cap keeps
 * this data beside the admission contract so specs can import it via shared.
 */
export const TEST_BACKGROUND_ADMISSION_AGREEMENT = {
  providers: {
    sdk: CLAUDE_CLI_PROVIDER_ID,
    codex: 'openai-codex',
    kimi: 'kimi-cli',
    antigravity: 'antigravity-cli',
    copilot: 'copilot-cli',
    grok: 'grok-cli',
    opencode: 'opencode-cli',
    unknown: 'unknown-provider',
  },
  authStates: ['authenticated', 'checked-on-open', 'signed-out'],
  connections: ['connected', 'disconnected'],
  staleStates: [false, true],
  savedPinStates: [false, true],
  hosts: [
    { runner: 'present', availability: 'available' },
    { runner: 'present', availability: 'not-admitted' },
    { runner: 'present', availability: 'not-installed' },
    { runner: 'absent', availability: 'available' },
    { runner: 'absent', availability: 'not-admitted' },
    { runner: 'absent', availability: 'not-installed' },
  ] satisfies readonly BackgroundHostFacts[],
  mixedRoleMatrix: {
    ...BACKGROUND_ROLE_MATRIX,
    enhancement: {
      ...BACKGROUND_ROLE_MATRIX.enhancement,
      'kimi-cli': {
        status: 'approved-exception',
        evidence: ['agreement fixture'],
        observation: 'inferred',
        reasonKey: 'approved-exception',
      },
    },
  } satisfies BackgroundRoleMatrix,
  mixedSetupMatrix: {
    ...BACKGROUND_ROLE_MATRIX,
    'setup-tools-off': {
      ...BACKGROUND_ROLE_MATRIX['setup-tools-off'],
      'kimi-cli': {
        status: 'approved-exception',
        evidence: ['agreement fixture'],
        observation: 'inferred',
        reasonKey: 'approved-exception',
      },
    },
  } satisfies BackgroundRoleMatrix,
} as const;
