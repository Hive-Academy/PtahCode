/**
 * Lane limit evidence (TASK_2026_2405, Component 1; U4, D4).
 *
 * One verdict per lane (or pool) from the engine state plus local evidence:
 * the lane's recent outcome rows and its recorded stops. This is the only
 * place where local evidence changes a verdict, so the lane-usage tool, the
 * agent list and the router (TASK_2026_2404 R21) all agree.
 *
 * Pure: no I/O, no clock (the caller passes `now`), no vendor names. Pool
 * scoping is the caller's job: it passes only the outcomes and stops of the
 * pool's models.
 */
import type { LaneStopReason } from '../types/agent-process.types';
import type { LaneOutcomeSummary } from '../types/lane-outcome.types';
import type { LaneLimitState } from './plan-limits';

/**
 * Retry estimate for a usage-limit failure with no known reset: the verdict's
 * estimated `resetsAt` (`signal + RECENT_FAILURE_RETRY_MS`, never before
 * `now`), and the estimated reset of an error-derived pool exhaustion. It
 * does not end the block; {@link RECENT_FAILURE_BLOCK_MS} does.
 */
export const RECENT_FAILURE_RETRY_MS = 15 * 60 * 1000;

/**
 * How long a usage-limit failure with no known reset keeps a lane
 * `at-limit` (unless a later success or a passed known reset clears it
 * first). The same bound as the lane delivery gate's unknown-reset block:
 * producers also file transient HTTP 429 rate limits as `usage-limit`, so
 * such a failure must not read as quota exhaustion for the whole evidence
 * window (PR #1680 review).
 */
export const RECENT_FAILURE_BLOCK_MS = 60 * 60 * 1000;

/** What a verdict rests on. */
export type LaneLimitBasis =
  | 'windows'
  | 'owner-evidence'
  | 'cooldown'
  | 'recent-failure'
  | 'none';

/** One recorded lane stop (an agent process record's stop fields). */
export interface LaneStopSignal {
  readonly stopReason?: LaneStopReason;
  /** Known provider reset, Unix ms, for a usage-limit stop. */
  readonly stopResetAt?: number;
  /** When the lane stopped, Unix ms. */
  readonly at: number;
  readonly model?: string;
}

export interface LaneLimitEvidenceInput {
  /** The shared engine's classification of the lane or pool. */
  readonly engine: {
    readonly state: LaneLimitState;
    readonly basis: Exclude<LaneLimitBasis, 'recent-failure'>;
    readonly resetsAt?: number;
  };
  readonly outcomes: readonly Pick<
    LaneOutcomeSummary,
    'verdict' | 'failureClass' | 'endedAt' | 'model'
  >[];
  readonly stops: readonly LaneStopSignal[];
  readonly now: number;
  /** How far back an outcome or stop counts, in ms. */
  readonly windowMs: number;
}

export interface LaneLimitVerdict {
  readonly verdict: LaneLimitState;
  readonly basis: LaneLimitBasis;
  /** Set when local evidence decided the verdict. */
  readonly provenance?: 'error-derived';
  readonly resetsAt?: number;
  /** True when `resetsAt` is the retry estimate, not a known reset. */
  readonly resetEstimated?: boolean;
  /**
   * Usage-limit failures in the window. A failed run usually leaves both an
   * outcome row and a stop, so this is the larger of the two counts, not
   * their sum. A stop older than the window that still blocks (its known
   * reset is ahead) is not counted.
   */
  readonly usageLimitFailures: number;
  /** The newest usage-limit signal in the window. */
  readonly lastUsageLimitAt?: number;
  /** The newest successful outcome (`delivered` or `unverified`) in the window. */
  readonly lastSuccessAt?: number;
  /** Why usage-limit signals in the window no longer count. */
  readonly expired?: 'reset-passed' | 'success-since' | 'block-elapsed';
}

const SUCCESS_VERDICTS: ReadonlySet<string> = new Set(['delivered', 'unverified']);
const USAGE_LIMIT = 'usage-limit';

function finite(value: number | undefined | null): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function newest(values: readonly number[]): number | undefined {
  return values.length === 0 ? undefined : Math.max(...values);
}

/**
 * The lane's verdict (U4). A known engine state (anything but `unknown`)
 * always stands; local evidence only turns `unknown` into `at-limit`:
 *
 * 1. Outcomes and stops older than `windowMs` are dropped, except a
 *    usage-limit stop whose `stopResetAt` is still ahead (a weekly reset).
 * 2. A usage-limit stop with a future `stopResetAt` gives `at-limit` until
 *    that reset; a later success does not clear it.
 * 3. Otherwise a usage-limit signal (outcome `failureClass` or stop reason)
 *    is active when it is newer than the last success and newer than the
 *    latest passed reset (`max(stop.at, stopResetAt)`), and newer than
 *    `now - RECENT_FAILURE_BLOCK_MS`. The newest active signal gives `at-limit` with an estimated reset
 *    (`signal + RECENT_FAILURE_RETRY_MS`, never before `now`).
 * 4. Signals that are all cleared leave `unknown` with `expired` set:
 *    `success-since`, `reset-passed`, or `block-elapsed` when a signal with
 *    no known reset only aged out of {@link RECENT_FAILURE_BLOCK_MS}.
 */
