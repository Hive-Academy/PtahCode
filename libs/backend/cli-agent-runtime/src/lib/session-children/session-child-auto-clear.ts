import { childOutcomeOf } from './session-child-outcome';
import type { SessionChildRecord } from './session-child.registry';

/** Capture these before ending a child removes its pause and permission prompt. */
export function hasAutoClearBlocker(child: SessionChildRecord): boolean {
  return !!(child.autoClearBlocked || child.paused || child.pendingPermission || child.heldCompletion);
}

export function hasDeliveredSuccess(child: SessionChildRecord): boolean {
  const last = child.lastCompletion;
  return last?.verdict === 'delivered' && last.delivered === true &&
    last.turn === child.turnsSettled && last.cause !== 'max-turns';
}

export function canAutoClearChild(
  snapshot: SessionChildRecord,
  child: SessionChildRecord,
  deliveredParentId: string | undefined,
): boolean {
  return child.childSessionId === snapshot.childSessionId &&
    child.parentSessionId === snapshot.parentSessionId &&
    (deliveredParentId === undefined || deliveredParentId === child.parentSessionId) &&
    child.turnsSettled === snapshot.turnsSettled &&
    child.lastCompletion === snapshot.lastCompletion &&
    hasDeliveredSuccess(child) &&
    child.terminalStatus === 'ended' &&
    child.endCause !== 'parent-stop' &&
    childOutcomeOf(child)?.kind === 'completed' &&
    !hasAutoClearBlocker(child) &&
    !child.succeededBy &&
    !child.undeliveredHeldMessages?.length &&
    (!child.startup || child.startup.kind === 'failed');
}
