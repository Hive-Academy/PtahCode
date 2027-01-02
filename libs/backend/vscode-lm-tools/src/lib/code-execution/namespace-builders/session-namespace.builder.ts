/**
 * Session namespace builder (TASK_2026_584, plan Component 7).
 *
 * `ptah.session` exposes the host's `ISessionSpawner` to the calling chat
 * session: start a child session in its own worktree and tab, steer it,
 * observe it, read its transcript and stop it. It also exposes the host's
 * `ISessionHandoff` (TASK_2026_655): hand the calling session off to a new
 * top-level session in the same workspace and cwd.
 *
 * The caller is ALWAYS the session the MCP transport names
 * (`getCallerSessionId`), never an argument, so neither a tool call nor
 * `execute_code` can act on another session's children.
 *
 * The spawner and the handoff service are looked up on every call
 * (`getSpawner`, `getHandoff`), not captured when
 * the namespace is built: the builder may be constructed before the
 * cli-agent-runtime services are, and a captured `undefined` would last for
 * the life of the process. Absent at call time is a NAMED error, never a
 * silent no-op (the rule `ptah-api-builder.service.ts` applies to the report
 * router).
 */
import type {
  ISessionHandoff,
  ISessionSpawner,
  SessionChildClearResult,
  SessionChildCloseResult,
  SessionChildCompletionEnvelope,
  SessionChildLookupRefusal,
  SessionChildReadResult,
  SessionChildSendResult,
  SessionChildSnapshot,
  SessionChildStartRequest,
  SessionChildStartResult,
  SessionChildStopResult,
  SessionHandoffRequest,
  SessionHandoffAckRequest,
  SessionHandoffAckResult,
  SessionHandoffResult,
  SessionSendMode,
} from '@ptah-extension/cli-agent-runtime';

export const SESSION_SPAWNER_UNAVAILABLE_MESSAGE =
  'Agent sessions are unavailable: the CLI agent runtime is not registered ' +
  'in this host, so there is no session spawner. Register cli-agent-runtime ' +
  'services during container setup.';

export const SESSION_HANDOFF_UNAVAILABLE_MESSAGE =
  'Session handoff is unavailable: the CLI agent runtime is not registered ' +
  'in this host, so there is no session handoff service. Register ' +
  'cli-agent-runtime services during container setup.';

/** A session closed to background use is never read or handed off. */
export const SESSION_PRIVATE_MESSAGE = 'this session is private';

/** Start arguments; the caller is supplied by the namespace, never by the agent. */
export type SessionStartInput = Omit<
  SessionChildStartRequest,
  'callerSessionId'
>;

/** Handoff arguments; the caller is supplied by the namespace, never by the agent. */
export type SessionHandoffInput = Omit<
  SessionHandoffRequest,
  'callerSessionId'
>;
export type SessionHandoffAckInput = Omit<
  SessionHandoffAckRequest,
  'callerSessionId'
>;

export interface SessionSendInput {
  readonly childSessionId: string;
  readonly message: string;
  /** Default `queue`. */
  readonly mode?: SessionSendMode;
}

export type SessionStatusOutcome =
  | { readonly ok: true; readonly children: readonly SessionChildSnapshot[] }
  | SessionChildLookupRefusal;

export type SessionReadOutcome =
  | { readonly ok: true; readonly result: SessionChildReadResult }
  | SessionChildLookupRefusal;

export type SessionStopOutcome = SessionChildStopResult;

export type SessionCloseOutcome = SessionChildCloseResult;

export type SessionClearFinishedOutcome = SessionChildClearResult;

export interface SessionNamespace {
  start(input: SessionStartInput): Promise<SessionChildStartResult>;
  send(input: SessionSendInput): Promise<SessionChildSendResult>;
  /** Omit the id for every child of the caller. */
  status(childSessionId?: string): Promise<SessionStatusOutcome>;
  read(childSessionId: string, tailKiB?: number): Promise<SessionReadOutcome>;
  stop(
    childSessionId: string,
    options?: { readonly followHandoff?: boolean },
  ): Promise<SessionStopOutcome>;
  /**
   * Close one child session in one step: ends it if quiet, clears it from the
   * child list, and closes its renderer tab (deferring tab close if a turn is
   * still ending). Never deletes worktrees, branches or transcripts.
   */
  close(childSessionId: string): Promise<SessionCloseOutcome>;
  clearFinished(
    childSessionIds?: readonly string[],
    options?: { readonly closeTabs?: boolean },
  ): Promise<SessionClearFinishedOutcome>;
  /** Hand the caller off to a new top-level session (never throws past the lookup). */
  handoff(input: SessionHandoffInput): Promise<SessionHandoffResult>;
  acknowledge(input: SessionHandoffAckInput): Promise<SessionHandoffAckResult>;
  /**
   * Completions of the caller's children held while the caller was not live,
   * returned ONCE (the spawner marks them delivered). Empty when the host has
   * no spawner: nothing can have been held.
   */
  takeHeldCompletions(): readonly SessionChildCompletionEnvelope[];
}

