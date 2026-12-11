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
import type {
  LaneStopReason,
  LaneStopResetSource,
} from '../types/agent-process.types';
import type { LaneOutcomeSummary } from '../types/lane-outcome.types';
import type { PlanWindowKind } from '../types/plan-limit.types';
import type { LaneLimitState } from './plan-limits';

/**
 * Retry estimate for a usage-limit failure with no known reset: the verdict's
 * estimated `resetsAt` (`signal + RECENT_FAILURE_RETRY_MS`, never before
 * `now`), and the estimated reset of an error-derived pool exhaustion. It
 * does not end the block; {@link RECENT_FAILURE_BLOCK_MS} does.
 */
export const RECENT_FAILURE_RETRY_MS = 15 * 60 * 1000;

/**
 * How long a usage-limit failure with no known reset keeps a lane whose
 * engine state is `unknown` at `at-limit` (unless a later success or a
 * passed known reset clears it first). A known engine state is never
 * blocked by it. The same bound as the lane delivery gate's unknown-reset block:
 * producers also file transient HTTP 429 rate limits as `usage-limit`, so
 * such a failure must not read as quota exhaustion for the whole evidence
 * window (PR #1680 review).
 */
export const RECENT_FAILURE_BLOCK_MS = 60 * 60 * 1000;

/** What a verdict rests on. */
export type LaneLimitBasis =
  'windows' | 'owner-evidence' | 'cooldown' | 'recent-failure' | 'none';

/** One recorded lane stop (an agent process record's stop fields). */
export interface LaneStopSignal {
  readonly stopReason?: LaneStopReason;
  /** Known provider reset, Unix ms, for a usage-limit stop. */
  readonly stopResetAt?: number;
  /** The plan window the parsed limit error named, when it named one. */
  readonly stopWindowKind?: PlanWindowKind;
  /**
   * Where `stopResetAt` came from. Only an `error-derived` (parsed) reset
   * may override a known engine state; a `ledger` reset, or a stop with no
   * source, is already visible to the engine.
   */
  readonly stopResetSource?: LaneStopResetSource;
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
  readonly outcomes: readonly (Pick<
    LaneOutcomeSummary,
    | 'verdict'
    | 'failureClass'
    | 'endedAt'
    | 'model'
    | 'limitWindowKind'
    | 'limitResetAt'
  > & {
    /** Optional: missing or null means "not a fast failure" (lane health). */
    readonly durationMs?: number | null;
  })[];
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
   * The plan window of the local evidence that supplied `resetsAt`, when
   * that evidence named one. Absent when the engine's own reset is reported.
   */
  readonly windowKind?: PlanWindowKind;
  /**
   * Usage-limit failures in the window. A failed run usually leaves both an
   * outcome row and a stop, so this is the larger of the two counts, not
   * their sum. Outcome rows and stops older than the window that still
   * block (their known reset is ahead) are not counted.
   */
  readonly usageLimitFailures: number;
  /** The newest usage-limit signal in the window. */
  readonly lastUsageLimitAt?: number;
  /** The newest successful outcome (`delivered` or `unverified`) in the window. */
  readonly lastSuccessAt?: number;
  /** Why usage-limit signals in the window no longer count. */
  readonly expired?: 'reset-passed' | 'success-since' | 'block-elapsed';
}

const SUCCESS_VERDICTS: ReadonlySet<string> = new Set([
  'delivered',
  'unverified',
]);
const USAGE_LIMIT = 'usage-limit';

function finite(value: number | undefined | null): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function newest(values: readonly number[]): number | undefined {
  return values.length === 0 ? undefined : Math.max(...values);
}

/** A timestamp (a signal or a reset) and the plan window its record named. */
interface TimedEvidence {
  readonly at: number;
  readonly windowKind?: PlanWindowKind;
}

/**
 * The newest entry. On a tie, an entry that names a window beats one that
 * does not: a restored stop without `stopWindowKind` must not shadow the
 * same run's outcome row, which carries `limitWindowKind`.
 */
function latest(entries: readonly TimedEvidence[]): TimedEvidence | undefined {
  let best: TimedEvidence | undefined;
  for (const entry of entries) {
    if (
      best === undefined ||
      entry.at > best.at ||
      (entry.at === best.at &&
        best.windowKind === undefined &&
        entry.windowKind !== undefined)
    ) {
      best = entry;
    }
  }
  return best;
}

function windowKindOf(
  evidence: TimedEvidence | undefined,
): Pick<LaneLimitVerdict, 'windowKind'> {
  return evidence?.windowKind !== undefined
    ? { windowKind: evidence.windowKind }
    : {};
}

