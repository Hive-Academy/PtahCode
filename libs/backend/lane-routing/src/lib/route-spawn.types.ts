import type {
  PhaseKind,
  RouteCalibration,
  RouteSpawnFacts,
  SpawnRoutingSummary,
  TaskType,
} from '@ptah-extension/shared';
import type { HostPhase, PhaseHints, PhaseShape } from './contracts/route-decide-args.schema';
import type { KnownPhaseExecutor } from './ranking/hard-constraints';

export type { RouteSpawnFacts };

export interface RankForSpawnInput {
  readonly task: string;
  /** Real phase id when re-ranking a host-verified route. */
  readonly phaseId?: string;
  readonly phaseKind?: PhaseKind;
  readonly shape?: PhaseShape;
  readonly pin?: string;
  /** Effective model the pinned lane would run. */
  readonly requestModel?: string;
  readonly sourceOverride?: RouteSpawnFacts['source'];
  readonly callerSessionId?: string;
  readonly calibration?: RouteCalibration | null;
  readonly routingContext?: PhaseHints;
  readonly deadlineAtMs?: number;
  /** Earlier authors from host-verified route history. */
  readonly earlierAuthors?: readonly KnownPhaseExecutor[];
  /** Full host-verified phase definition for live-context re-ranking. */
  readonly hostPhase?: HostPhase;
}

type SpawnPick = {
  readonly facts: RouteSpawnFacts;
  readonly executor: { readonly cli?: string; readonly ptahCliId?: string };
  readonly alternative: SpawnRoutingSummary['alternative'];
};

export type RankForSpawnResult =
  | ({ readonly kind: 'chosen' } & SpawnPick)
  | ({
      readonly kind: 'pin-held';
      readonly reason: 'at-limit' | 'ranked-lower' | 'ineligible';
      /** For an at-limit lane, whether it passes the phase's other hard constraints. */
      readonly eligibleIgnoringQuota?: boolean;
    } & SpawnPick)
  | {
      readonly kind: 'unavailable';
      readonly cause: 'unknown-lane' | 'no-ranking';
      readonly reason: string;
    };

/**
 * @deprecated Kept only for source compatibility while downstream imports migrate
 * to real validated phases (`HostPhase[]`). Do not use as a live roster.
 */
export const REMINDER_PHASES = [
  ['p1', 'plan'],
  ['p2', 'implement'],
  ['p3', 'review'],
  ['p4', 'research'],
  ['p5', 'tests'],
  ['p6', 'docs'],
] as const;

export interface ReminderContext {
  readonly phases: readonly HostPhase[];
  readonly taskType: TaskType;
  readonly depth: NonNullable<PhaseHints['depth']>;
  readonly revision: number;
}

export interface RankReminderInput {
  readonly sessionId: string;
  readonly request: string;
  readonly taskType: TaskType;
  readonly depth: 'Full' | 'Partial' | 'Minimal';
  readonly phases: readonly HostPhase[];
  readonly revision?: number;
  readonly calibration: RouteCalibration | null;
  readonly deadlineAtMs?: number;
}

export interface RouteRef {
  readonly routeId: string;
  readonly phases: ReadonlyArray<{
    readonly phaseId: string;
    readonly kind: string;
    readonly laneLabel: string | null;
  }>;
  readonly lanes: readonly string[];
}

export interface RankedReminderRoster extends RouteRef {
  publish(): void;
}
