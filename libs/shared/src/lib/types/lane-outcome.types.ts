/**
 * Lane outcome contracts (TASK_2026_646): the record the outcome pipeline
 * writes, the summary the router reads, the per-slug signals the Agents tab
 * shows, and the two ports between the libraries (SC-1, SC-2, SC-4).
 *
 * Privacy rule (Req 5.8): only the classifier input's transient `brief` may
 * carry text. Never persist or log it. Outcome records hold ids, enums and
 * numbers only, apart from existing join metadata.
 *
 * This file is the one definition backend and webview share. The SQLite row
 * (migration 0054) keeps `family TEXT` nullable, but the write-edge schema in
 * lane-outcomes requires a non-empty `family` (decision I2), so the record
 * type declares it non-null.
 */

import type { AgentStatus, LaneCompletionVerdict } from './agent-process.types';
import type { EffortDisposition, ValueProvenance } from './lane-native-values.types';
import type { PhaseKind } from './phase-contract.types';
import type { PlanWindowKind } from './plan-limit.types';

/**
 * The verdict an outcome row stores. A caller stop (`stopped` completion
 * verdict) is recorded as `failed` with status `stopped`, as rows always
 * were, so the routing statistics keep their meaning.
 */
export type LaneOutcomeVerdict = Exclude<LaneCompletionVerdict, 'stopped'>;

export const OUTCOME_TASK_KINDS = [
  'plan',
  'implement',
  'review',
  'research',
  'tests',
  'docs',
] as const;
export type OutcomeTaskKind = (typeof OUTCOME_TASK_KINDS)[number];
export const OUTCOME_TASK_KIND_SOURCES = [
  'explicit',
  'mapped',
  'classified',
  'unclassified',
] as const;
export type OutcomeTaskKindSource = (typeof OUTCOME_TASK_KIND_SOURCES)[number];
/**
 * Provider failure classes: the choices a failure classifier may answer.
 * Infrastructure covers provider transport failures (e.g. connection refused)
 * with no capability signal. Quality rates exclude it, and it carries no quota signal.
 */
export const LANE_FAILURE_CLASSES = [
  'usage-limit',
  'auth',
  'crash',
  'timeout',
  'bad-output',
  'infrastructure',
] as const;
/**
 * A caller stop (the user's Stop or `ptah_agent_stop`). Not a provider
 * failure: the row is kept (verdict `failed`, as rows always were), never
 * offered to a classifier, and left out of every delivery rate and failure
 * tally.
 */
export const LANE_USER_STOP_CLASS = 'user-stop';
/** Every class an outcome row may store. */
export const STORED_LANE_FAILURE_CLASSES = [...LANE_FAILURE_CLASSES, LANE_USER_STOP_CLASS] as const;
export type LaneFailureClass = (typeof STORED_LANE_FAILURE_CLASSES)[number];
export const OUTCOME_ROUTING_SOURCES = [
  'model',
  'ranking',
  'pin',
  'not-routed',
] as const;
export type OutcomeRoutingSource = (typeof OUTCOME_ROUTING_SOURCES)[number];
export type OutcomeExecutorKind = 'cli' | 'ptah-cli' | 'subagent';
export type OutcomeFinalReview = 'approved' | 'rejected';
/**
 * How a subagent record's tokens/cost/duration were obtained (Req 5.4).
 * Lanes: 'not-applicable'.
 */
export type OutcomeTelemetryJoin =
  'matched' | 'unmatched' | 'ambiguous' | 'unavailable' | 'not-applicable';

/**
 * Executor id of every subagent record (Req 5.2 "or `subagent`"); the slug is
 * in `role`.
 */
export const SUBAGENT_LANE_ID = 'subagent';
/**
 * Model value of a run spawned without a model (Req 5.2); routing treats it
 * as its own model key.
 */
export const LANE_DEFAULT_MODEL = 'lane-default';

/** How the requested model was chosen (cli-agent-runtime `LaneModelSource`, cli-adapter.interface.ts:142-143). */
export const OUTCOME_MODEL_SOURCES = ['request', 'setting', 'ptah-default', 'cli-default', 'route'] as const;
export type OutcomeModelSource = (typeof OUTCOME_MODEL_SOURCES)[number];
/** Which R2.3 step produced the sent effort (lane-spawn-policy.ts:310-311). */
export const OUTCOME_EFFORT_SOURCES = ['request', 'setting', 'chat', 'role-default', 'chat-fallback', 'none', 'route'] as const;
export type OutcomeEffortSource = (typeof OUTCOME_EFFORT_SOURCES)[number];
/** Same value as vscode-lm-tools MAX_EFFORT_LENGTH (agent-spawn-args.schema.ts:75). */
export const MAX_OUTCOME_EFFORT_LENGTH = 32;

