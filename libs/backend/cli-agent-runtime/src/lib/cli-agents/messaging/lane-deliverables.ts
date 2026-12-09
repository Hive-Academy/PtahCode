import type { AgentProcessInfo } from '@ptah-extension/shared';

/**
 * Conservative undelivered check: any declared deliverable on a running lane
 * counts as undelivered. The completion signal (which verifies existence on
 * disk) fires only once the lane is gone, and the one reader that checks
 * deliverable files mid-run (`review-deliverable.reader.ts`) is
 * review-lane-only and needs fs deps, so there is no cheap live check to
 * reuse here. A false positive costs one queued message; a false negative
 * costs the lane's report. The router and the delivery planner share this
 * predicate so a preview matches what the send does.
 */
export function hasUndeliveredDeliverable(
  info: Pick<AgentProcessInfo, 'deliverables'>,
): boolean {
  return (info.deliverables?.length ?? 0) > 0;
}
