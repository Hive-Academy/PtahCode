import { randomUUID } from 'node:crypto';
import { isPathWithinRoots } from '@ptah-extension/platform-core';
import {
  BotRunRepositoryError,
  type BotConversationSnapshot,
  type StoredBotRun,
} from '@ptah-extension/persistence-sqlite';
import {
  BOT_RUNS_MAX_LIMIT,
  BotCallerLevelSchema,
  BotsMessageParamsSchema,
  type BotCallerCap,
  type BotCallerLevel,
  type BotConversation,
  type BotRecord,
  type BotRun,
  type BotsMessageParams,
  type BotsMessageResult,
  type BotsRunsResult,
  type BotsStopResult,
} from '@ptah-extension/shared';
import {
  assertNoSlashCommand,
  type BotConversationService,
} from './bot-conversation.service';
import {
  logInternalBotFailure,
  mapBusyReasonToDomainError,
  sanitizePublicFailureReason,
  type BotDiagnosticLogger,
} from './bot-error-sanitization';
import type { BotDelegationCallerPort, BotDelegationLimits } from './bot-ports';
import {
  assertBotCanRun,
  mapRunRepoError,
  toBotRun,
  toBotSessionLink,
  type BotConversationSubject,
} from './bot-run-config';
import {
  BOT_CONTEXT_FULL_ERROR,
  BOT_DELEGATION_STOP_FAILED_ERROR,
} from './bot-run-outcome';
import type { BotPumpTarget } from './bot-run-pump';
import { BotDomainError } from './bot-schema-upgrades';

export const DEFAULT_BOT_DELEGATION_LIMITS: BotDelegationLimits = {
  maxParallel: 2,
  maxParallelTotal: 4,
};

/** Levels from strictest to widest, as the shared schema declares them. */
const LEVELS = BotCallerLevelSchema.options;

export interface BotDelegationDependencies {
  readonly conversations: BotConversationService;
  readonly caller: BotDelegationCallerPort;
  /** Defaults to {@link DEFAULT_BOT_DELEGATION_LIMITS}. */
  readonly limits?: BotDelegationLimits;
  readonly newId?: () => string;
  readonly logger?: BotDiagnosticLogger;
}

export interface BotDelegateInput {
  readonly botId: string;
  readonly workspaceRoot: string;
  readonly task: string;
  readonly callerSessionId: string;
  /** Lowers the level of the caller; a wider level has no effect. */
  readonly permission?: BotCallerLevel;
  /** UUID of the first run's message. */
  readonly clientMessageId?: string;
  /** Repeating a spawn id returns the task it started. */
  readonly spawnId?: string;
}

export interface BotDelegateResult {
  readonly spawnId: string;
  readonly conversationId: string;
  readonly runId: string;
}

export interface BotDelegationMessageInput {
  readonly conversationId: string;
  readonly callerSessionId: string;
  /** Limits of the caller now; the stored cap becomes the stricter union. */
  readonly currentCap: BotCallerCap;
  readonly prompt: string;
  readonly clientMessageId: string;
  /** `steer` interrupts the active turn; the default waits for it. */
  readonly mode?: Extract<BotsMessageParams['mode'], 'queue' | 'steer'>;
}

export interface BotDelegationStatus {
  readonly conversation: BotConversation;
  /** Newest run of the conversation; a queued follow-up is newer than the active run. */
  readonly latestRun: BotRun | null;
  /** Final text of `latestRun`. */
  readonly resultText: string | null;
  /** Safe description of why `latestRun`, or the run before cancelled follow-ups, failed. */
  readonly failure: string | null;
}

export interface BotDelegationsStopResult {
  /** Number of stopped and cancelled runs. */
  readonly stoppedRuns: number;
  /** Conversations whose runs could not be stopped. */
  readonly failedConversationIds: readonly string[];
}

/** Runs and session links from which the host reads the transcript. */
export interface BotDelegationTranscript extends BotsRunsResult {
  readonly conversationId: string;
  readonly botId: string;
  readonly workspaceRoot: string;
}

interface OwnedDelegation {
  readonly snapshot: BotConversationSnapshot;
  readonly bot: BotRecord;
  readonly target: BotPumpTarget;
}

/**
 * Runs a bot as the target of a task that a chat session delegates. Every task
 * has its own conversation, which only the delegating session can read, stop or
 * continue, and which carries the limits of that session into every run. Runs
 * go through the pump of {@link BotConversationService} like any bot run.
 */
export class BotDelegationService {
  private readonly newId: () => string;
  /** Conversations this process ran per caller; dropped when the caller ends. */
  private readonly openedByCaller = new Map<string, Set<string>>();

