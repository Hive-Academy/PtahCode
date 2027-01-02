/**
 * Session handoff (TASK_2026_655): the contract a chat session uses to hand
 * its work to a NEW top-level chat session in the same workspace and cwd,
 * whose first user message is the continuation prompt.
 *
 * Type-only. The implementation is registered under
 * `CLI_AGENT_RUNTIME_TOKENS.SESSION_HANDOFF`; the MCP surface depends on this
 * port, never on the class.
 *
 * Refusals follow the repository's discriminated-result shape: every call
 * either started the session or returns a closed reason the caller can act on.
 */

export interface SessionHandoffRequest {
  /**
   * The calling session's MCP routing id, taken from the transport and never
   * from tool arguments.
   */
  readonly callerSessionId: string | undefined;
  /** Absolute path of the handoff file the caller wrote before calling. */
  readonly handoffPath: string;
  /** The continuation prompt: the new session's first user message. */
  readonly prompt: string;
  /** Tab label; absent → `Continued: <caller session name>`. */
  readonly label?: string;
}

export type SessionHandoffRefusalCode =
  /** No live chat session is behind the caller id. */
  | 'unattributed-caller'
  /** The caller is closed to background use, so its work is not passed on. */
  | 'session-private'
  /** Child succession is unavailable or its configured limit was reached. */
  | 'child-session'
  /** This caller already started a handoff session. */
  | 'already-handed-off'
  /** The host has no chat runtime to open a session in. */
  | 'chat-runtime-unavailable'
  /** The Ptah MCP server is not running, so the new session could not hand off again. */
  | 'mcp-unavailable'
  /** The caller's cwd or root is not inside an open workspace folder. */
  | 'no-workspace'
  /** `handoffPath` is not an existing file inside an open workspace folder. */
  | 'handoff-file-missing'
  /** Retry after the predecessor's query-owned work settles. */
  | 'live-work'
  /** The host failed to start the new session. */
  | 'session-start-failed'
  | 'session-start-timeout';

export type SessionHandoffResult =
  | {
      readonly ok: true;
      /** The new session's tab id. */
      readonly tabId: string;
      readonly label: string;
      readonly workspaceRoot: string;
      readonly cwd: string;
      /** False when no webview took the tab. */
      readonly tabOpened: boolean;
      /**
       * Ids of the caller's running CLI lanes that now report to the new
       * session (completion signal and `ptah_agent_report`).
       */
      readonly adoptedLanes: readonly string[];
      /**
       * Ids of the caller's child sessions that now belong to the new
       * session: live ones, plus ended ones whose completion is still held.
       */
      readonly adoptedChildSessions: readonly string[];
    }
  | {
      readonly ok: false;
      readonly refusal: SessionHandoffRefusalCode;
      readonly detail: string;
    };

export interface ISessionHandoff {
  /** Never throws: every failure is a closed refusal. */
  handoff(request: SessionHandoffRequest): Promise<SessionHandoffResult>;
  acknowledge(
    request: SessionHandoffAckRequest,
  ): Promise<SessionHandoffAckResult>;
  status(
    request: SessionHandoffStatusRequest,
  ): Promise<SessionHandoffStatusResult>;
}

export interface SessionHandoffStatusRequest {
  readonly tabId: string;
  readonly sessionId: string;
  readonly workspaceRoot: string;
}

export interface SessionHandoffStatusResult {
  readonly state:
    | 'absent'
    | 'starting'
    | 'recorded'
    | 'closePending'
    | 'closeCompleted'
    | 'unavailable';
  readonly successorSessionId: string | null;
  readonly retirementDeferred?:
    'live-work' | 'work-state-unknown' | 'turn-in-flight';
  readonly retirementWorkCount?: number;
}

export interface SessionHandoffAckRequest {
  readonly callerSessionId: string | undefined;
  readonly predecessorSessionId: string;
  readonly handoffPath: string;
}

export type SessionHandoffAckResult = {
  readonly status:
    'closed' | 'already-closed' | 'retryable-failure' | 'refused';
  readonly reason: string;
};

/** Host bridge must close only the exact predecessor binding supplied here. */
export interface HandoffPredecessorCloser {
  close(
    predecessorTabId: string,
    predecessorSdkId: string | null,
  ): Promise<HandoffCloseResult>;
}

export type HandoffCloseResult =
  | { readonly kind: 'closed' | 'absent' | 'timeout' | 'broadcast-failed' }
  | {
      readonly kind: 'blocked';
      readonly code:
        import('@ptah-extension/shared').HandoffCloseBlockerCode | 'unknown';
    };

/**
 * Notice from the chat stream broadcaster after a turn's terminal flush.
 * Not part of {@link ISessionHandoff}: the tool returns before the stop.
 */
export interface HandoffTurnFlushNotice {
  readonly tabId: string;
  readonly sessionId: string;
}

/**
 * One-shot caller stop armed by a kept handoff. Registered on the same
 * singleton as {@link ISessionHandoff} under `HANDOFF_TURN_FLUSH`.
 */
export interface IHandoffTurnFlush {
  onCallerTurnFlushed(notice: HandoffTurnFlushNotice): void;
}
