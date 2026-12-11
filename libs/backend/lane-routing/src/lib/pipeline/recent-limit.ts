/**
 * Recent usage-limit evidence (Requirement R21, Component 8).
 *
 * The verdict rule belongs to the shared `deriveLaneLimitVerdict`
 * (TASK_2026_2405): this module only builds its input from the lane's engine
 * state and the host's outcome rows and stops, and maps the one result R21
 * acts on: an active `recent-failure` block. The shared rule reads local
 * evidence three ways:
 *
 * - A parsed (error-derived) future reset overrides whatever the engine says
 *   and blocks until that reset, even on a `confirmed-room` lane.
 * - No parsed reset and a known engine state: the engine stands, with no
 *   extra block.
 * - No parsed reset and an `unknown` engine: a recent usage-limit failure
 *   blocks for at most the 60-minute `RECENT_FAILURE_BLOCK_MS` bound.
 *
 * A lane with an active block reads as `near-limit` here (R21.1 says near, so
 * this source never excludes a lane). Every other verdict leaves the lane as
 * the usage source left it. Quality cells are never touched (R21.3).
 */
import {
  deriveLaneHealth,
  deriveLaneLimitVerdict,
  type LaneLimitEvidenceInput,
} from '@ptah-extension/shared';
import type { LaneCandidate, RecentUsageLimit } from '../ranking/candidate.types';
import type { RouteRecentLimitInputs } from '../route-candidate-source.port';
import { RECENT_USAGE_LIMIT_WINDOW_MS } from '../routing-constants';

/**
 * The recent usage-limit fact for one lane, or `undefined` when the shared
 * verdict is not an active `recent-failure` block.
 */
export function recentLimitOf(
  lane: Pick<LaneCandidate, 'limitState'>,
  inputs: RouteRecentLimitInputs,
  nowMs: number,
): RecentUsageLimit | undefined {
  const state = lane.limitState;
  const engine: LaneLimitEvidenceInput['engine'] = {
    state,
    basis: state === 'unknown' ? 'none' : 'windows',
  };
  const verdict = deriveLaneLimitVerdict({
    engine,
    outcomes: inputs.outcomes,
    stops: inputs.stops,
    now: nowMs,
    windowMs: RECENT_USAGE_LIMIT_WINDOW_MS,
  });
  if (verdict.verdict !== 'at-limit' || verdict.basis !== 'recent-failure') return undefined;
  return {
    usageLimitFailures: verdict.usageLimitFailures,
    ...(verdict.lastUsageLimitAt === undefined ? {} : { lastUsageLimitAt: verdict.lastUsageLimitAt }),
    ...(verdict.resetsAt === undefined ? {} : { resetsAt: verdict.resetsAt }),
    ...(verdict.resetEstimated === true ? { resetEstimated: true } : {}),
    ...(verdict.windowKind === undefined ? {} : { windowKind: verdict.windowKind }),
  };
}

/**
 * Apply recent usage-limit evidence to gathered lanes. A lane with an active
 * block becomes `near-limit` and carries `recentLimit`; every other lane is
 * returned unchanged (same object).
 */
export function applyRecentLimits(
  lanes: readonly LaneCandidate[],
  inputs: ReadonlyMap<string, RouteRecentLimitInputs> | null,
  nowMs: number,
): LaneCandidate[] {
  if (inputs === null) return [...lanes];
  return lanes.map((lane) => {
    const laneInputs = inputs.get(lane.id);
    if (laneInputs === undefined) return lane;
    const recentLimit = recentLimitOf(lane, laneInputs, nowMs);
    return recentLimit === undefined
      ? lane
      : { ...lane, limitState: 'near-limit', recentLimit, facts: { ...lane.facts, limitState: 'near-limit' } };
  });
}

/**
 * Apply the lane health breaker. The ONLY writer of `facts.health`:
 * `toLaneCandidate` leaves the healthy default. Derived from the same outcome
 * rows the usage-limit pass reads; `deriveLaneHealth` applies its own lookback.
 * With the breaker off, a null input or a lane without rows, the lane is
 * returned unchanged (same object).
 */
export function applyLaneHealth(
  lanes: readonly LaneCandidate[],
  inputs: ReadonlyMap<string, RouteRecentLimitInputs> | null,
  nowMs: number,
  enabled: boolean,
): LaneCandidate[] {
  if (!enabled || inputs === null) return [...lanes];
  return lanes.map((lane) => {
    const laneInputs = inputs.get(lane.id);
    if (laneInputs === undefined) return lane;
    const health = deriveLaneHealth({ outcomes: laneInputs.outcomes, now: nowMs });
    return health.state === 'healthy' && health.failures === 0
      ? lane
      : { ...lane, facts: { ...lane.facts, health } };
  });
}
