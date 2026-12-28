import {
  BotRunRepositoryError,
  type BotConversationSnapshot,
} from '@ptah-extension/persistence-sqlite';
import type {
  BotRecord,
  BotsRolloverResult,
  BotResolvedConfig,
} from '@ptah-extension/shared';
import {
  logInternalBotFailure,
  sanitizePublicFailureReason,
} from './bot-error-sanitization';
import type { BotHostEvent } from './bot-ports';
import {
  ROLLOVER_KICKOFF_PROMPT,
  ROLLOVER_SUMMARY_MAX_CHARS,
  ROLLOVER_SUMMARY_PROMPT,
  ROLLOVER_SUMMARY_TIMEOUT_MS,
  ROLLOVER_TIMEOUT_MS,
  RolloverFailureError,
  awaitWithTimeout,
  createRolloverFlight,
  matchesSummaryHostEvent,
  raceAbortSignal,
  routeRolloverHostEvent,
  toSafeRolloverFailureReason,
  type ActiveRolloverFlight,
  type BotRolloverDependencies,
  type PendingRolloverCleanup,
  type PendingRolloverPreparation,
} from './bot-rollover-helpers';
import {
  buildBotSystemPrompt,
  mapRunRepoError,
  toToolFreeConfig,
  type ResolvedBotExecution,
} from './bot-run-config';
import { BotDomainError } from './bot-schema-upgrades';

export {
  ROLLOVER_SUMMARY_MAX_CHARS,
  ROLLOVER_SUMMARY_TIMEOUT_MS,
  ROLLOVER_TIMEOUT_MS,
  type BotRolloverDependencies,
};

/**
 * Coordinates manual session rollover: persisted tool-free summary run,
 * persisted candidate kickoff run, SDK binding, atomic promotion after the
 * kickoff turn settles, and safe rollback keeping the old link active.
 */
export class BotRolloverCoordinator {
  private readonly preparations = new Map<string, PendingRolloverPreparation>();
  private readonly flights = new Map<string, ActiveRolloverFlight>();
  private readonly pendingCleanups = new Map<string, PendingRolloverCleanup>();
  private readonly summarizeTimeoutMs: number;
  private readonly rolloverTimeoutMs: number;
  private readonly maxSummaryChars: number;
  private disposed = false;

  constructor(private readonly deps: BotRolloverDependencies) {
    this.summarizeTimeoutMs =
      deps.summarizeTimeoutMs ?? ROLLOVER_SUMMARY_TIMEOUT_MS;
    this.rolloverTimeoutMs = deps.rolloverTimeoutMs ?? ROLLOVER_TIMEOUT_MS;
    this.maxSummaryChars = deps.maxSummaryChars ?? ROLLOVER_SUMMARY_MAX_CHARS;
  }

  hasInFlight(
    conversationId: string,
    target?: { readonly botId: string; readonly workspaceRoot: string },
  ): boolean {
    if (
      this.flights.has(conversationId) ||
      this.pendingCleanups.has(conversationId)
    ) {
      return true;
    }
    return this.findPreparation(conversationId, target) !== undefined;
  }

