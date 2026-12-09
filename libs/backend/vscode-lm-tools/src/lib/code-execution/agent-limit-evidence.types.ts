/**
 * Lane limit evidence types for `ptah.agent.limits` (TASK_2026_2405,
 * Component 3). Kept apart from `types.ts` so the agent-limit formatter, which
 * the spawn gate loads, depends only on `shared` and `cli-agent-runtime`.
 * `types.ts` re-exports every name here.
 */
import type {
  CliDetectionResult,
  LaneLimitVerdict,
  LaneOutcomeSummary,
  LaneStopReason,
  LaneStopSignal,
} from '@ptah-extension/shared';
import type {
  LaneLimitLookupOptions,
  LaneLimitResult,
} from '@ptah-extension/cli-agent-runtime';

/**
 * One recent outcome row kept as lane evidence (TASK_2026_2405, Component 3):
 * the fields the verdict and the spend sum read, without the store's
 * internal bookkeeping fields.
 */
export type LaneLocalOutcome = Pick<
  LaneOutcomeSummary,
  | 'runId'
  | 'laneId'
  | 'model'
  | 'verdict'
  | 'failureClass'
  | 'endedAt'
  | 'inputTokens'
  | 'outputTokens'
  | 'costUsd'
  | 'durationMs'
  | 'limitWindowKind'
  | 'limitResetAt'
>;

/**
 * Lane-wide figures over every outcome row and stop read for the window, not
 * only the newest 20 kept in `recentOutcomes`. A pooled lane's verdict is its
 * worst pool's, so these are the lane's own counts across all pools.
 */
export interface LaneLocalTotals {
  /** Usage-limit failures in the window (see `LaneLimitVerdict`). */
  readonly usageLimitFailures: number;
  readonly lastUsageLimitAt?: number;
  readonly lastSuccessAt?: number;
  /** Distinct models of usage-limit outcome rows, newest first. */
  readonly usageLimitModels: readonly string[];
  /** Outcome rows in the window and their summed tokens and cost. */
  readonly outcomes: number;
  readonly tokens: number;
  readonly costUsd: number;
  /**
   * The window start (Unix ms) these totals were computed from, so a report
   * emits the cutoff that was actually applied, not one sampled later.
   */
  readonly sinceMs?: number;
}

/**
 * Local evidence attached to a lane by `ptah.agent.limits` when the caller
 * asks for it: the shared verdict for the lane (and per model pool), the
 * recent outcome rows it rests on and the lane's last recorded stop.
 * `unavailable` means the outcome reader is missing, threw or timed out; the
 * verdict then uses the engine state only.
 */
export type LaneLocalEvidence =
  | {
      readonly lane: LaneLimitVerdict;
      /** Per-pool verdicts by pool key, for a lane with model pools. */
      readonly pools?: Readonly<Record<string, LaneLimitVerdict>>;
      /** Newest first, at most 20. */
      readonly recentOutcomes: readonly LaneLocalOutcome[];
      /** Lane-wide counts over the whole window; set by `attachLaneEvidence`. */
      readonly totals?: LaneLocalTotals;
      readonly lastStop?: LaneStopSignal & {
        readonly stopReason: LaneStopReason;
      };
      /**
       * Every usage-limit stop the verdict reads (in the window, or older
       * with a reset still ahead), newest first; omitted when there is none.
       * Lets a consumer re-derive the verdict without losing an earlier
       * blocking stop behind a newer stop of another reason.
       */
      readonly usageLimitStops?: readonly (LaneStopSignal & {
        readonly stopReason: LaneStopReason;
      })[];
    }
  | { readonly unavailable: true };

/** A lane's limit lookup plus the local evidence, when it was requested. */
export type AgentLimitWithEvidence = LaneLimitResult<CliDetectionResult> & {
  readonly localEvidence?: LaneLocalEvidence;
  /**
   * `agentOrchestration.laneHealthBreaker`. `false` means the setting is off:
   * the lane's failure streak is not an unhealthy block anywhere (spawn gate,
   * list, lane usage). Absent reads as on.
   */
  readonly healthBreakerEnabled?: boolean;
};

/** `ptah.agent.limits` options: the lookup's own plus the evidence opt-in. */
export type AgentLimitsOptions = LaneLimitLookupOptions & {
  /** Read recent outcomes and stops and attach the shared verdict. */
  readonly includeLocalEvidence?: boolean;
  /** How far back evidence counts, ms. Default 24 h. */
  readonly recentWindowMs?: number;
};
