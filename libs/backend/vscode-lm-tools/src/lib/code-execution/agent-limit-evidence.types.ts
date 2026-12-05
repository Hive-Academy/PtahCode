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
>;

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
      readonly lastStop?: LaneStopSignal & {
        readonly stopReason: LaneStopReason;
      };
    }
  | { readonly unavailable: true };

/** A lane's limit lookup plus the local evidence, when it was requested. */
export type AgentLimitWithEvidence = LaneLimitResult<CliDetectionResult> & {
  readonly localEvidence?: LaneLocalEvidence;
};

/** `ptah.agent.limits` options: the lookup's own plus the evidence opt-in. */
export type AgentLimitsOptions = LaneLimitLookupOptions & {
  /** Read recent outcomes and stops and attach the shared verdict. */
  readonly includeLocalEvidence?: boolean;
  /** How far back evidence counts, ms. Default 24 h. */
  readonly recentWindowMs?: number;
};