  async rollover(
    botId: string,
    workspaceRoot: string,
  ): Promise<BotsRolloverResult> {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
    const authorizedRoot =
      await this.deps.configResolver.authorizeWorkspace(workspaceRoot);
    const prepKey = this.preparationKey(botId, authorizedRoot);
    const existing = this.deps.runRepository.findConversation(
      botId,
      authorizedRoot,
    );
    if (
      this.preparations.has(prepKey) ||
      (existing !== null &&
        (this.flights.has(existing.conversation.id) ||
          this.pendingCleanups.has(existing.conversation.id)))
    ) {
      throw new BotDomainError(
        'BOT_ROLLOVER_IN_PROGRESS',
        'A rollover is already in progress.',
      );
    }

    const preparation: PendingRolloverPreparation = {
      botId,
      workspaceRoot: authorizedRoot,
      conversationId: existing?.conversation.id ?? null,
      abortReason: null,
      abortListeners: new Set(),
    };
    this.preparations.set(prepKey, preparation);

    let resolved: ResolvedBotExecution;
    let initial: BotConversationSnapshot;
    let flight: ActiveRolloverFlight;
    let conversationId: string;
    let token: string;
    let activeLink: NonNullable<BotConversationSnapshot['activeLink']>;
    let activeSessionId: string;
    try {
      const rawResolve = this.deps.configResolver.resolveForClaim(
        botId,
        authorizedRoot,
      );
      void rawResolve.catch((err: unknown) => {
        logInternalBotFailure(
          this.deps.logger,
          'Initial rollover config resolution rejected after abort',
          err,
        );
      });
      try {
        resolved = await raceAbortSignal(preparation, rawResolve);
      } catch (error: unknown) {
        if (preparation.abortReason !== null) {
          return this.cancelledDuringPreparation(
            botId,
            authorizedRoot,
            existing,
            preparation.abortReason,
          );
        }
        throw error;
      }
      if (preparation.abortReason !== null) {
        return this.cancelledDuringPreparation(
          botId,
          authorizedRoot,
          existing,
          preparation.abortReason,
        );
      }

      try {
        initial = this.deps.runRepository.openConversation({
          botId: resolved.bot.id,
          workspaceRoot: resolved.workspaceRoot,
        });
      } catch (error: unknown) {
        mapRunRepoError(error);
      }
      conversationId = initial.conversation.id;
      if (preparation.abortReason !== null) {
        return {
          conversation: this.deps.toConversation(initial, resolved.bot),
          outcome: 'kept',
          reason: preparation.abortReason,
        };
      }
      if (initial.conversation.rolloverToken !== null) {
        throw new BotDomainError(
          'BOT_ROLLOVER_IN_PROGRESS',
          'A rollover is already in progress.',
        );
      }
      if (initial.activeRun !== null) {
        throw new BotDomainError(
          'BOT_ACTIVE_WORK',
          'Cannot roll over while a run is active.',
        );
      }
      if (!initial.activeLink || initial.activeLink.sessionId === null) {
        return {
          conversation: this.deps.toConversation(initial, resolved.bot),
          outcome: 'kept',
          reason: 'No active session to roll over.',
        };
      }
      activeLink = initial.activeLink;
      activeSessionId = initial.activeLink.sessionId;

      if (preparation.abortReason !== null) {
        return {
          conversation: this.deps.toConversation(initial, resolved.bot),
          outcome: 'kept',
          reason: preparation.abortReason,
        };
      }

      token = this.deps.newId();
      const owner = this.deps.hostIdentity();
      try {
        this.deps.runRepository.beginRollover(conversationId, token, {
          pid: owner.pid,
          startedAt: owner.startedAt,
        });
      } catch (error: unknown) {
        mapRunRepoError(error);
      }

      flight = createRolloverFlight(
        conversationId,
        token,
        activeSessionId,
        activeLink.tabId,
        this.rolloverTimeoutMs,
        (timedOut) => this.abortFlight(timedOut, 'Rollover timed out.'),
      );
      this.flights.set(conversationId, flight);
    } finally {
      if (this.preparations.get(prepKey) === preparation) {
        this.preparations.delete(prepKey);
      }
    }

    const owner = this.deps.hostIdentity();
    try {
      const prevRun = this.deps.runRepository.activeOrLatestRun(activeLink.id);
      if (
        prevRun?.revision !== null &&
        prevRun?.revision !== undefined &&
        prevRun.revision !== resolved.bot.revision
      ) {
        const rawRetire = this.deps.sessionHost.retireForRevision(
          activeLink.tabId,
          activeSessionId,
        );
        void rawRetire.catch((err: unknown) => {
          logInternalBotFailure(
            this.deps.logger,
            'Rollover revision retirement rejected after abort',
            err,
          );
        });
        await this.raceAbort(flight, rawRetire);
        if (flight.abortReason !== null) {
          return await this.failFlight(
            flight,
            resolved.bot,
            resolved.workspaceRoot,
            flight.abortReason,
          );
        }
      }

      const summaryConfig = toToolFreeConfig(resolved.config);
      const summaryRun = this.deps.runRepository.claimRolloverRun({
        conversationId,
        token,
        linkId: activeLink.id,
        prompt: ROLLOVER_SUMMARY_PROMPT,
        botRevision: resolved.bot.revision,
        botName: resolved.bot.name,
        config: summaryConfig,
        hostPid: owner.pid,
        hostStartedAt: owner.startedAt,
      });
      flight.summaryRunId = summaryRun.id;

      const summary = await this.runSummary(
        flight,
        resolved.bot,
        resolved.workspaceRoot,
        activeLink.id,
        activeLink.tabId,
        activeSessionId,
        activeLink.handoffSummary,
        summaryConfig,
        summaryRun.id,
      );
      this.settleRunSafely(summaryRun.id, 'completed');
      const handoffSummary = summary.slice(0, this.maxSummaryChars);

      if (flight.abortReason !== null) {
        return await this.failFlight(
          flight,
          resolved.bot,
          resolved.workspaceRoot,
          flight.abortReason,
        );
      }

      // Re-resolve live bot eligibility and revision before creating or
      // launching the candidate so edits/disables during summary cannot run
      // under a revoked policy.
      const rawKickoffResolve = this.deps.configResolver.resolveForClaim(
        resolved.bot.id,
        resolved.workspaceRoot,
      );
      void rawKickoffResolve.catch((err: unknown) => {
        logInternalBotFailure(
          this.deps.logger,
          'Kickoff rollover config resolution rejected after abort',
          err,
        );
      });
      const kickoffResolved = await this.raceAbort(flight, rawKickoffResolve);
      if (flight.abortReason !== null) {
        return await this.failFlight(
          flight,
          resolved.bot,
          resolved.workspaceRoot,
          flight.abortReason,
        );
      }
      if (kickoffResolved.bot.revision !== resolved.bot.revision) {
        throw new BotDomainError(
          'BOT_REVISION_CONFLICT',
          'Bot definition changed while rolling over.',
        );
      }

      const candidateTabId = this.deps.newId();
      const candidate = this.deps.runRepository.addCandidate({
        conversationId,
        token,
        tabId: candidateTabId,
        predecessorLinkId: activeLink.id,
        handoffSummary,
      });
      flight.candidateId = candidate.id;
      flight.candidateTabId = candidate.tabId;

      const kickoffRun = this.deps.runRepository.claimRolloverRun({
        conversationId,
        token,
        linkId: candidate.id,
        prompt: ROLLOVER_KICKOFF_PROMPT,
        botRevision: kickoffResolved.bot.revision,
        botName: kickoffResolved.bot.name,
        config: kickoffResolved.config,
        hostPid: owner.pid,
        hostStartedAt: owner.startedAt,
      });
      flight.kickoffRunId = kickoffRun.id;

      const candidatePrompt = buildBotSystemPrompt({
        botName: kickoffResolved.bot.name,
        instructions: kickoffResolved.bot.instructions,
        skills: kickoffResolved.bot.skills,
        handoffSummary,
      });

      const startPromise = this.deps.sessionHost.start({
        botId: kickoffResolved.bot.id,
        botName: kickoffResolved.bot.name,
        botRevision: kickoffResolved.bot.revision,
        conversationId,
        linkId: candidate.id,
        tabId: candidate.tabId,
        workspaceRoot: kickoffResolved.workspaceRoot,
        runId: kickoffRun.id,
        prompt: ROLLOVER_KICKOFF_PROMPT,
        systemPrompt: candidatePrompt,
        config: kickoffResolved.config,
        isRolloverKickoff: true,
        signal: flight.launchAbort.signal,
      });
      void startPromise.then(
        (res) => {
          if (
            (flight.abortReason !== null || flight.finished) &&
            res.started &&
            res.sessionId
          ) {
            void this.safeEndSession(res.sessionId);
          }
        },
        (err: unknown) => {
          logInternalBotFailure(
            this.deps.logger,
            'Candidate start rejected during rollover',
            err,
          );
        },
      );

      const startResult = await this.raceAbort(flight, startPromise);
      if (!startResult.started) {
        logInternalBotFailure(
          this.deps.logger,
          `Rollover candidate start failed (${startResult.code})`,
          startResult.reason,
        );
        this.settleRunSafely(kickoffRun.id, 'failed', startResult.code);
        return await this.failFlight(
          flight,
          resolved.bot,
          resolved.workspaceRoot,
          sanitizePublicFailureReason({
            code: startResult.code,
            message: startResult.reason,
            fallbackCode: startResult.code,
            fallbackMessage: 'Candidate session failed to start.',
          }),
        );
      }
      if (startResult.sessionId) {
        this.bindCandidateSession(flight, startResult.sessionId);
      }
      this.markRunningIfStillStarting(kickoffRun.id);

      await this.awaitCandidateTurn(flight);
      if (flight.abortReason !== null) {
        return await this.failFlight(
          flight,
          resolved.bot,
          resolved.workspaceRoot,
          flight.abortReason,
        );
      }
      if (flight.candidateSessionId === null) {
        return await this.failFlight(
          flight,
          resolved.bot,
          resolved.workspaceRoot,
          'Candidate session did not bind an SDK session id.',
        );
      }

      const kickoffSettled = this.deps.runRepository.settleRun({
        runId: kickoffRun.id,
        state: 'completed',
        error: null,
      });
      if (kickoffSettled.run.state !== 'completed') {
        throw new BotDomainError(
          'BOT_ACTIVE_WORK',
          'Rollover kickoff run did not complete.',
        );
      }
      this.deps.runRepository.commitRollover(
        conversationId,
        token,
        candidate.id,
      );
      this.finishFlight(flight);
    } catch (error: unknown) {
      logInternalBotFailure(
        this.deps.logger,
        'Rollover failed before commit',
        error,
      );
      const reason = toSafeRolloverFailureReason(flight, error);
      return await this.failFlight(
        flight,
        resolved.bot,
        resolved.workspaceRoot,
        reason,
      );
    }

    // Commit is final: never call failFlight, never end the promoted candidate
    // session, and never report 'kept' on post-commit queue/refresh errors.
    await this.safeEndSession(activeSessionId);
    try {
      await this.deps.onQueueReady(
        conversationId,
        resolved.bot.id,
        resolved.workspaceRoot,
      );
      const fresh = this.deps.runRepository.findConversation(
        resolved.bot.id,
        resolved.workspaceRoot,
      );
      if (!fresh) {
        throw new BotDomainError(
          'PERSISTENCE_UNAVAILABLE',
          'Conversation unavailable after rollover commit.',
        );
      }
      return {
        conversation: this.deps.toConversation(fresh, resolved.bot),
        outcome: 'rolled-over',
      };
    } catch (postCommitError: unknown) {
      logInternalBotFailure(
        this.deps.logger,
        'Post-commit rollover queue or refresh failed',
        postCommitError,
      );
      if (postCommitError instanceof BotDomainError) {
        throw postCommitError;
      }
      mapRunRepoError(postCommitError);
    }
  }