export const OUTCOME_ORIGINS = ['host', 'agent'] as const;
export type OutcomeOrigin = (typeof OUTCOME_ORIGINS)[number];
export const OUTCOME_FIRST_CI_RESULTS = ['pass', 'fail', 'cancelled', 'unknown'] as const;
export type OutcomeFirstCiResult = (typeof OUTCOME_FIRST_CI_RESULTS)[number];
export const OUTCOME_SKILL_DELIVERIES = ['inline'] as const;
export type OutcomeSkillDelivery = (typeof OUTCOME_SKILL_DELIVERIES)[number];

/** Only routing identifiers and measurements may cross the persistence boundary. */
export interface OutcomeDecisionCandidate {
  readonly lane: string;
  readonly model: string;
  readonly effort: string | null;
  readonly contextTokens: number | null;
  readonly machineCapabilities: readonly string[] | null;
  readonly limitState: string | null;
  readonly usedPct: number | null;
  readonly hoursToReset: number | null;
  readonly billing: string | null;
  readonly score?: number;
}

export interface OutcomeDecisionSnapshot {
  readonly decidedAt: number;
  readonly chosenIndex: number;
  readonly candidates: readonly OutcomeDecisionCandidate[];
}

/** One completed lane run, as the outcome pipeline persists it. */
export interface LaneOutcomeRecord {
  /** Lane: `${agentId}:${completedAt}` (the notifier dedup key); subagent: `subagent:${agentId}`. */
  readonly runId: string;
  readonly executorKind: OutcomeExecutorKind;
  /** cli id, ptahCliId, or {@link SUBAGENT_LANE_ID}. */
  readonly laneId: string;
  readonly agentId: string;
  /** Session and workspace identifiers for subagent telemetry joins; null for lanes. */
  readonly subagentSessionId?: string | null;
  readonly parentSessionId?: string | null;
  readonly workspaceRoot?: string | null;
  /** `laneFamilyOf(...)` at write time (SC-5); `SUBAGENT_FAMILY` for subagents. */
  readonly family: string;
  readonly provider: string | null;
  /** As spawned; {@link LANE_DEFAULT_MODEL} when spawned without one. */
  readonly model: string;
  /** Lane role; subagent slug. */
  readonly role: string | null;
  /** null = not routed with one. */
  readonly taskKind: OutcomeTaskKind | null;
  /** Null for older rows whose provenance is unknown. */
  readonly taskKindSource: OutcomeTaskKindSource | null;
  /**
   * Phase kind the lane ran for (migration 0075). Null or absent for rows
   * written before it and for lanes started without a phase.
   */
  readonly phaseKind?: PhaseKind | null;
  readonly taskId: string | null;
  readonly verdict: LaneOutcomeVerdict;
  readonly failureClass: LaneFailureClass | null;
  readonly startedAt: number | null;
  /** Epoch ms. */
  readonly endedAt: number;
  readonly durationMs: number | null;
  readonly inputTokens: number | null;
  readonly outputTokens: number | null;
  readonly costUsd: number | null;
  readonly routingSource: OutcomeRoutingSource;
  /** Count of `revise` verdicts; 0 is a real count, not "unknown". */
  readonly reviseRounds: number;
  /** null = "not reviewed". */
  readonly finalReview: OutcomeFinalReview | null;
  /** Set by the first `deliverables` report (finding 4). */
  readonly deliverablesDeclaredAt: number | null;
  readonly telemetryJoin: OutcomeTelemetryJoin;
  /** null = unknown, never [] for unknown. */
  readonly skillsLoaded: readonly string[] | null;
  /** `skill_session_verdicts.evidence_class` for the run's session, if a row exists. */
  readonly sessionEvidenceClass: string | null;
  readonly modelSource?: OutcomeModelSource | null;
  /** Model the lane reported it ran (2.12.3). Null: not reported, or old row. */
  readonly resolvedModel?: string | null;
  /** `native` when resolvedModel is set, `unknown` when the lane reported none. Null: old row. */
  readonly resolvedModelProvenance?: Extract<ValueProvenance, 'native' | 'unknown'> | null;
  /** First effort value offered by the R2.3 precedence (FA8.4 "requested value"). */
  readonly requestedEffort?: string | null;
  /** Effort sent to the CLI. Null: none sent, or old row. */
  readonly effort?: string | null;
  readonly effortSource?: OutcomeEffortSource | null;
  /** Provenance of the list that checked or mapped the effort. */
  readonly effortProvenance?: ValueProvenance | null;
  readonly effortDisposition?: EffortDisposition | null;
  /** Effort the lane reported for its session (2.12.3). Null: not reported, or old row. */
  readonly resolvedEffort?: string | null;
  readonly resolvedEffortProvenance?: Extract<ValueProvenance, 'native' | 'unknown'> | null;
  readonly routedModel?: string | null;
  readonly routedEffort?: string | null;
  /** `<kind>:<model>` of the System One model that proposed; null: no proposal. */
  readonly decisionModel?: string | null;
  readonly proposalConfidence?: number | null;
  /** Task type the session used. Null: unknown, or old row. */
  readonly calibrationTaskType?: string | null;
  /** Depth the session used. Null: unknown, or old row. */
  readonly calibrationDepth?: string | null;
  /** Task type the decision model proposed. Null: none proposed, or old row. */
  readonly proposalTaskType?: string | null;
  /** Depth the decision model proposed. Null: none proposed, or old row. */
  readonly proposalDepth?: string | null;
  /** Confidence of the pre-flight calibration proposal. */
  readonly calibrationProposalConfidence?: number | null;
  /**
   * Limit window a usage-limit failure named (migration 0089, TASK_2026_2408). Null or absent
   * for an older row, a non-usage-limit run, or a provider whose error text named no window.
   * Never set from a ledger-only reset (write-edge rule: only a parsed, error-derived reset is
   * persisted here).
   */
  readonly limitWindowKind?: PlanWindowKind | null;
  /**
   * Parsed provider reset time, Unix ms (migration 0089, TASK_2026_2408). Null or absent for an
   * older row, a non-usage-limit run, or a reset that only a plan-limit ledger snapshot
   * supplied. Holds a timestamp only, never provider text (privacy rule above).
   */
  readonly limitResetAt?: number | null;

