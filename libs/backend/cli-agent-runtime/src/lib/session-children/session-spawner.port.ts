/**
 * Session children (TASK_2026_584): the contract a parent chat session uses to
 * start, steer, observe and stop child chat sessions that run in their own git
 * worktree and their own tab.
 *
 * Type-only. The implementation is registered under
 * `CLI_AGENT_RUNTIME_TOKENS.SESSION_SPAWNER`; the MCP surface and the
 * `chat:agent-sessions` RPC depend on this port, never on the class.
 *
 * Refusals follow the repository's discriminated-result shape
 * (`AgentReportDelivery`): every call either did the thing or returns a
 * closed reason the caller can act on.
 */
import type { ProviderAccountPortRefusal } from '@ptah-extension/auth-providers-tokens';
import type {
  AgentActionNotice,
  AgentSessionOpenedPayload,
  ChildSettingSource,
  ChildTabCloseSkipReason,
  EffortLevel,
  ExecutorCompletionResultV1,
  LaneCompletionRefusalReason,
  LaneCompletionVerdict,
  PhaseKind,
  SessionChildOutcome,
  SessionEndCause,
  PhaseDispatchV1,
  PhaseSkillV1,
} from '@ptah-extension/shared';

import type {
  ChildSettingReason,
  ChildWorkKind,
} from './child-setting-router.port';

export type SessionChildStatus =
  | 'starting'
  | 'queued'
  | 'reconciliation-required'
  | 'working'
  | 'awaiting-permission'
  | 'waiting'
  | 'idle'
  | 'paused'
  | 'failed'
  | 'stopped'
  | 'timed-out'
  | 'handed-off'
  | 'ended';

/** The statuses a child can end in; once recorded, a child never leaves them. */
export type SessionChildTerminalStatus = Extract<
  SessionChildStatus,
  'failed' | 'stopped' | 'timed-out' | 'handed-off' | 'ended'
>;

/** A permission prompt the child is waiting on, denied at `deniesAt` unless answered. */
export interface SessionChildPendingPermission {
  readonly toolName: string;
  readonly description: string;
  /** ISO timestamp the bounded prompt denies at. */
  readonly deniesAt: string;
}

/** The outcome of the child's latest settled turn. */
export interface SessionChildLastCompletion {
  readonly turn: number;
  readonly verdict: LaneCompletionVerdict;
  readonly delivered: boolean;
  /** True when the turn settled quietly without starting a parent turn. */
  readonly quiet?: true;
  /** Why the completion was not delivered. Present only when `delivered` is false. */
  readonly refusal?: string;
  /** Why the turn ended, when known (e.g. `max-turns`). */
  readonly cause?: SessionEndCause;
}

