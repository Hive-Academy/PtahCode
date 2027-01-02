import type {
  DesktopAuditOutcome,
  DesktopGrantRefusalReason,
  DesktopHandoffHintId,
  DesktopOperation,
  DesktopOperationClass,
  DesktopRecoveryHint,
  DesktopWaitingApprovalKind,
} from '@ptah-extension/desktop-control-contracts';

const DESKTOP_OPERATION_TABLE: Readonly<Record<DesktopOperation, true>> = {
  listMonitors: true,
  captureScreen: true,
  captureRegion: true,
  movePointer: true,
  click: true,
  scroll: true,
  drag: true,
  pressKeys: true,
  typeText: true,
};

function freezeReadonlySet<T>(values: readonly T[]): ReadonlySet<T> {
  const set = new Set(values);
  const throwFrozen = (): never => {
    throw new TypeError('Cannot modify frozen desktop-control policy set.');
  };
  Object.defineProperties(set, {
    add: { value: throwFrozen, writable: false, configurable: false },
    delete: { value: throwFrozen, writable: false, configurable: false },
    clear: { value: throwFrozen, writable: false, configurable: false },
  });
  return Object.freeze(set);
}

const AUTHORITATIVE_OPERATION_CLASSES: Readonly<
  Record<DesktopOperation, DesktopOperationClass>
> = Object.freeze({
  listMonitors: 'capture',
  captureScreen: 'capture',
  captureRegion: 'capture',
  movePointer: 'input',
  click: 'input',
  scroll: 'input',
  drag: 'input',
  pressKeys: 'input',
  typeText: 'input',
});

/** Maps every `DesktopOperation` to its consent class (`capture` or `input`). */
export const DESKTOP_OPERATION_CLASSES: Readonly<
  Record<DesktopOperation, DesktopOperationClass>
> = Object.freeze({ ...AUTHORITATIVE_OPERATION_CLASSES });

export function getOperationClass(
  operation: DesktopOperation,
): DesktopOperationClass {
  return AUTHORITATIVE_OPERATION_CLASSES[operation];
}

const DESKTOP_GRANT_REFUSAL_TABLE: Readonly<
  Record<DesktopGrantRefusalReason, true>
> = {
  'consent-required': true,
  'lease-held': true,
  revoked: true,
  expired: true,
  'paused-for-user': true,
  'input-not-consented': true,
  'stale-capture': true,
  'challenge-invalid': true,
  'grant-active': true,
  'guard-missing': true,
  'not-user': true,
  'backend-failure': true,
};

/** All typed refusal reasons defined by `DesktopGrantRefusalReason`. */
export const DESKTOP_GRANT_REFUSAL_REASONS: readonly DesktopGrantRefusalReason[] =
  Object.freeze(
    Object.keys(DESKTOP_GRANT_REFUSAL_TABLE) as DesktopGrantRefusalReason[],
  );

const DESKTOP_AUDIT_OUTCOME_TABLE: Readonly<Record<DesktopAuditOutcome, true>> =
  {
    allowed: true,
    refused: true,
    revoked: true,
    failed: true,
  };

/** Closed enum of audit log outcomes. */
export const DESKTOP_AUDIT_OUTCOMES: readonly DesktopAuditOutcome[] =
  Object.freeze(
    Object.keys(DESKTOP_AUDIT_OUTCOME_TABLE) as DesktopAuditOutcome[],
  );

const DESKTOP_WAITING_APPROVAL_KIND_TABLE: Readonly<
  Record<DesktopWaitingApprovalKind, true>
> = {
  permission: true,
  question: true,
  settings: true,
  'skill-draft': true,
  'bot-draft': true,
  approval: true,
};

const AUTHORITATIVE_WAITING_APPROVAL_KINDS: ReadonlySet<DesktopWaitingApprovalKind> =
  new Set(
    Object.keys(
      DESKTOP_WAITING_APPROVAL_KIND_TABLE,
    ) as DesktopWaitingApprovalKind[],
  );

const AUTHORITATIVE_COORDINATE_OPERATIONS: ReadonlySet<DesktopOperation> =
  new Set(['captureRegion', 'movePointer', 'click', 'scroll', 'drag']);

export function isWaitingApprovalKind(
  value: unknown,
): value is DesktopWaitingApprovalKind {
  return (
    typeof value === 'string' &&
    AUTHORITATIVE_WAITING_APPROVAL_KINDS.has(
      value as DesktopWaitingApprovalKind,
    )
  );
}

export function isCoordinateOperation(operation: DesktopOperation): boolean {
  return AUTHORITATIVE_COORDINATE_OPERATIONS.has(operation);
}

/** Closed set of host-issued waiting approval kinds exposed in grant state. */
export const DESKTOP_WAITING_APPROVAL_KINDS: ReadonlySet<DesktopWaitingApprovalKind> =
  freezeReadonlySet(
    Object.keys(
      DESKTOP_WAITING_APPROVAL_KIND_TABLE,
    ) as DesktopWaitingApprovalKind[],
  );

/** Closed set of recovery hints exposed when backend cleanup fails. */
export const DESKTOP_RECOVERY_HINTS: ReadonlySet<DesktopRecoveryHint> =
  freezeReadonlySet(['restart-required']);

/** Pointer and coordinate operations that require a fresh capture after handoff. */
export const DESKTOP_POINTER_OPERATIONS: ReadonlySet<DesktopOperation> =
  freezeReadonlySet(['movePointer', 'click', 'scroll', 'drag']);

/** All coordinate- and region-based operations requiring a fresh capture after handoff. */
export const DESKTOP_COORDINATE_OPERATIONS: ReadonlySet<DesktopOperation> =
  freezeReadonlySet([
    'captureRegion',
    'movePointer',
    'click',
    'scroll',
    'drag',
  ]);

/** Fixed hint identifier exposed in `DesktopGrantState.handoffHint` during handoff. */
export const DESKTOP_HANDOFF_HINT_ID: DesktopHandoffHintId =
  'submit-or-hide-secret-before-continue';

/** All operations defined by `DesktopControlPort`, in canonical order. */
export const DESKTOP_OPERATIONS: readonly DesktopOperation[] = Object.freeze(
  Object.keys(DESKTOP_OPERATION_TABLE) as DesktopOperation[],
);

/** Syntax pattern for host-issued monitor identifiers (`m` + 8 lowercase hex digits). */
export const MONITOR_ID_PATTERN = /^m[0-9a-f]{8}$/;

/** Maximum number of monitors exposed by the host per list call. */
export const MAX_MONITORS = 16;

/** Upper bound on logical and physical monitor dimension sizes. */
export const MAX_MONITOR_SIZE = 1_000_000;