  /** Migration 0103. Only SQLite encodes the nullable booleans as 0/1. */
  readonly hostVersion?: string | null;
  readonly decisionSnapshot?: OutcomeDecisionSnapshot | null;
  readonly phaseKindOrigin?: OutcomeOrigin | null;
  readonly machineCapabilities?: readonly string[] | null;
  readonly machineCapabilitiesOrigin?: OutcomeOrigin | null;
  readonly plannedTokens?: number | null;
  readonly plannedTokensOrigin?: OutcomeOrigin | null;
  readonly userVerifiedPin?: boolean | null;
  readonly overlapped?: boolean | null;
  readonly baseCommit?: string | null;
  readonly headSha?: string | null;
  readonly skillsDelivered?: readonly string[] | null;
  readonly skillDelivery?: OutcomeSkillDelivery | null;
  readonly prKey?: string | null;
  readonly firstCiCommit?: string | null;
  readonly firstCiResult?: OutcomeFirstCiResult | null;
  readonly firstCiStartedAt?: number | null;
  readonly firstCiCompletedAt?: number | null;
  readonly firstCiContradictedAt?: number | null;
  readonly unclaimedShare?: number | null;
  readonly filesChanged?: number | null;
  readonly linesChanged?: number | null;
  readonly rework?: boolean | null;
}

/**
 * Every {@link PlanWindowKind} member, as a runtime list for Zod (`plan-limit.types.ts` is
 * owned by TASK_2026_2402_3d80 and keeps no runtime list of its own). `satisfies` blocks a
 * member that is not a `PlanWindowKind`; {@link AssertNoMissingLaneLimitWindowKind} blocks the
 * other direction, so this list fails to typecheck if `PlanWindowKind` gains or loses a member.
 */
export const LANE_LIMIT_WINDOW_KINDS = [
  'five_hour',
  'weekly',
  'weekly_model',
  'monthly',
  'overage',
  'other',
] as const satisfies readonly PlanWindowKind[];
export type LaneLimitWindowKind = (typeof LANE_LIMIT_WINDOW_KINDS)[number];
type AssertNoMissingLaneLimitWindowKind = PlanWindowKind extends LaneLimitWindowKind ? true : never;
const _assertNoMissingLaneLimitWindowKind: AssertNoMissingLaneLimitWindowKind = true;
void _assertNoMissingLaneLimitWindowKind;