  constructor(private readonly deps: BotDelegationDependencies) {
    this.newId = deps.newId ?? randomUUID;
  }

  async delegate(input: BotDelegateInput): Promise<BotDelegateResult> {
    const { conversations } = this.deps;
    await conversations.ready();
    const params = parseMessage({
      botId: input.botId,
      workspaceRoot: input.workspaceRoot,
      prompt: input.task,
      clientMessageId: input.clientMessageId ?? this.newId(),
      mode: 'queue',
    });
    const resolver = conversations.configResolver;
    const workspaceRoot = await resolver.authorizeWorkspace(
      params.workspaceRoot,
    );
    const bot = resolver.loadBot(params.botId, workspaceRoot);
    assertBotCanRun(bot);
    // Refuses an unusable runtime before anything is stored.
    await resolver.resolveForClaim(
      bot.id,
      workspaceRoot,
      this.resolveCap(input.callerSessionId, workspaceRoot, input.permission),
    );

    // From here to the stored run nothing awaits: the caller cannot end and
    // another task cannot take the last slot in between.
    const spawnId = input.spawnId ?? this.newId();
    const { target, run } = this.openTask({
      spawnId,
      bot,
      workspaceRoot,
      params,
      cap: this.resolveCap(
        input.callerSessionId,
        workspaceRoot,
        input.permission,
      ),
    });
    this.remember(input.callerSessionId, target.conversationId);
    if (run.state === 'queued') await conversations.dispatch(target);
    return {
      spawnId,
      conversationId: target.conversationId,
      runId: run.id,
    };
  }

  async statusById(
    conversationId: string,
    callerSessionId: string,
  ): Promise<BotDelegationStatus> {
    const { conversations } = this.deps;
    await conversations.ready();
    const { snapshot, bot, target } = await this.ownedWithBot(
      conversationId,
      callerSessionId,
    );
    const conversation = await conversations.refresh(target, bot, snapshot);
    const { runs } = this.listRuns(
      conversationId,
      undefined,
      BOT_RUNS_MAX_LIMIT,
    );
    const latest = runs[0] ?? null;
    // A failed run cancels its follow-ups, which are newer and carry no error.
    const ended = runs.find((run) => run.state !== 'cancelled');
    return {
      conversation,
      latestRun: latest === null ? null : toBotRun(latest),
      resultText: latest?.resultText ?? null,
      failure: describeRunFailure(ended?.error ?? null),
    };
  }

  async transcriptById(
    conversationId: string,
    callerSessionId: string,
    page: { readonly cursor?: string; readonly limit?: number } = {},
  ): Promise<BotDelegationTranscript> {
    await this.deps.conversations.ready();
    const { bot, target } = await this.ownedWithBot(
      conversationId,
      callerSessionId,
    );
    const listed = this.listRuns(conversationId, page.cursor, page.limit);
    return {
      conversationId,
      botId: bot.id,
      workspaceRoot: target.workspaceRoot,
      runs: listed.runs.map(toBotRun),
      links: listed.links.map(toBotSessionLink),
      nextCursor: listed.nextCursor,
    };
  }

  /** Works without an open workspace: a stop must never be refused for it. */
  async stopById(
    conversationId: string,
    callerSessionId: string,
  ): Promise<BotsStopResult> {
    const { conversations } = this.deps;
    await conversations.ready();
    const before = this.owned(conversationId, callerSessionId);
    const target = targetOf(before.conversation);
    const stopped = await conversations.stopRuns(
      target,
      before.activeRun?.id ?? null,
    );
    await conversations.endPendingSession(target, stopped.stoppedRunId);
    return {
      stoppedRunId: stopped.stoppedRunId,
      cancelled: stopped.cancelled.map(toBotRun),
      conversation: this.describeStopped(before),
    };
  }

  /**
   * Conversation after a stop. The stop already worked, so a bot or a
   * conversation that cannot be read any more is shown from the snapshot
   * before the stop, with a bot that takes no messages.
   */
  private describeStopped(before: BotConversationSnapshot): BotConversation {
    const { conversations } = this.deps;
    const { id, botId, workspaceRoot } = before.conversation;
    const lastRun = before.activeRun ?? before.queued[0];
    let snapshot: BotConversationSnapshot = {
      ...before,
      activeRun: null,
      queued: [],
    };
    let bot: BotConversationSubject = {
      id: botId,
      name: lastRun?.botName || botId,
      revision: lastRun?.revision ?? 1,
      enabled: false,
      archivedAt: null,
    };
    try {
      snapshot =
        conversations.runRepository.findConversationById(id) ?? snapshot;
      bot = conversations.configResolver.loadBot(botId, workspaceRoot);
    } catch (error: unknown) {
      // degradation-audit: reported — logged; the stop is answered from the snapshot before it
      logInternalBotFailure(
        this.deps.logger,
        'Failed to read the bot of a stopped task',
        error,
      );
    }
    return conversations.buildConversation(snapshot, bot);
  }