export interface SessionNamespaceDependencies {
  /** Resolved on every call; `undefined` when the host registered no spawner. */
  readonly getSpawner: () => ISessionSpawner | undefined;
  /** Resolved on every call; `undefined` when the host registered no handoff service. */
  readonly getHandoff: () => ISessionHandoff | undefined;
  /** The transport-derived caller (`/session/{id}`). */
  readonly getCallerSessionId: () => string | undefined;
  /**
   * Whether a session is closed to background use, by its real session id.
   * Absent: no session is.
   */
  readonly isSessionPrivate?: (sessionId: string) => Promise<boolean>;
  /** Fired after a successful start, so the UI lists the new worktree. */
  readonly onWorktreeChanged?: (event: {
    action: 'created';
    worktreePath: string;
    branch: string;
  }) => void;
}

export function buildSessionNamespace(
  deps: SessionNamespaceDependencies,
): SessionNamespace {
  const requireSpawner = (): ISessionSpawner => {
    const spawner = deps.getSpawner();
    if (!spawner) throw new Error(SESSION_SPAWNER_UNAVAILABLE_MESSAGE);
    return spawner;
  };
  const caller = (): string | undefined => deps.getCallerSessionId();
  const refusePrivate = async (
    sessionId: string | undefined,
  ): Promise<void> => {
    if (sessionId && (await deps.isSessionPrivate?.(sessionId)))
      throw new Error(SESSION_PRIVATE_MESSAGE);
  };

  return {
    start: async (input) => {
      const spawner = requireSpawner();
      const callerSessionId = caller();
      // The caller writes the brief, and the child would not be marked.
      await refusePrivate(callerSessionId);
      const result = await spawner.start({ ...input, callerSessionId });
      if (
        result.ok &&
        result.child.status === 'queued' &&
        !result.alreadyExists
      ) {
        spawner.onQueuedStart?.(result.child.childSessionId, (child) => {
          deps.onWorktreeChanged?.({
            action: 'created',
            worktreePath: child.worktreePath,
            branch: child.branch,
          });
        });
      }
      if (
        result.ok &&
        !result.alreadyExists &&
        result.child.status !== 'queued'
      ) {
        deps.onWorktreeChanged?.({
          action: 'created',
          worktreePath: result.child.worktreePath,
          branch: result.child.branch,
        });
      }
      return result;
    },

    send: async (input) => {
      const spawner = requireSpawner();
      const callerSessionId = caller();
      await refusePrivate(callerSessionId);
      return spawner.send({
        callerSessionId,
        childSessionId: input.childSessionId,
        message: input.message,
        mode: input.mode ?? 'queue',
      });
    },

    status: async (childSessionId) =>
      requireSpawner().status({ callerSessionId: caller(), childSessionId }),

    read: async (childSessionId, tailKiB) => {
      const outcome = await requireSpawner().read({
        callerSessionId: caller(),
        childSessionId,
        tailKiB,
      });
      // The argument is the child's tab id; the mark is on its session id,
      // which only the outcome names. A refused outcome is dropped here.
      if (outcome.ok) await refusePrivate(outcome.result.child.sdkSessionId);
      return outcome;
    },

    stop: async (childSessionId, options) =>
      requireSpawner().stop({
        callerSessionId: caller(),
        childSessionId,
        ...(options?.followHandoff !== undefined
          ? { followHandoff: options.followHandoff }
          : {}),
      }),

    close: async (childSessionId) =>
      requireSpawner().close({
        callerSessionId: caller(),
        childSessionId,
      }),

    clearFinished: async (childSessionIds, options) => {
      const spawner = requireSpawner();
      const query = { callerSessionId: caller(), childSessionIds };
      return options?.closeTabs
        ? spawner.clearFinishedAndCloseTabs({ ...query, closeTabs: true })
        : spawner.clearFinished(query);
    },

    handoff: async (input) => {
      const handoff = deps.getHandoff();
      if (!handoff) throw new Error(SESSION_HANDOFF_UNAVAILABLE_MESSAGE);
      const callerSessionId = caller();
      await refusePrivate(callerSessionId);
      return handoff.handoff({ ...input, callerSessionId });
    },

    acknowledge: async (input) => {
      const handoff = deps.getHandoff();
      if (!handoff) throw new Error(SESSION_HANDOFF_UNAVAILABLE_MESSAGE);
      return handoff.acknowledge({ ...input, callerSessionId: caller() });
    },

    takeHeldCompletions: () =>
      deps.getSpawner()?.takeHeldCompletions(caller()) ?? [],
  };
}
