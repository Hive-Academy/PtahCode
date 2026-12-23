import type {
  LaneCompletionVerdict,
  LaneFailureClass,
} from '@ptah-extension/shared';

export const SMALL_EDIT = { files: 1, calls: 2, lines: 40 } as const;
export const REPAIR_WINDOW = { files: 3, lines: 120 } as const;
export const UNKNOWN_CONTENT_LINES = 20;
export const DELEGATE_FIRST_CHILD_SETTING =
  'agentOrchestration.delegateFirst.childSessions';

export type DelegateFirstKind = 'child' | 'chat';
export type DelegateFirstMode = 'delegate-first' | 'hands-on';

export interface SessionRef {
  readonly tabId?: string;
  readonly sessionId?: string;
}

export interface EditRequest {
  readonly files: readonly string[];
  readonly lines: number;
}

export type SpawnFailureCause =
  | 'at-limit'
  | 'no-ranked-lane'
  | 'unknown-lane'
  | 'process-start'
  | 'permission-denied';

export interface LaneRunFacts {
  readonly runKey: string;
  readonly parentId: string;
  readonly verdict: LaneCompletionVerdict;
  readonly textLane: boolean;
  readonly startedAt: number;
}

export interface LaneEndedEvent extends LaneRunFacts {
  readonly failureClass: LaneFailureClass | null;
  readonly toolCalls?: number;
}

export interface LaneChangesEvent extends LaneRunFacts {
  readonly filesChanged: number | null;
}

export interface LaneTerminalPort {
  isGated(parentId: string): boolean;
  noteLaneEnded(event: LaneEndedEvent): void;
  noteLaneChanges(event: LaneChangesEvent): void;
}

export interface LaneAvailabilitySnapshot {
  readonly status: 'available' | 'none' | 'unknown';
  readonly checkedAt: number | null;
}

export interface LaneAvailabilitySource {
  read(): LaneAvailabilitySnapshot;
  whenFresh(maxWaitMs: number): Promise<LaneAvailabilitySnapshot>;
  refresh(): void;
}