export interface SessionChildSnapshot {
  readonly startup?: SessionChildStartupState;
  /** Child tab id (UUID v4): the handle every `ptah_session_*` tool takes. */
  readonly childSessionId: string;
  readonly sdkSessionId?: string;
  /** Parent tab id (its MCP routing id). */
  readonly parentSessionId: string;
  readonly parentSdkSessionId?: string;
  readonly label: string;
  readonly model?: string;
  readonly effort?: EffortLevel;
  readonly modelSource?: ChildSettingSource;
  readonly effortSource?: ChildSettingSource;
  readonly settingReason?: ChildSettingReason;
  readonly taskId?: string;
  readonly branch: string;
  /** Resolved commit sha the branch was created from. */
  readonly baseRef: string;
  /** Parent workspace root: sidebar group and tab partition. */
  readonly workspaceRoot: string;
  /** The child's cwd and its metadata `workingDirectory`. */
  readonly worktreePath: string;
  readonly taskFolder?: string;
  /** Child id of the predecessor this child continues. */
  readonly succeeds?: string;
  /** Child id of the successor that continues this child. */
  readonly succeededBy?: string;
  /** Held peer messages that the handoff could not replay to this successor. */
  readonly undeliveredHeldMessages?: readonly {
    readonly index: number;
    readonly preview: string;
  }[];
  /** Successions before this child in its chain; absent means zero. */
  readonly successionCount?: number;
  /** Absolute deliverable paths, resolved at start. */
  readonly deliverables: readonly string[];
  readonly status: SessionChildStatus;
  readonly notice?: AgentActionNotice;
  /** True while memory admission is waiting; no worktree or tab exists yet. */
  readonly waitingForMemory?: boolean;
  readonly pendingPermission?: SessionChildPendingPermission;
  readonly subagentPtahTools: 'available' | 'unavailable';
  /** ISO timestamp, stamped after `git worktree add` returned. Fixed for the child's life. */
  readonly startedAt: string;
  readonly endedAt?: string;
  readonly endReason?: string;
  readonly turnsSettled: number;
  readonly reportsDelivered: number;
  /** Reports refused while the parent was not live. */
  readonly reportsRefused: number;
  /** Summary of the last refused report. */
  readonly lastRefusedReport?: string;
  /** The latest completion not yet delivered to the parent. */
  readonly heldCompletion?: {
    readonly turn: number;
    readonly verdict: LaneCompletionVerdict;
    readonly heldSince: string;
    readonly quiet?: true;
  };
  readonly lastRecap?: string;
  /** ISO timestamp of the settle whose recap is stored in `lastRecap`. */
  readonly lastRecapAt?: string;
  /** ISO timestamp of the parent's latest message to this child. */
  readonly lastParentMessageAt?: string;
  readonly lastCompletion?: SessionChildLastCompletion;
  /** How the child ended (TASK_2026_932). Present exactly when it is terminal. */
  readonly outcome?: SessionChildOutcome;
}

/** Sources for records restored from before child setting routing existed. */
export function childSettingSources(
  child: Pick<
    SessionChildSnapshot,
    'model' | 'effort' | 'modelSource' | 'effortSource'
  >,
): {
  readonly modelSource: ChildSettingSource;
  readonly effortSource: ChildSettingSource;
} {
  return {
    modelSource: child.modelSource ?? (child.model ? 'pin' : 'default'),
    effortSource: child.effortSource ?? (child.effort ? 'pin' : 'default'),
  };
}

/** Human-readable settings, including provenance for older records. */
export function describeChildSetting(
  child: Pick<
    SessionChildSnapshot,
    'model' | 'effort' | 'modelSource' | 'effortSource' | 'settingReason'
  >,
): string {
  const sources = childSettingSources(child);
  const reason = child.settingReason
    ? `${child.settingReason.rule}: ${child.settingReason.input}`
    : 'reason unavailable';
  return `model ${child.model ?? 'default'} (${sources.modelSource}); effort ${child.effort ?? 'default'} (${sources.effortSource}); ${reason}`;
}

export interface SessionChildStartRequest {
  /** Transport-derived only — never a tool argument. */
  readonly callerSessionId: string | undefined;
  readonly task: string;
  readonly branch: string;
  readonly baseRef?: string;
  readonly label?: string;
  readonly taskId?: string;
  readonly taskFolder?: string;
  readonly deliverables?: readonly string[];
  readonly model?: string;
  readonly effort?: SessionChildSnapshot['effort'];
  readonly workKind?: ChildWorkKind;
  /** Host-resolved phase contract delivered through the selected executor. */
  readonly phase?: PhaseDispatchV1;
  readonly skills?: readonly PhaseSkillV1[];
  /**
   * Existing registered child whose same-task worktree may be shared.
   * Each attach call starts a new session; retries are not idempotent.
   */
  readonly attachToSessionId?: string;
}

export type SessionSpawnRefusalCode =
  | 'unattributed-caller'
  | 'depth-exceeded'
  | 'cap-reached'
  | 'mcp-unavailable'
  | 'chat-runtime-unavailable'
  | 'no-workspace'
  | 'invalid-arguments'
  | 'invalid-effort'
  | 'invalid-model'
  | 'model-catalog-unavailable'
  | 'branch-exists'
  | 'worktree-failed'
  | 'worktree-outside-workspace'
  | 'session-start-failed';

/** Read-only checks shared with start before request-specific checks. */
export type SessionChildEligibility =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: SessionSpawnRefusalCode;
      readonly reason: string;
    };

