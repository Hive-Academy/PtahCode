import {
  BotRunRepositoryError,
  type BotConversationSnapshot,
  type BotRunAttachments,
  type BotRunRepository,
  type ClaimNextBotRunResult,
  type StoredBotRun,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotCallerCap,
  BotRunChannel,
  BotRunSource,
} from '@ptah-extension/shared';
import {
  logInternalBotFailure,
  mapBusyReasonToDomainError,
  safeSendBotTurn,
  safeStartBotSession,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import type { BotHostIdentity, BotSessionHostPort } from './bot-ports';
import {
  BotRunConfigResolver,
  buildBotSystemPrompt,
  callerCapOf,
  mapRunRepoError,
  type ResolvedBotExecution,
} from './bot-run-config';
import { BotDomainError } from './bot-schema-upgrades';

export interface BotPumpTarget {
  readonly conversationId: string;
  readonly botId: string;
  readonly workspaceRoot: string;
}

export interface BotRunPumpDependencies {
  readonly runRepository: BotRunRepository;
  readonly configResolver: BotRunConfigResolver;
  readonly sessionHost: BotSessionHostPort;
  readonly newId: () => string;
  readonly hostIdentity: () => BotHostIdentity;
  readonly logger?: BotDiagnosticLogger;
}

const MAX_FENCED_RETIREMENTS = 256;

/** The host start or send fields of a claimed run's attachments; empty lists are left out. */
function hostAttachments(attachments: BotRunAttachments): {
  readonly files?: readonly string[];
  readonly images?: BotRunAttachments['images'];
} {
  return {
    ...(attachments.files.length > 0 ? { files: attachments.files } : {}),
    ...(attachments.images.length > 0 ? { images: attachments.images } : {}),
  };
}
const MAX_STEER_REJECTION_ATTEMPTS = 3;

/**
 * Per-conversation durable run pump. Serializes `claimNext`, session
 * dispatch (`start` or `send`), revision-change retirement, `steer`
 * interruption, and `stop` cancellation without ever relying on provider queues.
 */
export class BotRunPump {
  private readonly locks = new Map<string, Promise<void>>();
  private readonly targets = new Map<string, BotPumpTarget>();
  private readonly dispatchingRunIds = new Set<string>();
  /**
   * Active steering target run ID mapped to the exact queued steer reservation
   * run ID currently interrupting it.
   */
  private readonly steeringReservations = new Map<string, string>();
  private readonly stoppingRunIds = new Set<string>();
  private readonly stoppingConversationCounts = new Map<string, number>();
  private readonly stopGenerations = new Map<string, number>();
  private readonly inFlightPreparations = new Map<
    string,
    {
      readonly runId: string;
      readonly controller: AbortController;
      settledStopped: boolean;
      stoppedRunIdClaimed: boolean;
    }
  >();
  private readonly rerunNeeded = new Set<string>();
  private readonly expectedRetirements = new Set<string>();
  private readonly retiredSessions = new Set<string>();
  /**
   * Run IDs whose steer-rejection write (`failQueuedRun`) threw and has not
   * yet committed. Kept ineligible for local dispatch and retried immediately
   * (up to {@link MAX_STEER_REJECTION_ATTEMPTS} total attempts) and at the
   * start of every `dispatchLocked`/claim attempt on this host. Because every
   * steering reservation is inserted with persisted `steer_pending = 1`, live
   * peers with an empty in-memory set are also blocked from claiming the row
   * while the target run's owner process remains alive. Only after the target
   * owner dies does `reconcile` clear `steer_pending` (documented at-least-once
   * limit for an uncertain outcome, scoped to target-owner death rather than
   * local process restart).
   */
  private readonly pendingSteerRejections = new Set<string>();
  /**
   * Steer run IDs whose interrupt already succeeded while `confirmSteer` threw
   * and has not yet committed. Mapped to `{ conversationId, targetRunId }` so
   * `dispatchLocked`, same-ID retry, and service entry points can idempotently
   * retry `confirmSteer` under the conversation lock without repeating the
   * interrupt.
   */
  private readonly pendingSteerConfirmations = new Map<
    string,
    { readonly conversationId: string; readonly targetRunId: string }
  >();
  /**
   * Run IDs whose pre-launch cancellation was confirmed (host start/send did
   * not launch or deliver) while the `stopped` settlement write threw. Kept
   * pending by run ID (mapped to conversation ID) until settlement succeeds,
   * and retried under the conversation lock before attempting interruption on
   * Stop, dispatch, or status.
   */
  private readonly pendingCancelledPreparations = new Map<string, string>();
  private disposed = false;

  constructor(private readonly deps: BotRunPumpDependencies) {}

  rememberTarget(target: BotPumpTarget): void {
    this.targets.set(target.conversationId, target);
  }

  getTarget(conversationId: string): BotPumpTarget | undefined {
    return this.targets.get(conversationId);
  }

  isDispatching(runId: string): boolean {
    return this.dispatchingRunIds.has(runId);
  }

  isSteering(runId: string): boolean {
    return this.steeringReservations.has(runId);
  }

  getSteeringReservation(targetRunId: string): string | undefined {
    return this.steeringReservations.get(targetRunId);
  }

  isStopping(runId: string): boolean {
    return this.stoppingRunIds.has(runId);
  }

  isPendingSteerRejection(runId: string): boolean {
    return this.pendingSteerRejections.has(runId);
  }

  hasPendingSteerConfirmation(conversationId: string): boolean {
    for (const entry of this.pendingSteerConfirmations.values()) {
      if (entry.conversationId === conversationId) return true;
    }
    return false;
  }

  rememberPendingSteerConfirmation(
    conversationId: string,
    targetRunId: string,
    steerRunId: string,
  ): void {
    this.pendingSteerConfirmations.set(steerRunId, {
      conversationId,
      targetRunId,
    });
  }

  async resolvePendingSteerConfirmations(target: BotPumpTarget): Promise<void> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    if (!this.hasPendingSteerConfirmation(target.conversationId)) {
      return;
    }
    await this.withConversationLock(target.conversationId, async () => {
      for (const [steerRunId, entry] of [...this.pendingSteerConfirmations]) {
        if (entry.conversationId !== target.conversationId) continue;
        if (!this.tryCommitPendingSteerConfirmation(steerRunId)) {
          throw new BotDomainError(
            'PERSISTENCE_UNAVAILABLE',
            'Bot storage is unavailable while confirming the steer.',
          );
        }
      }
    });
  }

  hasPendingCancelledPreparation(conversationId: string): boolean {
    for (const convId of this.pendingCancelledPreparations.values()) {
      if (convId === conversationId) return true;
    }
    return false;
  }

  async resolvePendingCancelledPreparations(
    target: BotPumpTarget,
  ): Promise<void> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    if (!this.hasPendingCancelledPreparation(target.conversationId)) {
      return;
    }
    await this.withConversationLock(target.conversationId, async () => {
      for (const [runId, convId] of [...this.pendingCancelledPreparations]) {
        if (convId !== target.conversationId) continue;
        if (this.tryCommitCancelledPreparation(runId) === 'failed') {
          throw new BotDomainError(
            'PERSISTENCE_UNAVAILABLE',
            'Bot storage is unavailable while settling cancelled preparation.',
          );
        }
      }
    });
  }

  async resolvePendingSteerRejection(
    target: BotPumpTarget,
    runId: string,
  ): Promise<void> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    await this.withConversationLock(target.conversationId, async () => {
      if (!this.pendingSteerRejections.has(runId)) return;
      if (!this.tryCommitPendingSteerRejection(runId)) {
        throw new BotDomainError(
          'PERSISTENCE_UNAVAILABLE',
          'Bot storage is unavailable while rejecting the failed steer.',
        );
      }
    });
  }

  requestRerun(conversationId: string): void {
    this.rerunNeeded.add(conversationId);
  }

  /**
   * Ends the live query of an idle conversation after its run settled.
   *
   * Runs under the conversation lock, after any dispatch queued before it, and
   * ends the session only when the conversation has no active run, no queued
   * run, no rollover, no stop in progress, and its active link still points
   * at `sessionId`. The end is fenced like a revision retirement, so its
   * `session-ended` event never settles a run claimed afterwards. The next
   * run resumes the session by id.
   *
   * With a null `sessionId` it ends the session of the active link whether or
   * not its id is known: a session without an id is retired by its tab, and
   * also by its id when that arrives meanwhile.
   */
  async endIdleSession(
    target: BotPumpTarget,
    sessionId: string | null,
  ): Promise<boolean> {
    if (this.disposed) return false;
    return this.withConversationLock(target.conversationId, async () => {
      if (this.disposed) return false;
      if (this.isStoppingConversation(target.conversationId)) return false;
      if (this.rerunNeeded.has(target.conversationId)) return false;
      const snapshot = this.findConversationOrThrow(target);
      const link = snapshot.activeLink;
      if (
        snapshot.activeRun !== null ||
        snapshot.queued.length > 0 ||
        snapshot.conversation.rolloverToken !== null ||
        link === null ||
        (sessionId !== null && link.sessionId !== sessionId)
      ) {
        return false;
      }
      let boundSessionId = link.sessionId;
      if (boundSessionId === null) {
        const retired = await this.safeRetireUnbound(link.tabId, 'idle');
        boundSessionId =
          this.findConversationOrThrow(target).activeLink?.sessionId ?? null;
        if (boundSessionId === null) return retired;
      }
      await this.retireForRevisionFenced(link.tabId, boundSessionId);
      return true;
    });
  }

  /**
   * Returns true if a `session-ended` event corresponds to an expected
   * `retireForRevision` call and must not settle the next claimed run.
   */
  consumeExpectedRetirement(
    retirementId: string | undefined,
    sessionId: string,
    reason: string | undefined,
  ): boolean {
    if (
      retirementId !== undefined &&
      this.expectedRetirements.has(retirementId)
    ) {
      this.expectedRetirements.delete(retirementId);
      this.retiredSessions.delete(sessionId);
      return true;
    }
    if (reason === 'config-reinit' && this.retiredSessions.has(sessionId)) {
      this.retiredSessions.delete(sessionId);
      return true;
    }
    return false;
  }

  async dispatchNext(
    target: BotPumpTarget,
    options: { readonly propagateConfigError?: boolean } = {},
  ): Promise<void> {
    if (this.disposed) return;
    this.rememberTarget(target);
    await this.withConversationLock(target.conversationId, async () => {
      await this.dispatchLocked(target, options.propagateConfigError === true);
    });
  }

  async steer(input: {
    readonly target: BotPumpTarget;
    readonly clientMessageId: string;
    readonly source: BotRunSource;
    readonly channel?: BotRunChannel | null;
    readonly prompt: string;
    readonly attachments?: Partial<BotRunAttachments>;
    readonly expectedStopGeneration?: number;
    readonly admit?: () => void;
  }): Promise<StoredBotRun> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    this.rememberTarget(input.target);
    return this.withConversationLock(input.target.conversationId, async () => {
      this.flushPendingCancelledPreparations(input.target.conversationId);
      // Exact clientMessageId deduplication inside serialization BEFORE reserving/interrupting.
      const existing = this.deps.runRepository.findRunByClientMessageId(
        input.target.conversationId,
        input.clientMessageId,
      );
      if (existing) {
        if (this.pendingSteerRejections.has(existing.id)) {
          if (!this.tryCommitPendingSteerRejection(existing.id)) {
            throw new BotDomainError(
              'PERSISTENCE_UNAVAILABLE',
              'Bot storage is unavailable while rejecting the failed steer.',
            );
          }
          return (
            this.deps.runRepository.findRunByClientMessageId(
              input.target.conversationId,
              input.clientMessageId,
            ) ?? existing
          );
        }
        if (this.pendingSteerConfirmations.has(existing.id)) {
          if (!this.tryCommitPendingSteerConfirmation(existing.id)) {
            throw new BotDomainError(
              'PERSISTENCE_UNAVAILABLE',
              'Bot storage is unavailable while confirming the steer.',
            );
          }
        }
        let current =
          this.deps.runRepository.findRunByClientMessageId(
            input.target.conversationId,
            input.clientMessageId,
          ) ?? existing;
        if (current.state === 'queued') {
          if (current.steerPending && current.steersRunId !== null) {
            const targetRun = this.deps.runRepository.findRun(
              input.target.conversationId,
              current.steersRunId,
            );
            if (this.canSelfHealPendingSteer(current, targetRun)) {
              this.releaseSteerPendingSafely(current.id);
              current =
                this.deps.runRepository.findRunByClientMessageId(
                  input.target.conversationId,
                  input.clientMessageId,
                ) ?? current;
            }
          }
          if (current.steerPending) {
            return current;
          }
          const snapshot = this.findConversationOrThrow(input.target);
          if (
            snapshot.activeRun === null &&
            snapshot.conversation.rolloverToken === null
          ) {
            await this.dispatchLocked(input.target, true);
            return (
              this.deps.runRepository.findRunByClientMessageId(
                input.target.conversationId,
                input.clientMessageId,
              ) ?? current
            );
          }
        }
        return current;
      }

      if (
        input.expectedStopGeneration !== undefined &&
        this.stopGeneration(input.target.conversationId) !==
          input.expectedStopGeneration
      ) {
        throw new BotDomainError(
          'SESSION_ENDED',
          'Stopped by the user before the message started.',
        );
      }

      this.flushPendingSteerConfirmations(input.target.conversationId);
      const snapshot = this.findConversationOrThrow(input.target);
      if (snapshot.conversation.rolloverToken !== null) {
        throw new BotDomainError(
          'BOT_ROLLOVER_IN_PROGRESS',
          'Bot conversation rollover is in progress.',
        );
      }

      // No await between admission and either insertion, even for idle tasks.
      input.admit?.();
      const activeRun = snapshot.activeRun;
      if (activeRun === null) {
        const enqueued = this.enqueueSteerSafely({
          conversationId: input.target.conversationId,
          clientMessageId: input.clientMessageId,
          source: input.source,
          channel: input.channel ?? null,
          prompt: input.prompt,
          ...(input.attachments ? { attachments: input.attachments } : {}),
          steersRunId: null,
        });
        if (enqueued.status === 'busy') {
          throw mapBusyReasonToDomainError(enqueued.reason);
        }
        if (enqueued.created) {
          await this.dispatchLocked(input.target, true);
        }
        return (
          this.deps.runRepository.findRunByClientMessageId(
            input.target.conversationId,
            input.clientMessageId,
          ) ?? enqueued.run
        );
      }

      this.assertActiveRunOwnedByHost(activeRun);
      const sessionId =
        activeRun.sessionId ?? snapshot.activeLink?.sessionId ?? null;
      if (sessionId === null) {
        throw new BotDomainError(
          'BOT_ACTIVE_WORK',
          'Cannot steer active run before session is bound.',
        );
      }

      // Reserve steering intent durably BEFORE interrupting so a crash cannot
      // lose the message or let an ordinary follow-up jump ahead of it.
      const reserved = this.enqueueSteerSafely({
        conversationId: input.target.conversationId,
        clientMessageId: input.clientMessageId,
        source: input.source,
        channel: input.channel ?? null,
        prompt: input.prompt,
        ...(input.attachments ? { attachments: input.attachments } : {}),
        steersRunId: activeRun.id,
      });
      if (reserved.status === 'busy') {
        throw mapBusyReasonToDomainError(reserved.reason);
      }
      if (!reserved.created) {
        return reserved.run;
      }

      await this.interruptForSteer({
        target: input.target,
        activeRun,
        sessionId,
        steerRunId: reserved.run.id,
        rejectReservation: () =>
          this.rejectFailedSteerReservation(reserved.run.id),
      });
      return (
        this.deps.runRepository.findRunByClientMessageId(
          input.target.conversationId,
          input.clientMessageId,
        ) ?? reserved.run
      );
    });
  }

  /**
   * "Send now" for a queued run: one compare-and-set turns it into the steer
   * reservation of the active run (same run id), then the active turn is
   * interrupted and the run dispatches first. With no active run the queue
   * dispatches at once. Returns false when the run is not a plain queued run.
   */
  async promoteToSteer(input: {
    readonly target: BotPumpTarget;
    readonly runId: string;
    readonly expectedStopGeneration?: number;
  }): Promise<boolean> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    this.rememberTarget(input.target);
    return this.withConversationLock(input.target.conversationId, async () => {
      this.flushPendingCancelledPreparations(input.target.conversationId);
      this.flushPendingSteerConfirmations(input.target.conversationId);
      if (
        input.expectedStopGeneration !== undefined &&
        this.stopGeneration(input.target.conversationId) !==
          input.expectedStopGeneration
      ) {
        throw new BotDomainError(
          'SESSION_ENDED',
          'Stopped by the user before the message started.',
        );
      }
      const snapshot = this.findConversationOrThrow(input.target);
      const queued = snapshot.queued.find((run) => run.id === input.runId);
      // A released steer run (steer_pending = 0, steers_run_id kept) is a
      // plain queued run again and may be promoted.
      if (
        queued === undefined ||
        queued.steerPending === true ||
        this.pendingSteerRejections.has(queued.id)
      ) {
        return false;
      }
      if (snapshot.conversation.rolloverToken !== null) {
        throw new BotDomainError(
          'BOT_ROLLOVER_IN_PROGRESS',
          'Bot conversation rollover is in progress.',
        );
      }

      const activeRun = snapshot.activeRun;
      if (activeRun === null) {
        // Idle queue: claim the requested run itself, never the queue head.
        const dispatched = await this.dispatchLocked(input.target, true, {
          runId: input.runId,
          fallBackToHead: false,
        });
        // Promoted only when the host accepted its start or send; the run
        // may already have ended. Withdrawn, refused or stopped is false.
        return dispatched.has(input.runId);
      }

      this.assertActiveRunOwnedByHost(activeRun);
      const sessionId =
        activeRun.sessionId ?? snapshot.activeLink?.sessionId ?? null;
      if (sessionId === null) {
        throw new BotDomainError(
          'BOT_ACTIVE_WORK',
          'Cannot steer active run before session is bound.',
        );
      }

      let reserved;
      try {
        reserved = this.deps.runRepository.reserveQueuedSteer({
          conversationId: input.target.conversationId,
          runId: input.runId,
          targetRunId: activeRun.id,
        });
      } catch (error: unknown) {
        mapRunRepoError(error);
      }
      if (!reserved.reserved) return false;

      const dispatched = await this.interruptForSteer({
        target: input.target,
        activeRun,
        sessionId,
        steerRunId: input.runId,
        rejectReservation: () => this.revertPromotedSteer(input.runId),
        sendFirst: true,
      });
      return dispatched.has(input.runId);
    });
  }

  /**
   * Interrupts the active turn for a durable steer reservation, confirms the
   * steer, and dispatches the reservation. Runs under the conversation lock.
   * `rejectReservation` undoes the reservation when the interrupt fails while
   * the target is still active; it returns false when that write failed.
   * Returns the ids of the runs whose start or send the host accepted.
   */
  private async interruptForSteer(input: {
    readonly target: BotPumpTarget;
    readonly activeRun: StoredBotRun;
    readonly sessionId: string;
    readonly steerRunId: string;
    readonly rejectReservation: () => boolean;
    /**
     * "Send now" of a queued run: when the target settles during the
     * interrupt, the run is still claimed ahead of the queue order.
     */
    readonly sendFirst?: boolean;
  }): Promise<ReadonlySet<string>> {
    const activeRun = input.activeRun;
    const sessionId = input.sessionId;
    const steerRunId = input.steerRunId;
    this.steeringReservations.set(activeRun.id, steerRunId);
    let interrupted = false;
    try {
      interrupted = await this.safeInterruptTurn(sessionId);
    } finally {
      if (!interrupted) {
        this.steeringReservations.delete(activeRun.id);
      }
    }
    if (!interrupted) {
      let latest: BotConversationSnapshot;
      try {
        latest = this.findConversationOrThrow(input.target);
      } catch (readError: unknown) {
        // degradation-audit: reported — logged; rejects unconfirmed steer reservation before propagating read failure
        logInternalBotFailure(
          this.deps.logger,
          'Failed to re-read conversation after unconfirmed interrupt',
          readError,
        );
        const committed = input.rejectReservation();
        if (!committed) {
          throw new BotDomainError(
            'PERSISTENCE_UNAVAILABLE',
            'Failed to interrupt the active turn and could not persist rejection.',
          );
        }
        mapRunRepoError(readError);
      }
      if (latest.activeRun?.id === activeRun.id) {
        const committed = input.rejectReservation();
        if (!committed) {
          throw new BotDomainError(
            'PERSISTENCE_UNAVAILABLE',
            'Failed to interrupt the active turn and could not persist rejection.',
          );
        }
        throw new BotDomainError(
          'BOT_ACTIVE_WORK',
          'Failed to interrupt the active turn.',
        );
      }
      // Active run settled concurrently during interrupt; dispatch reservation
      // unless this host already marked it for rejection.
      if (this.pendingSteerRejections.has(steerRunId)) {
        if (!this.tryCommitPendingSteerRejection(steerRunId)) {
          throw new BotDomainError(
            'PERSISTENCE_UNAVAILABLE',
            'Failed to interrupt the active turn and could not persist rejection.',
          );
        }
        return new Set();
      }
      this.releaseSteerPendingSafely(steerRunId);
      return this.dispatchLocked(
        input.target,
        true,
        input.sendFirst === true
          ? { runId: steerRunId, fallBackToHead: true }
          : undefined,
      );
    }

    try {
      if (this.isStoppingConversation(input.target.conversationId)) {
        this.deps.runRepository.settleRun({
          runId: activeRun.id,
          state: 'stopped',
        });
      } else {
        try {
          this.deps.runRepository.confirmSteer({
            targetRunId: activeRun.id,
            steerRunId,
          });
          this.pendingSteerConfirmations.delete(steerRunId);
        } catch (error: unknown) {
          if (!(
            error instanceof BotRunRepositoryError &&
            (error.code === 'conflict' || error.code === 'not-found')
          )) {
            this.pendingSteerConfirmations.set(steerRunId, {
              conversationId: input.target.conversationId,
              targetRunId: activeRun.id,
            });
          }
          mapRunRepoError(error);
        }
      }
    } finally {
      this.steeringReservations.delete(activeRun.id);
    }

    // The target can settle completed or failed while the interrupt is
    // awaited; confirmSteer then only releases the reservation and the queue
    // order no longer puts it first, so "send now" names the run.
    return this.dispatchLocked(
      input.target,
      true,
      input.sendFirst === true
        ? { runId: steerRunId, fallBackToHead: true }
        : undefined,
    );
  }

  /**
   * Cancels the queue of a delegation whose run did not complete. Only a
   * completed run dispatches the next one, so these follow-ups would hold a
   * delegation slot for ever. The queue of a direct conversation stays: its
   * user can continue it. A stop in progress cancels and returns the queue.
   */
  cancelDelegationQueue(conversationId: string): void {
    if (this.isStoppingConversation(conversationId)) return;
    const { runRepository } = this.deps;
    try {
      if (
        runRepository.findConversationById(conversationId)?.conversation
          .kind !== 'delegation'
      ) {
        return;
      }
      this.clearPendingSteerState(
        runRepository.cancelQueued(conversationId),
        conversationId,
      );
    } catch (error: unknown) {
      // degradation-audit: reported — logged; a stop or the reconcile of the next start cancels the queue
      logInternalBotFailure(
        this.deps.logger,
        'Failed to cancel the queue of a delegated bot task',
        error,
      );
    }
  }

  async stop(target: BotPumpTarget): Promise<{
    readonly stoppedRunId: string | null;
    readonly cancelled: StoredBotRun[];
  }> {
    this.rememberTarget(target);
    this.stopGenerations.set(
      target.conversationId,
      this.stopGeneration(target.conversationId) + 1,
    );
    this.stoppingConversationCounts.set(
      target.conversationId,
      (this.stoppingConversationCounts.get(target.conversationId) ?? 0) + 1,
    );
    const abortedPrep =
      this.inFlightPreparations.get(target.conversationId) ?? null;
    if (abortedPrep !== null) {
      this.stoppingRunIds.add(abortedPrep.runId);
      abortedPrep.controller.abort();
    }
    try {
      return await this.withConversationLock(
        target.conversationId,
        async () => {
          const snapshot = this.findConversationOrThrow(target);
          const activeRun = snapshot.activeRun;
          if (activeRun === null) {
            this.clearPendingCancelledPreparationsForConversation(
              target.conversationId,
            );
            const cancelled = this.deps.runRepository.cancelQueued(
              target.conversationId,
            );
            this.clearPendingSteerState(cancelled, target.conversationId);
            let stoppedRunId: string | null = null;
            if (
              abortedPrep !== null &&
              abortedPrep.settledStopped &&
              !abortedPrep.stoppedRunIdClaimed
            ) {
              abortedPrep.stoppedRunIdClaimed = true;
              stoppedRunId = abortedPrep.runId;
            }
            return { stoppedRunId, cancelled };
          }
          if (this.pendingCancelledPreparations.has(activeRun.id)) {
            const outcome = this.tryCommitCancelledPreparation(activeRun.id);
            if (outcome === 'failed') {
              throw new BotDomainError(
                'PERSISTENCE_UNAVAILABLE',
                'Bot storage is unavailable while stopping the active run.',
              );
            }
            if (abortedPrep !== null && abortedPrep.runId === activeRun.id) {
              abortedPrep.settledStopped = outcome === 'stopped';
              abortedPrep.stoppedRunIdClaimed = true;
            }
            this.clearPendingCancelledPreparationsForConversation(
              target.conversationId,
            );
            const cancelled = this.deps.runRepository.cancelQueued(
              target.conversationId,
            );
            this.clearPendingSteerState(cancelled, target.conversationId);
            return {
              stoppedRunId: outcome === 'stopped' ? activeRun.id : null,
              cancelled,
            };
          }

          // Check host ownership BEFORE mutating the queue or settling the run.
          this.assertActiveRunOwnedByHost(activeRun);

          const sessionId =
            activeRun.sessionId ?? snapshot.activeLink?.sessionId ?? null;
          const tabId = snapshot.activeLink?.tabId ?? null;

          this.stoppingRunIds.add(activeRun.id);
          try {
            const confirmed = await this.confirmStopInterruption(
              target,
              sessionId,
              tabId,
            );
            if (!confirmed) {
              throw new BotDomainError(
                'BOT_ACTIVE_WORK',
                'Failed to interrupt the active turn.',
              );
            }

            this.deps.runRepository.settleRun({
              runId: activeRun.id,
              state: 'stopped',
            });
            const cancelled = this.deps.runRepository.cancelQueued(
              target.conversationId,
            );
            this.clearPendingSteerState(cancelled, target.conversationId);
            return {
              stoppedRunId: activeRun.id,
              cancelled,
            };
          } finally {
            this.stoppingRunIds.delete(activeRun.id);
          }
        },
      );
    } finally {
      const remaining =
        (this.stoppingConversationCounts.get(target.conversationId) ?? 1) - 1;
      if (remaining <= 0) {
        this.stoppingConversationCounts.delete(target.conversationId);
        if (abortedPrep !== null) {
          this.stoppingRunIds.delete(abortedPrep.runId);
        }
      } else {
        this.stoppingConversationCounts.set(target.conversationId, remaining);
      }
    }
  }

  /**
   * Settles the active run as failed without a confirmed interrupt and cancels
   * the queue. Only for a run that {@link stop} could not stop. Returns false
   * when nothing was active or queued.
   */
  async failActiveRun(
    { conversationId }: BotPumpTarget,
    error: string,
  ): Promise<boolean> {
    return this.withConversationLock(conversationId, async () => {
      const { runRepository } = this.deps;
      const activeRun =
        runRepository.findConversationById(conversationId)?.activeRun ?? null;
      let settled = false;
      if (activeRun !== null) {
        this.assertActiveRunOwnedByHost(activeRun);
        settled = runRepository.settleRun({
          runId: activeRun.id,
          state: 'failed',
          error,
        }).settled;
        this.clearPendingCancelledPreparationsForConversation(conversationId);
      }
      const cancelled = runRepository.cancelQueued(conversationId);
      this.clearPendingSteerState(cancelled, conversationId);
      return settled || cancelled.length > 0;
    });
  }

  dispose(): void {
    this.disposed = true;
    for (const prep of this.inFlightPreparations.values()) {
      prep.controller.abort();
    }
    this.inFlightPreparations.clear();
    this.steeringReservations.clear();
    this.stoppingConversationCounts.clear();
    this.stopGenerations.clear();
    this.stoppingRunIds.clear();
    this.rerunNeeded.clear();
    this.expectedRetirements.clear();
    this.retiredSessions.clear();
    this.pendingSteerRejections.clear();
    this.pendingSteerConfirmations.clear();
    this.pendingCancelledPreparations.clear();
  }

  stopGeneration(conversationId: string): number {
    return this.stopGenerations.get(conversationId) ?? 0;
  }

  isStoppingConversation(conversationId: string): boolean {
    return (this.stoppingConversationCounts.get(conversationId) ?? 0) > 0;
  }

  /**
   * Claims and dispatches queued runs while the conversation is idle. With
   * `promoted`, the first claim takes that run ahead of the queue order ("send
   * now"); when it is no longer eligible, `fallBackToHead` decides whether the
   * queue head runs instead or nothing is dispatched.
   */
  private async dispatchLocked(
    target: BotPumpTarget,
    propagateConfigError: boolean,
    promoted?: { readonly runId: string; readonly fallBackToHead: boolean },
  ): Promise<ReadonlySet<string>> {
    let promotedRunId = promoted?.runId;
    /** Runs whose start or send the host accepted in this call. */
    const dispatched = new Set<string>();
    while (!this.disposed) {
      this.rerunNeeded.delete(target.conversationId);
      if (this.isStoppingConversation(target.conversationId)) return dispatched;

      this.flushPendingSteerRejections();
      this.flushPendingSteerConfirmations(target.conversationId);
      this.flushPendingCancelledPreparations(target.conversationId);
      this.selfHealPendingSteers(target.conversationId);

      const snapshot = this.findConversationOrThrow(target);
      if (snapshot.activeRun !== null) return dispatched;
      if (snapshot.conversation.rolloverToken !== null) return dispatched;
      const eligibleQueued = snapshot.queued.filter(
        (run) =>
          run.steerPending !== true && !this.pendingSteerRejections.has(run.id),
      );
      if (eligibleQueued.length === 0) return dispatched;
      if (
        promotedRunId !== undefined &&
        !eligibleQueued.some((run) => run.id === promotedRunId)
      ) {
        if (promoted?.fallBackToHead !== true) return dispatched;
        promotedRunId = undefined;
      }

      const prevRun = snapshot.activeLink
        ? this.deps.runRepository.activeOrLatestRun(snapshot.activeLink.id)
        : null;
      const headRunId = promotedRunId ?? eligibleQueued[0].id;
      const headIndex = snapshot.queued.findIndex(
        (run) => run.id === headRunId,
      );
      const hasNonPendingLocalRejectionAhead = snapshot.queued
        .slice(0, headIndex)
        .some(
          (run) =>
            run.steerPending !== true &&
            this.pendingSteerRejections.has(run.id),
        );
      const expectedRunId =
        promotedRunId === undefined && hasNonPendingLocalRejectionAhead
          ? headRunId
          : undefined;

      const callerCap = callerCapOf(snapshot.conversation);
      let resolved: ResolvedBotExecution;
      try {
        resolved = await this.deps.configResolver.resolveForClaim(
          target.botId,
          target.workspaceRoot,
          callerCap,
        );
      } catch (error: unknown) {
        const errorCode =
          error instanceof BotDomainError
            ? error.code
            : 'BOT_POLICY_UNAVAILABLE';
        this.failQueuedHeadSafely(target.conversationId, headRunId, errorCode);
        if (propagateConfigError) throw error;
        logInternalBotFailure(
          this.deps.logger,
          'Pump halted due to config resolution error',
          error,
        );
        return dispatched;
      }

      if (this.isStoppingConversation(target.conversationId)) return dispatched;

      let retiredForRevision = false;
      const revisionChanged =
        prevRun?.revision !== null &&
        prevRun?.revision !== undefined &&
        prevRun.revision !== resolved.bot.revision;
      const transitioningFromSummaryOnly =
        prevRun?.config?.policy.noTools === true &&
        resolved.config.policy.noTools !== true;
      if (
        snapshot.activeLink?.sessionId !== null &&
        snapshot.activeLink?.sessionId !== undefined &&
        (revisionChanged || transitioningFromSummaryOnly)
      ) {
        await this.retireForRevisionFenced(
          snapshot.activeLink.tabId,
          snapshot.activeLink.sessionId,
        );
        retiredForRevision = true;
        if (this.isStoppingConversation(target.conversationId))
          return dispatched;
      }

      if (this.callerCapChanged(target, callerCap)) continue;
      let claimResult = this.claimNextRun(
        target,
        snapshot,
        resolved,
        expectedRunId,
        promotedRunId,
      );
      if (
        claimResult.status === 'refused' &&
        claimResult.reason === 'stale-revision'
      ) {
        try {
          resolved = await this.deps.configResolver.resolveForClaim(
            target.botId,
            target.workspaceRoot,
            callerCap,
          );
        } catch (error: unknown) {
          const errorCode =
            error instanceof BotDomainError
              ? error.code
              : 'BOT_POLICY_UNAVAILABLE';
          this.failQueuedHeadSafely(
            target.conversationId,
            headRunId,
            errorCode,
          );
          if (propagateConfigError) throw error;
          logInternalBotFailure(
            this.deps.logger,
            'Pump halted on stale-revision re-resolve error',
            error,
          );
          return dispatched;
        }
        if (this.isStoppingConversation(target.conversationId))
          return dispatched;
        if (
          !retiredForRevision &&
          snapshot.activeLink?.sessionId !== null &&
          snapshot.activeLink?.sessionId !== undefined &&
          prevRun?.revision !== null &&
          prevRun?.revision !== undefined &&
          prevRun.revision !== resolved.bot.revision
        ) {
          await this.retireForRevisionFenced(
            snapshot.activeLink.tabId,
            snapshot.activeLink.sessionId,
          );
          if (this.isStoppingConversation(target.conversationId))
            return dispatched;
        }
        if (this.callerCapChanged(target, callerCap)) continue;
        claimResult = this.claimNextRun(
          target,
          snapshot,
          resolved,
          expectedRunId,
          promotedRunId,
        );
      }

      if (
        claimResult.status === 'empty' &&
        promotedRunId !== undefined &&
        promoted?.fallBackToHead === true
      ) {
        // The promoted run left the queue while the claim resolved (e.g. a
        // withdraw, which takes no conversation lock): claim the head instead
        // so the queue does not stall.
        promotedRunId = undefined;
        continue;
      }
      if (
        claimResult.status === 'empty' ||
        claimResult.status === 'lost-claim'
      ) {
        return dispatched;
      }
      if (claimResult.status === 'refused') {
        if (claimResult.reason === 'stale-revision') {
          if (propagateConfigError) {
            throw new BotDomainError(
              'BOT_REVISION_CONFLICT',
              'Bot definition changed while claiming run.',
            );
          }
          this.deps.logger?.debug(
            'Pump stopped after repeated stale-revision claim refusal.',
          );
          return dispatched;
        }
        const currentHeadId =
          promotedRunId ??
          this.findConversationOrThrow(target).queued.find(
            (run) =>
              run.steerPending !== true &&
              !this.pendingSteerRejections.has(run.id),
          )?.id ??
          headRunId;
        this.failQueuedHeadSafely(
          target.conversationId,
          currentHeadId,
          'BOT_DISABLED',
        );
        if (propagateConfigError) {
          throw new BotDomainError('BOT_DISABLED', 'Bot is disabled.');
        }
        this.deps.logger?.debug(
          'Pump stopped due to bot-disabled claim refusal.',
        );
        return dispatched;
      }

      const claimed = claimResult;
      // The promotion applies to the first claim only.
      promotedRunId = undefined;
      const systemPrompt = buildBotSystemPrompt({
        botName: resolved.bot.name,
        instructions: resolved.bot.instructions,
        skills: resolved.bot.skills,
        handoffSummary: claimed.link.handoffSummary,
      });

      const prepAbort = new AbortController();
      const prepEntry = {
        runId: claimed.run.id,
        controller: prepAbort,
        settledStopped: false,
        stoppedRunIdClaimed: false,
      };
      this.inFlightPreparations.set(target.conversationId, prepEntry);
      if (this.isStoppingConversation(target.conversationId)) {
        prepAbort.abort();
      }
      this.dispatchingRunIds.add(claimed.run.id);
      let failed = false;
      try {
        const revision = claimed.run.revision ?? resolved.bot.revision;
        if (claimed.link.sessionId === null) {
          const outcome = prepAbort.signal.aborted
            ? {
                started: false as const,
                code: 'SESSION_ENDED' as const,
                reason: 'Bot session start was cancelled.',
                confirmedNotDelivered: true,
              }
            : await safeStartBotSession(
                this.deps.sessionHost,
                {
                  botId: resolved.bot.id,
                  botName: resolved.bot.name,
                  botRevision: revision,
                  conversationId: target.conversationId,
                  linkId: claimed.link.id,
                  tabId: claimed.link.tabId,
                  workspaceRoot: resolved.workspaceRoot,
                  runId: claimed.run.id,
                  prompt: claimed.run.prompt,
                  ...hostAttachments(claimed.attachments),
                  systemPrompt,
                  config: resolved.config,
                  signal: prepAbort.signal,
                },
                this.deps.logger,
              );
          if (!outcome.started) {
            this.settleFailedOrCancelledDispatch(
              target.conversationId,
              claimed.run.id,
              null,
              prepEntry,
              prepAbort.signal.aborted,
              outcome.confirmedNotDelivered === true,
              outcome.code,
            );
            failed = true;
          } else {
            if (outcome.sessionId) {
              this.deps.runRepository.bindSession(
                claimed.link.tabId,
                outcome.sessionId,
              );
            }
            dispatched.add(claimed.run.id);
            this.markRunningIfStillStarting(claimed.link.id, claimed.run.id);
          }
        } else {
          const outcome = prepAbort.signal.aborted
            ? {
                sent: false as const,
                code: 'SESSION_ENDED' as const,
                reason: 'Bot session continuation was cancelled.',
                confirmedNotDelivered: true,
              }
            : await safeSendBotTurn(
                this.deps.sessionHost,
                {
                  botId: resolved.bot.id,
                  botName: resolved.bot.name,
                  botRevision: revision,
                  conversationId: target.conversationId,
                  linkId: claimed.link.id,
                  tabId: claimed.link.tabId,
                  sessionId: claimed.link.sessionId,
                  workspaceRoot: resolved.workspaceRoot,
                  runId: claimed.run.id,
                  prompt: claimed.run.prompt,
                  ...hostAttachments(claimed.attachments),
                  systemPrompt,
                  config: resolved.config,
                  signal: prepAbort.signal,
                },
                this.deps.logger,
              );
          if (!outcome.sent) {
            this.settleFailedOrCancelledDispatch(
              target.conversationId,
              claimed.run.id,
              claimed.link.sessionId,
              prepEntry,
              prepAbort.signal.aborted,
              outcome.confirmedNotDelivered === true,
              outcome.code,
            );
            failed = true;
          } else {
            dispatched.add(claimed.run.id);
            this.markRunningIfStillStarting(claimed.link.id, claimed.run.id);
          }
        }
      } finally {
        if (
          this.inFlightPreparations.get(target.conversationId) === prepEntry
        ) {
          this.inFlightPreparations.delete(target.conversationId);
        }
        this.dispatchingRunIds.delete(claimed.run.id);
      }

      if (failed || this.isStoppingConversation(target.conversationId))
        return dispatched;
      if (!this.rerunNeeded.has(target.conversationId)) return dispatched;
    }
    return dispatched;
  }

  /**
   * True when a stricter cap was stored while the configuration was resolved.
   * The run must then resolve again: its claimed configuration is immutable.
   */
  private callerCapChanged(
    target: BotPumpTarget,
    used: BotCallerCap | null,
  ): boolean {
    if (used === null) return false;
    const stored = callerCapOf(
      this.findConversationOrThrow(target).conversation,
    );
    return JSON.stringify(stored) !== JSON.stringify(used);
  }

  private claimNextRun(
    target: BotPumpTarget,
    snapshot: BotConversationSnapshot,
    resolved: ResolvedBotExecution,
    expectedRunId?: string,
    promotedRunId?: string,
  ): ClaimNextBotRunResult {
    this.flushPendingSteerRejections();
    const namedRunId = expectedRunId ?? promotedRunId;
    if (
      namedRunId !== undefined &&
      this.pendingSteerRejections.has(namedRunId)
    ) {
      return { status: 'empty' };
    }
    const identity = this.deps.hostIdentity();
    try {
      return this.deps.runRepository.claimNext({
        conversationId: target.conversationId,
        expectedRevision: resolved.bot.revision,
        botRevision: resolved.bot.revision,
        botName: resolved.bot.name,
        config: resolved.config,
        hostPid: identity.pid,
        hostStartedAt: identity.startedAt,
        ...(expectedRunId !== undefined ? { expectedRunId } : {}),
        ...(promotedRunId !== undefined ? { promotedRunId } : {}),
        ...(snapshot.activeLink === null
          ? {
              initialTabId: this.deps.newId(),
              initialLinkId: this.deps.newId(),
            }
          : { linkId: snapshot.activeLink.id }),
      });
    } catch (error: unknown) {
      if (
        error instanceof BotRunRepositoryError &&
        (error.code === 'active-work' || error.code === 'rollover-in-progress')
      ) {
        return { status: 'lost-claim', reason: error.code };
      }
      mapRunRepoError(error);
    }
  }

  private async retireForRevisionFenced(
    tabId: string,
    sessionId: string,
  ): Promise<void> {
    const retirementId = this.deps.newId();
    this.recordExpectedRetirement(retirementId, sessionId);
    await this.deps.sessionHost.retireForRevision(
      tabId,
      sessionId,
      retirementId,
    );
  }

  private recordExpectedRetirement(
    retirementId: string,
    sessionId: string,
  ): void {
    if (this.expectedRetirements.size >= MAX_FENCED_RETIREMENTS) {
      const oldest = this.expectedRetirements.values().next().value;
      if (oldest !== undefined) this.expectedRetirements.delete(oldest);
    }
    if (this.retiredSessions.size >= MAX_FENCED_RETIREMENTS) {
      const oldest = this.retiredSessions.values().next().value;
      if (oldest !== undefined) this.retiredSessions.delete(oldest);
    }
    this.expectedRetirements.add(retirementId);
    this.retiredSessions.add(sessionId);
  }

  private assertActiveRunOwnedByHost(activeRun: StoredBotRun): void {
    const identity = this.deps.hostIdentity();
    if (
      activeRun.hostPid !== identity.pid ||
      activeRun.hostStartedAt !== identity.startedAt
    ) {
      throw new BotDomainError(
        'BOT_SESSION_OWNED',
        'Active bot run is owned by another host process.',
      );
    }
  }

  private async confirmStopInterruption(
    target: BotPumpTarget,
    sessionId: string | null,
    tabId: string | null,
  ): Promise<boolean> {
    if (sessionId !== null) {
      return this.safeInterruptTurn(sessionId);
    }
    if (tabId === null) return false;
    const retired = await this.safeRetireUnbound(tabId);
    if (!retired) return false;
    // If session-bound arrived concurrently before/during retirement, interrupt it too.
    const latest = this.findConversationOrThrow(target);
    const boundSessionId =
      latest.activeRun?.sessionId ?? latest.activeLink?.sessionId ?? null;
    if (boundSessionId !== null) {
      return this.safeInterruptTurn(boundSessionId);
    }
    return true;
  }

  private async safeInterruptTurn(sessionId: string): Promise<boolean> {
    try {
      return await this.deps.sessionHost.interruptTurn(sessionId);
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the interrupt is unconfirmed
      logInternalBotFailure(
        this.deps.logger,
        'Failed to interrupt turn',
        error,
      );
      return false;
    }
  }

  private async safeRetireUnbound(
    tabId: string,
    mode?: 'idle',
  ): Promise<boolean> {
    try {
      if (this.deps.sessionHost.retireUnboundSession) {
        return await this.deps.sessionHost.retireUnboundSession(tabId, mode);
      }
      return await this.deps.sessionHost.interruptTurn(tabId);
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the retirement is unconfirmed
      logInternalBotFailure(
        this.deps.logger,
        'Failed to retire unbound session',
        error,
      );
      return false;
    }
  }

  private enqueueSteerSafely(input: {
    readonly conversationId: string;
    readonly clientMessageId: string;
    readonly source: BotRunSource;
    readonly channel?: BotRunChannel | null;
    readonly prompt: string;
    readonly attachments?: Partial<BotRunAttachments>;
    readonly steersRunId: string | null;
  }) {
    try {
      return this.deps.runRepository.enqueue({
        conversationId: input.conversationId,
        queueOwner: this.deps.hostIdentity(),
        clientMessageId: input.clientMessageId,
        mode: 'queue',
        source: input.source,
        channel: input.channel ?? null,
        prompt: input.prompt,
        ...(input.attachments ? { attachments: input.attachments } : {}),
        steersRunId: input.steersRunId,
      });
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
  }

  private releaseSteerPendingSafely(runId: string): void {
    try {
      this.deps.runRepository.releaseSteerPending(runId);
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
  }

  private rejectFailedSteerReservation(runId: string): boolean {
    this.pendingSteerRejections.add(runId);
    for (let attempt = 0; attempt < MAX_STEER_REJECTION_ATTEMPTS; attempt++) {
      if (this.tryCommitPendingSteerRejection(runId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Undoes a promotion whose interrupt failed: the run goes back to a plain
   * queued run. A failed write is logged; the reservation then self-heals once
   * the target run settles, so the run is never lost.
   */
  private revertPromotedSteer(runId: string): boolean {
    try {
      this.deps.runRepository.revertSteerReservation(runId);
    } catch (error: unknown) {
      // degradation-audit: reported — logged; selfHealPendingSteers releases the reservation after the target settles
      logInternalBotFailure(
        this.deps.logger,
        'Failed to revert a promoted steer reservation',
        error,
      );
    }
    return true;
  }

  private tryCommitPendingSteerRejection(runId: string): boolean {
    try {
      this.deps.runRepository.failQueuedRun(runId, 'BOT_ACTIVE_WORK');
      this.pendingSteerRejections.delete(runId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false keeps runId in pendingSteerRejections and surfaces PERSISTENCE_UNAVAILABLE
      if (
        error instanceof BotRunRepositoryError &&
        (error.code === 'conflict' || error.code === 'not-found')
      ) {
        this.pendingSteerRejections.delete(runId);
        return true;
      }
      logInternalBotFailure(
        this.deps.logger,
        'Failed to persist steer rejection on queued run',
        error,
      );
      return false;
    }
  }

  private flushPendingSteerRejections(): void {
    for (const runId of [...this.pendingSteerRejections]) {
      this.tryCommitPendingSteerRejection(runId);
    }
  }

  private clearPendingSteerState(
    runs: readonly StoredBotRun[],
    conversationId: string,
  ): void {
    for (const run of runs) {
      this.pendingSteerRejections.delete(run.id);
      this.pendingSteerConfirmations.delete(run.id);
    }
    for (const [steerRunId, entry] of [...this.pendingSteerConfirmations]) {
      if (entry.conversationId === conversationId) {
        this.pendingSteerConfirmations.delete(steerRunId);
      }
    }
  }

  private tryCommitPendingSteerConfirmation(steerRunId: string): boolean {
    const entry = this.pendingSteerConfirmations.get(steerRunId);
    if (!entry) return true;
    try {
      this.deps.runRepository.confirmSteer({
        targetRunId: entry.targetRunId,
        steerRunId,
      });
      this.pendingSteerConfirmations.delete(steerRunId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — conflict/not-found clears stale entry; transient failure stays queued for retry
      if (
        error instanceof BotRunRepositoryError &&
        (error.code === 'conflict' || error.code === 'not-found')
      ) {
        this.pendingSteerConfirmations.delete(steerRunId);
        return true;
      }
      logInternalBotFailure(
        this.deps.logger,
        'Failed to confirm pending steer',
        error,
      );
      return false;
    }
  }

  private flushPendingSteerConfirmations(conversationId: string): void {
    for (const [steerRunId, entry] of [...this.pendingSteerConfirmations]) {
      if (entry.conversationId !== conversationId) continue;
      this.tryCommitPendingSteerConfirmation(steerRunId);
    }
  }

  private isSteerReservationInFlight(steerRunId: string): boolean {
    for (const reservationId of this.steeringReservations.values()) {
      if (reservationId === steerRunId) return true;
    }
    return false;
  }

  private canSelfHealPendingSteer(
    steerRun: StoredBotRun,
    targetRun: StoredBotRun | null,
  ): boolean {
    if (steerRun.state !== 'queued' || steerRun.steerPending !== true) {
      return false;
    }
    if (this.pendingSteerRejections.has(steerRun.id)) {
      return false;
    }
    if (this.isSteerReservationInFlight(steerRun.id)) {
      return false;
    }
    if (targetRun === null) {
      return false;
    }
    if (
      targetRun.state === 'queued' ||
      targetRun.state === 'starting' ||
      targetRun.state === 'running'
    ) {
      return false;
    }
    const identity = this.deps.hostIdentity();
    return (
      targetRun.hostPid === identity.pid &&
      targetRun.hostStartedAt === identity.startedAt
    );
  }

  private selfHealPendingSteers(conversationId: string): void {
    const pendingSteers = this.deps.runRepository.listPendingSteerRuns();
    for (const { steerRun, targetRun } of pendingSteers) {
      if (steerRun.conversationId !== conversationId) continue;
      if (!this.canSelfHealPendingSteer(steerRun, targetRun)) continue;
      this.releaseSteerPendingSafely(steerRun.id);
    }
  }

  private failQueuedHeadSafely(
    conversationId: string,
    runId: string,
    errorCode: string,
  ): void {
    try {
      this.deps.runRepository.failQueuedRun(runId, errorCode);
    } catch (error: unknown) {
      logInternalBotFailure(
        this.deps.logger,
        'Failed to record dispatch refusal on queued head run',
        error,
      );
    }
    this.cancelDelegationQueue(conversationId);
  }

  private settleFailedOrCancelledDispatch(
    conversationId: string,
    runId: string,
    sessionId: string | null,
    prep: { settledStopped: boolean },
    aborted: boolean,
    confirmedNotDelivered: boolean,
    errorCode: string,
  ): void {
    if (aborted && confirmedNotDelivered) {
      this.pendingCancelledPreparations.set(runId, conversationId);
      if (this.tryCommitCancelledPreparation(runId) === 'stopped') {
        prep.settledStopped = true;
      }
      return;
    }
    if (
      aborted &&
      !confirmedNotDelivered &&
      sessionId !== null &&
      this.isStoppingConversation(conversationId)
    ) {
      // Delivery is uncertain on an existing session while Stop holds the waiter:
      // leave the row `starting` so `stop()` interrupts the session and settles
      // `stopped` without clearing `started_at`.
      return;
    }
    this.deps.runRepository.settleRun({
      runId,
      state: aborted ? 'stopped' : 'failed',
      error: aborted ? null : errorCode,
    });
    if (aborted) {
      prep.settledStopped = true;
    } else {
      this.cancelDelegationQueue(conversationId);
    }
  }

  private tryCommitCancelledPreparation(
    runId: string,
  ): 'stopped' | 'already-terminal' | 'failed' {
    try {
      const settled = this.deps.runRepository.settleRun({
        runId,
        state: 'stopped',
        error: null,
        clearStartedAt: true,
      });
      this.pendingCancelledPreparations.delete(runId);
      return settled.run.state === 'stopped' ? 'stopped' : 'already-terminal';
    } catch (error: unknown) {
      // degradation-audit: reported — logged; runId stays in pendingCancelledPreparations until settlement succeeds
      if (
        error instanceof BotRunRepositoryError &&
        (error.code === 'conflict' || error.code === 'not-found')
      ) {
        this.pendingCancelledPreparations.delete(runId);
        return 'already-terminal';
      }
      logInternalBotFailure(
        this.deps.logger,
        'Failed to settle cancelled bot preparation as stopped',
        error,
      );
      return 'failed';
    }
  }

  private flushPendingCancelledPreparations(conversationId: string): void {
    for (const [runId, convId] of [...this.pendingCancelledPreparations]) {
      if (convId === conversationId) {
        this.tryCommitCancelledPreparation(runId);
      }
    }
  }

  private clearPendingCancelledPreparationsForConversation(
    conversationId: string,
  ): void {
    for (const [runId, convId] of [...this.pendingCancelledPreparations]) {
      if (convId === conversationId) {
        this.pendingCancelledPreparations.delete(runId);
      }
    }
  }

  private markRunningIfStillStarting(linkId: string, runId: string): void {
    const latest = this.deps.runRepository.activeOrLatestRun(linkId);
    if (latest?.id === runId && latest.state === 'starting') {
      this.deps.runRepository.markRunning(runId);
    }
  }

  private findConversationOrThrow(
    target: BotPumpTarget,
  ): BotConversationSnapshot {
    const snapshot = this.deps.runRepository.findConversationById(
      target.conversationId,
    );
    if (!snapshot) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot conversation not found.');
    }
    return snapshot;
  }

  private async withConversationLock<T>(
    conversationId: string,
    fn: () => Promise<T>,
  ): Promise<T> {
    const previous = this.locks.get(conversationId) ?? Promise.resolve();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = previous.then(() => gate);
    this.locks.set(conversationId, chained);
    await previous;
    try {
      return await fn();
    } finally {
      release?.();
      if (this.locks.get(conversationId) === chained) {
        this.locks.delete(conversationId);
      }
    }
  }
}
