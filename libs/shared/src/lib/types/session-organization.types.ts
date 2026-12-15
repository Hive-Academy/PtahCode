/**
 * Session organization vocabulary (TASK_2026_580).
 *
 * The one definition of the values a session's organization record may hold:
 * priority, workflow status, task-link role and source, PR-link source and
 * state, who started the session, and the `session:list` sort and group keys.
 * The SQLite store, the RPC schemas, the MCP tool and the webview all read
 * these tuples, so a value is added here or nowhere.
 *
 * Plain types and constants only: NO Zod, NO I/O. Validation lives at each
 * boundary that accepts these values.
 */

/**
 * Session priorities, most urgent first.
 *
 * **The tuple order IS the sort order** (`TASK_ESTIMATES` rule): sorting by
 * priority sorts by tuple index. There is deliberately no numeric weight.
 */
export const SESSION_PRIORITIES = ['urgent', 'high', 'normal', 'low'] as const;
export type SessionPriority = (typeof SESSION_PRIORITIES)[number];

/** Workflow statuses, in lifecycle order (also the `groupBy: 'status'` order). */
export const SESSION_WORKFLOW_STATUSES = [
  'active',
  'waiting',
  'in_review',
  'done',
  'archived',
] as const;
export type SessionWorkflowStatus = (typeof SESSION_WORKFLOW_STATUSES)[number];

/** A session has at most one `primary` task; any number of `related` ones. */
export const SESSION_TASK_LINK_ROLES = ['primary', 'related'] as const;
export type SessionTaskLinkRole = (typeof SESSION_TASK_LINK_ROLES)[number];

/**
 * Who created a session-task link. `user`, `agent` and `board-start` are
 * explicit (protected: automatic rules never rewrite them). The last three are
 * written by the host auto-link rules (TASK_2026_854): `orchestrate` from an
 * `/orchestrate <TASK id>` prompt, `worktree` from the session's worktree or
 * branch name or a worktree peer, `inherited` from a parent or fork source.
 * Append only: the order is part of the contract.
 */
export const SESSION_TASK_LINK_SOURCES = [
  'board-start',
  'agent',
  'user',
  'orchestrate',
  'worktree',
  'inherited',
] as const;
export type SessionTaskLinkSource = (typeof SESSION_TASK_LINK_SOURCES)[number];

/** Who recorded a PR link. */
export const SESSION_PR_LINK_SOURCES = ['agent', 'user'] as const;
export type SessionPrLinkSource = (typeof SESSION_PR_LINK_SOURCES)[number];

/** Last known state of a linked pull request. */
export const SESSION_PR_STATES = ['open', 'draft', 'merged', 'closed'] as const;
export type SessionPrState = (typeof SESSION_PR_STATES)[number];

/** Whether the user or an agent started the session. */
export const SESSION_STARTED_BY = ['user', 'agent'] as const;
export type SessionStartedBy = (typeof SESSION_STARTED_BY)[number];

export const SESSION_ORIGINS = ['chat', 'command-center'] as const;
export type SessionOrigin = (typeof SESSION_ORIGINS)[number];

/** `session:list` sort keys. `lastActive` is the default. */
export const SESSION_LIST_SORTS = [
  'lastActive',
  'priority',
  'created',
  'name',
] as const;
export type SessionListSort = (typeof SESSION_LIST_SORTS)[number];

/** `session:list` group keys. `none` is the default. */
export const SESSION_LIST_GROUPS = [
  'none',
  'status',
  'task',
  'parent',
] as const;
export type SessionListGroup = (typeof SESSION_LIST_GROUPS)[number];

/**
 * Values a session without a stored organization row reads as. The store
 * inserts a row with these values on its first write.
 */
export const SESSION_ORGANIZATION_DEFAULTS: {
  readonly priority: SessionPriority;
  readonly status: SessionWorkflowStatus;
  readonly pinned: boolean;
  readonly origin: SessionOrigin;
  readonly startedBy: SessionStartedBy;
} = {
  priority: 'normal',
  status: 'active',
  pinned: false,
  origin: 'chat',
  startedBy: 'user',
};