export type SessionChildRollbackStepName =
  | 'remove-worktree'
  | 'delete-branch'
  | 'release-policy'
  | 'release-mcp-root'
  | 'remove-link';

/** One rollback step, reported whether it succeeded or not. */
export interface SessionChildRollbackStep {
  readonly step: SessionChildRollbackStepName;
  readonly ok: boolean;
  readonly detail?: string;
  readonly phase?: 'unlock' | 'index-lock' | 'unlink' | 'remove' | 'branch';
  readonly status?: 'done' | 'failed' | 'skipped';
  readonly resource?: string;
}

export interface SessionChildReconciliation {
  readonly branch: string;
  readonly worktreePath: string;
  readonly baseSha: string;
}

export type SessionChildStartupState =
  | {
      readonly kind: 'queued';
      readonly reason: 'memory' | 'slot';
      readonly detail: string;
    }
  | {
      readonly kind: 'provisioning';
      readonly stage: 'routing' | 'checkout' | 'provider';
    }
  | {
      readonly kind: 'failed';
      readonly detail: string;
      readonly refusal: SessionSpawnRefusalCode;
      readonly rollback?: readonly SessionChildRollbackStep[];
    }
  | {
      readonly kind: 'reconciliation-required';
      readonly detail: string;
      readonly worktree?: SessionChildReconciliation;
      readonly rollback?: readonly SessionChildRollbackStep[];
    };

export interface SessionChildStartupRow {
  readonly revision: number;
  readonly childSessionId: string;
  readonly workspaceRoot: string;
  readonly label: string;
  readonly branch: string;
  readonly startedAt: string;
  readonly state: SessionChildStartupState;
}

export interface SessionChildStartupSnapshot {
  readonly revision: number;
  readonly rows: readonly SessionChildStartupRow[];
}

export type SessionChildStartupUpdate =
  | { readonly kind: 'changed'; readonly row: SessionChildStartupRow }
  | {
      readonly kind: 'removed';
      readonly revision: number;
      readonly workspaceRoot: string;
      readonly childSessionId: string;
    };

export type SessionChildStartupCancelResult =
  | { readonly kind: 'cancelled' }
  | { readonly kind: 'already-advanced' }
  | { readonly kind: 'unavailable' };

export type SessionChildStartupDismissResult =
  | { readonly kind: 'dismissed' }
  | { readonly kind: 'not-dismissable' }
  | { readonly kind: 'unavailable' };

export type SessionChildStartResult =
  | {
      readonly ok: true;
      readonly child: SessionChildSnapshot;
      /**
       * Set when this caller already had a pending or live child on the same
       * branch: that child is returned and no second start ran (TASK_2026_932 E2).
       */
      readonly alreadyExists?: true;
    }
  | {
      readonly ok: false;
      readonly refusal: SessionSpawnRefusalCode;
      readonly detail: string;
      readonly childSessionId?: string;
      readonly reconciliationRequired?: SessionChildReconciliation;
      readonly rollback?: readonly SessionChildRollbackStep[];
      /** Account refusal survives child-start rollback without a fallback route. */
      readonly accountRefusal?: ProviderAccountPortRefusal;
    };

/** Why a succession runs. */
export type SessionChildSuccessionCause =
  'child-handoff' | 'runtime-cap' | 'runtime-cap-interrupted' | 'session-ended';

export interface SessionChildSuccessionRequest {
  /** The child's MCP routing id (tab id or SDK id), from the transport. */
  readonly callerSessionId: string | undefined;
  /** Absolute path of the handoff file the child wrote. */
  readonly handoffPath: string;
  /** The continuation prompt the child composed. */
  readonly prompt: string;
  readonly label?: string;
}

export type SessionChildSuccessionRefusalCode =
  | 'not-a-live-child'
  | 'succession-in-progress'
  | 'max-successions-reached'
  | 'live-work'
  | 'chat-runtime-unavailable'
  | 'session-start-failed';

export type SessionChildSuccessionResult =
  | {
      readonly ok: true;
      readonly successor: SessionChildSnapshot;
      readonly adoptedLanes: readonly string[];
      readonly tabOpened: boolean;
    }
  | {
      readonly ok: false;
      readonly refusal: SessionChildSuccessionRefusalCode;
      readonly detail: string;
    };