  /**
   * Sends a follow-up to a delegated task. The stricter union of the stored and
   * the current limits is stored first, so the new run carries it. A follow-up
   * to an idle task takes a delegation slot like a new one.
   */
  async messageById(
    input: BotDelegationMessageInput,
  ): Promise<BotsMessageResult> {
    const { conversations } = this.deps;
    await conversations.ready();
    const { conversationId, callerSessionId, currentCap } = input;
    if (currentCap.callerSessionId !== callerSessionId) {
      throw notOwned();
    }
    const { bot, target } = await this.ownedWithBot(
      conversationId,
      callerSessionId,
    );
    const params = parseMessage({
      botId: bot.id,
      workspaceRoot: target.workspaceRoot,
      prompt: input.prompt,
      clientMessageId: input.clientMessageId,
      mode: input.mode ?? 'queue',
    });
    assertBotCanRun(bot);
    // The live limits may have changed since the sender captured currentCap.
    const liveCap = this.resolveCap(callerSessionId, target.workspaceRoot);
    const tighten = (cap: BotCallerCap): void => {
      try {
        conversations.runRepository.tightenCallerCap(conversationId, cap);
      } catch (error: unknown) {
        mapRunRepoError(error);
      }
    };
    tighten(currentCap);
    const initialLimits = JSON.stringify(liveCap);
    if (initialLimits !== JSON.stringify(currentCap)) tighten(liveCap);
    this.remember(callerSessionId, conversationId);
    return conversations.submit({
      target,
      bot,
      snapshot: this.owned(conversationId, callerSessionId),
      params,
      source: 'internal',
      channel: 'lane',
      admit: () => {
        const now = this.owned(conversationId, callerSessionId);
        const latest = this.resolveCap(callerSessionId, target.workspaceRoot);
        if (JSON.stringify(latest) !== initialLimits) tighten(latest);
        if (now.activeRun === null && now.queued.length === 0) {
          this.assertWithinLimits(bot.id);
        }
      },
    });
  }

  /**
   * Stops every delegated run of a caller session that ended. A conversation
   * that cannot be stopped is logged and returned, does not keep the others
   * running, and is tried again by the next call.
   */
  async stopDelegationsOfCaller(
    callerSessionId: string,
  ): Promise<BotDelegationsStopResult> {
    let stoppedRuns = 0;
    const failedConversationIds = await this.forEachDelegationOf(
      callerSessionId,
      'Failed to stop a delegated bot run of an ended caller',
      async (target, activeRunId) => {
        const stopped = await this.deps.conversations.stopRuns(
          target,
          activeRunId,
        );
        stoppedRuns +=
          stopped.cancelled.length + (stopped.stoppedRunId === null ? 0 : 1);
        await this.deps.conversations.endPendingSession(
          target,
          stopped.stoppedRunId,
        );
      },
    );
    return { stoppedRuns, failedConversationIds };
  }

  /**
   * Last step for an ended caller whose delegated runs could not be stopped:
   * each active run gets the failed state `BOT_DELEGATION_STOP_FAILED`, and its
   * follow-ups are cancelled and its session ends. Returns the conversations
   * that got that state. Throws when a run could not be failed or its session
   * did not end; the next call tries these again.
   */
  async failDelegationsOfCaller(callerSessionId: string): Promise<string[]> {
    const changed: string[] = [];
    const unchanged = await this.forEachDelegationOf(
      callerSessionId,
      'Failed to mark a delegated bot run of an ended caller as failed',
      async (target) => {
        const failed = await this.deps.conversations.failRuns(
          target,
          BOT_DELEGATION_STOP_FAILED_ERROR,
        );
        if (failed) changed.push(target.conversationId);
      },
    );
    if (unchanged.length > 0) {
      throw new BotDomainError(
        'BOT_ACTIVE_WORK',
        `${unchanged.length} bot tasks could not be failed and their sessions ended.`,
      );
    }
    return changed;
  }

