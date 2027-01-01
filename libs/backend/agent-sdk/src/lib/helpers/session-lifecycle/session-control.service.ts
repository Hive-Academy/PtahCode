/**
 * SessionControl — owner of the lifecycle-control methods that act on a
 * registered session's `query` handle: interrupt, end, dispose-all, set
 * permission level, set model, set effort, apply a changed auto-compact
 * window, lower one session's auto-compact window.
 *
 * Extracted from `SessionLifecycleManager` (originally lines
 * 395–451, 462–556, 563–610, 1110–1149, 1162–1207). The cleanup-call order
 * inside `endSession` is spec-asserted (cleanupPendingPermissions →
 * markAllInterrupted → interrupt → abort → registry removal) and is
 * preserved byte-identically.
 *
 * Plain class — NOT @injectable, NOT registered with tsyringe. Constructed
 * eagerly by the facade.
 */

import { narrowerChildLevel } from '../../permission/child-limit-record';
import { resolveSdkPermissionMode } from '../../permission/sdk-permission-mode';
import type { Logger } from '@ptah-extension/vscode-core';
import type { SubagentRegistryService } from '@ptah-extension/vscode-core';
import { normalizeWorkspaceRoot } from '@ptah-extension/platform-core';
import type {
  SessionId,
  ISdkPermissionHandler,
  EffortLevel,
  FlagEffortLevel,
  SessionBudgetWindow,
  TurnStopCause,
} from '@ptah-extension/shared';

import { SdkError } from '../../errors';
import {
  NoActivityWatchdog,
  ProviderTurnEndError,
} from '../no-activity-watchdog';
import type { IModelResolver } from '../../auth-env.port';
import type {
  SessionRecord,
  SessionRegistry,
} from './session-registry.service';
import {
  recordAbortSafely,
  type AbortDiagnostic,
} from './false-cancellation-guard';
import { isRootBusy } from './root-quiet';
import { LEVEL_FROM_SDK_MODE } from './permission-mode-map';
import { applyExactEffort } from '../../remote-admission';
import type { SessionEndCallbackRegistry } from '../session-end-callback-registry';
import type {
  SessionEndCause,
  SessionEndPayload,
} from '../session-end-callback-registry';
import type { SdkAdapterEvents } from '../sdk-adapter-events.service';
import type { CompactionConfig } from '../compaction-config-provider';
import {
  autoCompactModelClass,
  isValidAutoCompactWindow,
  resolveAutoCompactControl,
} from '../auto-compact-control';

export class SessionUnavailableError extends SdkError {
  readonly code = 'session-unavailable';

  constructor(message: string) {
    super(message);
    this.name = 'SessionUnavailableError';
  }
}

export type EndSessionOutcome = 'ended' | 'already-ended';

/** Upper bound on one session's live auto-compact window change. */
const AUTO_COMPACT_APPLY_TIMEOUT_MS = 5000;

/**
 * The workspace a session's provider and auth were resolved for: its
 * `workspaceId`, else its `projectPath`. They differ for an agent child
 * session, which runs in a worktree but uses its parent workspace's auth.
 */
function authWorkspaceOf(rec: SessionRecord): string | undefined {
  return rec.config.workspaceId?.trim() || rec.config.projectPath;
}

/**
 * The shared port, the option the end of a handed-over tab needs, and the
 * notice of a confirmed level change of a remote session.
 */
type SessionPermissionHandler = ISdkPermissionHandler & {
  remoteLevelChanged?(tabId: string): void;
  cleanupPendingPermissions(
    sessionId?: string,
    options?: { readonly keepPlanMode?: boolean },
  ): void;
};

export class SessionControl {
  /** The newest level change of each remote session, to tell an older one. */
  private readonly levelChanges = new WeakMap<object, number>();

  constructor(
    private readonly logger: Logger,
    private readonly registry: SessionRegistry,
    private readonly permissionHandler: SessionPermissionHandler,
    private readonly subagentRegistry: SubagentRegistryService,
    private readonly modelResolver: IModelResolver,
    private readonly sessionEndRegistry: SessionEndCallbackRegistry,
    /**
     * Current compaction config, read per call by
     * {@link applySessionAutoCompactWindow} (env skip, revert value). `null`
     * in a container without the provider: no env skip is detectable and a
     * revert sends `null` (the runtime decides).
     */
    private readonly getCompactionConfig:
      (() => CompactionConfig) | null = null,
    private readonly onTurnTerminal:
      | ((sessionId: SessionId, preserveStopCause?: boolean) => void)
      | null = null,
    private readonly revokeMcpSubject: ((tabId: string) => void) | null = null,
    private readonly adapterEvents: SdkAdapterEvents | null = null,
    /**
     * True when the session is a limited child (or a lane of one) in the
     * unattended policy registry. Such a session never runs in `acceptEdits`.
     */
    private readonly isLimitedSession:
      ((tabId: string, sessionId: string) => boolean) | null = null,
  ) {}