export function deriveLaneLimitVerdict(
  input: LaneLimitEvidenceInput,
): LaneLimitVerdict {
  const { engine, now, windowMs } = input;
  const since = now - windowMs;

  const outcomes = input.outcomes.filter(
    (outcome) => finite(outcome.endedAt) && outcome.endedAt >= since,
  );
  const stops = input.stops.filter(
    (stop) =>
      finite(stop.at) &&
      (stop.at >= since ||
        (stop.stopReason === USAGE_LIMIT &&
          finite(stop.stopResetAt) &&
          stop.stopResetAt > now)),
  );
  // Counts and `lastUsageLimitAt` describe the window only; an older stop
  // kept above blocks until its reset but is not a failure in the window.
  const windowStops = stops.filter((stop) => stop.at >= since);

  const lastSuccessAt = newest(
    outcomes
      .filter((outcome) => SUCCESS_VERDICTS.has(outcome.verdict))
      .map((outcome) => outcome.endedAt),
  );
  const outcomeSignals = outcomes
    .filter((outcome) => outcome.failureClass === USAGE_LIMIT)
    .map((outcome) => outcome.endedAt);
  const limitStops = stops.filter((stop) => stop.stopReason === USAGE_LIMIT);
  const windowLimitStops = windowStops.filter(
    (stop) => stop.stopReason === USAGE_LIMIT,
  );
  const signals = [
    ...outcomeSignals,
    ...windowLimitStops.map((stop) => stop.at),
  ];
  const lastUsageLimitAt = newest(signals);

  const counts = {
    usageLimitFailures: Math.max(
      outcomeSignals.length,
      windowLimitStops.length,
    ),
    ...(lastUsageLimitAt !== undefined && { lastUsageLimitAt }),
    ...(lastSuccessAt !== undefined && { lastSuccessAt }),
  };
  const engineVerdict: LaneLimitVerdict = {
    verdict: engine.state,
    basis: engine.basis,
    ...(finite(engine.resetsAt) && { resetsAt: engine.resetsAt }),
    ...counts,
  };
  const futureReset = newest(
    limitStops
      .map((stop) => stop.stopResetAt)
      .filter((resetAt): resetAt is number => finite(resetAt) && resetAt > now),
  );
  if (
    engine.state !== 'unknown' ||
    (lastUsageLimitAt === undefined && futureReset === undefined)
  ) {
    return engineVerdict;
  }
  if (futureReset !== undefined) {
    return {
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: futureReset,
      ...counts,
    };
  }

  const cutoff =
    newest(
      limitStops
        .filter((stop) => finite(stop.stopResetAt) && stop.stopResetAt <= now)
        .map((stop) => Math.max(stop.at, stop.stopResetAt as number)),
    ) ?? Number.NEGATIVE_INFINITY;
  const successCutoff = lastSuccessAt ?? Number.NEGATIVE_INFINITY;
  const active = newest(
    signals.filter(
      (at) =>
        at > cutoff &&
        at > successCutoff &&
        at > now - RECENT_FAILURE_BLOCK_MS,
    ),
  );
  if (active !== undefined) {
    return {
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: Math.max(active + RECENT_FAILURE_RETRY_MS, now),
      resetEstimated: true,
      ...counts,
    };
  }

  // A signal that neither a success nor a passed known reset cleared only
  // aged out of RECENT_FAILURE_BLOCK_MS; the quota may still be exhausted.
  const agedOut = signals.some((at) => at > cutoff && at > successCutoff);
  return {
    ...engineVerdict,
    expired:
      lastSuccessAt !== undefined &&
      lastSuccessAt >= (lastUsageLimitAt ?? Number.NEGATIVE_INFINITY)
        ? 'success-since'
        : agedOut
          ? 'block-elapsed'
          : 'reset-passed',
  };
}

/**
 * A stored verdict re-read at the consumer's `now`: a `recent-failure`
 * verdict whose known (not estimated) reset has passed since it was derived
 * no longer blocks, so it becomes `unknown` with `expired: 'reset-passed'`
 * (the same answer {@link deriveLaneLimitVerdict} gives at that time). Any
 * other verdict is returned unchanged.
 */
export function currentLaneLimitVerdict(
  verdict: LaneLimitVerdict,
  now: number,
): LaneLimitVerdict {
  if (
    verdict.basis !== 'recent-failure' ||
    verdict.resetEstimated ||
    !finite(verdict.resetsAt) ||
    verdict.resetsAt > now
  ) {
    return verdict;
  }
  const {
    provenance: _provenance,
    resetsAt: _resetsAt,
    resetEstimated: _resetEstimated,
    ...rest
  } = verdict;
  return { ...rest, verdict: 'unknown', basis: 'none', expired: 'reset-passed' };
}

/**
 * Same order as the engine's private `laneStateSeverity` in
 * `plan-limits/lane-state.ts`, which is not exported. A spec pins it.
 */
const VERDICT_SEVERITY: Readonly<Record<LaneLimitState, number>> = {
  'confirmed-room': 0,
  unknown: 1,
  'near-limit': 2,
  'at-limit': 3,
};

/**
 * The worst verdict by `at-limit > near-limit > unknown > confirmed-room`;
 * the first one wins a tie. A pooled lane rolls its pool verdicts up with
 * it. With no verdicts the lane is `unknown` on no basis.
 */
export function worstLaneLimitVerdict(
  verdicts: readonly LaneLimitVerdict[],
): LaneLimitVerdict {
  let worst: LaneLimitVerdict | undefined;
  for (const candidate of verdicts) {
    if (
      worst === undefined ||
      VERDICT_SEVERITY[candidate.verdict] > VERDICT_SEVERITY[worst.verdict]
    ) {
      worst = candidate;
    }
  }
  return worst ?? { verdict: 'unknown', basis: 'none', usageLimitFailures: 0 };
}