  /**
   * Applies `action` to every conversation of a caller that this process ran
   * or that has an unsettled run. Returns the ids for which it failed; these
   * stay recorded for the next call.
   */
  private async forEachDelegationOf(
    callerSessionId: string,
    failureContext: string,
    action: (
      target: BotPumpTarget,
      activeRunId: string | null,
    ) => Promise<void>,
  ): Promise<string[]> {
    const { conversations } = this.deps;
    await conversations.ready();
    const repository = conversations.runRepository;
    const opened = this.openedByCaller.get(callerSessionId);
    const candidates = new Set(opened);
    for (const run of repository.listUnsettledRuns()) {
      candidates.add(run.conversationId);
    }
    const failedConversationIds: string[] = [];
    for (const conversationId of candidates) {
      try {
        const snapshot = repository.findConversationById(conversationId);
        if (snapshot !== null && isOwnedBy(snapshot, callerSessionId)) {
          await action(
            targetOf(snapshot.conversation),
            snapshot.activeRun?.id ?? null,
          );
        }
        opened?.delete(conversationId);
      } catch (error: unknown) {
        // degradation-audit: reported — logged and returned to the caller; the conversation stays recorded for the next call
        logInternalBotFailure(this.deps.logger, failureContext, error);
        failedConversationIds.push(conversationId);
        this.remember(callerSessionId, conversationId);
      }
    }
    if (this.openedByCaller.get(callerSessionId)?.size === 0)
      this.openedByCaller.delete(callerSessionId);
    return failedConversationIds;
  }

  /** Opens the task's conversation and stores its first run, both at most once. */
  private openTask(input: {
    readonly spawnId: string;
    readonly bot: BotRecord;
    readonly workspaceRoot: string;
    readonly params: BotsMessageParams;
    readonly cap: BotCallerCap;
  }): { readonly target: BotPumpTarget; readonly run: StoredBotRun } {
    const { spawnId, bot, workspaceRoot, params, cap } = input;
    const repository = this.deps.conversations.runRepository;
    try {
      const existing = repository.findConversationBySpawnId(spawnId);
      if (existing !== null && !isOwnedBy(existing, cap.callerSessionId)) {
        throw notOwned();
      }
      const first =
        existing === null ? null : this.firstRun(existing.conversation.id);
      if (first === null) this.assertWithinLimits(bot.id);
      const { conversation } = repository.openDelegationConversation({
        botId: bot.id,
        workspaceRoot,
        spawnId,
        tabId: this.newId(),
        callerCap: cap,
      });
      const target: BotPumpTarget = {
        conversationId: conversation.id,
        botId: bot.id,
        workspaceRoot,
      };
      if (first !== null) return { target, run: first };
      // An earlier attempt stored the conversation but not its first run.
      if (existing !== null) repository.tightenCallerCap(conversation.id, cap);
      const enqueued = repository.enqueue({
        conversationId: conversation.id,
        queueOwner: this.deps.conversations.hostIdentity,
        clientMessageId: params.clientMessageId,
        mode: 'queue',
        source: 'internal',
        channel: 'lane',
        prompt: params.prompt,
      });
      if (enqueued.status === 'busy') {
        throw mapBusyReasonToDomainError(enqueued.reason);
      }
      return { target, run: enqueued.run };
    } catch (error: unknown) {
      if (error instanceof BotRunRepositoryError && error.code === 'conflict') {
        throw new BotDomainError(
          'INVALID_PARAMS',
          'The spawn id belongs to another bot task.',
        );
      }
      mapRunRepoError(error);
    }
  }

  /**
   * Reads the limits of the caller. Refuses a task that runs in another root
   * than the caller, also in a folder of it: the runtime reads the project
   * settings (deny rules) of the folder it starts in, so a run there could do
   * what the caller cannot.
   */
  private resolveCap(
    callerSessionId: string,
    workspaceRoot: string,
    permission?: BotCallerLevel,
  ): BotCallerCap {
    const caller = this.deps.caller.resolveCaller(callerSessionId);
    if (!caller.ok) throw new BotDomainError(caller.code, caller.reason);
    if (caller.cap.callerSessionId !== callerSessionId) {
      throw new BotDomainError(
        'BOT_DELEGATION_CALLER_UNSUPPORTED',
        'The limits of the calling session could not be read.',
      );
    }
    if (
      caller.workspaceRoot === null ||
      !isSameRoot(workspaceRoot, caller.workspaceRoot)
    ) {
      throw new BotDomainError(
        'BOT_DELEGATION_CALLER_UNSUPPORTED',
        'The bot task must run in the workspace of the calling session.',
      );
    }
    if (permission === undefined) return caller.cap;
    if (!LEVELS.includes(permission)) {
      throw new BotDomainError('INVALID_PARAMS', 'Unknown permission level.');
    }
    return {
      ...caller.cap,
      level:
        LEVELS[
          Math.min(LEVELS.indexOf(permission), LEVELS.indexOf(caller.cap.level))
        ],
    };
  }