/**
 * The lane's verdict (U4). Local evidence is read three ways (R21.1):
 *
 * - A parsed (error-derived) future reset overrides: it blocks until that
 *   reset whatever the engine says. A `confirmed-room` or `near-limit`
 *   engine becomes `at-limit` / `recent-failure`; an `at-limit` engine keeps
 *   its state and basis and reports the earlier of the two resets. Outcome
 *   rows carry parsed resets only; a stop's reset counts as parsed only when
 *   `stopResetSource` is `error-derived`.
 * - No parsed reset and a known engine state (anything but `unknown`): the
 *   engine stands, with no {@link RECENT_FAILURE_BLOCK_MS} block.
 * - No parsed reset and an `unknown` engine: local evidence decides.
 *   1. Outcomes and stops older than `windowMs` are dropped, except a
 *      usage-limit row or stop whose reset is still ahead (a weekly reset).
 *   2. A usage-limit stop or outcome with a future reset (any source) gives
 *      `at-limit` until that reset; a later success does not clear it.
 *   3. Otherwise a usage-limit signal (outcome `failureClass` or stop
 *      reason) is active when it is newer than the last success, newer than
 *      the latest passed reset (`max(at, reset)` of a stop or outcome), and
 *      newer than `now - RECENT_FAILURE_BLOCK_MS`. The newest active signal
 *      gives `at-limit` with an estimated reset (`signal +
 *      RECENT_FAILURE_RETRY_MS`, never before `now`).
 *   4. Signals that are all cleared leave `unknown` with `expired` set:
 *      `success-since`, `reset-passed`, or `block-elapsed` when a signal
 *      with no known reset only aged out of {@link RECENT_FAILURE_BLOCK_MS}.
 */
