/**
 * Session-organization recorder port — lets capture producers (SDK hooks, MCP
 * tools, the agent session spawner) write organization facts without a SQLite
 * dependency.
 *
 * Adapter lives in @ptah-extension/session-organization. Consumers inject by
 * token, never by class. Contract for every method:
 *   - every `sessionId`, `parentSessionId` and `forkOfSessionId` is an SDK
 *     session UUID, never a webview tab id. A caller that holds only a tab id
 *     must not call the recorder;
 *   - methods never throw and, except `unlinkTaskForAgent` and
 *     `clearRemovedWorktree`, return nothing. The adapter logs and drops a
 *     write it cannot apply (database closed, invalid input);
 *   - the adapter is registered only when the SQLite connection is. When it
 *     is not (VS Code today), consumers that inject the token with
 *     `{ isOptional: true }` receive nothing and skip the call.
 */
import type {
  SessionPrLinkSource,
  SessionPrState,
  SessionStartedBy,
  SessionTaskLinkRole,
  SessionTaskLinkSource,
} from '@ptah-extension/shared';

/** Input of `unlinkTaskForAgent`. `callerSessionId` is an SDK session id. */
export interface AgentTaskUnlinkInput {
  /** The session that issued the call. The host resolves it, never the agent. */
  callerSessionId: string;
  workspaceRootHint?: string;
  taskId: string;
  /** Unlink this session (the caller itself or one of its descendants). */
  sessionId?: string;
  /** Unlink every session linked to the task that the caller may unlink. */
  all?: boolean;
}

export type AgentTaskUnlinkFailure =
  | 'invalid-input'
  | 'organization-unavailable'
  | 'caller-not-found'
  | 'not-permitted'
  | 'failed';

export type AgentTaskUnlinkResult =
  | {
      ok: true;
      /** Sessions whose link to the task was removed. */
      removed: string[];
      /** Targeted sessions that had no link to the task. Nothing changed. */
      absent: string[];
      /** Linked sessions the caller may not unlink (`all` only). Left linked. */
      refused: string[];
    }
  | { ok: false; reason: AgentTaskUnlinkFailure; message: string };

export interface ISessionOrganizationRecorder {
  /**
   * Remove task links on behalf of an agent caller. Unlike the methods below it
   * returns a result, because the agent needs to know what was removed or
   * refused; it never throws. A caller may unlink only itself or a session that
   * descends from it (lineage `parentSessionId` chain), and only in its own
   * workspace partition. Each removal also suppresses the pair, so the
   * automatic link rules do not add it again.
   */
  unlinkTaskForAgent?(
    input: AgentTaskUnlinkInput,
  ): Promise<AgentTaskUnlinkResult>;

  /** Clear links to a worktree after Git confirms its removal. */
  clearRemovedWorktree?(
    worktreePath: string,
  ): { cleared: number } | { error: Error };
  /** Record the git worktree (and branch, when known) a session runs in. */
  recordWorktree(input: {
    sessionId: string;
    workspaceRootHint?: string;
    worktreePath: string;
    branch?: string;
  }): void;

  /** Record where a session came from: its parent, the session it forks, and who started it. */
  recordLineage(input: {
    sessionId: string;
    workspaceRootHint?: string;
    parentSessionId?: string;
    forkOfSessionId?: string;
    startedBy?: SessionStartedBy;
  }): void;

  /** Link a session to a task folder. A second `primary` link demotes the existing one. */
  linkTask(input: {
    sessionId: string;
    workspaceRootHint?: string;
    taskId: string;
    role: SessionTaskLinkRole;
    source: SessionTaskLinkSource;
  }): void;

  /** Attach a pull-request URL to a session. */
  addPrLink(input: {
    sessionId: string;
    workspaceRootHint?: string;
    url: string;
    state?: SessionPrState;
    source: SessionPrLinkSource;
  }): void;

  /**
   * TASK_2026_584: one call when an agent-started child's SDK session id is
   * known. Records lineage (started by an agent), worktree, branch and the
   * optional task link in one transaction.
   */
  recordAgentStartedSession(input: {
    sessionId: string;
    workspaceRoot: string;
    parentSessionId?: string;
    worktreePath: string;
    branch: string;
    taskId?: string;
  }): void;
}