export type SessionSendMode = 'queue' | 'steer' | 'if-idle';

export interface SessionChildSendRequest {
  readonly callerSessionId: string | undefined;
  readonly childSessionId: string;
  readonly message: string;
  readonly mode: SessionSendMode;
}

export type SessionChildSendResult =
  | {
      readonly delivered: true;
      readonly effect:
        'started-turn' | 'held-until-turn-end' | 'interrupted-and-started';
    }
  | {
      readonly delivered: false;
      readonly reason:
        | 'not-a-child-of-caller'
        | 'unknown-child'
        | 'unattributed-caller'
        | 'session-ended'
        | 'session-paused'
        | 'busy'
        | 'interrupt-failed'
        | 'delivery-failed';
      readonly detail: string;
    };

export interface SessionChildQuery {
  readonly callerSessionId: string | undefined;
  readonly childSessionId?: string;
}

export interface SessionChildLookupRefusal {
  readonly ok: false;
  readonly reason:
    'not-a-child-of-caller' | 'unknown-child' | 'unattributed-caller';
  readonly detail: string;
}

export interface SessionChildStopQuery extends SessionChildQuery {
  readonly childSessionId: string;
  /** Stop the latest successor when `childSessionId` already handed off. */
  readonly followHandoff?: boolean;
}

/** `stop` on a handed-off id without `followHandoff`: nothing was stopped. */
export interface SessionChildStopHandedOffRefusal {
  readonly ok: false;
  readonly reason: 'handed-off';
  readonly detail: string;
  /** The id that was asked for (terminal, handed-off). */
  readonly requestedSessionId: string;
  /** The latest successor in the chain, and its status. */
  readonly successorId: string;
  readonly successorStatus: SessionChildStatus;
}

export type SessionChildStopResult =
  | {
      readonly ok: true;
      /** The session that was stopped (or already ended), after any follow. */
      readonly child: SessionChildSnapshot;
      /** The id the caller passed. */
      readonly requestedSessionId: string;
      /** True when the call followed a handoff chain to a successor. */
      readonly followed: boolean;
      /** True when `child` was already terminal: nothing was interrupted. */
      readonly alreadyEnded: boolean;
    }
  | SessionChildLookupRefusal
  | SessionChildStopHandedOffRefusal
  | SessionChildStopStartingRefusal
  | SessionChildStopStillActiveRefusal;

/** `stop` on a start that is still in progress: nothing was stopped. */
export interface SessionChildStopStartingRefusal {
  readonly ok: false;
  readonly reason: 'starting';
  readonly detail: string;
}

/** stop could not end the adapter session even with a hard end: not marked stopped. */
export interface SessionChildStopStillActiveRefusal {
  readonly ok: false;
  readonly reason: 'still-active';
  readonly detail: string;
}

export interface SessionChildClearQuery {
  readonly closeTabs?: boolean;
  readonly callerSessionId: string | undefined;
  /** Only these ids; absent means every terminal child of the caller. */
  readonly childSessionIds?: readonly string[];
}

export type SessionChildClearSkipReason =
  'live' | 'held-completion' | 'unknown-child' | 'not-a-child-of-caller';

type ClearedChildTab =
  | {
      readonly childSessionId: string;
      readonly outcome: 'closed' | 'not-open' | 'unavailable';
    }
  | {
      readonly childSessionId: string;
      readonly outcome: 'skipped';
      readonly reason: ChildTabCloseSkipReason;
    };

export type SessionChildClearResult =
  | {
      readonly ok: true;
      /** Ids cleared from the registry, in start order; see `close` for quiet notes. */
      readonly cleared: readonly string[];
      readonly tabs?: readonly ClearedChildTab[];
      readonly skipped: readonly {
        readonly childSessionId: string;
        readonly reason: SessionChildClearSkipReason;
      }[];
    }
  | {
      readonly ok: false;
      readonly reason: 'unattributed-caller';
      readonly detail: string;
    };

export interface SessionChildCloseQuery {
  readonly callerSessionId: string | undefined;
  readonly childSessionId: string;
}

