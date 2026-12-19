import type {
  CliDetectionResult,
  LaneBillingMode,
  LaneLimitEvidenceInput,
  LaneLimitState,
  LaneStateContext,
  PlanLimitOwnerSnapshot,
  PlanWindowKind,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import type { LimitEvidence } from './contracts/route-decide-result.schema';
import type { RoutingCandidate } from './ranking/candidate.types';

/**
 * The applicable window selected for routing. Never estimated (R9.2).
 */
export interface RouteLimitWindow {
  readonly name: string;
  /** Used percentage, 0-100, or null when the source reports only a reset time. */
  readonly usedPct: number | null;
  /** Epoch milliseconds of the window reset, or null when not reported. */
  readonly resetsAt: number | null;
  /** Plan window kind, when the usage source reports it (burn needs the window length). */
  readonly kind?: PlanWindowKind;
  /** Window length in minutes, when the usage source reports it. */
  readonly durationMins?: number;
}

export interface RouteLimitEvidence extends LimitEvidence {
  /** Present only when the usage source reports a used percentage or a reset time. */
  readonly window?: RouteLimitWindow;
  /** How the lane is paid for; absent reads as `unknown`. */
  readonly billing?: LaneBillingMode;
  /** Recent API-key spend in USD, display only; never scored. */
  readonly recentSpendUsd?: number;
  readonly modelLimits?: {
    readonly owner: QuotaOwnerRef;
    readonly snapshot: PlanLimitOwnerSnapshot;
    readonly context: LaneStateContext;
    /** Gather disables burn for all subsequent model switches when requested. */
    readonly burnRatePenalty?: boolean;
    readonly pools: readonly {
      readonly key: string;
      readonly label: string;
      readonly state: LaneLimitState;
      readonly window?: RouteLimitWindow;
    }[];
  };
}

interface LimitReadOptions {
  /** When false, select the fullest window without weighting burn pressure. */
  readonly burnRatePenalty?: boolean;
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
}

/**
 * A lane's recent outcome rows and recorded stops, the local evidence the
 * shared `deriveLaneLimitVerdict` reads (R21). The host gathers them; the
 * router applies the verdict.
 */
export interface RouteRecentLimitInputs {
  readonly outcomes: LaneLimitEvidenceInput['outcomes'];
  readonly stops: LaneLimitEvidenceInput['stops'];
}

/** Host adapter that reads the current candidate rows, limits, and subagent roles. */
export interface RouteCandidateSource {
  /** Read at route time. True means this caller may start a new child. */
  childSessionEligible?(): boolean;
  /**
   * True when the calling session is pinned to a named account: a
   * `child-session` card must then omit `model`, since the host rejects an
   * explicit child model for a named account with `model-catalog-unavailable`
   * before provisioning. Absent or a rejected promise is treated as unknown.
   */
  namedAccountParent?(): Promise<boolean>;
  rows(): Promise<readonly CliDetectionResult[] & {
    /** Identity snapshot for tool reads made from this result. */
    readonly rowsById?: ReadonlyMap<string, CliDetectionResult>;
  }>;
  limits(
    rows: readonly CliDetectionResult[],
    options?: LimitReadOptions,
  ): Promise<ReadonlyMap<string, LaneLimitState> | null>;
  /** Read limit state together with its lookup status and freshness. */
  limitEvidence?(
    rows: readonly CliDetectionResult[],
    options?: LimitReadOptions,
  ): Promise<ReadonlyMap<string, RouteLimitEvidence> | null>;
  /**
   * Recent outcome rows and stops per lane id over `windowMs` (R21). Null or a
   * rejection leaves every lane as the usage source left it.
   */
  recentLimitInputs?(
    rows: readonly CliDetectionResult[],
    options: LimitReadOptions & { readonly windowMs: number },
  ): Promise<ReadonlyMap<string, RouteRecentLimitInputs> | null>;
  roles(): Promise<readonly string[]>;
  /** Null means the effective list cannot be read. Called only at gate stage. */
  tools?(candidate: RoutingCandidate, phase: {
    readonly kind: string;
    readonly toolProfile?: { readonly disallowedTools: readonly string[] };
  }, rowsById?: ReadonlyMap<string, CliDetectionResult>): Promise<readonly string[] | null>;
}
