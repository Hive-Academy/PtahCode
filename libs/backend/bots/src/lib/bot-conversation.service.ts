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
import { runBotReconcile, type BotReconcileResult } from './bot-reconcile';
import { BotRolloverCoordinator } from './bot-rollover';
import {
  BotRunConfigResolver,
  mapRunRepoError,
  toBotConversation,
  toBotRun,
  toBotSessionLink,
} from './bot-run-config';
import { BotRunPump, type BotPumpTarget } from './bot-run-pump';
import { BotDomainError } from './bot-schema-upgrades';

const SLASH_COMMAND_REGEX = /^\/[a-zA-Z]/;
const RECONCILE_THROTTLE_MS = 5_000;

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
   * Listener errors are logged and never break the operation.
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
  private readonly runRepository: BotRunRepository;
  private readonly changedConversationIds = new Set<string>();
  private changeFlushScheduled = false;
  private readonly configResolver: BotRunConfigResolver;
  private readonly pump: BotRunPump;
  private readonly rolloverCoordinator: BotRolloverCoordinator;
  private readonly promptTooLongByLink = new Map<string, BotRolloverPrompt>();
  private readonly unsubscribeHost: () => void;
  private reconcilePromise: Promise<BotReconcileResult> | null = null;
  private lastReconcileAt: number | null = null;
  private lastReconcileResult: BotReconcileResult | null = null;
  private disposed = false;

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
    if (SLASH_COMMAND_REGEX.test(params.prompt.trim())) {
      throw new BotDomainError(
        'INVALID_PARAMS',
        'Slash commands are not supported in bot conversations.',
      );
    }

    const authorizedRoot = await this.configResolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = this.configResolver.loadBot(params.botId, authorizedRoot);
    if (bot.archivedAt !== null) {
      throw new BotDomainError('BOT_ARCHIVED', 'Archived bots cannot run.');
    }
    if (!bot.enabled) {
      throw new BotDomainError('BOT_DISABLED', 'Bot is disabled.');
    }

    let snapshot = this.openConversation(bot.id, authorizedRoot);
    const target: BotPumpTarget = {
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    };
    this.pump.rememberTarget(target);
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
      snapshot = this.findConversationOrThrow(bot.id, authorizedRoot);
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
      await this.configResolver.resolveForClaim(bot.id, authorizedRoot);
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
      });
    } else {
      let enqueued;
      try {
        enqueued = this.runRepository.enqueue({
          conversationId: snapshot.conversation.id,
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

    const fresh = this.findConversationOrThrow(bot.id, authorizedRoot);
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
    if (bot.archivedAt !== null) {
      throw new BotDomainError('BOT_ARCHIVED', 'Archived bots cannot run.');
    }
    if (!bot.enabled) {
      throw new BotDomainError('BOT_DISABLED', 'Bot is disabled.');
    }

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
    let snapshot = this.runRepository.findConversation(bot.id, authorizedRoot);
    if (!snapshot) {
      return { conversation: null };
    }
    const target: BotPumpTarget = {
      conversationId: snapshot.conversation.id,
      botId: bot.id,
      workspaceRoot: authorizedRoot,
    };
    this.pump.rememberTarget(target);
    if (
      snapshot.activeRun !== null &&
      this.pump.hasPendingCancelledPreparation(snapshot.conversation.id)
    ) {
      await this.pump.resolvePendingCancelledPreparations(target);
      snapshot =
        this.runRepository.findConversation(bot.id, authorizedRoot) ?? snapshot;
    }

    if (this.reconcileMissedTurnSettle(snapshot)) {
      snapshot =
        this.runRepository.findConversation(bot.id, authorizedRoot) ?? snapshot;
    }

    return { conversation: this.buildConversation(snapshot, bot) };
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
        persistedError = sanitizeRunErrorCode({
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
      if (event.outcome === 'completed' && !steering && !isStopping) {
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
      this.runRepository.settleRun({
        runId: run.id,
        state: 'interrupted',
        error: sanitizeRunErrorCode({
          errorCode: event.errorCode,
          error: event.reason,
          fallbackCode: 'SESSION_ENDED',
        }),
      });
    }
  }

  /** Ends the live query once the conversation has nothing left to run. */
  private endIdleSession(target: BotPumpTarget, sessionId: string): void {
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
    return this.runRepository.settleRun({
      runId: activeRun.id,
      state: 'interrupted',
      error: 'TURN_SETTLE_MISSED',
    }).settled;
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
        if (snapshot === null) continue;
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

  private buildConversation(
    snapshot: BotConversationSnapshot,
    bot: Pick<BotRecord, 'id' | 'name' | 'revision'>,
  ): BotConversation {
    let rolloverPrompt: BotRolloverPrompt | null = null;
    if (snapshot.activeLink?.sessionId) {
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