/** What routing reads. Holds no text. */
export type LaneOutcomeSummary = Pick<
  LaneOutcomeRecord,
  | 'runId'
  | 'laneId'
  | 'family'
  | 'model'
  | 'taskKind'
  | 'verdict'
  | 'failureClass'
  | 'finalReview'
  | 'reviseRounds'
  | 'durationMs'
  | 'endedAt'
  | 'routingSource'
  | 'inputTokens'
  | 'outputTokens'
  | 'costUsd'
  | 'modelSource'
  | 'resolvedModel'
  | 'resolvedModelProvenance'
  | 'requestedEffort'
  | 'effort'
  | 'effortSource'
  | 'effortProvenance'
  | 'effortDisposition'
  | 'resolvedEffort'
  | 'resolvedEffortProvenance'
  | 'routedModel'
  | 'routedEffort'
  | 'decisionModel'
  | 'proposalConfidence'
  | 'limitWindowKind'
  | 'limitResetAt'
>;

export interface OutcomeRatio {
  readonly numerator: number;
  readonly denominator: number;
}

export interface AgentOutcomeSignals {
  readonly slug: string;
  readonly windowDays: number;
  /** Records in window; 0 → UI "no data yet". */
  readonly runCount: number;
  /** Req 9.1 definition; denominator 0 → "no verified runs". */
  readonly delivered: OutcomeRatio;
  /** Denominator 0 → "not reviewed yet". */
  readonly reviewPass: OutcomeRatio;
  /** One decimal; null when reviewPass.denominator === 0. */
  readonly avgReviseRounds: number | null;
  /** Tie → the newest occurrence wins; null → "no failures recorded". */
  readonly topFailureClass: LaneFailureClass | null;
}

/**
 * The only outcome interface lane-routing sees (SC-2). lane-outcomes extends
 * it with its own queries and registers one service under it.
 */
export interface LaneOutcomeReader {
  /** All recent outcomes in the active workspace, for cold-start matrix views. */
  recentWorkspaceOutcomes?(window: { readonly sinceMs: number }): Promise<readonly LaneOutcomeSummary[]>;
  /**
   * Records of one lane with `endedAt >= window.sinceMs`, newest first.
   * Never rejects: store failure → [] + log. Unknown laneId → [].
   * Target latency 200 ms; routing races it inside its 2000 ms gather
   * deadline.
   */
  recentOutcomes(
    laneId: string,
    window: { readonly sinceMs: number },
  ): Promise<readonly LaneOutcomeSummary[]>;
  /**
   * True when the active durable store is readable (SQLite open in
   * desktop/CLI, the IStateStorage-backed store in VS Code; SC-10). False
   * only while the desktop/CLI DB is not yet open or no store is registered
   * → routing adds the Req 4.5 "no outcome history" reason and uses
   * seed/neutral scores.
   */
  isPersistent(): boolean;
}

/**
 * What lane-outcomes hands the failure classifier: ids, enums and numbers
 * only, no text (NFR Security).
 */
export interface LaneFailureClassificationInput {
  readonly runId: string;
  readonly executorKind: Exclude<OutcomeExecutorKind, 'subagent'>;
  readonly family: string;
  readonly status: AgentStatus;
  readonly verdict: Extract<LaneCompletionVerdict, 'no-deliverable' | 'failed'>;
  /** APM's limit classifier output, e.g. 'quota'. */
  readonly failureKind: string | null;
  readonly exitCode: number | null;
  readonly durationMs: number | null;
}

/**
 * Port lane-outcomes calls to ask lane-routing to classify a failure
 * (SC-4, Req 10.3 / 12.5).
 */
export interface LaneFailureClassifier {
  /**
   * Never rejects. Unset decision model → null with zero requests. At most
   * one request per call.
   */
  classify(
    input: LaneFailureClassificationInput,
  ): Promise<LaneFailureClass | null>;
}

/** Transient classifier input; `brief` must never be persisted or logged. */
export interface LaneTaskKindClassificationInput {
  readonly runId: string;
  readonly executorKind: OutcomeExecutorKind;
  readonly role: string | null;
  readonly brief: string;
}

/** Port lane-outcomes calls to classify a task kind after insertion. */
export interface LaneTaskKindClassifier {
  /** Never rejects; an unset model returns null after zero requests. */
  classify(
    input: LaneTaskKindClassificationInput,
  ): Promise<OutcomeTaskKind | null>;
}