/** One task linked to a session. */
export interface SessionTaskLinkSummary {
  taskId: string;
  role: SessionTaskLinkRole;
  source: SessionTaskLinkSource;
  /** Epoch ms the link was created. */
  createdAt: number;
  /**
   * True when the linked task folder exists in none of: the session's
   * worktree, any other registered worktree of the repository, or the main
   * checkout (TASK_2026_2412 0f-S1.4).
   */
  missing: boolean;
  /**
   * On a confirmed miss from a host with the task-link resolver: how many
   * eligible (non-hygiene) registered worktrees were checked besides the open
   * checkout (`0` when none are registered). Omitted when `missing` is false,
   * on older hosts, and when no resolver ran (TASK_2026_2435).
   */
  searchedWorktrees?: number;
  /**
   * Where the folder was found. Absent when the host did not resolve links
   * (no resolver bound), when the search was incomplete, or when `missing` is
   * true.
   */
  resolution?: SessionTaskLinkResolution;
}

/** A conclusive miss, with the count of eligible worktrees searched (TASK_2026_2435). */
export interface SessionTaskLinkMissing {
  readonly missing: true;
  /** Eligible (non-hygiene) registered worktrees searched besides the open checkout. */
  readonly searchedWorktrees: number;
}

/** Which checkout a linked task folder was read from. */
export type SessionTaskLinkResolvedFrom =
  /** A registered worktree of the repository (the session's own first). */
  | 'worktree'
  /** The open (main) workspace root. */
  | 'main'
  /** The session's worktree is no longer registered; found in the main root. */
  | 'main-worktree-removed'
  /** `git worktree list` failed, so only the main root was checked. */
  | 'main-worktrees-unchecked';

/** How the host resolved one session task link (TASK_2026_2412 Comp 18). */
export interface SessionTaskLinkResolution {
  resolvedFrom: SessionTaskLinkResolvedFrom;
  /** The root that holds the task folder; read the task's documents from here. */
  root: string;
  /** Branch checked out at `root`; null when unknown or detached. */
  branch: string | null;
  /** Number of registered worktrees, other than the main root, that were searched. */
  searchedWorktrees: number;
  /**
   * Distinct, readable, eligible (non-hygiene) registered worktrees, other
   * than `root`, that also hold this task folder id. Omitted when 0, unknown,
   * or when the scan was partial or unreadable (TASK_2026_2435).
   */
  otherWorktreeCount?: number;
  /**
   * Labels for those worktrees: the branch, or the worktree folder name for a
   * detached HEAD, in scan order. Omitted whenever `otherWorktreeCount` is.
   */
  otherWorktrees?: readonly string[];
}

/** What a task-link lookup answers for one link. */
export type TaskLinkLookupResult =
  | SessionTaskLinkResolution
  | SessionTaskLinkMissing
  | 'missing'
  | undefined;

/**
 * Lookup a host builds once per page of sessions and passes to
 * `toSessionOrganizationSummary`. Keyed by the pair, because two sessions can
 * link one task from different worktrees.
 *
 * Returns a {@link SessionTaskLinkMissing} (or the legacy `'missing'`) when the
 * folder exists nowhere, a resolution when it was found, and `undefined` for a
 * pair the host did not resolve.
 */
export type TaskLinkLookup = (
  taskId: string,
  sessionWorktreePath: string | null,
) => TaskLinkLookupResult;

/** One pull request linked to a session. */
export interface SessionPrLinkSummary {
  url: string;
  /** PR number, parsed from a GitHub PR URL; null when the URL does not match. */
  number: number | null;
  /** `owner/repo`, parsed from a GitHub PR URL; null when the URL does not match. */
  repo: string | null;
  state: SessionPrState | null;
  source: SessionPrLinkSource;
  /** Epoch ms the link was recorded. */
  createdAt: number;
}

/** The organization record of one session, as sent over the wire. */
export interface SessionOrganizationSummary {
  priority: SessionPriority;
  status: SessionWorkflowStatus;
  pinned: boolean;
  worktreePath: string | null;
  branch: string | null;
  parentSessionId: string | null;
  forkOfSessionId: string | null;
  startedBy: SessionStartedBy;
  origin: SessionOrigin;
  tasks: SessionTaskLinkSummary[];
  prLinks: SessionPrLinkSummary[];
  /** Number of sessions whose `parentSessionId` is this session. */
  childCount: number;
  /** Epoch ms of the last write; null when no organization row exists. */
  updatedAt: number | null;
  /** Latest main-thread TodoWrite snapshot; null when none was recorded. */
  todos: SessionTodoProgress | null;
}

/** A session's latest todo progress, persisted on the host. */
export interface SessionTodoProgress {
  /** Items with status `completed`. */
  done: number;
  /** All items of the latest TodoWrite. */
  total: number;
  /** Label of the first `in_progress` item (at most 200 chars); null when none. */
  inProgress: string | null;
  /** Epoch ms of the TodoWrite that produced this snapshot. */
  updatedAt: number;
}
