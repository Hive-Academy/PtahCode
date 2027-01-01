import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import {
  BotRunRepositoryError,
  type BotConversationSnapshot,
  type BotRepository,
  type BotRunRepository,
  type StoredBotRun,
} from '@ptah-extension/persistence-sqlite';
import {
  BotsMessageParamsSchema,
  BotsOpenParamsSchema,
  BotsPromoteToSteerParamsSchema,
  BotsRolloverParamsSchema,
  BotsRunsParamsSchema,
  BotsStartParamsSchema,
  BotsStatusParamsSchema,
  BotsStopParamsSchema,
  BotsWithdrawParamsSchema,
  type BotConversation,
  type BotRecord,
  type BotRolloverPrompt,
  type BotRunChannel,
  type BotRunSource,
  type BotsMessageParams,
  type BotsMessageResult,
  type BotsOpenResult,
  type BotsPromoteToSteerResult,
  type BotsRolloverResult,
  type BotsRunsResult,
  type BotsStartResult,
  type BotsStatusResult,
  type BotsStopResult,
  type BotsWithdrawResult,
} from '@ptah-extension/shared';
import {
  logInternalBotFailure,
  mapBusyReasonToDomainError,
  sanitizeRunErrorCode,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import { observeRunRepositoryChanges } from './bot-conversation-change-feed';
import type {
  BotHostEvent,
  BotHostIdentity,
  BotSessionHostPort,
  BotWorkspaceAuthorizationPort,
} from './bot-ports';
import { BOT_CONTEXT_FULL_ERROR, recordRunOutcome } from './bot-run-outcome';
import { runBotReconcile, type BotReconcileResult } from './bot-reconcile';
import { BotRolloverCoordinator } from './bot-rollover';
import {
  BotRunConfigResolver,
  assertBotCanRun,
  callerCapOf,
  mapRunRepoError,
  toBotConversation,
  toBotRun,
  toBotSessionLink,
  type BotConversationSubject,
} from './bot-run-config';
import { BotRunPump, type BotPumpTarget } from './bot-run-pump';
import { BotDomainError } from './bot-schema-upgrades';

const SLASH_COMMAND_REGEX = /^\/[a-zA-Z]/;
const RECONCILE_THROTTLE_MS = 5_000;

export function assertNoSlashCommand(prompt: string): void {
  if (SLASH_COMMAND_REGEX.test(prompt.trim())) {
    throw new BotDomainError(
      'INVALID_PARAMS',
      'Slash commands are not supported in bot conversations.',
    );
  }
}

/** One message for a known conversation; see {@link BotConversationService.submit}. */
export interface BotConversationSubmission {
  readonly target: BotPumpTarget;
  readonly bot: BotRecord;
  readonly snapshot: BotConversationSnapshot;
  readonly params: BotsMessageParams;
  readonly source: BotRunSource;
  readonly channel: BotRunChannel | null;
  /** Runs in the same tick as the write of a new run; throws to refuse it. */
  readonly admit?: () => void;
}

export interface BotConversationDependencies {
  readonly botRepository: Pick<BotRepository, 'get'>;
  readonly runRepository: BotRunRepository;
  readonly workspaceAuthorization: BotWorkspaceAuthorizationPort;
  readonly sessionHost: BotSessionHostPort;
  readonly now?: () => number;
  readonly newId?: () => string;
  readonly hostPid?: number;
  readonly hostStartedAt?: number;
  readonly summarizeTimeoutMs?: number;
  readonly rolloverTimeoutMs?: number;
  readonly logger?: BotDiagnosticLogger;
  /**
   * Receives a fresh snapshot after every change of a conversation (open,
   * message, stop, rollover, withdraw, promote, run state changes from host
   * events and background dispatch). Changes in one tick are coalesced.
   * A delegation conversation reports nothing. Listener errors are logged and
   * never break the operation.
   */
  readonly onConversationChanged?: (conversation: BotConversation) => void;
}

export type { BotReconcileResult };

/**
 * Host-neutral application service for bot conversations, durable queued
 * turns, steering, stopping, manual session rollover, run history, and startup
 * reconciliation.
 */
export class BotConversationService {
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly hostIdentityValue: BotHostIdentity;
  /** Reports every committed write to `onConversationChanged`. */
  readonly runRepository: BotRunRepository;
  private readonly changedConversationIds = new Set<string>();
  private changeFlushScheduled = false;
  readonly configResolver: BotRunConfigResolver;
  private readonly pump: BotRunPump;
  private readonly rolloverCoordinator: BotRolloverCoordinator;
  private readonly promptTooLongByLink = new Map<string, BotRolloverPrompt>();
  /** Stopped or failed delegations whose session end is not confirmed. */
  private readonly unendedSessions = new Map<string, 'stopped' | 'failed'>();
  private readonly unsubscribeHost: () => void;
  private reconcilePromise: Promise<BotReconcileResult> | null = null;
  private lastReconcileAt: number | null = null;
  private lastReconcileResult: BotReconcileResult | null = null;
  private disposed = false;

  get hostIdentity(): BotHostIdentity {
    return this.hostIdentityValue;
  }

  constructor(private readonly deps: BotConversationDependencies) {
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? randomUUID;
    this.runRepository = deps.onConversationChanged
      ? observeRunRepositoryChanges(deps.runRepository, (conversationId) =>
          this.markConversationChanged(conversationId),
        )
      : deps.runRepository;
    const hostFromPort = deps.sessionHost.hostIdentity?.();
    this.hostIdentityValue = {
      pid: deps.hostPid ?? hostFromPort?.pid ?? process.pid,
      startedAt: deps.hostStartedAt ?? hostFromPort?.startedAt ?? this.now(),
    };
    this.configResolver = new BotRunConfigResolver(
      deps.botRepository,
      deps.workspaceAuthorization,
      deps.sessionHost,
      deps.logger,
    );
    this.pump = new BotRunPump({
      runRepository: this.runRepository,
      configResolver: this.configResolver,
      sessionHost: deps.sessionHost,
      newId: this.newId,
      hostIdentity: () => this.hostIdentityValue,
      logger: deps.logger,
    });
    this.rolloverCoordinator = new BotRolloverCoordinator({
      runRepository: this.runRepository,
      configResolver: this.configResolver,
      sessionHost: deps.sessionHost,
      newId: this.newId,
      hostIdentity: () => this.hostIdentityValue,
      summarizeTimeoutMs: deps.summarizeTimeoutMs,
      rolloverTimeoutMs: deps.rolloverTimeoutMs,
      onQueueReady: async (conversationId, botId, workspaceRoot) => {
        await this.pump.dispatchNext({ conversationId, botId, workspaceRoot });
      },
      toConversation: (snapshot, bot) => this.buildConversation(snapshot, bot),
      logger: deps.logger,
    });
    this.unsubscribeHost = deps.sessionHost.subscribe((event) => {
      this.handleHostEvent(event);
    });
  }

  async start(input: unknown): Promise<BotsStartResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsStartParamsSchema, input);
    const resolved = await this.configResolver.resolveForClaim(
      params.botId,
      params.workspaceRoot,
    );
    let snapshot = this.openConversation(
      resolved.bot.id,
      resolved.workspaceRoot,
    );
    const target: BotPumpTarget = {
      conversationId: snapshot.conversation.id,
      botId: resolved.bot.id,
      workspaceRoot: resolved.workspaceRoot,
    };
    this.pump.rememberTarget(target);
    if (
      snapshot.activeRun !== null &&
      this.pump.hasPendingCancelledPreparation(snapshot.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations(target);
      snapshot = this.findConversationOrThrow(
        resolved.bot.id,
        resolved.workspaceRoot,
      );
    }
    if (this.pump.hasPendingSteerConfirmation(snapshot.conversation.id)) {
      await this.pump.resolvePendingSteerConfirmations(target);
      snapshot = this.findConversationOrThrow(
        resolved.bot.id,
        resolved.workspaceRoot,
      );
    }
    if (
      snapshot.queued.length > 0 &&
      snapshot.activeRun === null &&
      snapshot.conversation.rolloverToken === null
    ) {
      await this.pump.dispatchNext(target);
    }
    const fresh = this.findConversationOrThrow(
      resolved.bot.id,
      resolved.workspaceRoot,
    );
    return { conversation: this.buildConversation(fresh, resolved.bot) };
  }

  /**
   * Queues, steers or starts a bot message. `channel` is set by the caller
   * (bot tab, voice stage, CLI); absent stores null. The message's files and
   * images go only to the run's attachment rows and from there to the host
   * start or send: never to the run record, the snapshot or bot memory.
   */
  async message(
    input: unknown,
    source: BotRunSource = 'ui',
    channel: BotRunChannel | null = null,
  ): Promise<BotsMessageResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsMessageParamsSchema, input);
    assertNoSlashCommand(params.prompt);

    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    assertBotCanRun(bot);

    const snapshot = this.openConversation(bot.id, authorizedRoot);
    return this.submit({
      target: {
        conversationId: snapshot.conversation.id,
        botId: bot.id,
        workspaceRoot: authorizedRoot,
      },
      bot,
      snapshot,
      params,
      source,
      channel,
    });
  }

  /**
   * Queues, steers or starts `params` in the conversation of `target`. The
   * caller has authorized the workspace and checked that the bot can run.
   */
  async submit(input: BotConversationSubmission): Promise<BotsMessageResult> {
    const { target, bot, params, source, channel } = input;
    const authorizedRoot = target.workspaceRoot;
    let snapshot = input.snapshot;
    this.pump.rememberTarget(target);
    const stopGeneration = this.pump.stopGeneration(snapshot.conversation.id);
    if (
      snapshot.activeRun !== null &&
      this.pump.hasPendingCancelledPreparation(snapshot.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations(target);
      snapshot = this.findByIdOrThrow(target.conversationId);
    }
    if (this.pump.hasPendingSteerConfirmation(snapshot.conversation.id)) {
      await this.pump.resolvePendingSteerConfirmations(target);
      snapshot = this.findByIdOrThrow(target.conversationId);
    }

    let existing = this.runRepository.findRunByClientMessageId(
      snapshot.conversation.id,
      params.clientMessageId,
    );
    if (existing && this.pump.isPendingSteerRejection(existing.id)) {
      await this.pump.resolvePendingSteerRejection(target, existing.id);
      existing =
        this.runRepository.findRunByClientMessageId(
          snapshot.conversation.id,
          params.clientMessageId,
        ) ?? existing;
    }
    if (
      existing &&
      !(
        existing.state === 'queued' &&
        (params.mode === 'steer' ||
          (snapshot.activeRun === null &&
            snapshot.conversation.rolloverToken === null))
      )
    ) {
      return {
        run: toBotRun(existing),
        conversation: this.buildConversation(snapshot, bot),
      };
    }

    if (!existing && params.mode === 'if-idle') {
      if (snapshot.conversation.rolloverToken !== null) {
        throw new BotDomainError(
          'BOT_ROLLOVER_IN_PROGRESS',
          'Bot conversation rollover is in progress.',
        );
      }
      if (snapshot.activeRun !== null || snapshot.queued.length > 0) {
        throw new BotDomainError(
          'TURN_IN_FLIGHT',
          'Bot conversation already has active or queued work.',
        );
      }
    }

    if (
      (snapshot.activeRun === null &&
        snapshot.conversation.rolloverToken === null) ||
      params.mode === 'steer'
    ) {
      await this.configResolver.resolveForClaim(
        bot.id,
        authorizedRoot,
        callerCapOf(snapshot.conversation),
      );
    } else {
      await this.configResolver.assertSupportedSubmission(bot, authorizedRoot);
    }

    if (this.pump.stopGeneration(snapshot.conversation.id) !== stopGeneration) {
      throw new BotDomainError(
        'SESSION_ENDED',
        'Stopped by the user before the message started.',
      );
    }

    const attachments = {
      files: params.files ?? [],
      images: params.images ?? [],
    };
    let run: StoredBotRun;
    if (params.mode === 'steer') {
      run = await this.pump.steer({
        target,
        clientMessageId: params.clientMessageId,
        source,
        channel,
        prompt: params.prompt,
        attachments,
        expectedStopGeneration: stopGeneration,
        ...(input.admit ? { admit: input.admit } : {}),
      });
    } else {
      // A duplicate may have arrived during the asynchronous runtime check.
      if (
        input.admit &&
        !existing &&
        !this.runRepository.findRunByClientMessageId(
          target.conversationId,
          params.clientMessageId,
        )
      ) {
        input.admit();
      }
      let enqueued;
      try {
        enqueued = this.runRepository.enqueue({
          conversationId: snapshot.conversation.id,
          queueOwner: this.hostIdentityValue,
          clientMessageId: params.clientMessageId,
          mode: params.mode,
          source,
          channel,
          prompt: params.prompt,
          attachments,
        });
      } catch (error: unknown) {
        mapRunRepoError(error);
      }
      if (enqueued.status === 'busy') {
        throw mapBusyReasonToDomainError(enqueued.reason);
      }
      run = enqueued.run;
      if (
        enqueued.created ||
        (run.state === 'queued' &&
          snapshot.activeRun === null &&
          snapshot.conversation.rolloverToken === null)
      ) {
        await this.pump.dispatchNext(target, { propagateConfigError: true });
        run =
          this.runRepository.findRunByClientMessageId(
            snapshot.conversation.id,
            params.clientMessageId,
          ) ?? run;
      }
    }

    const fresh = this.findByIdOrThrow(target.conversationId);
    return {
      run: toBotRun(run),
      conversation: this.buildConversation(fresh, bot),
    };
  }

  /**
   * Gets or creates the direct conversation and its active session link in
   * one transaction, and returns the link's tab id. Idempotent: an existing
   * active link keeps its tab id. No model turn starts.
   */
  async open(input: unknown): Promise<BotsOpenResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsOpenParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    if (bot.archivedAt !== null) {
      throw new BotDomainError('BOT_ARCHIVED', 'Archived bots cannot run.');
    }
    let snapshot: BotConversationSnapshot;
    try {
      snapshot = this.runRepository.openConversationWithLink({
        botId: bot.id,
        workspaceRoot: authorizedRoot,
        tabId: this.newId(),
      });
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
    const link = snapshot.activeLink;
    if (link === null) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot storage did not return the active session link.',
      );
    }
    this.pump.rememberTarget({
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    });
    return {
      conversation: this.buildConversation(snapshot, bot),
      tabId: link.tabId,
    };
  }

  /**
   * Cancels one queued run (compare-and-set `queued` -> `cancelled`). A run
   * that already started, is a steer, or belongs to another conversation is
   * left unchanged and `withdrawn` is false.
   */
  async withdraw(input: unknown): Promise<BotsWithdrawResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsWithdrawParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    const snapshot = this.openConversation(bot.id, authorizedRoot);
    this.pump.rememberTarget({
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    });
    let withdrawn: boolean;
    try {
      withdrawn = this.runRepository.withdrawQueuedRun(
        snapshot.conversation.id,
        params.runId,
      ).withdrawn;
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
    const fresh = this.findConversationOrThrow(bot.id, authorizedRoot);
    return { withdrawn, conversation: this.buildConversation(fresh, bot) };
  }

  /**
   * "Send now": turns one queued run into the steering run with the same run
   * id (one compare-and-set), interrupts the active turn and dispatches the
   * run first. A run that is not a plain queued run returns `promoted: false`.
   * An active run owned by another host is refused with `BOT_SESSION_OWNED`,
   * as `message(mode: 'steer')` does.
   */
  async promoteToSteer(input: unknown): Promise<BotsPromoteToSteerResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsPromoteToSteerParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    let snapshot = this.openConversation(bot.id, authorizedRoot);
    const target: BotPumpTarget = {
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    };
    this.pump.rememberTarget(target);
    const notPromoted = (): BotsPromoteToSteerResult => ({
      promoted: false,
      conversation: this.buildConversation(
        this.findConversationOrThrow(bot.id, authorizedRoot),
        bot,
      ),
    });
    const candidate = this.runRepository.findRun(
      snapshot.conversation.id,
      params.runId,
    );
    // A released steer run keeps `steersRunId` and is a plain queued run.
    if (
      candidate === null ||
      candidate.state !== 'queued' ||
      candidate.steerPending === true
    ) {
      return notPromoted();
    }
    assertBotCanRun(bot);

    const stopGeneration = this.pump.stopGeneration(snapshot.conversation.id);
    if (
      snapshot.activeRun !== null &&
      this.pump.hasPendingCancelledPreparation(snapshot.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations(target);
      snapshot = this.findConversationOrThrow(bot.id, authorizedRoot);
    }
    if (this.pump.hasPendingSteerConfirmation(snapshot.conversation.id)) {
      await this.pump.resolvePendingSteerConfirmations(target);
    }
    await this.configResolver.resolveForClaim(bot.id, authorizedRoot);

    const promoted = await this.pump.promoteToSteer({
      target,
      runId: params.runId,
      expectedStopGeneration: stopGeneration,
    });
    if (!promoted) return notPromoted();
    const fresh = this.findConversationOrThrow(bot.id, authorizedRoot);
    return { promoted: true, conversation: this.buildConversation(fresh, bot) };
  }

  async stop(input: unknown): Promise<BotsStopResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsStopParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    const snapshot = this.openConversation(bot.id, authorizedRoot);
    const target: BotPumpTarget = {
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    };
    this.pump.rememberTarget(target);

    if (
      this.rolloverCoordinator.hasInFlight(snapshot.conversation.id, {
        botId: bot.id,
        workspaceRoot: authorizedRoot,
      })
    ) {
      await this.rolloverCoordinator.cancel(
        snapshot.conversation.id,
        'Stopped by user.',
        { botId: bot.id, workspaceRoot: authorizedRoot },
      );
    }
    const stopped = await this.pump.stop(target);
    const fresh = this.findConversationOrThrow(bot.id, authorizedRoot);
    return {
      stoppedRunId: stopped.stoppedRunId,
      cancelled: stopped.cancelled.map(toBotRun),
      conversation: this.buildConversation(fresh, bot),
    };
  }

  async status(input: unknown): Promise<BotsStatusResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsStatusParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    const snapshot = this.runRepository.findConversation(
      bot.id,
      authorizedRoot,
    );
    if (!snapshot) {
      return { conversation: null };
    }
    const conversation = await this.refresh(
      {
        conversationId: snapshot.conversation.id,
        botId: bot.id,
        workspaceRoot: authorizedRoot,
      },
      bot,
      snapshot,
    );
    return { conversation };
  }

  /** Settles what the host missed and returns the current conversation. */
  async refresh(
    target: BotPumpTarget,
    bot: BotRecord,
    initial: BotConversationSnapshot,
  ): Promise<BotConversation> {
    let snapshot = initial;
    this.pump.rememberTarget(target);
    if (
      snapshot.activeRun !== null &&
      this.pump.hasPendingCancelledPreparation(snapshot.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations(target);
      snapshot =
        this.runRepository.findConversationById(target.conversationId) ??
        snapshot;
    }

    if (this.reconcileMissedTurnSettle(snapshot)) {
      snapshot =
        this.runRepository.findConversationById(target.conversationId) ??
        snapshot;
    }

    return this.buildConversation(snapshot, bot);
  }

  /** Dispatches the queue of an idle conversation; config errors are thrown. */
  dispatch(target: BotPumpTarget): Promise<void> {
    return this.pump.dispatchNext(target, { propagateConfigError: true });
  }

  /** Stops the active run and cancels the queue of one conversation. */
  async stopRuns(
    target: BotPumpTarget,
    endingCallerRunId: string | null = null,
  ): ReturnType<BotRunPump['stop']> {
    let stoppedByPump = false;
    try {
      const result = await this.pump.stop(target);
      stoppedByPump = result.stoppedRunId !== null;
      return result;
    } finally {
      // A turn event can settle the run while stop waits for the lock.
      // Cancelling the queue can also fail after the active turn was stopped.
      const { conversationId } = target;
      if (
        !stoppedByPump &&
        endingCallerRunId &&
        !this.unendedSessions.has(conversationId)
      ) {
        this.unendedSessions.set(conversationId, 'stopped');
        const run = this.runRepository.findRun(
          conversationId,
          endingCallerRunId,
        );
        if (run?.state !== 'stopped') {
          this.unendedSessions.delete(conversationId);
        }
      }
    }
  }

  /**
   * Marks the active run of a conversation that {@link stopRuns} could not stop
   * as failed, cancels its queue and ends its session, so the turn cannot go on
   * unseen. Throws when the session did not end; the next call ends it, also
   * when the run is already failed. Returns true when it failed a run or
   * ended a session, false when there was nothing to do.
   */
  async failRuns(target: BotPumpTarget, error: string): Promise<boolean> {
    const { conversationId } = target;
    const snapshot = this.runRepository.findConversationById(conversationId);
    // Recorded first: the run can be settled although the call below throws.
    const recorded =
      snapshot !== null &&
      (snapshot.activeRun !== null || snapshot.queued.length > 0) &&
      !this.unendedSessions.has(conversationId);
    if (recorded) this.unendedSessions.set(conversationId, 'failed');
    try {
      await this.pump.failActiveRun(target, error);
    } catch (failure: unknown) {
      // Queued work can remain after settlement if cancelling it failed.
      const now = this.runRepository.findConversationById(conversationId);
      if (recorded && now?.activeRun) {
        this.unendedSessions.delete(conversationId);
      }
      throw failure;
    }
    return this.endPendingSession(target);
  }

  /**
   * Ends the session of a stopped turn or retries a pending session end.
   * A stop already retires an unbound session by its tab, but only interrupts
   * the current turn of a bound session.
   */
  async endPendingSession(
    target: BotPumpTarget,
    stoppedRunId: string | null = null,
  ): Promise<boolean> {
    const { conversationId } = target;
    if (stoppedRunId !== null) {
      this.unendedSessions.set(conversationId, 'stopped');
    }
    const pending = this.unendedSessions.get(conversationId);
    if (pending === undefined) return false;
    const link =
      this.runRepository.findConversationById(conversationId)?.activeLink;
    if (
      link &&
      (pending === 'failed' || link.sessionId !== null) &&
      !(await this.pump.endIdleSession(target, link.sessionId))
    ) {
      throw new BotDomainError(
        'BOT_ACTIVE_WORK',
        'The session of the bot run did not end.',
      );
    }
    this.unendedSessions.delete(conversationId);
    return true;
  }

  /** Refuses use after dispose and settles runs of dead host processes. */
  async ready(): Promise<void> {
    await this.ensureReconciled();
  }

  async rollover(input: unknown): Promise<BotsRolloverResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsRolloverParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const preRollover = this.runRepository.findConversation(
      params.botId,
      authorizedRoot,
    );
    if (
      preRollover?.activeRun &&
      this.pump.hasPendingCancelledPreparation(preRollover.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations({
        conversationId: preRollover.conversation.id,
        botId: params.botId,
        workspaceRoot: authorizedRoot,
      });
    }
    if (
      preRollover &&
      this.pump.hasPendingSteerConfirmation(preRollover.conversation.id)
    ) {
      await this.pump.resolvePendingSteerConfirmations({
        conversationId: preRollover.conversation.id,
        botId: params.botId,
        workspaceRoot: authorizedRoot,
      });
    }
    return this.rolloverCoordinator.rollover(
      params.botId,
      params.workspaceRoot,
    );
  }

  async runs(input: unknown): Promise<BotsRunsResult> {
    this.assertNotDisposed();
    await this.ensureReconciled();
    const params = this.parse(BotsRunsParamsSchema, input);
    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    const snapshot = this.runRepository.findConversation(
      bot.id,
      authorizedRoot,
    );
    if (!snapshot) {
      return { runs: [], links: [], nextCursor: null };
    }
    try {
      const page = this.runRepository.listRuns({
        conversationId: snapshot.conversation.id,
        cursor: params.cursor,
        limit: params.limit,
      });
      return {
        runs: page.runs.map(toBotRun),
        links: page.links.map(toBotSessionLink),
        nextCursor: page.nextCursor,
      };
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
  }

  async reconcile(): Promise<BotReconcileResult> {
    this.assertNotDisposed();
    return this.ensureReconciled(true);
  }

  private async ensureReconciled(force = false): Promise<BotReconcileResult> {
    this.assertNotDisposed();
    if (this.reconcilePromise) {
      const result = await this.reconcilePromise;
      this.assertNotDisposed();
      return result;
    }
    const elapsed =
      this.lastReconcileAt === null
        ? Infinity
        : this.now() - this.lastReconcileAt;
    if (
      !force &&
      this.lastReconcileResult !== null &&
      elapsed >= 0 &&
      elapsed < RECONCILE_THROTTLE_MS
    ) {
      return this.lastReconcileResult;
    }
    const run = runBotReconcile({
      runRepository: this.runRepository,
      sessionHost: this.deps.sessionHost,
      hostIdentity: this.hostIdentityValue,
      isDispatching: (runId) => this.pump.isDispatching(runId),
      hasInFlightRollover: (conversationId) =>
        this.rolloverCoordinator.hasInFlight(conversationId),
      firstOfProcess: this.lastReconcileAt === null,
      logger: this.deps.logger,
    })
      .then((result) => {
        if (!this.disposed) {
          this.lastReconcileAt = this.now();
          this.lastReconcileResult = result;
        }
        return result;
      })
      .finally(() => {
        if (this.reconcilePromise === run) {
          this.reconcilePromise = null;
        }
      });
    this.reconcilePromise = run;
    const result = await run;
    this.assertNotDisposed();
    return result;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.unendedSessions.clear();
    this.changedConversationIds.clear();
    this.unsubscribeHost();
    this.rolloverCoordinator.dispose();
    this.pump.dispose();
  }

  private handleHostEvent(event: BotHostEvent): void {
    if (this.disposed) return;
    if (this.rolloverCoordinator.onHostEvent(event)) {
      return;
    }

    if (event.type === 'session-bound') {
      const link = this.runRepository.findLinkBySession(event.tabId);
      if (!link || link.state === 'superseded') {
        return;
      }
      if (link.state === 'failed') {
        void this.deps.sessionHost
          .end(event.sessionId)
          .catch((error: unknown) => {
            logInternalBotFailure(
              this.deps.logger,
              'Failed to end late-bound failed candidate session',
              error,
            );
          });
        return;
      }
      try {
        this.runRepository.bindSession(event.tabId, event.sessionId);
      } catch {
        this.deps.logger?.debug('Ignoring late or conflicting session bind.');
      }
      return;
    }

    const link =
      this.runRepository.findLinkBySession(event.sessionId) ??
      (event.tabId ? this.runRepository.findLinkBySession(event.tabId) : null);
    if (!link || link.state === 'failed' || link.state === 'superseded') {
      return;
    }

    if (event.type === 'turn-settled') {
      recordRunOutcome(
        this.runRepository,
        link.conversationId,
        event,
        this.deps.logger,
      );
      // A delegation never rolls over: a full context ends its run.
      const contextFull =
        event.promptTooLong === true &&
        this.runRepository.findConversationById(link.conversationId)
          ?.conversation.kind === 'delegation';
      if (event.promptTooLong) {
        this.promptTooLongByLink.set(
          link.id,
          event.contextUsage ?? { usedTokens: 1, limitTokens: 1 },
        );
      } else if (
        event.contextUsage &&
        event.contextUsage.limitTokens > 0 &&
        event.contextUsage.usedTokens >= event.contextUsage.limitTokens
      ) {
        this.promptTooLongByLink.set(link.id, event.contextUsage);
      }

      if (link.state !== 'active') return;
      const run = this.runRepository.activeOrLatestRun(link.id);
      if (!run || (run.state !== 'starting' && run.state !== 'running')) return;
      if (event.runId !== run.id) {
        // Only the turn of the active run settles it. A turn without a run id
        // was not started by this service.
        this.deps.logger?.debug(
          event.runId === undefined
            ? 'Dropped a turn-settled event without a run id.'
            : 'Dropped a turn-settled event for another run.',
        );
        return;
      }

      const isStopping =
        this.pump.isStopping(run.id) ||
        this.pump.isStoppingConversation(link.conversationId);
      const steeringSteerRunId = this.pump.getSteeringReservation(run.id);
      const state = isStopping
        ? 'stopped'
        : steeringSteerRunId !== undefined &&
            (event.outcome === 'interrupted' || event.outcome === 'stopped')
          ? 'steered'
          : contextFull && event.outcome === 'completed'
            ? 'failed'
            : event.outcome;
      let persistedError: string | null = null;
      if (state === 'failed' || state === 'interrupted') {
        if (event.error !== undefined) {
          logInternalBotFailure(
            this.deps.logger,
            `Host turn settled (${state})`,
            event.error,
          );
        }
        persistedError =
          contextFull && state === 'failed'
            ? BOT_CONTEXT_FULL_ERROR
            : sanitizeRunErrorCode({
                errorCode: event.errorCode,
                error: event.error,
                fallbackCode:
                  state === 'failed'
                    ? 'PROVIDER_SESSION_RUNTIME_FAILED'
                    : 'SESSION_ENDED',
              });
      }
      let settledTarget: boolean;
      if (
        state === 'steered' &&
        steeringSteerRunId !== undefined &&
        !this.pump.isPendingSteerRejection(steeringSteerRunId)
      ) {
        try {
          const confirmed = this.runRepository.confirmSteer({
            targetRunId: run.id,
            steerRunId: steeringSteerRunId,
          });
          settledTarget = confirmed.settled;
        } catch (error: unknown) {
          // degradation-audit: reported — conflict/not-found is idempotent; transient failure is logged and tracked for pump retry
          if (
            error instanceof BotRunRepositoryError &&
            (error.code === 'conflict' || error.code === 'not-found')
          ) {
            return;
          }
          logInternalBotFailure(
            this.deps.logger,
            'Failed to confirm steer on host turn-settled event',
            error,
          );
          this.pump.rememberPendingSteerConfirmation(
            link.conversationId,
            run.id,
            steeringSteerRunId,
          );
          return;
        }
      } else {
        const settled = this.runRepository.settleRun({
          runId: run.id,
          state,
          error: persistedError,
        });
        settledTarget = settled.settled;
      }
      if (!settledTarget) return;

      const steering = this.pump.isSteering(run.id);
      const target = this.pump.getTarget(link.conversationId);
      if (state === 'completed' && !steering) {
        if (target) {
          if (this.pump.isDispatching(run.id)) {
            this.pump.requestRerun(link.conversationId);
          } else {
            void this.pump.dispatchNext(target).catch((error: unknown) => {
              logInternalBotFailure(
                this.deps.logger,
                'Background bot dispatch failed',
                error,
              );
            });
          }
        }
      }
      if (
        !steering &&
        !isStopping &&
        state !== 'completed' &&
        state !== 'steered'
      ) {
        this.pump.cancelDelegationQueue(link.conversationId);
      }
      if (target && !steering && !isStopping && state !== 'steered') {
        this.endIdleSession(target, link.sessionId ?? event.sessionId);
      }
      return;
    }

    if (event.type === 'session-ended') {
      if (
        this.pump.consumeExpectedRetirement(
          event.retirementId,
          link.sessionId ?? event.sessionId,
          event.reason,
        )
      ) {
        return;
      }
      if (link.state !== 'active') return;
      const run = this.runRepository.activeOrLatestRun(link.id);
      if (!run || (run.state !== 'starting' && run.state !== 'running')) return;
      if (this.pump.isStopping(run.id) || this.pump.isSteering(run.id)) return;
      if (event.reason !== undefined) {
        logInternalBotFailure(
          this.deps.logger,
          'Bot session ended unexpectedly',
          event.reason,
        );
      }
      const { settled } = this.runRepository.settleRun({
        runId: run.id,
        state: 'interrupted',
        error: sanitizeRunErrorCode({
          errorCode: event.errorCode,
          error: event.reason,
          fallbackCode: 'SESSION_ENDED',
        }),
      });
      if (settled) this.pump.cancelDelegationQueue(link.conversationId);
    }
  }

  /** Ends the live query once the conversation has nothing left to run. */
  private endIdleSession(
    target: BotPumpTarget,
    sessionId: string | null,
  ): void {
    void this.pump.endIdleSession(target, sessionId).catch((error: unknown) => {
      // degradation-audit: reported — logged; the query stays live and the next run reuses it
      logInternalBotFailure(
        this.deps.logger,
        'Failed to end idle bot session',
        error,
      );
    });
  }

  private reconcileMissedTurnSettle(
    snapshot: BotConversationSnapshot,
  ): boolean {
    const activeRun = snapshot.activeRun;
    const sessionId = snapshot.activeLink?.sessionId ?? null;
    if (
      snapshot.conversation.rolloverToken !== null ||
      !activeRun ||
      activeRun.state !== 'running' ||
      sessionId === null ||
      !this.deps.sessionHost.isTurnActive
    ) {
      return false;
    }
    if (
      activeRun.hostPid !== this.hostIdentityValue.pid ||
      activeRun.hostStartedAt !== this.hostIdentityValue.startedAt
    ) {
      return false;
    }
    if (
      this.pump.isDispatching(activeRun.id) ||
      this.pump.isSteering(activeRun.id) ||
      this.pump.isStopping(activeRun.id) ||
      this.pump.isStoppingConversation(snapshot.conversation.id)
    ) {
      return false;
    }
    if (this.deps.sessionHost.isTurnActive(sessionId)) {
      return false;
    }
    const { settled } = this.runRepository.settleRun({
      runId: activeRun.id,
      state: 'interrupted',
      error: 'TURN_SETTLE_MISSED',
    });
    if (settled) this.pump.cancelDelegationQueue(snapshot.conversation.id);
    return settled;
  }

  /** Queues one coalesced change event for the conversation. */
  private markConversationChanged(conversationId: string): void {
    if (this.disposed) return;
    this.changedConversationIds.add(conversationId);
    if (this.changeFlushScheduled) return;
    this.changeFlushScheduled = true;
    queueMicrotask(() => {
      this.changeFlushScheduled = false;
      this.flushConversationChanges();
    });
  }

  private flushConversationChanges(): void {
    const listener = this.deps.onConversationChanged;
    const ids = [...this.changedConversationIds];
    this.changedConversationIds.clear();
    if (this.disposed || !listener) return;
    for (const conversationId of ids) {
      let conversation: BotConversation;
      try {
        const snapshot =
          this.runRepository.findConversationById(conversationId);
        // The listener shows direct conversations; a delegated task is not one.
        if (snapshot === null || snapshot.conversation.kind === 'delegation') {
          continue;
        }
        const bot = this.configResolver.loadBot(
          snapshot.conversation.botId,
          snapshot.conversation.workspaceRoot,
        );
        conversation = this.buildConversation(snapshot, bot);
      } catch (error: unknown) {
        // degradation-audit: reported — logged; the next change of this conversation sends a fresh snapshot
        logInternalBotFailure(
          this.deps.logger,
          'Failed to read bot conversation for change event',
          error,
        );
        continue;
      }
      try {
        listener(conversation);
      } catch (error: unknown) {
        // degradation-audit: reported — logged; a listener failure never breaks the bot operation
        logInternalBotFailure(
          this.deps.logger,
          'Bot conversation change listener failed',
          error,
        );
      }
    }
  }

  buildConversation(
    snapshot: BotConversationSnapshot,
    bot: BotConversationSubject,
  ): BotConversation {
    let rolloverPrompt: BotRolloverPrompt | null = null;
    // The prompt offers a rollover, which only a direct conversation has.
    if (
      snapshot.conversation.kind !== 'delegation' &&
      snapshot.activeLink?.sessionId
    ) {
      const usage = this.deps.sessionHost.contextUsage(
        snapshot.activeLink.sessionId,
      );
      if (
        usage !== null &&
        usage.limitTokens > 0 &&
        usage.usedTokens >= usage.limitTokens
      ) {
        rolloverPrompt = usage;
      } else {
        rolloverPrompt =
          this.promptTooLongByLink.get(snapshot.activeLink.id) ?? null;
      }
    }
    return toBotConversation(snapshot, bot, rolloverPrompt);
  }

  private openConversation(
    botId: string,
    workspaceRoot: string,
  ): BotConversationSnapshot {
    try {
      return this.runRepository.openConversation({ botId, workspaceRoot });
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
  }

  private findConversationOrThrow(
    botId: string,
    workspaceRoot: string,
  ): BotConversationSnapshot {
    const snapshot = this.runRepository.findConversation(botId, workspaceRoot);
    if (!snapshot) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot conversation not found.');
    }
    return snapshot;
  }

  private findByIdOrThrow(conversationId: string): BotConversationSnapshot {
    const snapshot = this.runRepository.findConversationById(conversationId);
    if (!snapshot) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot conversation not found.');
    }
    return snapshot;
  }

  private parse<T>(schema: z.ZodType<T>, input: unknown): T {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      throw new BotDomainError('INVALID_PARAMS', 'Invalid bot parameters.');
    }
    return parsed.data;
  }

  private assertNotDisposed(): void {
    if (this.disposed) {
      throw new BotDomainError(
        'PERSISTENCE_UNAVAILABLE',
        'Bot conversation service has been disposed.',
      );
    }
  }
}