export type SessionChildCloseRefusalReason =
  | 'unattributed-caller'
  | 'unknown-child'
  | 'not-a-child-of-caller'
  | 'starting'
  | 'live-turn'
  | 'queued-messages'
  | 'unsent-input'
  | 'pending-permission'
  | 'pending-handoff'
  | 'held-completion'
  | 'still-active';

export type SessionChildCloseTabOutcome =
  | { readonly outcome: 'closed' | 'not-open' | 'unavailable' | 'deferred' }
  | {
      readonly outcome: 'skipped';
      readonly reason: ChildTabCloseSkipReason;
    };

export type SessionChildCloseResult =
  | {
      readonly ok: true;
      readonly childSessionId: string;
      readonly label: string;
      /** True when the child was already terminal before this close call. */
      readonly alreadyFinished: boolean;
      /**
       * True when the child was cleared from the parent's child registry. An
       * undelivered quiet note stays collectable with `takeHeldCompletions`.
       */
      readonly cleared: boolean;
      readonly tab: SessionChildCloseTabOutcome;
    }
  | {
      readonly ok: false;
      readonly reason: SessionChildCloseRefusalReason;
      readonly detail: string;
    };

export interface SessionChildCloseForTaskQuery {
  readonly taskId: string;
  readonly branch: string;
  readonly mainRoot: string;
  readonly sessionIds?: readonly string[];
}

export interface SessionChildCloseForTaskResult {
  readonly closed: readonly string[];
  readonly deferred: readonly string[];
  readonly skipped: readonly {
    readonly sessionId: string;
    readonly reason: SessionChildCloseRefusalReason;
  }[];
}

export interface SessionChildReadResult {
  readonly child: SessionChildSnapshot;
  readonly transcript: string;
  readonly truncated: boolean;
  readonly available: boolean;
}

/* ---------------------------------------------------------------------------
 * Completion push (child → parent), built by `LaneCompletionNotifier`.
 * ------------------------------------------------------------------------- */

/** The child as the completion notifier needs to see it. */
export interface SessionChildCompletionSubject {
  readonly endState?: () =>
    | {
        readonly status: 'stopped';
        readonly endedAt: string;
        readonly reason: string;
      }
    | undefined;
  readonly childSessionId: string;
  readonly rollback?: readonly SessionChildRollbackStep[];
  /** Terminal admission before a child tab or worktree was created. */
  readonly neverStartedReason?: string;
  readonly succeededBy?: string;
  /** Held messages the successor never received (read from the successor). */
  readonly undeliveredHeldMessages?: readonly {
    readonly index: number;
    readonly preview: string;
  }[];
  readonly label: string;
  /**
   * Parent ids to deliver into, in order of preference: the recorded parent
   * tab id first, then the parent SDK id (a parent resumed in a new tab is
   * reachable only through the latter).
   */
  readonly parentSessionIds: readonly string[];
  readonly task: string;
  readonly taskFolder?: string;
  readonly deliverables: readonly string[];
  readonly worktreePath: string;
  readonly branch: string;
  /**
   * ISO timestamp the child started at — the deliverable reference time. A
   * deliverable whose mtime is earlier was not written by this child.
   */
  readonly startedAt: string;
  readonly reportsDelivered: number;
  readonly lastRecap?: string;
  /** ISO timestamp of the settle whose recap is stored in `lastRecap`. */
  readonly lastRecapAt?: string;
  /** Recap of this settled turn only, after stripping spoken blocks and trimming. */
  readonly turnRecap?: string;
  /** ISO timestamp of the parent's latest message to this child. */
  readonly lastParentMessageAt?: string;
  /** Text of a held closing report to append under `Closing report:`. */
  readonly closingReport?: string;
  /** Carried quiet note(s) from earlier quiet turn(s) of this child, not yet handed to the parent. */
  readonly carriedQuietNote?: string;
  /** True when the child has an open question or pending permission at settle time. */
  readonly pendingInput?: boolean;
  /** True when the child is paused with an action notice at settle time. */
  readonly hasNotice?: boolean;
  /** Set when the child was started with a phase. Absent leaves today's envelope. */
  readonly phaseKind?: PhaseKind;
  /** Copied from the phase tool profile. An empty list records no adapter result. */
  readonly phaseDisallowedTools?: readonly string[];
  readonly toolProfileApplied?: boolean;
}