  private assertWithinLimits(botId: string): void {
    const limits = this.deps.limits ?? DEFAULT_BOT_DELEGATION_LIMITS;
    const repository = this.deps.conversations.runRepository;
    if (repository.countDelegationRuns({ botId }) >= limits.maxParallel) {
      throw new BotDomainError(
        'BOT_DELEGATION_LIMIT',
        `This bot already runs ${limits.maxParallel} delegated tasks. Wait for one to finish.`,
      );
    }
    if (repository.countDelegationRuns({}) >= limits.maxParallelTotal) {
      throw new BotDomainError(
        'BOT_DELEGATION_LIMIT',
        `Bots already run ${limits.maxParallelTotal} delegated tasks. Wait for one to finish.`,
      );
    }
  }

  private owned(
    conversationId: string,
    callerSessionId: string,
  ): BotConversationSnapshot {
    let snapshot: BotConversationSnapshot | null;
    try {
      snapshot =
        this.deps.conversations.runRepository.findConversationById(
          conversationId,
        );
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
    if (snapshot === null) {
      throw new BotDomainError('BOT_NOT_FOUND', 'Bot conversation not found.');
    }
    if (!isOwnedBy(snapshot, callerSessionId)) throw notOwned();
    return snapshot;
  }

  private async ownedWithBot(
    conversationId: string,
    callerSessionId: string,
  ): Promise<OwnedDelegation> {
    const resolver = this.deps.conversations.configResolver;
    const { conversation } = this.owned(conversationId, callerSessionId);
    const workspaceRoot = await resolver.authorizeWorkspace(
      conversation.workspaceRoot,
    );
    return {
      snapshot: this.owned(conversationId, callerSessionId),
      bot: resolver.loadBot(conversation.botId, workspaceRoot),
      target: { conversationId, botId: conversation.botId, workspaceRoot },
    };
  }

  private firstRun(conversationId: string): StoredBotRun | null {
    let page = this.listRuns(conversationId, undefined, BOT_RUNS_MAX_LIMIT);
    while (page.nextCursor !== null) {
      page = this.listRuns(conversationId, page.nextCursor, BOT_RUNS_MAX_LIMIT);
    }
    return page.runs.at(-1) ?? null;
  }

  /** Newest first. */
  private listRuns(conversationId: string, cursor?: string, limit?: number) {
    try {
      return this.deps.conversations.runRepository.listRuns({
        conversationId,
        cursor,
        limit,
      });
    } catch (error: unknown) {
      mapRunRepoError(error);
    }
  }

  private remember(callerSessionId: string, conversationId: string): void {
    const opened = this.openedByCaller.get(callerSessionId) ?? new Set();
    opened.add(conversationId);
    this.openedByCaller.set(callerSessionId, opened);
  }
}

function parseMessage(input: {
  readonly [Key in keyof BotsMessageParams]: unknown;
}): BotsMessageParams {
  const parsed = BotsMessageParamsSchema.safeParse(input);
  if (!parsed.success) {
    throw new BotDomainError('INVALID_PARAMS', 'Invalid bot parameters.');
  }
  assertNoSlashCommand(parsed.data.prompt);
  return parsed.data;
}

function targetOf(
  conversation: BotConversationSnapshot['conversation'],
): BotPumpTarget {
  return {
    conversationId: conversation.id,
    botId: conversation.botId,
    workspaceRoot: conversation.workspaceRoot,
  };
}

/** Two paths that contain each other are the same folder; empty paths never match. */
function isSameRoot(a: string, b: string): boolean {
  return isPathWithinRoots(a, [b]) && isPathWithinRoots(b, [a]);
}

function isOwnedBy(
  { conversation }: BotConversationSnapshot,
  callerSessionId: string,
): boolean {
  return (
    conversation.kind === 'delegation' &&
    conversation.callerCap?.callerSessionId === callerSessionId
  );
}

function notOwned(): BotDomainError {
  return new BotDomainError(
    'BOT_SESSION_OWNED',
    'This bot task belongs to another session.',
  );
}

function describeRunFailure(error: string | null): string | null {
  if (error === null) return null;
  if (error === BOT_CONTEXT_FULL_ERROR) {
    return 'The task no longer fits the context of the bot session. Delegate a new, smaller task.';
  }
  if (error === BOT_DELEGATION_STOP_FAILED_ERROR) {
    return 'The task could not be stopped after its calling session ended.';
  }
  return sanitizePublicFailureReason({
    code: error,
    fallbackMessage: 'The bot run did not finish.',
  });
}