  onHostEvent(event: BotHostEvent): boolean {
    if (
      routeRolloverHostEvent(event, this.flights.values(), {
        bindCandidateSession: (flight, sessionId) =>
          this.bindCandidateSession(flight, sessionId),
        acknowledgeSummaryTerminal: (flight) =>
          this.acknowledgeSummaryTerminal(flight),
        abortFlight: (flight, reason) => this.abortFlight(flight, reason),
        settleRunSafely: (runId, state, error) =>
          this.settleRunSafely(runId, state, error),
        logger: this.deps.logger,
      })
    ) {
      return true;
    }

    if (event.type === 'session-bound') {
      return false;
    }
    for (const cleanup of [...this.pendingCleanups.values()]) {
      if (!matchesSummaryHostEvent(event, cleanup)) continue;
      cleanup.acknowledgedByEvent = true;
      const eventErrorCode =
        event.errorCode ??
        (event.type === 'session-ended' ? 'SESSION_ENDED' : null);
      if (eventErrorCode !== null) {
        cleanup.lastErrorCode = eventErrorCode;
      }
      if (cleanup.inProgress === null) {
        this.completePendingCleanup(cleanup, {
          fromBackgroundEvent: true,
          errorCode: cleanup.lastErrorCode,
        });
      }
      return true;
    }
    return false;
  }