export function deriveLaneLimitVerdict(
  input: LaneLimitEvidenceInput,
): LaneLimitVerdict {
  const { engine, now, windowMs } = input;
  const since = now - windowMs;

  const outcomes = input.outcomes.filter(
    (outcome) =>
      finite(outcome.endedAt) &&
      (outcome.endedAt >= since ||
        (outcome.failureClass === USAGE_LIMIT &&
          finite(outcome.limitResetAt) &&
          outcome.limitResetAt > now)),
  );
  // Counts, `lastUsageLimitAt` and `lastSuccessAt` describe the window only;
  // an older row kept above blocks until its reset but is not counted.
  const windowOutcomes = outcomes.filter((outcome) => outcome.endedAt >= since);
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
    windowOutcomes
      .filter((outcome) => SUCCESS_VERDICTS.has(outcome.verdict))
      .map((outcome) => outcome.endedAt),
  );
  const limitOutcomes = outcomes.filter(
    (outcome) => outcome.failureClass === USAGE_LIMIT,
  );
  const windowLimitOutcomes = windowOutcomes.filter(
    (outcome) => outcome.failureClass === USAGE_LIMIT,
  );
  const limitStops = stops.filter((stop) => stop.stopReason === USAGE_LIMIT);
  const windowLimitStops = windowStops.filter(
    (stop) => stop.stopReason === USAGE_LIMIT,
  );
  const signals: TimedEvidence[] = [
    ...windowLimitOutcomes.map((outcome) => ({
      at: outcome.endedAt,
      ...(outcome.limitWindowKind != null && {
        windowKind: outcome.limitWindowKind,
      }),
    })),
    ...windowLimitStops.map((stop) => ({
      at: stop.at,
      ...(stop.stopWindowKind !== undefined && {
        windowKind: stop.stopWindowKind,
      }),
    })),
  ];
  const lastUsageLimitAt = latest(signals)?.at;

  const counts = {
    usageLimitFailures: Math.max(
      windowLimitOutcomes.length,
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

  // Future resets. Outcome rows hold parsed resets only (D2); a stop's reset
  // is parsed only when its source says so (D1).
  const futureResets: (TimedEvidence & { readonly parsed: boolean })[] = [];
  for (const stop of limitStops) {
    if (finite(stop.stopResetAt) && stop.stopResetAt > now) {
      futureResets.push({
        at: stop.stopResetAt,
        parsed: stop.stopResetSource === 'error-derived',
        ...(stop.stopWindowKind !== undefined && {
          windowKind: stop.stopWindowKind,
        }),
      });
    }
  }
  for (const outcome of limitOutcomes) {
    if (finite(outcome.limitResetAt) && outcome.limitResetAt > now) {
      futureResets.push({
        at: outcome.limitResetAt,
        parsed: true,
        ...(outcome.limitWindowKind != null && {
          windowKind: outcome.limitWindowKind,
        }),
      });
    }
  }
  const anyFutureReset = latest(futureResets);
  const parsedFutureReset = latest(
    futureResets.filter((reset) => reset.parsed),
  );

  if (engine.state === 'confirmed-room' || engine.state === 'near-limit') {
    // R1 (no freshness gate) / R2.
    return parsedFutureReset === undefined
      ? engineVerdict
      : {
          verdict: 'at-limit',
          basis: 'recent-failure',
          provenance: 'error-derived',
          resetsAt: parsedFutureReset.at,
          ...windowKindOf(parsedFutureReset),
          ...counts,
        };
  }
  if (engine.state === 'at-limit') {
    // R3 / R4: the engine's state and basis stand (D6); a parsed reset only
    // lowers `resetsAt`. An elapsed engine reset yields to a future local
    // one; on a tie the engine's own reset is reported.
    if (
      parsedFutureReset === undefined ||
      (finite(engine.resetsAt) &&
        engine.resetsAt > now &&
        engine.resetsAt <= parsedFutureReset.at)
    ) {
      return engineVerdict;
    }
    return {
      ...engineVerdict,
      resetsAt: parsedFutureReset.at,
      ...windowKindOf(parsedFutureReset),
    };
  }

  // R5: an `unknown` engine.
  if (lastUsageLimitAt === undefined && anyFutureReset === undefined) {
    return engineVerdict;
  }
  if (anyFutureReset !== undefined) {
    return {
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: anyFutureReset.at,
      ...windowKindOf(anyFutureReset),
      ...counts,
    };
  }

  const cutoff =
    newest([
      ...limitStops
        .filter((stop) => finite(stop.stopResetAt) && stop.stopResetAt <= now)
        .map((stop) => Math.max(stop.at, stop.stopResetAt as number)),
      ...limitOutcomes
        .filter(
          (outcome) =>
            finite(outcome.limitResetAt) && outcome.limitResetAt <= now,
        )
        .map((outcome) =>
          Math.max(outcome.endedAt, outcome.limitResetAt as number),
        ),
    ]) ?? Number.NEGATIVE_INFINITY;
  const successCutoff = lastSuccessAt ?? Number.NEGATIVE_INFINITY;
  const active = latest(
    signals.filter(
      (signal) =>
        signal.at > cutoff &&
        signal.at > successCutoff &&
        signal.at > now - RECENT_FAILURE_BLOCK_MS,
    ),
  );
  if (active !== undefined) {
    return {
      verdict: 'at-limit',
      basis: 'recent-failure',
      provenance: 'error-derived',
      resetsAt: Math.max(active.at + RECENT_FAILURE_RETRY_MS, now),
      resetEstimated: true,
      ...windowKindOf(active),
      ...counts,
    };
  }

  // A signal that neither a success nor a passed known reset cleared only
  // aged out of RECENT_FAILURE_BLOCK_MS; the quota may still be exhausted.
  const agedOut = signals.some(
    (signal) => signal.at > cutoff && signal.at > successCutoff,
  );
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

/** The verdict with its reset fields dropped: `unknown` on no basis. */
function expireVerdict(
  verdict: LaneLimitVerdict,
  expired: NonNullable<LaneLimitVerdict['expired']>,
): LaneLimitVerdict {
  const {
    provenance: _provenance,
    resetsAt: _resetsAt,
    resetEstimated: _resetEstimated,
    windowKind: _windowKind,
    ...rest
  } = verdict;
  return { ...rest, verdict: 'unknown', basis: 'none', expired };
}

/**
 * A stored verdict re-read at the consumer's `now` (D5), so it gives the
 * same answer {@link deriveLaneLimitVerdict} gives at that time. Only a
 * `recent-failure` verdict changes:
 *
 * - a known (not estimated) reset that has passed: `unknown` with
 *   `expired: 'reset-passed'`;
 * - an estimated reset whose signal is at least
 *   {@link RECENT_FAILURE_BLOCK_MS} old: `unknown` with
 *   `expired: 'block-elapsed'`;
 * - an estimated reset still inside that block but already behind `now`:
 *   `resetsAt` becomes `now`.
 *
 * The first two drop `provenance`, `resetsAt`, `resetEstimated` and
 * `windowKind`. Any other verdict is returned unchanged.
 */
export function currentLaneLimitVerdict(
  verdict: LaneLimitVerdict,
  now: number,
): LaneLimitVerdict {
  if (verdict.basis !== 'recent-failure') {
    return verdict;
  }
  if (!verdict.resetEstimated) {
    return finite(verdict.resetsAt) && verdict.resetsAt <= now
      ? expireVerdict(verdict, 'reset-passed')
      : verdict;
  }
  if (
    finite(verdict.lastUsageLimitAt) &&
    verdict.lastUsageLimitAt + RECENT_FAILURE_BLOCK_MS <= now
  ) {
    return expireVerdict(verdict, 'block-elapsed');
  }
  return finite(verdict.resetsAt) && verdict.resetsAt < now
    ? { ...verdict, resetsAt: now }
    : verdict;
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