/** One settled turn of a child. */
export interface SessionChildSettle {
  /** 1-based count of settled turns; part of the dedupe key. */
  readonly turn: number;
  readonly status: 'completed' | 'failed' | 'timeout' | 'handed-off';
  /** ISO timestamp the turn settled at. */
  readonly completedAt: string;
  /** Why the turn ended, when known (e.g. `max-turns`). */
  readonly cause?: SessionEndCause;
  /**
   * The cause that is authoritative for this turn at the moment of the call,
   * when it can change while the signal is being built (TASK_2026_2378 D16:
   * the query's `result` can refine a hook's cause during the notifier's
   * awaits). The notifier reads it right before it renders and sends.
   */
  readonly latestCause?: () => SessionEndCause | undefined;
  /**
   * A corrective re-signal of a turn that was already signalled with a
   * different outcome (TASK_2026_2378 D10). It has its own once-per-turn
   * dedupe key, so it is not swallowed as `already-signalled`.
   */
  readonly correction?: boolean;
}

/** The rendered completion, delivered now or held for the parent's next call. */
export interface SessionChildCompletionEnvelope {
  readonly childSessionId: string;
  readonly turn: number;
  readonly verdict: LaneCompletionVerdict;
  readonly text: string;
  /** Present when this host built the envelope. Older held rows omit it. */
  readonly completion?: ExecutorCompletionResultV1 & {
    readonly notice?: AgentActionNotice;
  };
  readonly notice?: AgentActionNotice;
  /** Why the turn ended, when known (e.g. `max-turns`). */
  readonly cause?: SessionEndCause;
}

/** A quiet completion note of one child, not yet handed to the parent. */
export interface SessionChildQuietNote {
  readonly childSessionId: string;
  readonly childLabel: string;
  readonly text: string;
}

/** Why a child completion was not delivered (the lane refusal reasons, unchanged). */
export type SessionChildCompletionRefusalReason = Exclude<
  LaneCompletionRefusalReason,
  'already-signalled'
>;

export type SessionChildCompletionDelivery =
  | {
      readonly delivered: true;
      readonly parentSessionId: string;
      readonly envelope: SessionChildCompletionEnvelope;
    }
  | {
      readonly delivered: true;
      readonly quiet: true;
      readonly parentSessionId?: string;
      readonly envelope: SessionChildCompletionEnvelope;
    }
  /** This turn was already signalled; nothing was built or sent. */
  | { readonly delivered: false; readonly reason: 'already-signalled' }
  | {
      readonly delivered: false;
      readonly reason: SessionChildCompletionRefusalReason;
      readonly detail?: string;
      /** The envelope that was built, so the caller can hold it for later. */
      readonly envelope: SessionChildCompletionEnvelope;
    };