  async cancel(
    conversationId: string,
    reason: string,
    target?: { readonly botId: string; readonly workspaceRoot: string },
  ): Promise<void> {
    const cleanReason = sanitizePublicFailureReason({
      message: reason,
      fallbackMessage: 'Stopped by user.',
    });
    const prep = this.findPreparation(conversationId, target);
    if (prep) {
      this.abortPreparation(prep, cleanReason);
    }

    const flight = this.flights.get(conversationId);
    if (flight) {
      flight.skipPumpOnStop = true;
      this.abortFlight(flight, cleanReason);
      await flight.donePromise;
      const pending = this.pendingCleanups.get(conversationId);
      if (pending) {
        pending.stopRequested = true;
        throw new BotDomainError(
          pending.acknowledgedByEvent
            ? 'PERSISTENCE_UNAVAILABLE'
            : 'BOT_ACTIVE_WORK',
          pending.acknowledgedByEvent
            ? 'Failed to release rollover ownership.'
            : 'Failed to interrupt the active turn.',
        );
      }
      return;
    }

    const pending = this.pendingCleanups.get(conversationId);
    if (!pending) return;
    pending.stopRequested = true;
    pending.reason = cleanReason;
    const confirmed = await this.retryPendingCleanup(pending);
    if (!confirmed) {
      throw new BotDomainError(
        pending.acknowledgedByEvent
          ? 'PERSISTENCE_UNAVAILABLE'
          : 'BOT_ACTIVE_WORK',
        pending.acknowledgedByEvent
          ? 'Failed to release rollover ownership.'
          : 'Failed to interrupt the active turn.',
      );
    }
  }