  /**
   * Interrupt the current assistant turn without ending the session.
   *
   * Unlike endSession(), this does NOT abort the session or clean up resources.
   * The session remains active for continued use — the user's follow-up message
   * will start a new turn.
   *
   * Used when the user sends a message during autopilot (yolo/auto-edit) execution.
   * In these modes, tool calls are auto-approved, so the user has no checkpoint to
   * stop the agent. Calling interrupt() forces the SDK to stop the current turn,
   * ensuring the user's message is processed in a new turn.
   *
   * @param sessionId - Session whose current turn should be interrupted
   * @returns true if interrupt was called, false if session/query not found
   */
  async interruptCurrentTurn(
    sessionId: SessionId,
    cause?: TurnStopCause,
  ): Promise<boolean> {
    const rec = this.registry.find(sessionId as string);

    if (!rec?.query) {
      this.logger.warn(
        `[SessionLifecycle] Cannot interrupt turn - session or query not found: ${sessionId}`,
      );
      return false;
    }

    this.logger.info(
      `[SessionLifecycle] Interrupting current turn for session: ${sessionId}`,
    );
    const wasTurnInFlight = rec.turnInFlight;
    const watchdog =
      rec.activityHold instanceof NoActivityWatchdog
        ? rec.activityHold
        : undefined;
    const wasProviderTurnOpen = watchdog?.isTurnOpen ?? false;
    const interruptedId = rec.currentTurnClientMessageId;
    const ownedContext =
      cause === 'user-stop' && (wasTurnInFlight || wasProviderTurnOpen)
        ? this.registry.recordExplicitUserStop(rec, false)
        : undefined;
    const resultCountBefore = rec.resultCount ?? 0;
    if (cause && (wasTurnInFlight || wasProviderTurnOpen)) {
      this.adapterEvents?.recordStopCause(
        [rec.tabId, ...(rec.realSessionId ? [rec.realSessionId] : [])],
        cause,
      );
    }

    const stopHold = cause === 'user-stop' ? watchdog : undefined;
    stopHold?.hold();
    let timeout: ReturnType<typeof setTimeout> | undefined;
    // The unqualified interrupt is used by the UI's stop-intent follow-up.
    const operation = recordAbortSafely(this.logger, () =>
      this.registry.recordAbort(
        rec,
        'control.interrupt-current-turn',
        cause ?? 'human-steer',
      ),
    );
    try {
      let timedOut = false;
      await Promise.race([
        rec.query.interrupt(),
        new Promise<void>(
          (resolve) =>
            (timeout = setTimeout(() => {
              timedOut = true;
              resolve();
            }, 3000)),
        ),
      ]);
      this.registry.falseCancellation.recordInterruptOutcome(
        operation,
        timedOut ? 'timeout' : 'acknowledged',
      );
      // An interrupted turn may never emit the `result` that normally releases
      // the pump's turn claim. Release it here or the session's next follow-up
      // is held forever (TASK_2026_294).
      if (timedOut) {
        if (ownedContext && rec.pendingStopContext === ownedContext) {
          rec.pendingStopContext = undefined;
        }
        if (this.registry.find(rec.tabId) === rec && !rec.ending)
          this.adapterEvents?.clearStopCause(rec.tabId);
        // No turn identifier exists on SDK hooks. Retire this query rather than
        // allowing late A hooks to acquire operation ownership during turn B.
        this.retireInterruptedRecord(rec, operation);
      } else if (
        this.registry.find(sessionId as string) === rec &&
        wasTurnInFlight &&
        (rec.resultCount ?? 0) === resultCountBefore &&
        rec.turnInFlight
      ) {
        // Keep the interrupted turn's identity after Q is yielded so only a
        // result positively naming P can be suppressed.
        rec.interruptAwaitingResultYieldSequence = rec.yieldSequence ?? 0;
        rec.interruptedTurnUserMessageUuid =
          rec.currentTurnUserMessageUuid ?? null;
        if (
          interruptedId !== null &&
          rec.currentTurnClientMessageId === interruptedId
        ) {
          rec.interruptRetirement = interruptedId;
          rec.currentTurnClientMessageId = null;
          rec.retirementWake?.();
        }
        if (this.onTurnTerminal) {
          this.onTurnTerminal(sessionId, Boolean(cause));
        } else {
          this.registry.markTurnEnded(sessionId as string, false);
        }
      } else if (!wasTurnInFlight && wasProviderTurnOpen && !rec.turnInFlight) {
        watchdog?.endTurn();
      }
      if (timedOut) {
        this.logger.warn(
          `[SessionLifecycle] Turn interrupt timed out (3s) for session: ${sessionId}`,
        );
      } else {
        this.logger.info(
          `[SessionLifecycle] Turn interrupt completed for session: ${sessionId}`,
        );
      }
      return !timedOut;
    } catch (err) {
      // degradation-audit: optional-capability - false is this method's
      // reported "interrupt did not take", the same value the 3s timeout
      // returns, and the turn claim is released above so the session lives on.
      if (ownedContext && rec.pendingStopContext === ownedContext) {
        rec.pendingStopContext = undefined;
      }
      if (this.registry.find(rec.tabId) === rec && !rec.ending)
        this.adapterEvents?.clearStopCause(rec.tabId);
      this.registry.falseCancellation.recordInterruptOutcome(
        operation,
        'failed',
      );
      this.retireInterruptedRecord(rec, operation);
      this.logger.warn(
        `[SessionLifecycle] Turn interrupt failed for session ${sessionId}`,
        err instanceof Error ? err : new Error(String(err)),
      );
      return false;
    } finally {
      clearTimeout(timeout);
      stopHold?.release();
    }
  }

