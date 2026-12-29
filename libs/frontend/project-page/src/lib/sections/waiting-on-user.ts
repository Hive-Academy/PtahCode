import type { DecisionView } from '../state/apply-outbox';

/**
 * A decision that needs the user now: it waits, and the user did not put it
 * on hold. One rule for the dashboard count, the roadmap, the map and the
 * create gate, so no section says "open" about a decision another one calls
 * on hold.
 */
export function isWaitingOnUser(view: DecisionView): boolean {
  return view.waiting && view.standing !== 'deferred';
}