  dispose(): void {
    this.disposed = true;
    for (const prep of [...this.preparations.values()]) {
      this.abortPreparation(prep, 'Bot conversation service disposed.');
    }
    this.preparations.clear();
    for (const flight of this.flights.values()) {
      flight.skipPumpOnStop = true;
      this.abortFlight(flight, 'Bot conversation service disposed.');
    }
    this.flights.clear();
    this.pendingCleanups.clear();
  }

  private bindCandidateSession(
    flight: ActiveRolloverFlight,
    sessionId: string,
  ): void {
    if (flight.candidateTabId === null || flight.abortReason !== null) return;
    this.deps.runRepository.bindSession(flight.candidateTabId, sessionId);
    flight.candidateSessionId = sessionId;
  }

  private async runSummary(
    flight: ActiveRolloverFlight,
    bot: BotRecord,
    workspaceRoot: string,
    linkId: string,
    tabId: string,
    sessionId: string,
    handoffSummary: string | null,
    config: BotResolvedConfig,
    summaryRunId: string,
  ): Promise<string> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(
          new RolloverFailureError(undefined, 'Rollover summary timed out.'),
        );
      }, this.summarizeTimeoutMs);
      timer.unref?.();
    });
    this.markRunningIfStillStarting(summaryRunId);

    flight.summaryStarted = true;
    const rawSummaryPromise = this.deps.sessionHost.summarize({
      botId: bot.id,
      botName: bot.name,
      conversationId: flight.conversationId,
      linkId,
      tabId,
      sessionId,
      workspaceRoot,
      runId: summaryRunId,
      prompt: ROLLOVER_SUMMARY_PROMPT,
      systemPrompt: buildBotSystemPrompt({
        botName: bot.name,
        instructions: bot.instructions,
        skills: bot.skills,
        handoffSummary,
      }),
      config,
      maxChars: this.maxSummaryChars,
      timeoutMs: this.summarizeTimeoutMs,
    });
    const observedSummaryPromise = rawSummaryPromise.finally(() => {
      flight.summarySettled = true;
    });
    void observedSummaryPromise.catch((err: unknown) => {
      logInternalBotFailure(
        this.deps.logger,
        'Rollover summary rejected after abort',
        err,
      );
    });
    flight.summaryPromise = observedSummaryPromise;

    try {
      const result = await this.raceAbort(
        flight,
        Promise.race([observedSummaryPromise, timeoutPromise]),
      );
      if (!result.ok) {
        logInternalBotFailure(
          this.deps.logger,
          'Rollover summary returned failure',
          result.reason,
        );
        throw new RolloverFailureError(
          result.code,
          sanitizePublicFailureReason({
            code: result.code,
            message: result.reason,
            fallbackCode: result.code ?? 'PROVIDER_SESSION_RUNTIME_FAILED',
            fallbackMessage: 'Rollover summary failed.',
          }),
        );
      }
      this.acknowledgeSummaryTerminal(flight);
      if (result.text.trim().length === 0) {
        throw new RolloverFailureError(
          undefined,
          'Rollover summary was empty.',
        );
      }
      return result.text;
    } finally {
      if (timer !== null) clearTimeout(timer);
    }
  }

  private awaitCandidateTurn(flight: ActiveRolloverFlight): Promise<void> {
    if (
      flight.turnSettled &&
      flight.candidateSessionId !== null &&
      flight.abortReason === null
    ) {
      return Promise.resolve();
    }
    if (flight.abortReason !== null) {
      return Promise.reject(
        new RolloverFailureError(undefined, flight.abortReason),
      );
    }
    return new Promise<void>((resolve, reject) => {
      flight.resolveTurn = resolve;
      flight.rejectTurn = (reason: string) =>
        reject(new RolloverFailureError(undefined, reason));
    });
  }

  private raceAbort<T>(
    flight: ActiveRolloverFlight,
    promise: Promise<T>,
  ): Promise<T> {
    return raceAbortSignal(flight, promise);
  }

  private acknowledgeSummaryTerminal(flight: ActiveRolloverFlight): void {
    if (flight.summaryTerminallyAcknowledged) return;
    flight.summaryTerminallyAcknowledged = true;
    flight.resolveSummaryAck?.();
  }

  private abortFlight(flight: ActiveRolloverFlight, reason: string): void {
    if (flight.finished || flight.abortReason !== null) return;
    flight.abortReason = sanitizePublicFailureReason({
      message: reason,
      fallbackMessage: 'Rollover aborted.',
    });
    flight.launchAbort.abort();
    if (
      flight.summaryStarted &&
      !flight.summarySettled &&
      !flight.summaryTerminallyAcknowledged
    ) {
      flight.summaryInterruptPromise = this.safeInterruptTurn(
        flight.oldSessionId,
      );
    }
    for (const listener of [...flight.abortListeners]) {
      listener(flight.abortReason);
    }
    flight.rejectTurn?.(flight.abortReason);
  }

  private async ensureSummaryTerminatedOrRetired(
    flight: ActiveRolloverFlight,
  ): Promise<boolean> {
    if (!flight.summaryStarted || flight.summaryTerminallyAcknowledged) {
      return true;
    }
    const interrupted = await (flight.summaryInterruptPromise ??
      this.safeInterruptTurn(flight.oldSessionId));
    if (flight.summaryTerminallyAcknowledged) {
      return true;
    }
    if (interrupted && !flight.summarySettled) {
      await awaitWithTimeout(
        Promise.race([
          flight.summaryAckPromise,
          flight.summaryPromise ?? Promise.resolve(),
        ]),
        this.summarizeTimeoutMs,
      );
    }
    if (flight.summaryTerminallyAcknowledged) {
      return true;
    }
    const retired = await this.safeEndSession(flight.oldSessionId);
    return retired || flight.summaryTerminallyAcknowledged;
  }

  private async failFlight(
    flight: ActiveRolloverFlight,
    bot: BotRecord,
    workspaceRoot: string,
    reason: string,
  ): Promise<BotsRolloverResult> {
    const summaryTerminatedOrRetired =
      await this.ensureSummaryTerminatedOrRetired(flight);

    const terminalState = flight.skipPumpOnStop ? 'stopped' : 'failed';
    const cleanReason = sanitizePublicFailureReason({
      message: reason,
      fallbackCode: 'PROVIDER_SESSION_RUNTIME_FAILED',
      fallbackMessage: 'Rollover failed.',
    });
    const summarySettled =
      !summaryTerminatedOrRetired ||
      flight.summaryRunId === null ||
      this.settleRunSafely(
        flight.summaryRunId,
        terminalState,
        terminalState === 'stopped' ? null : 'PROVIDER_SESSION_RUNTIME_FAILED',
      );
    const kickoffSettled =
      flight.kickoffRunId === null ||
      this.settleRunSafely(
        flight.kickoffRunId,
        terminalState,
        terminalState === 'stopped' ? null : 'PROVIDER_SESSION_RUNTIME_FAILED',
      );

    const tokenReleased =
      summaryTerminatedOrRetired && summarySettled && kickoffSettled
        ? this.tryReleaseRolloverToken(
            flight.conversationId,
            bot.id,
            workspaceRoot,
            flight.token,
            cleanReason,
          )
        : false;

    if (!tokenReleased) {
      this.pendingCleanups.set(flight.conversationId, {
        conversationId: flight.conversationId,
        botId: bot.id,
        workspaceRoot,
        token: flight.token,
        oldSessionId: flight.oldSessionId,
        oldTabId: flight.oldTabId,
        summaryRunId: flight.summaryRunId,
        kickoffRunId: flight.kickoffRunId,
        reason: cleanReason,
        stopRequested: flight.skipPumpOnStop,
        acknowledgedByEvent: summaryTerminatedOrRetired,
        lastErrorCode:
          terminalState === 'stopped'
            ? null
            : 'PROVIDER_SESSION_RUNTIME_FAILED',
        inProgress: null,
      });
    }
    this.finishFlight(flight);
    if (flight.candidateSessionId !== null) {
      await this.safeEndSession(flight.candidateSessionId);
    }
    if (tokenReleased && !flight.skipPumpOnStop && !this.disposed) {
      await this.deps.onQueueReady(
        flight.conversationId,
        bot.id,
        workspaceRoot,
      );
    }
    const fresh = this.deps.runRepository.findConversation(
      bot.id,
      workspaceRoot,
    );
    if (!fresh) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Conversation unavailable after rollover failure.',
      );
    }
    return {
      conversation: this.deps.toConversation(fresh, bot),
      outcome: 'kept',
      reason: cleanReason,
    };
  }

  private preparationKey(botId: string, workspaceRoot: string): string {
    return `${botId}\0${workspaceRoot}`;
  }

  private findPreparation(
    conversationId: string,
    target?: { readonly botId: string; readonly workspaceRoot: string },
  ): PendingRolloverPreparation | undefined {
    if (target) {
      const byTarget = this.preparations.get(
        this.preparationKey(target.botId, target.workspaceRoot),
      );
      if (byTarget) return byTarget;
    }
    for (const prep of this.preparations.values()) {
      if (prep.conversationId === conversationId) {
        return prep;
      }
    }
    return undefined;
  }

  private abortPreparation(
    prep: PendingRolloverPreparation,
    reason: string,
  ): void {
    if (prep.abortReason !== null) return;
    prep.abortReason = sanitizePublicFailureReason({
      message: reason,
      fallbackMessage: 'Rollover aborted.',
    });
    for (const listener of [...prep.abortListeners]) {
      listener(prep.abortReason);
    }
  }

  private cancelledDuringPreparation(
    botId: string,
    authorizedRoot: string,
    existingSnapshot: ReturnType<
      BotRolloverDependencies['runRepository']['findConversation']
    >,
    reason: string,
  ): BotsRolloverResult {
    const bot = this.deps.configResolver.loadBot(botId, authorizedRoot);
    let snapshot =
      existingSnapshot ??
      this.deps.runRepository.findConversation(bot.id, authorizedRoot);
    if (!snapshot) {
      try {
        snapshot = this.deps.runRepository.openConversation({
          botId: bot.id,
          workspaceRoot: authorizedRoot,
        });
      } catch (error: unknown) {
        mapRunRepoError(error);
      }
    }
    return {
      conversation: this.deps.toConversation(snapshot, bot),
      outcome: 'kept',
      reason,
    };
  }

  private tryReleaseRolloverToken(
    conversationId: string,
    botId: string,
    workspaceRoot: string,
    token: string,
    reason: string,
  ): boolean {
    try {
      this.deps.runRepository.failRollover(conversationId, token, reason);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false keeps cleanup pending until release succeeds or token changes
      if (error instanceof BotRunRepositoryError && error.code === 'conflict') {
        return true;
      }
      logInternalBotFailure(
        this.deps.logger,
        'Failed to record rollover failure',
        error,
      );
      try {
        const snapshot = this.deps.runRepository.findConversation(
          botId,
          workspaceRoot,
        );
        if (!snapshot || snapshot.conversation.rolloverToken !== token) {
          return true;
        }
      } catch (rereadError: unknown) {
        logInternalBotFailure(
          this.deps.logger,
          'Failed to reread conversation after rollover release failure',
          rereadError,
        );
      }
      return false;
    }
  }

  private async retryPendingCleanup(
    cleanup: PendingRolloverCleanup,
  ): Promise<boolean> {
    if (cleanup.inProgress !== null) {
      return cleanup.inProgress;
    }
    const attempt = (async () => {
      const confirmed = cleanup.acknowledgedByEvent
        ? true
        : await this.safeEndSession(cleanup.oldSessionId);
      if (confirmed) {
        cleanup.acknowledgedByEvent = true;
        return this.completePendingCleanup(cleanup, {
          fromBackgroundEvent: false,
          errorCode: cleanup.lastErrorCode,
        });
      }
      return false;
    })();
    cleanup.inProgress = attempt;
    try {
      return await attempt;
    } finally {
      if (cleanup.inProgress === attempt) {
        cleanup.inProgress = null;
      }
    }
  }

  private completePendingCleanup(
    cleanup: PendingRolloverCleanup,
    options: {
      readonly fromBackgroundEvent: boolean;
      readonly errorCode: string | null;
    },
  ): boolean {
    if (this.pendingCleanups.get(cleanup.conversationId) !== cleanup) {
      return true;
    }

    let snapshot: BotConversationSnapshot | null;
    try {
      snapshot = this.deps.runRepository.findConversation(
        cleanup.botId,
        cleanup.workspaceRoot,
      );
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false keeps cleanup pending until conversation read and release succeed
      logInternalBotFailure(
        this.deps.logger,
        'Failed to read conversation during rollover cleanup',
        error,
      );
      return false;
    }
    if (!snapshot || snapshot.conversation.rolloverToken !== cleanup.token) {
      this.pendingCleanups.delete(cleanup.conversationId);
      return true;
    }

    const terminalState = cleanup.stopRequested ? 'stopped' : 'failed';
    const terminalError =
      terminalState === 'stopped'
        ? null
        : (options.errorCode ?? 'PROVIDER_SESSION_RUNTIME_FAILED');
    const summarySettled =
      cleanup.summaryRunId === null ||
      this.settleRunSafely(cleanup.summaryRunId, terminalState, terminalError);
    const kickoffSettled =
      cleanup.kickoffRunId === null ||
      this.settleRunSafely(cleanup.kickoffRunId, terminalState, terminalError);
    if (!summarySettled || !kickoffSettled) {
      return false;
    }

    const released = this.tryReleaseRolloverToken(
      cleanup.conversationId,
      cleanup.botId,
      cleanup.workspaceRoot,
      cleanup.token,
      cleanup.reason,
    );
    if (!released) {
      return false;
    }
    this.pendingCleanups.delete(cleanup.conversationId);

    if (!options.fromBackgroundEvent || this.disposed) {
      return true;
    }
    if (cleanup.stopRequested) {
      try {
        this.deps.runRepository.cancelQueued(cleanup.conversationId);
      } catch (error: unknown) {
        logInternalBotFailure(
          this.deps.logger,
          'Failed to cancel queued bot runs after rollover cleanup',
          error,
        );
      }
      return true;
    }
    void this.deps
      .onQueueReady(
        cleanup.conversationId,
        cleanup.botId,
        cleanup.workspaceRoot,
      )
      .catch((error: unknown) => {
        logInternalBotFailure(
          this.deps.logger,
          'Background rollover queue dispatch failed',
          error,
        );
      });
    return true;
  }

  private markRunningIfStillStarting(runId: string): void {
    try {
      this.deps.runRepository.markRunning(runId);
    } catch {
      // Already settled or running via synchronous host event.
    }
  }

  private settleRunSafely(
    runId: string,
    state: 'completed' | 'failed' | 'stopped' | 'interrupted',
    error?: string | null,
  ): boolean {
    try {
      const settled = this.deps.runRepository.settleRun({
        runId,
        state,
        error: error ?? null,
      });
      return (
        settled.run.state !== 'queued' &&
        settled.run.state !== 'starting' &&
        settled.run.state !== 'running'
      );
    } catch (err: unknown) {
      // degradation-audit: reported — logged; false keeps cleanup pending when settlement fails
      logInternalBotFailure(
        this.deps.logger,
        'Failed to settle rollover run',
        err,
      );
      return false;
    }
  }

  private finishFlight(flight: ActiveRolloverFlight): void {
    if (flight.finished) return;
    flight.finished = true;
    if (flight.rolloverTimer !== null) {
      clearTimeout(flight.rolloverTimer);
      flight.rolloverTimer = null;
    }
    if (this.flights.get(flight.conversationId) === flight) {
      this.flights.delete(flight.conversationId);
    }
    flight.resolveDone?.();
  }

  private async safeInterruptTurn(sessionId: string): Promise<boolean> {
    try {
      return await this.deps.sessionHost.interruptTurn(sessionId);
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the interrupt is unconfirmed
      logInternalBotFailure(
        this.deps.logger,
        'Failed to interrupt summary turn during rollover stop',
        error,
      );
      return false;
    }
  }

  private async safeEndSession(sessionId: string): Promise<boolean> {
    try {
      await this.deps.sessionHost.end(sessionId);
      return true;
    } catch (error: unknown) {
      // degradation-audit: reported — logged; false tells the caller the cleanup is unconfirmed
      logInternalBotFailure(
        this.deps.logger,
        'Failed to end session during rollover cleanup',
        error,
      );
      return false;
    }
  }
}