export interface ISessionSpawner {
  listStartup?(workspaceRoot: string): SessionChildStartupSnapshot;
  onStartupChanged?(
    listener: (update: SessionChildStartupUpdate) => void,
  ): () => void;
  cancelQueuedStart?(
    workspaceRoot: string,
    childSessionId: string,
  ): Promise<SessionChildStartupCancelResult>;
  /**
   * Remove a failed start from the startup list at the user's request.
   * Refuses a start that is not failed, whose rollback left a failed step,
   * or that a runtime, a succession or an undelivered completion still needs.
   */
  dismissFailedStart?(
    workspaceRoot: string,
    childSessionId: string,
  ): Promise<SessionChildStartupDismissResult>;
  /** Notify once when a queued admission actually creates a child worktree. */
  onQueuedStart?(
    childSessionId: string,
    listener: (child: SessionChildSnapshot) => void,
  ): void;
  /**
   * True when the caller is a recorded child session. Used to limit its lanes.
   * Required: a spawner that cannot answer would start lanes of a limited child
   * with full rights. A host without child sessions registers no spawner.
   */
  isChildSession(callerSessionId: string | undefined): boolean;
  canStart(callerSessionId: string | undefined): SessionChildEligibility;
  /** Cheap named-account pre-check for the `ptah_route_decide` Decision Brief (do-args). */
  isNamedAccountParent?(
    callerSessionId: string | undefined,
    workspaceRoot: string,
  ): Promise<boolean>;
  start(request: SessionChildStartRequest): Promise<SessionChildStartResult>;
  /** Replace a live child with a successor in its existing worktree. */
  succeed(
    request: SessionChildSuccessionRequest,
  ): Promise<SessionChildSuccessionResult>;
  /**
   * A successor child acknowledged its handoff. Its handed-off predecessor is
   * retired now unless its turn still runs; such a predecessor retires at its
   * turn end. `none` when the caller has no predecessor that is still retiring.
   */
  retireAcknowledgedPredecessor?(
    successorSessionId: string,
  ): 'retired' | 'awaiting-turn-end' | 'awaiting-work' | 'none';
  send(request: SessionChildSendRequest): Promise<SessionChildSendResult>;
  status(
    query: SessionChildQuery,
  ):
    | { readonly ok: true; readonly children: readonly SessionChildSnapshot[] }
    | SessionChildLookupRefusal;
  read(
    query: SessionChildQuery & {
      readonly childSessionId: string;
      readonly tailKiB?: number;
    },
  ): Promise<
    | { readonly ok: true; readonly result: SessionChildReadResult }
    | SessionChildLookupRefusal
  >;
  /**
   * Stop one child. A handed-off id is refused (`handed-off`, naming the
   * successor) unless `followHandoff` is true; then the latest successor is
   * stopped. The result names the session that was actually stopped.
   */
  stop(query: SessionChildStopQuery): Promise<SessionChildStopResult>;
  /**
   * Remove the caller's TERMINAL children from the registry (TASK_2026_932).
   * Live children are never removed. Worktrees, branches, transcripts and
   * tabs are not touched. Without `childSessionIds`, every terminal child of
   * the caller is removed.
   */
  clearFinished(query: SessionChildClearQuery): SessionChildClearResult;
  /** Also request guarded tab closure for cleared ids when closeTabs is true. */
  clearFinishedAndCloseTabs(
    query: SessionChildClearQuery,
  ): Promise<SessionChildClearResult>;
  /**
   * Close one child session in a single lifecycle step: ends the child if it is
   * quiet, removes it from the parent's child registry, and closes its renderer
   * tab (scheduling a deferred close if a turn is still ending). Never deletes
   * worktrees, branches or transcripts.
   */
  close(query: SessionChildCloseQuery): Promise<SessionChildCloseResult>;
  /**
   * Close child sessions linked to a task ID, branch, or session list using the
   * same guarded close action (used by task close-out after PR merge).
   */
  closeForTask?(
    query: SessionChildCloseForTaskQuery,
  ): Promise<SessionChildCloseForTaskResult>;
  /** Snapshot registry IDs before task close-out starts its side effects. */
  matchForTask?(query: SessionChildCloseForTaskQuery): readonly string[];
  /** Live children as UI descriptors — serves `chat:agent-sessions` for late tab adoption. */
  listUiDescriptors(
    workspaceRoot?: string,
  ): readonly AgentSessionOpenedPayload[];
  /**
   * Held completions of the caller's children, returned once and then marked
   * delivered (the parent was not live when they settled).
   */
  takeHeldCompletions(
    callerSessionId: string | undefined,
  ): readonly SessionChildCompletionEnvelope[];
  /**
   * Quiet carried completion notes of `parentSessionId`'s children, returned
   * and cleared once when a notice batch is rendered for that parent.
   */
  takeQuietCarried?(parentSessionId: string): readonly SessionChildQuietNote[];
  /**
   * Re-store quiet carried completion notes when a rendered notice batch fails
   * before delivery.
   */
  restoreQuietCarried?(
    parentSessionId: string,
    items: readonly SessionChildQuietNote[],
  ): void;
  /** Await any in-flight durable notice flush started by `dispose()`. */
  flushPendingNotices?(): Promise<void>;
  dispose(): void;
}
