import { REVIEW_LANE_WINDOW_DEFAULT_MINUTES, type ReviewLaneRole, type ReviewLaneSettings } from '@ptah-extension/review-contracts';

/**
 * Lane window when a role configures none: 8 minutes. The runner stops a lane
 * try at its window or at the attempt deadline, whichever comes first.
 */
export const REVIEW_LANE_WINDOW_MS = REVIEW_LANE_WINDOW_DEFAULT_MINUTES * 60_000;

/**
 * The lane window of a role in milliseconds: its configured minutes, else the
 * default. The attempt deadline still caps it in the runner.
 */
export function laneWindowMs(settings: Pick<ReviewLaneSettings, 'windows'>, kind: ReviewLaneRole): number {
  const minutes = settings.windows?.[kind];
  return minutes === undefined ? REVIEW_LANE_WINDOW_MS : minutes * 60_000;
}
