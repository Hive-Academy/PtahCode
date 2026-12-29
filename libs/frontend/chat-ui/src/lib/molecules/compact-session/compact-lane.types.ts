/**
 * Lane data for the compact session card. A lane is one sub-agent, CLI agent
 * or background task working under a session. The `chat` lib builds these
 * values from the agent monitor store; `chat-ui` only renders them.
 */
export type CompactLaneKind = 'subagent' | 'cli' | 'background';

export type CompactLaneStatus =
  'waiting' | 'error' | 'running' | 'done' | 'stopped';

export interface CompactLaneRow {
  /** Lane key, unique across lane kinds; emitted when the row is selected. */
  readonly id: string;
  readonly name: string;
  readonly kind: CompactLaneKind;
  readonly status: CompactLaneStatus;
  /** Start time (ms since epoch); `null` when the store has none. */
  readonly startedAt: number | null;
  /** End time (ms since epoch); `null` while the lane has not ended. */
  readonly endedAt: number | null;
}

export interface CompactLaneSummary {
  /** Rows to show, already sorted and capped by the builder. */
  readonly rows: readonly CompactLaneRow[];
  /** Lanes not shown as rows: `total - rows.length`. */
  readonly moreCount: number;
  readonly total: number;
  readonly counts: Readonly<Record<CompactLaneStatus, number>>;
  /** Lanes per kind over all `total` lanes, shown rows and capped ones. */
  readonly kinds: Readonly<Record<CompactLaneKind, number>>;
}

/** A pending permission, from the session itself or from a CLI lane. */
export interface CompactPermissionCallout {
  readonly kind: 'permission';
  readonly source: 'session' | 'cli';
  readonly requestId: string;
  readonly canAlwaysAllow?: boolean;
  /** Allow is only on the full card, because this callout cuts the text that the person approves. */
  readonly needsFullCard?: boolean;
  /** CLI agent id; set when `source` is `cli`. */
  readonly agentId?: string;
  /** Tab that answers the request (the deciding tab for the answer). */
  readonly tabId: string | null;
  readonly text: string;
  readonly moreCount?: number;
}

/** Every decision a permission callout can send; lanes only accept allow and deny. */
export interface CompactPermissionDecision {
  readonly callout: CompactPermissionCallout;
  readonly decision: 'allow' | 'always_allow' | 'deny' | 'deny_with_message';
  readonly reason?: string;
}

export interface CompactQuestionCallout {
  readonly kind: 'question';
  readonly requestId: string;
  readonly text: string;
  readonly moreCount?: number;
}

export interface CompactErrorCallout {
  readonly kind: 'error';
  readonly requestId: string;
  readonly text: string;
  /** True only where a retry action exists for this error. */
  readonly canRetry: boolean;
}

export type CompactCallout =
  | CompactPermissionCallout
  | CompactQuestionCallout
  | CompactErrorCallout
  | null;

/**
 * `running`: the main turn is live. `background`: the turn ended, but a lane
 * or a background command of the session still runs.
 */
export type CompactRailState =
  'running' | 'background' | 'needs' | 'error' | 'done' | 'idle';

export interface CompactRailRollupItem {
  readonly state: CompactRailState;
  readonly count: number;
}

/** Board summary of a root with at least one board child. */
export interface CompactRailBoardSummary {
  readonly boardCount: number;
  readonly rollup: readonly CompactRailRollupItem[];
  readonly offBoard: number;
  readonly hiddenAttention: number;
}

/** The rail tree's view of one row. */
export interface CompactRailRelation {
  readonly level: 1 | 2;
  /** Relationship counts remain available when the last board child closes. */
  readonly total: number;
  readonly totalRunning: number;
  readonly board: CompactRailBoardSummary | null;
  /** Shortened parent label for an orphan root, which can also have a board summary. */
  readonly missingParentLabel: string | null;
  /** In-tree parent title for the child row's accessible description. */
  readonly parentTitle: string | null;
}

export type CompactRailDensity = 'comfortable' | 'dense';
export const COMPACT_RAIL_CARD_HEIGHT: Readonly<
  Record<CompactRailDensity, number>
> = {
  comfortable: 128,
  dense: 56,
};