  /**
   * Interrupt for Send now; the result callback releases the queued next turn.
   * Records the `send-now` stop cause so the cut turn is labelled as the
   * user's "Interrupt & send", not as an unexplained interrupt.
   */
  async interruptForQueuedFollowUp(sessionId: SessionId): Promise<boolean> {
    const rec = this.registry.find(sessionId as string);
    if (!rec?.query || !rec.turnInFlight) return false;
    this.logger.info(
      `[SessionLifecycle] Interrupting current turn to send a queued follow-up (send-now) for session: ${sessionId}`,
    );
    const owned = this.adapterEvents?.recordStopCause(
      [rec.tabId, ...(rec.realSessionId ? [rec.realSessionId] : [])],
      'send-now',
    );
    // Same guard as interruptCurrentTurn: never clear a cause that now belongs
    // to a replacement record or to an end that is already in progress. Clear
    // only this call's entry: a newer interrupt cause on the record stays.
    const clearCauseIfCurrent = (): void => {
      if (owned && this.registry.find(rec.tabId) === rec && !rec.ending)
        this.adapterEvents?.clearStopCause(rec.tabId, owned);
    };
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const operation = recordAbortSafely(this.logger, () =>
      this.registry.recordAbort(
        rec,
        'control.interrupt-for-queued-follow-up',
        'send-now',
      ),
    );
    try {
      const completed = await Promise.race([
        rec.query.interrupt().then(() => true),
        new Promise<false>((resolve) => {
          timeout = setTimeout(() => resolve(false), 3000);
        }),
      ]);
      this.registry.falseCancellation.recordInterruptOutcome(
        operation,
        completed ? 'acknowledged' : 'timeout',
      );
      if (!completed) {
        clearCauseIfCurrent();
        this.logger.warn(
          `[SessionLifecycle] Follow-up interrupt (send-now) timed out (3s) for session: ${sessionId}`,
        );
        return false;
      }
      const current = this.registry.find(sessionId as string) === rec;
      this.logger.info(
        `[SessionLifecycle] Follow-up interrupt (send-now) completed for session: ${sessionId}` +
          (current ? '' : ' (record replaced during interrupt)'),
      );
      return current;
    } catch (error: unknown) {
      // degradation-audit: optional-capability - the queued item remains held
      // and the caller reports a recoverable interrupt failure.
      this.registry.falseCancellation.recordInterruptOutcome(
        operation,
        'failed',
      );
      clearCauseIfCurrent();
      this.logger.warn(
        `[SessionLifecycle] Follow-up interrupt failed for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      return false;
    } finally {
      if (timeout) clearTimeout(timeout);
    }
  }

  /** Retire captured ownership without paying a second interrupt wait. */
  private retireInterruptedRecord(
    rec: SessionRecord,
    operation?: AbortDiagnostic,
  ): void {
    const current = this.registry.find(rec.tabId) === rec;
    const id = rec.realSessionId ?? rec.tabId;
    const attempt = (operation: () => void): void => {
      try {
        operation();
      } catch (error: unknown) {
        this.logger.warn(
          '[SessionLifecycle] Interrupted-query cleanup failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    };
    // Shared registries are session-keyed: never clean up a replacement's
    // permissions or children. Its predecessor's controller is still ours.
    recordAbortSafely(this.logger, () =>
      this.registry.recordAbort(
        rec,
        'control.retire-interrupted-record',
        'internal-abort',
        operation,
      ),
    );
    if (current) {
      attempt(() =>
        this.permissionHandler.cleanupPendingPermissions(rec.tabId),
      );
      attempt(() => this.subagentRegistry.beginSessionTeardown(id));
      attempt(() => this.subagentRegistry.markAllInterrupted(id));
    }
    try {
      rec.abortController.abort();
    } finally {
      if (this.registry.find(rec.tabId) === rec) {
        this.registry.remove(rec);
        this.revokeMcpSubject?.(rec.tabId);
      }
      if (current) attempt(() => this.subagentRegistry.endSessionTeardown(id));
    }
  }

  /**
   * End session and cleanup
   *
   * CRITICAL RISK MITIGATION: SubagentStop hook doesn't fire when a session is aborted.
   * This method is the ONLY reliable way to detect interrupted subagents. All running
   * subagents for this session are marked as 'interrupted' to enable resumption.
   */
  async endSession(
    sessionId: SessionId,
    cause: SessionEndCause = 'unknown',
  ): Promise<EndSessionOutcome> {
    const rec = this.registry.find(sessionId as string);
    if (!rec || rec.ending) {
      this.logger.info(
        `[SessionLifecycle] Session already ended, nothing to interrupt`,
      );
      return 'already-ended';
    }

    await this.endRecord(rec, sessionId, cause);
    return 'ended';
  }

  /**
   * End the session ONLY if the record registered under `sessionId` is still
   * the one identified by `token`.
   *
   * The find-compare-teardown is atomic here on purpose. A caller that read the
   * token, then called `endSession` separately, would still lose the race this
   * exists to close: `executeSlashCommandQuery` ends the old record and
   * registers a NEW one under the SAME id, so a late teardown from the old
   * record's owner would abort the new record's AbortController and the fresh
   * SDK query would start already aborted.
   *
   * @returns true when this call performed the teardown. Returns false with
   *   no side effects if ownership changed, teardown started, or a caller
   *   requiring quiet reached a busy root.
   */
  async endSessionIfTokenMatches(
    sessionId: SessionId,
    token: string,
    cause: SessionEndCause = 'unknown',
    requireQuiet = cause === 'config-reinit',
  ): Promise<boolean> {
    const rec = this.registry.find(sessionId as string);
    if (
      !rec ||
      rec.token !== token ||
      rec.ending ||
      (requireQuiet && (isRootBusy(rec) || rec.abortController.signal.aborted))
    ) {
      return false;
    }

    await this.endRecord(rec, sessionId, cause, requireQuiet);
    return true;
  }

  /**
   * The teardown itself, shared by both public entry points so the
   * spec-asserted call order (cleanupPendingPermissions → markAllInterrupted →
   * interrupt → abort → registry removal) has exactly one definition.
   *
   * The removal is unconditional (see `deregister` below): it happens on the
   * throwing path too, so a caller that awaited a rejected teardown can still
   * rely on the id being free. The SessionEnd notification is NOT — it stays
   * after the try/finally, so a failed teardown rethrows without announcing a
   * clean session end.
   */
  private async endRecord(
    rec: SessionRecord,
    sessionId: SessionId,
    cause: SessionEndCause = 'unknown',
    alreadyQuiet = false,
  ): Promise<void> {
    // Attribute the owned turn before interrupting or releasing permissions.
    const activityWatchdog =
      rec.activityHold instanceof NoActivityWatchdog
        ? rec.activityHold
        : undefined;
    const providerFailure = rec.abortController.signal.reason;
    if (providerFailure instanceof ProviderTurnEndError) {
      cause = providerFailure.endCause;
    } else if (
      cause === 'provider-no-response' ||
      cause === 'provider-input-closed'
    ) {
      this.registry.recordProviderTurnEnd(rec, new ProviderTurnEndError(cause));
    } else if (
      cause === 'user-stop' &&
      (rec.turnInFlight || activityWatchdog?.isTurnOpen)
    ) {
      this.registry.recordExplicitUserStop(rec, true);
    }
    const startedAt =
      providerFailure instanceof ProviderTurnEndError
        ? providerFailure.startedAt
        : (activityWatchdog?.failure?.startedAt ?? Date.now());
    rec.ending = true;
    activityWatchdog?.stop();
    this.logger.info(`[SessionLifecycle] Ending session: ${sessionId}`);
    const registrySessionId = rec.realSessionId ?? rec.tabId;
    const workspaceRoot = rec.config.projectPath ?? '';
    // A parallel turn interrupt records its cause before its first await.
    // Keep that cause through teardown for the stream and failure hook.
    const preserveTurnStopCause = cause === 'parent-stop' && rec.turnInFlight;

    /**
     * Abort + deregister, at most once.
     *
     * Called at its normal place below AND from the outer `finally`, because
     * everything before it can throw synchronously —
     * `cleanupPendingPermissions`, `beginSessionTeardown` and
     * `markAllInterrupted` all used to sit outside any `try`. A throw there left
     * the record REGISTERED while the caller saw a rejection, and the next
     * teardown of the same id (`executeSlashCommandQuery` always runs one)
     * would find a live `rec` and pay a second full interrupt race.
     *
     * The guard is not defensive vagueness: `registry.remove` deletes by
     * `rec.tabId` with no identity check, so calling it twice is only harmless
     * while no NEW record has taken that key. Running it once removes the
     * question.
     */
    let deregistered = false;
    let operation: AbortDiagnostic | undefined;
    const deregister = (): void => {
      if (deregistered) return;
      deregistered = true;
      // The interrupt wait can let a replacement take this tab. The abort
      // revokes this record's own token, so revoke the whole tab only while
      // this record still owns it.
      const ownsTab = this.registry.find(rec.tabId) === rec;
      recordAbortSafely(this.logger, () =>
        this.registry.recordAbort(rec, 'control.deregister', cause, operation),
      );
      rec.abortController.abort();
      this.registry.remove(rec);
      if (!preserveTurnStopCause && ownsTab) {
        this.adapterEvents?.clearStopCause(rec.tabId);
      }
      if (cause === 'user-stop' && ownsTab) {
        this.adapterEvents?.recordStopCause(
          [rec.tabId, ...(rec.realSessionId ? [rec.realSessionId] : [])],
          'user-stop',
        );
      }
      if (ownsTab) this.revokeMcpSubject?.(rec.tabId);
    };

    try {
      if (rec.tabHandedOver && rec.realSessionId) {
        this.permissionHandler.cleanupPendingPermissions(rec.realSessionId, {
          keepPlanMode: true,
        });
      } else {
        this.permissionHandler.cleanupPendingPermissions(rec.tabId);
      }
      this.subagentRegistry.beginSessionTeardown(registrySessionId);
      try {
        this.subagentRegistry.markAllInterrupted(registrySessionId);

        this.logger.info(
          `[SessionLifecycle] Marked running subagents as interrupted for session: ${sessionId}`,
        );
        if (!alreadyQuiet && rec.query && !rec.abortController.signal.aborted) {
          operation = recordAbortSafely(this.logger, () =>
            this.registry.recordAbort(rec, 'control.end-record', cause),
          );
          try {
            let timedOut = false;
            await Promise.race([
              rec.query.interrupt(),
              new Promise<void>((resolve) =>
                setTimeout(() => {
                  timedOut = true;
                  resolve();
                }, 5000),
              ),
            ]);
            this.registry.falseCancellation.recordInterruptOutcome(
              operation,
              timedOut ? 'timeout' : 'acknowledged',
            );
            this.logger.info(
              `[SessionLifecycle] Interrupt ${
                timedOut ? 'timed out (5s)' : 'completed'
              } for session: ${sessionId}`,
            );
          } catch (err) {
            // degradation-audit: reported - terminal cleanup still aborts and removes the query
            this.registry.falseCancellation.recordInterruptOutcome(
              operation,
              'failed',
            );
            this.logger.warn(
              `[SessionLifecycle] Interrupt failed for session ${sessionId}`,
              err instanceof Error ? err : new Error(String(err)),
            );
          }
        }
        deregister();
      } finally {
        this.subagentRegistry.endSessionTeardown(registrySessionId);
      }
    } finally {
      // No-op on the happy path — `deregister` already ran inside the try, and
      // this is the only other call site. It does work exactly when an earlier
      // step threw, which is the whole point: the record must not survive a
      // failed teardown.
      deregister();
    }

    this.logger.info(`[SessionLifecycle] Session ended: ${sessionId}`);
    // The CLI exited on its own after Ptah yielded an automatic continuation
    // and before it answered: hand the continuation to the host to redeliver.
    // Only a desktop chat query is redelivered: the chat resume uses chat
    // defaults, so a gateway, child or handoff session (own permission level)
    // or a named-account session must never be relaunched through it.
    const unanswered =
      cause === 'stream-exit'
        ? recordAbortSafely(this.logger, () =>
            this.registry.falseCancellation.takeUndeliveredContinuation(rec),
          )
        : undefined;
    // Redeliver only when the global level is the level this session ran at.
    // The global level can still change before the resume starts, so the host
    // also gets the level of this session and never resumes looser than it.
    const sameLevel =
      recordAbortSafely(
        this.logger,
        () =>
          this.permissionHandler.getPermissionLevel() === rec.permissionLevel,
      ) === true;
    const undelivered =
      rec.redeliversContinuation === true && sameLevel ? unanswered : undefined;
    if (unanswered) {
      this.logger.info(
        '[SessionLifecycle] Stream exited before the automatic continuation was answered',
        {
          sessionId: registrySessionId,
          tabId: rec.tabId,
          yieldedAgoMs: Date.now() - unanswered.yieldedAt,
          redeliver: undelivered !== undefined,
        },
      );
    }
    if (workspaceRoot) {
      this.sessionEndRegistry.notifyAll({
        sessionId: registrySessionId,
        workspaceRoot,
        cause,
        permissionLevel: rec.permissionLevel,
        ...(cause === 'no-activity-timeout' || cause === 'provider-no-response'
          ? { startedAt }
          : {}),
        ...(activityWatchdog
          ? {
              zeroOutwardEvents:
                activityWatchdog.zeroOutwardEvents &&
                (rec.resultCount ?? 0) === 0,
            }
          : {}),
        ...(undelivered
          ? {
              pendingContinuation: {
                tabId: rec.tabId,
                text: undelivered.text,
                yieldedAt: undelivered.yieldedAt,
              },
            }
          : {}),
      });
    } else {
      this.logger.debug(
        `[SessionLifecycle] Skipping session-end notification — no workspaceRoot for session: ${sessionId}`,
      );
    }
  }

  /**
   * Cleanup all active sessions
   */
  async disposeAllSessions(cause: SessionEndCause = 'unknown'): Promise<void> {
    this.logger.info('[SessionLifecycle] Disposing all active sessions...');

    const records = Array.from(
      this.registry.entries(),
      ([, rec]) => rec,
    ).filter((rec) => !rec.ending);
    for (const rec of records) {
      this.revokeMcpSubject?.(rec.tabId);
    }

    // Scope the permission cleanup to the sessions actually being disposed.
    // The no-arg (global) form walks EVERY pending request in the process and
    // resolves it as a deny — including requests owned by sessions this call is
    // not disposing (other windows, other tabs, background subagents). That deny
    // reaches the model as a user refusal, so an auth/config change silently
    // stops unrelated agents. Mirrors the per-session cleanup `endSession` does,
    // and stays BEFORE the interrupt/abort work so in-flight permission promises
    // cannot become unhandled rejections after abort().
    for (const rec of records) {
      this.permissionHandler.cleanupPendingPermissions(rec.tabId);
      if (rec.realSessionId && rec.realSessionId !== rec.tabId) {
        this.permissionHandler.cleanupPendingPermissions(rec.realSessionId);
      }
    }

    const endedSessions: SessionEndPayload[] = [];

    const interruptPromises: Promise<void>[] = [];
    const teardownIds: string[] = [];
    const claimedRecords: SessionRecord[] = [];
    const operations = new Map<SessionRecord, AbortDiagnostic>();

    try {
      for (const rec of records) {
        this.logger.debug(`[SessionLifecycle] Ending session: ${rec.tabId}`);

        rec.ending = true;
        claimedRecords.push(rec);
        const watchdog =
          rec.activityHold instanceof NoActivityWatchdog
            ? rec.activityHold
            : undefined;
        watchdog?.stop();
        const registryId = rec.realSessionId ?? rec.tabId;
        this.subagentRegistry.beginSessionTeardown(registryId);
        teardownIds.push(registryId);
        this.subagentRegistry.markAllInterrupted(registryId);
        const root = rec.config.projectPath ?? '';
        if (root) {
          const failure = rec.abortController.signal.reason;
          endedSessions.push({
            sessionId: registryId,
            workspaceRoot: root,
            cause:
              failure instanceof ProviderTurnEndError
                ? failure.endCause
                : cause,
            ...(failure instanceof ProviderTurnEndError &&
            failure.endCause === 'provider-no-response'
              ? { startedAt: failure.startedAt }
              : {}),
            ...(watchdog
              ? {
                  zeroOutwardEvents:
                    watchdog.zeroOutwardEvents && (rec.resultCount ?? 0) === 0,
                }
              : {}),
          });
        }

        if (rec.query && !rec.abortController.signal.aborted) {
          const operation = recordAbortSafely(this.logger, () =>
            this.registry.recordAbort(rec, 'control.dispose-interrupt', cause),
          );
          if (operation) operations.set(rec, operation);
          interruptPromises.push(
            Promise.race([
              rec.query.interrupt().then(() => 'acknowledged' as const),
              new Promise<'timeout'>((resolve) =>
                setTimeout(() => resolve('timeout'), 5000),
              ),
            ])
              .then((outcome) => {
                this.registry.falseCancellation.recordInterruptOutcome(
                  operation,
                  outcome,
                );
              })
              .catch((err) => {
                this.registry.falseCancellation.recordInterruptOutcome(
                  operation,
                  'failed',
                );
                this.logger.warn(
                  `[SessionLifecycle] Failed to interrupt session ${rec.tabId}`,
                  err instanceof Error ? err : new Error(String(err)),
                );
              }),
          );
        }
      }
      await Promise.allSettled(interruptPromises);
      for (const rec of records) {
        recordAbortSafely(this.logger, () =>
          this.registry.recordAbort(
            rec,
            'control.dispose-abort',
            cause,
            operations.get(rec),
          ),
        );
        rec.abortController.abort();
      }
      // A build() that resumed during the wait can issue a token after the
      // first revoke. After the abort, build() issues no more tokens, so this
      // second revoke leaves none live. Skip a tab a newer session now owns.
      for (const rec of records) {
        if (this.registry.find(rec.tabId) === rec) {
          this.revokeMcpSubject?.(rec.tabId);
        }
      }
    } finally {
      // Retire only records claimed above. A replacement registered during
      // the interrupt wait still owns its own registry entries.
      for (const rec of claimedRecords) {
        if (!rec.abortController.signal.aborted) {
          recordAbortSafely(this.logger, () =>
            this.registry.recordAbort(
              rec,
              'control.dispose-finally',
              cause,
              operations.get(rec),
            ),
          );
          rec.abortController.abort();
        }
        this.registry.remove(rec);
      }
      for (const registryId of teardownIds) {
        this.subagentRegistry.endSessionTeardown(registryId);
      }
    }

    this.logger.info('[SessionLifecycle] All sessions disposed');
    for (const ended of endedSessions) {
      this.sessionEndRegistry.notifyAll(ended);
    }
  }

  getLiveSessionIds(): string[] {
    return Array.from(this.registry.entries(), ([, record]) => record.tabId);
  }

  /**
   * Tab ids of the live sessions whose auth workspace is `workspacePath`
   * (compared through `normalizeWorkspaceRoot`, so separator, trailing-slash
   * and drive-letter case differences do not split one workspace). Sessions
   * with no workspace belong to none and are never matched.
   */
  getSessionIdsForWorkspace(workspacePath: string): string[] {
    return this.recordsForWorkspace(workspacePath).map((rec) => rec.tabId);
  }

  /**
   * End every live session of ONE workspace, leaving the sessions of every
   * other workspace running. A workspace-scoped auth change only affects that
   * workspace, so {@link disposeAllSessions} would end unrelated chats.
   *
   * Each session goes through the same per-session teardown as `endSession`
   * (permissions, subagents, interrupt, abort, deregister, SessionEnd
   * notification). A failed teardown is logged and does not stop the others.
   */
  async disposeSessionsForWorkspace(
    workspacePath: string,
    cause: SessionEndCause = 'unknown',
  ): Promise<void> {
    const records = this.recordsForWorkspace(workspacePath);
    this.logger.info(
      `[SessionLifecycle] Disposing ${records.length} session(s) of one workspace...`,
    );
    const results = await Promise.allSettled(
      records.map((rec) => this.endRecord(rec, rec.tabId as SessionId, cause)),
    );
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn(
          '[SessionLifecycle] Failed to end a workspace session',
          result.reason instanceof Error
            ? result.reason
            : new Error(String(result.reason)),
        );
      }
    }
  }

  /** Distinct auth workspaces (see {@link authWorkspaceOf}) of the live sessions. */
  getLiveWorkspaceRoots(): string[] {
    const roots = new Set<string>();
    for (const [, rec] of this.registry.entries()) {
      const root = authWorkspaceOf(rec);
      if (root) roots.add(root);
    }
    return [...roots];
  }

  private recordsForWorkspace(workspacePath: string): SessionRecord[] {
    if (!workspacePath) return [];
    const wanted = normalizeWorkspaceRoot(workspacePath);
    return Array.from(this.registry.entries())
      .map(([, rec]) => rec)
      .filter((rec) => {
        const root = authWorkspaceOf(rec);
        return !!root && normalizeWorkspaceRoot(root) === wanted;
      });
  }

  /**
   * Set session permission level
   * Extracted from SdkAgentAdapter to consolidate session control
   *
   * @param sessionId - Session to update
   * @param level - Permission level (frontend or SDK name)
   */
  async setSessionPermissionLevel(
    sessionId: SessionId,
    level:
      | 'ask'
      | 'auto-edit'
      | 'yolo'
      | 'plan'
      | 'default'
      | 'acceptEdits'
      | 'bypassPermissions',
  ): Promise<void> {
    const session = this.registry.find(sessionId as string);
    if (!session) {
      throw new SessionUnavailableError(`Session not found: ${sessionId}`);
    }

    if (!session.query) {
      throw new SessionUnavailableError(
        `Session query not initialized: ${sessionId}`,
      );
    }

    this.logger.info(
      `[SessionLifecycle] Setting permission level for ${sessionId}: ${level}`,
    );
    const sdkMode = resolveSdkPermissionMode(level, {
      limited:
        this.isLimitedSession?.(session.tabId, sessionId as string) ?? false,
    });
    const { query, remoteQuery } = session;
    const applied = LEVEL_FROM_SDK_MODE[level] ?? 'ask';
    // The per-session level the canUseTool callback reads (normalized to the
    // frontend naming), so a live toggle re-gates THIS session only. A lower
    // level applies at once; a level that is not confirmed never stays wider.
    const previous = session.permissionLevel;
    try {
      if (remoteQuery) {
        // The answer can be late, and a change can wait for an earlier one.
        // Until the mode is acknowledged, the stricter level applies.
        const own = (this.levelChanges.get(session) ?? 0) + 1;
        this.levelChanges.set(session, own);
        session.permissionLevel = narrowerChildLevel(previous, applied);
        await remoteQuery.changeLevel(
          applied,
          async () => {
            session.permissionLevel = narrowerChildLevel(
              session.permissionLevel,
              applied,
            );
            await query.setPermissionMode(sdkMode);
          },
          (outcome) => {
            if (outcome !== 'acknowledged') return;
            // A newer change keeps its own level.
            if (this.levelChanges.get(session) === own)
              session.permissionLevel = applied;
            this.permissionHandler.remoteLevelChanged?.(session.tabId);
          },
        );
      } else {
        session.permissionLevel = applied;
        await query.setPermissionMode(sdkMode);
      }
      this.logger.info(
        `[SessionLifecycle] Permission level set for ${sessionId}`,
      );
    } catch (error) {
      // A failed raise must not leave the wider level on the record. A failed
      // lower keeps the stricter one, and a newer change keeps its own.
      if (!remoteQuery && session.permissionLevel === applied)
        session.permissionLevel =
          narrowerChildLevel(previous, applied) ?? 'ask';
      this.logger.error(
        `[SessionLifecycle] Failed to set permission for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  /**
   * Set session model
   * Extracted from SdkAgentAdapter to consolidate session control
   *
   * Resolves bare tier names ('opus', 'sonnet', 'haiku') to full model IDs
   * before passing to the SDK. The SDK's setModel() requires full model IDs
   * like 'claude-opus-4-6' — bare tier names cause "can't access model" errors.
   *
   * @param sessionId - Session to update
   * @param model - Model ID or bare tier name to set
   */
  async setSessionModel(sessionId: SessionId, model: string): Promise<void> {
    const session = this.registry.find(sessionId as string);
    if (!session) {
      throw new SessionUnavailableError(`Session not found: ${sessionId}`);
    }

    if (!session.query) {
      throw new SessionUnavailableError(
        `Session query not initialized: ${sessionId}`,
      );
    }
    const resolvedModel = this.modelResolver.resolve(model);
    if (resolvedModel !== model) {
      this.logger.info(
        `[SessionLifecycle] Model resolved: '${model}' → '${resolvedModel}'`,
      );
    }

    // A chat turn applies the model of its tab on every live send, so the
    // same model must not reach the SDK again.
    if (session.currentModel === resolvedModel) {
      return;
    }

    this.logger.info(
      `[SessionLifecycle] Setting model for ${sessionId}: ${resolvedModel}`,
    );

    try {
      await session.query.setModel(resolvedModel);
      session.currentModel = resolvedModel;
      this.logger.info(`[SessionLifecycle] Model set for ${sessionId}`);
    } catch (error) {
      this.logger.error(
        `[SessionLifecycle] Failed to set model for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  /**
   * Change reasoning effort mid-session. `undefined` clears the override.
   * A local session applies `max` as `xhigh` (the persisted `max` still takes
   * full effect on the next session start). A remote session sends each tier
   * unchanged and proves the applied one, or keeps the previous tier.
   *
   * @param sessionId - Session to update
   * @param effort - Effort level, or undefined to clear the override
   */
  async setSessionEffort(
    sessionId: SessionId,
    effort: EffortLevel | undefined,
  ): Promise<void> {
    const session = this.registry.find(sessionId as string);
    if (!session) {
      throw new SessionUnavailableError(`Session not found: ${sessionId}`);
    }

    if (!session.query) {
      throw new SessionUnavailableError(
        `Session query not initialized: ${sessionId}`,
      );
    }

    // A chat turn applies the effort of its tab on every live send. The same
    // effort must not reach the flag layer again: a repeat would lower a local
    // session that started with `max` to `xhigh`.
    // `undefined` always goes through: it is an explicit clear.
    if (effort !== undefined && session.currentEffort === effort) {
      return;
    }

    const flagEffort: FlagEffortLevel =
      effort === undefined ? null : effort === 'max' ? 'xhigh' : effort;

    this.logger.info(
      `[SessionLifecycle] Setting effort for ${sessionId}: ${flagEffort ?? 'default'}`,
    );

    try {
      if (session.remoteQuery)
        await applyExactEffort(session.query, effort, session.currentEffort);
      else await session.query.applyFlagSettings({ effortLevel: flagEffort });
      session.currentEffort = effort;
    } catch (error) {
      this.logger.error(
        `[SessionLifecycle] Failed to set effort for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      throw error;
    }
  }

  /**
   * Apply a changed `compaction.threshold` to every live session through the
   * flag layer, so it takes effect without a restart.
   *
   * Each session is re-resolved with its OWN model class (from the auth env
   * frozen on its record), so a class default applies exactly as it would at
   * session start. `null` clears the flag-layer window and hands the decision
   * back to the runtime. Nothing is sent while auto compaction is disabled:
   * the session already carries `autoCompactEnabled: false` and the window is
   * moot.
   *
   * One session's failure is logged and does not stop the others; the method
   * never throws.
   */
  async applyAutoCompactConfig(config: CompactionConfig): Promise<void> {
    if (!config.enabled) {
      this.logger.debug(
        '[SessionLifecycle] Auto compaction is disabled; no live window change to apply',
      );
      return;
    }

    const live = Array.from(this.registry.entries())
      .map(([, rec]) => rec)
      .filter((rec) => rec.query !== null);

    await Promise.all(
      live.map(async (rec) => {
        const query = rec.query;
        if (!query) return;
        const id = rec.realSessionId ?? rec.tabId;
        const modelClass = autoCompactModelClass(
          rec.accountingAuthEnv.ANTHROPIC_BASE_URL,
        );
        const control = resolveAutoCompactControl({
          enabled: true,
          windowTokens: config.contextTokenThreshold,
          modelClass,
          envWindow: config.envWindow ?? null,
        });
        // A session-budget override outranks the configured value for its
        // session: a settings change must not silently undo a tighten.
        const override = rec.autoCompactOverride;
        const hasOverride = typeof override === 'number';
        const autoCompactWindow = hasOverride
          ? override
          : (control.autoCompactWindow ?? null);
        try {
          await this.withApplyTimeout(
            query.applyFlagSettings({ autoCompactWindow }),
            'applyFlagSettings',
          );
          this.logger.info(
            `[SessionLifecycle] Auto-compact window applied for ${id}`,
            {
              autoCompactWindow,
              window: hasOverride ? override : control.effectiveWindow,
              source: hasOverride ? 'session-override' : control.source,
              modelClass,
            },
          );
        } catch (error) {
          // degradation-audit: optional-capability - the session keeps the
          // window it started with; the new value applies to its next start.
          this.logger.warn(
            `[SessionLifecycle] Failed to apply auto-compact window for ${id}`,
            error instanceof Error ? error : new Error(String(error)),
          );
        }
      }),
    );
  }

  /**
   * Lower ONE session's auto-compact window (`window`) and report what
   * actually happened. This is the session budget's `tighten` action.
   *
   * It reads the effective runtime threshold back before deciding whether
   * lowering is needed. Lowering is:
   *
   * 1. skip with `env-override` when `CLAUDE_CODE_AUTO_COMPACT_WINDOW` is set
   *    (the runtime ranks it above every setting);
   * 2. read the threshold back through `getContextUsage()`; skip with
   *    `already-lower` when it is already ≤ `window`;
   * 3. record the override on the session record (so
   *    {@link applyAutoCompactConfig} keeps it), then send it;
   * 4. read the threshold back again. If it did not move to ≤ `window`, the
   *    runtime ignored the window: send back the window the session had (the
   *    previous override, else the configured window), drop the override,
   *    report `not-honoured` and WARN with the model class. That WARN (or the INFO on success) is the E2 live result for
   *    that class.
   *
   * Any throw or timeout while lowering gives `failed`. Before the target was
   * sent the record keeps the override it had. After it was sent (a read-back or the
   * not-honoured revert failed) the previous window is put back once; when
   * that fails too the target stays recorded, because the runtime holds it.
   * Never throws.
   *
   * @returns the `window` part of `SessionBudgetState`.
   */
  async applySessionAutoCompactWindow(
    sessionId: SessionId,
    target: number,
  ): Promise<SessionBudgetWindow> {
    const failed: SessionBudgetWindow = {
      target,
      applied: false,
      reason: 'failed',
    };
    const rec = this.registry.find(sessionId as string);
    const query = rec?.query;
    if (!rec || !query) {
      this.logger.warn(
        `[SessionLifecycle] Cannot apply a session auto-compact window - session or query not found: ${sessionId}`,
      );
      return failed;
    }
    if (!isValidAutoCompactWindow(target)) {
      this.logger.warn(
        `[SessionLifecycle] Session auto-compact window ${target} is outside the runtime's accepted range; not sent for ${sessionId}`,
      );
      return failed;
    }
    const envWindow = this.getCompactionConfig?.().envWindow ?? null;
    if (envWindow !== null) {
      this.logger.info(
        `[SessionLifecycle] Session auto-compact window skipped for ${sessionId}: CLAUDE_CODE_AUTO_COMPACT_WINDOW pins the window`,
        { target, envWindow },
      );
      return { target, applied: false, reason: 'env-override' };
    }
    const readBack = query.getContextUsage?.bind(query);
    if (!readBack) {
      this.logger.warn(
        `[SessionLifecycle] Session auto-compact window not sent for ${sessionId}: the query cannot read the threshold back`,
      );
      return failed;
    }

    const modelClass = autoCompactModelClass(
      rec.accountingAuthEnv.ANTHROPIC_BASE_URL,
    );
    const previousOverride = rec.autoCompactOverride ?? null;
    // Once the target reached the runtime, the record must keep describing
    // what the runtime holds: revert it, or keep the target recorded.
    let targetSent = false;
    let revertAttempted = false;
    try {
      const before = await this.withApplyTimeout(readBack(), 'getContextUsage');
      if (isAtOrBelow(before.autoCompactThreshold, target)) {
        this.logger.info(
          `[SessionLifecycle] Session auto-compact window skipped for ${sessionId}: the threshold is already lower`,
          { target, threshold: before.autoCompactThreshold, modelClass },
        );
        return { target, applied: false, reason: 'already-lower' };
      }

      rec.autoCompactOverride = target;
      await this.withApplyTimeout(
        query.applyFlagSettings({ autoCompactWindow: target }),
        'applyFlagSettings',
      );
      targetSent = true;
      const after = await this.withApplyTimeout(readBack(), 'getContextUsage');
      if (isAtOrBelow(after.autoCompactThreshold, target)) {
        this.logger.info(
          `[SessionLifecycle] Session auto-compact window honoured for ${sessionId} (E2 passed for this model class)`,
          { target, threshold: after.autoCompactThreshold, modelClass },
        );
        return { target, applied: true };
      }

      // E2 failed for this class: the runtime ignored the window. Undo it so
      // the session is not left carrying a flag the runtime may honour later,
      // and put back the window the session had (the user's configured one).
      this.logger.warn(
        `[SessionLifecycle] Session auto-compact window NOT honoured for ${sessionId} (E2 failed for model class ${modelClass}); restoring the previous window`,
        {
          target,
          thresholdBefore: before.autoCompactThreshold,
          thresholdAfter: after.autoCompactThreshold,
          modelClass,
        },
      );
      revertAttempted = true;
      await this.revertSessionAutoCompactWindow(
        rec,
        query,
        previousOverride,
        modelClass,
      );
      return { target, applied: false, reason: 'not-honoured' };
    } catch (error) {
      // degradation-audit: optional-capability - the budget reports `failed`
      // and the session keeps the window it had; the stage still advances.
      this.logger.warn(
        `[SessionLifecycle] Failed to apply a session auto-compact window for ${sessionId}`,
        error instanceof Error ? error : new Error(String(error)),
      );
      if (!targetSent) {
        rec.autoCompactOverride = previousOverride;
        return failed;
      }
      if (!revertAttempted) {
        try {
          await this.revertSessionAutoCompactWindow(
            rec,
            query,
            previousOverride,
            modelClass,
          );
          return failed;
        } catch (revertError) {
          // degradation-audit: optional-capability - the target stays
          // recorded (below) because the runtime still holds it; the next
          // config re-apply sees the truth.
          this.logger.warn(
            `[SessionLifecycle] Failed to put back the previous auto-compact window for ${sessionId}`,
            revertError instanceof Error
              ? revertError
              : new Error(String(revertError)),
          );
        }
      }
      // The runtime holds the target: keep it recorded so the record and the
      // config re-apply match the runtime.
      rec.autoCompactOverride = target;
      return failed;
    }
  }

  /**
   * Put back the window the session had before a lowering: the previous
   * override when there was one, else the user's configured window
   * ({@link configuredAutoCompactWindow}). The record's
   * override changes only once the runtime accepted the value. Throws on
   * failure.
   */
  private async revertSessionAutoCompactWindow(
    rec: SessionRecord,
    query: NonNullable<SessionRecord['query']>,
    previousOverride: number | null,
    modelClass: ReturnType<typeof autoCompactModelClass>,
  ): Promise<void> {
    const autoCompactWindow =
      previousOverride ?? this.configuredAutoCompactWindow(modelClass);
    await this.withApplyTimeout(
      query.applyFlagSettings({ autoCompactWindow }),
      'applyFlagSettings',
    );
    rec.autoCompactOverride = previousOverride;
  }

  /**
   * The window the current compaction config gives this model class, or
   * `null` (the runtime decides) when none is configured or compaction is off.
   */
  private configuredAutoCompactWindow(
    modelClass: ReturnType<typeof autoCompactModelClass>,
  ): number | null {
    const config = this.getCompactionConfig?.() ?? null;
    return config?.enabled === true
      ? (resolveAutoCompactControl({
          enabled: true,
          windowTokens: config.contextTokenThreshold,
          modelClass,
          envWindow: config.envWindow ?? null,
        }).autoCompactWindow ?? null)
      : null;
  }

  /**
   * Bound one control-channel request. A child that stopped reading its
   * control channel would leave it pending forever; the timeout bounds the
   * wait, not the request.
   */
  private async withApplyTimeout<T>(
    request: Promise<T>,
    what: string,
  ): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        request,
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () =>
              reject(
                new Error(
                  `${what} timed out after ${AUTO_COMPACT_APPLY_TIMEOUT_MS}ms`,
                ),
              ),
            AUTO_COMPACT_APPLY_TIMEOUT_MS,
          );
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** True when the runtime reported a threshold at or below `target`. */
function isAtOrBelow(threshold: number | undefined, target: number): boolean {
  return typeof threshold === 'number' && threshold <= target;
}
