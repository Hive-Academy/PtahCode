import type {
  CliDetectionResult,
  LaneLimitState,
  LaneStateContext,
  PlanLimitOwnerSnapshot,
  QuotaOwnerRef,
} from '@ptah-extension/shared';
import type { LimitEvidence } from './contracts/route-decide-result.schema';
import type { RoutingCandidate } from './ranking/candidate.types';

export interface RouteLimitEvidence extends LimitEvidence {
  readonly modelLimits?: {
    readonly owner: QuotaOwnerRef;
    readonly snapshot: PlanLimitOwnerSnapshot;
    readonly context: LaneStateContext;
    readonly pools: readonly {
      readonly key: string;
      readonly label: string;
      readonly state: LaneLimitState;
    }[];
  };
}

interface LimitReadOptions {
  readonly deadlineMs?: number;
  readonly signal?: AbortSignal;
}

/** Host adapter that reads the current candidate rows, limits, and subagent roles. */
export interface RouteCandidateSource {
  /** Read at route time. True means this caller may start a new child. */
  childSessionEligible?(): boolean;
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
  roles(): Promise<readonly string[]>;
  /** Null means the effective list cannot be read. Called only at gate stage. */
  tools?(candidate: RoutingCandidate, phase: {
    readonly kind: string;
    readonly toolProfile?: { readonly disallowedTools: readonly string[] };
  }, rowsById?: ReadonlyMap<string, CliDetectionResult>): Promise<readonly string[] | null>;
}
