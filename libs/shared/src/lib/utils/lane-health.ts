import type { LaneHealth, LaneHealthCause } from '../types/lane-facts.types';
import type { LaneOutcomeSummary } from '../types/lane-outcome.types';

export interface LaneHealthPolicy {
  /** Consecutive counted failures that trip the breaker. */
  readonly failThreshold: number;
  /** A failed/no-deliverable run at most this long is a fast failure. */
  readonly fastFailureMs: number;
  /** Exclusion time after the newest failure. */
  readonly cooldownMs: number;
  /** Outcomes older than this are ignored. */
  readonly lookbackMs: number;
}

export const DEFAULT_LANE_HEALTH_POLICY: LaneHealthPolicy = {
  failThreshold: 3,
  fastFailureMs: 60_000,
  cooldownMs: 15 * 60_000,
  lookbackMs: 60 * 60_000,
};

export type LaneHealthOutcome = Pick<
  LaneOutcomeSummary,
  'verdict' | 'failureClass' | 'endedAt'
> & {
  /** Missing or null means "not a fast failure". */
  readonly durationMs?: number | null;
};

export interface DeriveLaneHealthInput {
  readonly outcomes: readonly LaneHealthOutcome[];
  readonly now: number;
  readonly policy?: Partial<LaneHealthPolicy>;
}

function failureCause(
  outcome: LaneHealthOutcome,
  fastFailureMs: number,
): LaneHealthCause | undefined {
  if (
    outcome.failureClass === 'crash' ||
    outcome.failureClass === 'infrastructure'
  ) {
    return 'crash';
  }
  if (outcome.failureClass === 'auth') return 'auth';
  if (outcome.failureClass !== null) return undefined;
  if (outcome.verdict !== 'failed' && outcome.verdict !== 'no-deliverable') {
    return undefined;
  }
  const d = outcome.durationMs;
  return typeof d === 'number' && d <= fastFailureMs
    ? 'fast-failure'
    : undefined;
}

/**
 * Breaker state from the newest outcomes. Walks newest first inside the
 * lookback: a counted failure extends the streak, a delivered/unverified run
 * ends it, anything else (usage-limit, user-stop, timeout, bad-output, slow
 * failure) is skipped. Unhealthy while the streak reaches the threshold and
 * the newest failure is inside the cooldown.
 */
export function deriveLaneHealth(input: DeriveLaneHealthInput): LaneHealth {
  const policy = { ...DEFAULT_LANE_HEALTH_POLICY, ...input.policy };
  const recent = input.outcomes
    .filter(
      (o) =>
        o.endedAt <= input.now && input.now - o.endedAt <= policy.lookbackMs,
    )
    .slice()
    .sort((a, b) => b.endedAt - a.endedAt);
  let failures = 0;
  let newest: number | undefined;
  let oldest: number | undefined;
  let cause: LaneHealthCause | undefined;
  for (const outcome of recent) {
    if (outcome.verdict === 'delivered' || outcome.verdict === 'unverified')
      break;
    const c = failureCause(outcome, policy.fastFailureMs);
    if (c === undefined) continue;
    failures += 1;
    newest ??= outcome.endedAt;
    cause ??= c;
    oldest = outcome.endedAt;
  }
  if (newest === undefined || failures < policy.failThreshold) {
    return { state: 'healthy', failures };
  }
  const until = newest + policy.cooldownMs;
  if (input.now >= until) return { state: 'healthy', failures };
  return {
    state: 'unhealthy',
    ...(cause !== undefined ? { cause } : {}),
    failures,
    ...(oldest !== undefined ? { since: oldest } : {}),
    until,
  };
}
