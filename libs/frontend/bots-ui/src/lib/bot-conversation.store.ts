import {
  DestroyRef,
  Injectable,
  NgZone,
  computed,
  inject,
  signal,
} from '@angular/core';
import type { RpcResult } from '@ptah-extension/core';
import type {
  BotConversation,
  BotConversationPhase,
  BotMessageMode,
  BotRun,
  BotSessionLink,
  BotsRolloverResult,
  BotsRunsResult,
  BotsStartResult,
  BotsStopResult,
  BotsTranscriptResult,
  BotTranscriptEntry,
} from '@ptah-extension/shared';
import {
  ACTIVE_POLL_INTERVAL_MS,
  HISTORY_PAGE_SIZE,
  IDLE_POLL_INTERVAL_MS,
  MAX_TRANSCRIPT_RETRY_ATTEMPTS,
  buildAssistantRepliesByRunId,
  clearCoveredTranscriptFailures,
  computeRunsSignature,
  computeTranscriptPageBound,
  isConfirmedPostLookupNonExistenceRefusal,
  isFailedNeverStartedRun,
  isUnacceptedNeverStartedRun,
  mergeLoadMorePage,
  mergeTopRunsPage,
  mergeTranscriptEntriesWithFreshness,
  recordFailedTranscriptPage,
  resolveConversationPollMode,
  resolveNextTranscriptPage,
  shouldRetainClientMessageId,
  type BotRolloverNotice,
  type CompletedTranscriptBound,
  type FailedTranscriptRetry,
  type SuspendedTailCursor,
  type TranscriptPageBound,
} from './bot-conversation-store.helpers';
import { BotsClient } from './bots-client';
import { botErrorMessage, type BotFailure } from './bot-error-messages';
import { safeRpcCall } from './bots-store-helpers';

export type { BotRolloverNotice };

interface DeferredPollRefresh {
  readonly openToken: number;
  readonly needsTranscript: boolean;
}

/**
 * Signal store for a bot conversation in a workspace: start/open, send
 * (queue/steer/if-idle), stop, rollover, cursor-paged run history, and
 * active-run polling (stopped on idle, clear, or destroy).
 */
@Injectable({ providedIn: 'root' })
export class BotConversationStore {
  private readonly client = inject(BotsClient);
  private readonly destroyRef = inject(DestroyRef);
  private readonly ngZone = inject(NgZone, { optional: true });

  private readonly _botId = signal<string | null>(null);
  private readonly _workspaceRoot = signal<string | null>(null);
  private readonly _conversation = signal<BotConversation | null>(null);
  private readonly _runs = signal<readonly BotRun[]>([]);
  private readonly _links = signal<readonly BotSessionLink[]>([]);
  private readonly _nextCursor = signal<string | null>(null);
  private readonly _loading = signal(false);
  private readonly _sending = signal(false);
  private readonly _stopping = signal(false);
  private readonly _rollingOver = signal(false);
  private readonly _loadingHistory = signal(false);
  private readonly _error = signal<BotFailure | null>(null);
  private readonly _historyError = signal<BotFailure | null>(null);
  private readonly _rolloverNotice = signal<BotRolloverNotice | null>(null);
  private readonly _cancelledByStop = signal<readonly BotRun[]>([]);
  private readonly _transcriptByRunId = signal<
    ReadonlyMap<string, readonly BotTranscriptEntry[]>
  >(new Map());

  private openSequence = 0;
  private mutationSequence = 0;
  private statusSequence = 0;
  private sendSequence = 0;
  private stopSequence = 0;
  private rolloverSequence = 0;
  private rolloverPreFailure: string | null = null;
  private topRunsSequence = 0;
  private loadMoreSequence = 0;
  private transcriptSequence = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollMode: 'none' | 'active' | 'idle' = 'none';
  private pollInFlight = false;
  private destroyed = false;
  private pendingClientMessage: {
    readonly key: string;
    readonly id: string;
    readonly uncertain: boolean;
  } | null = null;
  private suspendedTails: SuspendedTailCursor[] = [];
  private deferredPollRefresh: DeferredPollRefresh | null = null;
  private readonly failedTranscriptPages = new Map<
    string,
    FailedTranscriptRetry
  >();
  private readonly completedTranscriptBounds = new Map<
    string,
    CompletedTranscriptBound
  >();
  private readonly transcriptRunFreshness = new Map<string, number>();
  private pollTickCount = 0;

  public readonly botId = this._botId.asReadonly();
  public readonly workspaceRoot = this._workspaceRoot.asReadonly();
  public readonly conversation = this._conversation.asReadonly();
  public readonly runs = this._runs.asReadonly();
  public readonly links = this._links.asReadonly();
  public readonly nextCursor = this._nextCursor.asReadonly();
  public readonly hasMoreHistory = computed(() => this._nextCursor() !== null);
  public readonly loading = this._loading.asReadonly();
  public readonly sending = this._sending.asReadonly();
  public readonly stopping = this._stopping.asReadonly();
  public readonly rollingOver = this._rollingOver.asReadonly();
  public readonly loadingHistory = this._loadingHistory.asReadonly();
  public readonly busy = computed(
    () =>
      this._loading() ||
      this._sending() ||
      this._stopping() ||
      this._rollingOver(),
  );
  public readonly error = this._error.asReadonly();
  public readonly historyError = this._historyError.asReadonly();
  public readonly rolloverNotice = this._rolloverNotice.asReadonly();
  public readonly cancelledByStop = this._cancelledByStop.asReadonly();
  public readonly transcriptByRunId = this._transcriptByRunId.asReadonly();
  public readonly assistantReplyByRunId = computed<ReadonlyMap<string, string>>(
    () => buildAssistantRepliesByRunId(this._transcriptByRunId()),
  );

  public readonly phase = computed<BotConversationPhase | null>(
    () => this._conversation()?.phase ?? null,
  );
  public readonly activeRun = computed(
    () => this._conversation()?.activeRun ?? null,
  );
  public readonly queuedRuns = computed(
    () => this._conversation()?.queued ?? [],
  );
  public readonly rolloverPrompt = computed(
    () => this._conversation()?.rolloverPrompt ?? null,
  );
  public readonly historyRuns = computed(() => {
    const conv = this._conversation();
    const liveIds = new Set<string>();
    if (conv?.activeRun) liveIds.add(conv.activeRun.id);
    if (conv) for (const q of conv.queued) liveIds.add(q.id);
    return this._runs().filter((run) => !liveIds.has(run.id));
  });

  public constructor() {
    this.destroyRef.onDestroy(() => {
      this.destroyed = true;
      this.clear();
    });
  }

  public start(botId: string, workspaceRoot: string): Promise<boolean> {
    return this.open(botId, workspaceRoot);
  }

  public async open(botId: string, workspaceRoot: string): Promise<boolean> {
    const sameIdentity =
      this._botId() === botId && this._workspaceRoot() === workspaceRoot;
    const token = ++this.openSequence;
    ++this.mutationSequence;
    ++this.statusSequence;
    ++this.sendSequence;
    ++this.stopSequence;
    ++this.rolloverSequence;
    ++this.topRunsSequence;
    ++this.loadMoreSequence;
    ++this.transcriptSequence;
    if (!sameIdentity) {
      this.pendingClientMessage = null;
    }
    this.suspendedTails = [];
    this.deferredPollRefresh = null;
    this.failedTranscriptPages.clear();
    this.completedTranscriptBounds.clear();
    this.transcriptRunFreshness.clear();
    this.pollTickCount = 0;
    this.stopPolling();

    this._botId.set(botId);
    this._workspaceRoot.set(workspaceRoot);
    this._conversation.set(null);
    this._runs.set([]);
    this._links.set([]);
    this._nextCursor.set(null);
    this._error.set(null);
    this._historyError.set(null);
    this._rolloverNotice.set(null);
    this._cancelledByStop.set([]);
    this._transcriptByRunId.set(new Map());
    this._loading.set(true);
    this._sending.set(false);
    this._stopping.set(false);
    this._rollingOver.set(false);
    this._loadingHistory.set(false);

    let startResult: RpcResult<BotsStartResult>;
    try {
      startResult = await safeRpcCall(() =>
        this.client.start({ botId, workspaceRoot }),
      );
    } finally {
      if (token === this.openSequence) {
        this._loading.set(false);
      }
    }
    if (token !== this.openSequence) return false;

    if (!startResult.isSuccess()) {
      this._error.set({
        code: startResult.errorCode,
        message: botErrorMessage(startResult.errorCode),
      });
      return false;
    }

    const mutationToken = this.mutationSequence;
    this._conversation.set(startResult.data.conversation);
    return this.syncAfterMutation(token, mutationToken);
  }

  public async refresh(): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return;
    await this.syncAfterMutation(
      this.openSequence,
      this.mutationSequence,
      true,
    );
  }

  public async send(
    prompt: string,
    mode: BotMessageMode = 'queue',
    draftRevision?: number,
  ): Promise<boolean> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot || !prompt.trim()) return false;

    const openToken = this.openSequence;
    const sendToken = ++this.sendSequence;
    const mutationToken = ++this.mutationSequence;
    ++this.statusSequence;
    this._error.set(null);
    this._cancelledByStop.set([]);
    this._sending.set(true);

    const dedupKey = `${botId}\0${workspaceRoot}\0${mode}\0${
      draftRevision !== undefined ? `rev:${draftRevision}` : `prompt:${prompt}`
    }`;
    const existingPending =
      this.pendingClientMessage?.key === dedupKey
        ? this.pendingClientMessage
        : null;
    const clientMessageId = existingPending?.id ?? crypto.randomUUID();
    const wasUncertain = existingPending?.uncertain ?? false;
    this.pendingClientMessage = {
      key: dedupKey,
      id: clientMessageId,
      uncertain: wasUncertain,
    };

    try {
      const result = await safeRpcCall(() =>
        this.client.message({
          botId,
          workspaceRoot,
          prompt,
          clientMessageId,
          mode,
        }),
      );

      if (sendToken !== this.sendSequence) {
        return false;
      }
      if (
        openToken !== this.openSequence ||
        mutationToken !== this.mutationSequence
      ) {
        if (
          (!result.isSuccess() &&
            isConfirmedPostLookupNonExistenceRefusal(result.errorCode)) ||
          (result.isSuccess() && isUnacceptedNeverStartedRun(result.data.run))
        ) {
          this.retireClientMessageId(clientMessageId);
        } else {
          this.markClientMessageUncertain(clientMessageId);
        }
        return false;
      }

      ++this.statusSequence;
      if (!result.isSuccess()) {
        if (shouldRetainClientMessageId(result.errorCode, wasUncertain)) {
          this.markClientMessageUncertain(clientMessageId);
        } else {
          this.retireClientMessageId(clientMessageId);
        }
        this._error.set({
          code: result.errorCode,
          message: botErrorMessage(result.errorCode),
        });
        await this.refreshStatusInternal(openToken, mutationToken);
        if (
          openToken === this.openSequence &&
          mutationToken === this.mutationSequence
        ) {
          this.syncPolling();
        }
        return false;
      }

      this.retireClientMessageId(clientMessageId);
      this._conversation.set(result.data.conversation);
      await this.syncAfterMutation(openToken, mutationToken);
      if (openToken !== this.openSequence || sendToken !== this.sendSequence) {
        return false;
      }
      const ackRun = result.data.run;
      const syncedRun = this._runs().find((run) => run.id === ackRun.id);
      const cancelledDuringSync =
        this._cancelledByStop().some((run) => run.id === ackRun.id) ||
        syncedRun?.state === 'cancelled';
      const failedNeverStarted = isFailedNeverStartedRun(ackRun)
        ? ackRun
        : syncedRun && isFailedNeverStartedRun(syncedRun)
          ? syncedRun
          : null;
      if (failedNeverStarted !== null) {
        const errorCode = failedNeverStarted.error || undefined;
        this._error.set({
          code: errorCode,
          message: botErrorMessage(errorCode),
        });
        return false;
      }
      // A run that is already cancelled (either before this reply arrived or by
      // a Stop while syncing) was not accepted for work: keep the draft so an
      // explicit resend gets a fresh message id.
      return ackRun.state !== 'cancelled' && !cancelledDuringSync;
    } finally {
      if (openToken === this.openSequence && sendToken === this.sendSequence) {
        this._sending.set(false);
      }
    }
  }

  public async stop(): Promise<BotsStopResult | null> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return null;

    const openToken = this.openSequence;
    const stopToken = ++this.stopSequence;
    const mutationToken = ++this.mutationSequence;
    ++this.statusSequence;
    this._error.set(null);
    this._stopping.set(true);

    let result: RpcResult<BotsStopResult>;
    try {
      result = await safeRpcCall(() =>
        this.client.stop({ botId, workspaceRoot }),
      );
    } finally {
      if (openToken === this.openSequence && stopToken === this.stopSequence) {
        this._stopping.set(false);
      }
    }

    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return null;
    }

    ++this.statusSequence;
    if (!result.isSuccess()) {
      this._error.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      await this.refreshStatusInternal(openToken, mutationToken);
      if (
        openToken === this.openSequence &&
        mutationToken === this.mutationSequence
      ) {
        this.syncPolling();
      }
      return null;
    }

    const rolloverAck =
      result.data.conversation.phase !== 'rolling-over' &&
      result.data.conversation.lastRolloverFailure !== null &&
      (this.rolloverPreFailure === null ||
        result.data.conversation.lastRolloverFailure !==
          this.rolloverPreFailure);
    if (rolloverAck) {
      ++this.rolloverSequence;
      this._rollingOver.set(false);
    }
    this._conversation.set(result.data.conversation);
    this._cancelledByStop.set(result.data.cancelled);
    this.syncPolling();

    await this.syncAfterMutation(openToken, mutationToken);
    return result.data;
  }

  public async rollover(): Promise<BotsRolloverResult | null> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return null;

    const openToken = this.openSequence;
    const rolloverToken = ++this.rolloverSequence;
    const mutationToken = ++this.mutationSequence;
    this.rolloverPreFailure = this._conversation()?.lastRolloverFailure ?? null;
    ++this.statusSequence;
    this._error.set(null);
    this._rolloverNotice.set(null);
    this._rollingOver.set(true);
    this.syncPolling();

    let result: RpcResult<BotsRolloverResult>;
    try {
      result = await safeRpcCall(() =>
        this.client.rollover({ botId, workspaceRoot }),
      );
    } finally {
      if (
        openToken === this.openSequence &&
        rolloverToken === this.rolloverSequence
      ) {
        this._rollingOver.set(false);
        this.syncPolling();
      }
    }

    if (
      openToken !== this.openSequence ||
      rolloverToken !== this.rolloverSequence ||
      this._stopping()
    ) {
      return null;
    }

    const activeMutation =
      mutationToken === this.mutationSequence
        ? mutationToken
        : this.mutationSequence;
    ++this.statusSequence;
    if (!result.isSuccess()) {
      this._error.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      await this.refreshStatusInternal(openToken, activeMutation);
      if (
        openToken === this.openSequence &&
        activeMutation === this.mutationSequence
      ) {
        this.syncPolling();
      }
      return null;
    }

    this._conversation.set(result.data.conversation);
    if (result.data.outcome === 'kept') {
      this._rolloverNotice.set({
        outcome: 'kept',
        message:
          result.data.reason ??
          result.data.conversation.lastRolloverFailure ??
          'Rollover could not be completed. The previous session link was kept.',
      });
    } else {
      this._rolloverNotice.set({
        outcome: 'rolled-over',
        message: 'Started a fresh session link.',
      });
    }
    this.syncPolling();

    await this.syncAfterMutation(openToken, activeMutation);
    return result.data;
  }

  public async loadMoreHistory(): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    const cursor = this._nextCursor();
    if (!botId || !workspaceRoot || !cursor || this._loadingHistory()) return;

    const openToken = this.openSequence;
    const loadMoreToken = ++this.loadMoreSequence;
    this._historyError.set(null);
    this._loadingHistory.set(true);

    let result: RpcResult<BotsRunsResult>;
    try {
      result = await safeRpcCall(() =>
        this.client.runs({
          botId,
          workspaceRoot,
          cursor,
          limit: HISTORY_PAGE_SIZE,
        }),
      );
    } finally {
      if (
        openToken === this.openSequence &&
        loadMoreToken === this.loadMoreSequence
      ) {
        this._loadingHistory.set(false);
      }
    }
    if (
      openToken !== this.openSequence ||
      loadMoreToken !== this.loadMoreSequence
    ) {
      return;
    }

    if (!result.isSuccess()) {
      this._historyError.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      await this.replayDeferredPollRefresh(openToken, true);
      return;
    }

    const merged = mergeLoadMorePage(
      this._runs(),
      this._nextCursor(),
      this.suspendedTails,
      cursor,
      result.data.runs,
      result.data.nextCursor,
    );
    this._runs.set(merged.runs);
    this._links.set(result.data.links);
    this._nextCursor.set(merged.nextCursor);
    this.suspendedTails = merged.suspendedTails;
    await this.refreshTranscriptInternal(openToken, result.data.runs);
    if (openToken !== this.openSequence) {
      return;
    }
    await this.replayDeferredPollRefresh(openToken, false);
  }

  public dismissError(): void {
    this._error.set(null);
  }

  public dismissCancelledByStop(): void {
    this._cancelledByStop.set([]);
  }

  public clear(): void {
    ++this.openSequence;
    ++this.mutationSequence;
    ++this.statusSequence;
    ++this.sendSequence;
    ++this.stopSequence;
    ++this.rolloverSequence;
    ++this.topRunsSequence;
    ++this.loadMoreSequence;
    ++this.transcriptSequence;
    this.pendingClientMessage = null;
    this.suspendedTails = [];
    this.deferredPollRefresh = null;
    this.failedTranscriptPages.clear();
    this.completedTranscriptBounds.clear();
    this.transcriptRunFreshness.clear();
    this.pollTickCount = 0;
    this.stopPolling();
    this._botId.set(null);
    this._workspaceRoot.set(null);
    this._conversation.set(null);
    this._runs.set([]);
    this._links.set([]);
    this._nextCursor.set(null);
    this._loading.set(false);
    this._sending.set(false);
    this._stopping.set(false);
    this._rollingOver.set(false);
    this._loadingHistory.set(false);
    this._error.set(null);
    this._historyError.set(null);
    this._rolloverNotice.set(null);
    this._cancelledByStop.set([]);
    this._transcriptByRunId.set(new Map());
  }

  private async refreshStatusInternal(
    openToken: number,
    mutationToken = this.mutationSequence,
  ): Promise<boolean> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return false;
    const statusToken = ++this.statusSequence;
    const result = await safeRpcCall(() =>
      this.client.status({ botId, workspaceRoot }),
    );
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence ||
      statusToken !== this.statusSequence
    ) {
      return false;
    }
    if (!result.isSuccess() && result.errorCode === 'BOT_NOT_FOUND') {
      // The bot was deleted: nothing to poll or to show. An error that a
      // failed send recorded stays visible.
      const error = this._error();
      this.clear();
      this._error.set(error);
      return false;
    }
    if (result.isSuccess() && result.data.conversation !== null) {
      this._conversation.set(result.data.conversation);
    }
    return true;
  }

  private async syncAfterMutation(
    openToken: number,
    mutationToken: number,
    requireStatusApplied = false,
  ): Promise<boolean> {
    const applied = await this.refreshStatusInternal(openToken, mutationToken);
    if (
      (requireStatusApplied && !applied) ||
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    const topPage = await this.refreshTopRunsInternal(openToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    if (topPage) {
      await this.refreshTranscriptInternal(openToken, topPage);
      if (
        openToken !== this.openSequence ||
        mutationToken !== this.mutationSequence
      ) {
        return false;
      }
    }
    this.syncPolling();
    return true;
  }

  private markClientMessageUncertain(id: string): void {
    if (
      this.pendingClientMessage?.id === id &&
      !this.pendingClientMessage.uncertain
    ) {
      this.pendingClientMessage = {
        ...this.pendingClientMessage,
        uncertain: true,
      };
    }
  }

  private retireClientMessageId(id: string): void {
    if (this.pendingClientMessage?.id === id) {
      this.pendingClientMessage = null;
    }
  }

  private async refreshTopRunsInternal(
    openToken: number,
  ): Promise<readonly BotRun[] | null> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return null;
    const topRunsToken = ++this.topRunsSequence;
    const result = await safeRpcCall(() =>
      this.client.runs({ botId, workspaceRoot, limit: HISTORY_PAGE_SIZE }),
    );
    if (
      openToken !== this.openSequence ||
      topRunsToken !== this.topRunsSequence
    ) {
      return null;
    }
    if (!result.isSuccess()) {
      this._historyError.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      return null;
    }
    this._historyError.set(null);
    const merged = mergeTopRunsPage(
      this._runs(),
      this._nextCursor(),
      this.suspendedTails,
      result.data.runs,
      result.data.nextCursor,
    );
    this._runs.set(merged.runs);
    this._nextCursor.set(merged.nextCursor);
    this.suspendedTails = merged.suspendedTails;
    this._links.set(result.data.links);
    return result.data.runs;
  }

  private async refreshTranscriptInternal(
    openToken: number,
    runs: readonly BotRun[],
  ): Promise<void> {
    const bound = computeTranscriptPageBound(runs);
    if (!bound) return;
    await this.fetchTranscriptBound(openToken, bound);
  }

  private async fetchTranscriptBound(
    openToken: number,
    bound: TranscriptPageBound,
  ): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return;
    const requestSeq = ++this.transcriptSequence;
    let cursor = bound.cursor;
    let limit = bound.limit;
    let prevCursorNum = Number(bound.cursor);
    let anyIncomplete = false;
    let failed = false;

    for (let page = 1; page <= bound.limit; page++) {
      const result: RpcResult<BotsTranscriptResult> = await safeRpcCall(() =>
        this.client.transcript({
          botId,
          workspaceRoot,
          cursor,
          limit,
        }),
      );
      if (openToken !== this.openSequence) {
        return;
      }
      if (!result.isSuccess()) {
        failed = true;
        break;
      }
      this._transcriptByRunId.update((current) =>
        mergeTranscriptEntriesWithFreshness(
          current,
          this.transcriptRunFreshness,
          result.data.entries,
          requestSeq,
        ),
      );
      if (result.data.incomplete === true) {
        anyIncomplete = true;
      }
      const next = resolveNextTranscriptPage(
        bound,
        prevCursorNum,
        result.data.nextCursor,
        page,
      );
      if (next.action === 'done') {
        break;
      }
      if (next.action === 'fail') {
        failed = true;
        break;
      }
      cursor = next.cursor;
      limit = next.limit;
      prevCursorNum = next.cursorNum;
    }

    if (failed || anyIncomplete) {
      recordFailedTranscriptPage(
        this.failedTranscriptPages,
        bound,
        this.pollTickCount,
        requestSeq,
        this.completedTranscriptBounds,
      );
      return;
    }
    clearCoveredTranscriptFailures(
      this.failedTranscriptPages,
      bound,
      requestSeq,
      this.completedTranscriptBounds,
    );
  }

  private async retryDueTranscriptPages(
    openToken: number,
    mutationToken: number,
    currentTick: number,
  ): Promise<void> {
    const due = [...this.failedTranscriptPages.values()].filter(
      (entry) =>
        entry.attempts < MAX_TRANSCRIPT_RETRY_ATTEMPTS &&
        entry.nextPollTick <= currentTick,
    );
    for (const entry of due) {
      if (
        openToken !== this.openSequence ||
        mutationToken !== this.mutationSequence
      ) {
        return;
      }
      await this.fetchTranscriptBound(openToken, entry.bound);
    }
  }

  private async replayDeferredPollRefresh(
    openToken: number,
    preserveHistoryError: boolean,
  ): Promise<void> {
    if (
      this.deferredPollRefresh === null ||
      this.deferredPollRefresh.openToken !== openToken ||
      openToken !== this.openSequence
    ) {
      return;
    }
    const deferred = this.deferredPollRefresh;
    this.deferredPollRefresh = null;
    if (preserveHistoryError && !deferred.needsTranscript) {
      return;
    }
    const savedError = preserveHistoryError ? this._historyError() : null;
    const prevRunsKey = computeRunsSignature(this._runs());
    const topPage = await this.refreshTopRunsInternal(openToken);
    if (openToken !== this.openSequence) return;
    if (preserveHistoryError && savedError && this._historyError() === null) {
      this._historyError.set(savedError);
    }
    if (
      topPage &&
      (deferred.needsTranscript ||
        computeRunsSignature(this._runs()) !== prevRunsKey)
    ) {
      await this.refreshTranscriptInternal(openToken, topPage);
      if (openToken !== this.openSequence) return;
    }
    this.syncPolling();
  }

  private syncPolling(): void {
    if (this.destroyed) {
      this.stopPolling();
      return;
    }
    const targetMode = resolveConversationPollMode(
      this._botId(),
      this._workspaceRoot(),
      this._conversation(),
      this._rollingOver(),
    );
    if (targetMode === 'none') {
      this.stopPolling();
      return;
    }
    if (targetMode === this.pollMode && this.pollTimer !== null) {
      return;
    }
    this.stopPolling();
    const intervalMs =
      targetMode === 'active' ? ACTIVE_POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
    const startTimer = () => {
      this.pollTimer = setInterval(() => {
        if (this.ngZone) {
          this.ngZone.run(() => void this.pollTick());
        } else {
          void this.pollTick();
        }
      }, intervalMs);
    };
    if (this.ngZone) {
      this.ngZone.runOutsideAngular(startTimer);
    } else {
      startTimer();
    }
    this.pollMode = targetMode;
  }

  private async pollTick(): Promise<void> {
    if (this.pollInFlight || this.destroyed) return;
    const openToken = this.openSequence;
    const mutationToken = this.mutationSequence;
    const currentTick = ++this.pollTickCount;
    const prevPhase = this._conversation()?.phase;
    const prevActiveId = this._conversation()?.activeRun?.id ?? null;
    const prevActiveState = this._conversation()?.activeRun?.state ?? null;
    const prevRunsKey = computeRunsSignature(this._runs());
    this.pollInFlight = true;
    try {
      const applied = await this.refreshStatusInternal(
        openToken,
        mutationToken,
      );
      if (
        !applied ||
        openToken !== this.openSequence ||
        mutationToken !== this.mutationSequence
      ) {
        return;
      }
      const nextPhase = this._conversation()?.phase;
      const nextActiveId = this._conversation()?.activeRun?.id ?? null;
      const nextActiveState = this._conversation()?.activeRun?.state ?? null;
      const statusChanged =
        nextPhase !== prevPhase ||
        nextActiveId !== prevActiveId ||
        nextActiveState !== prevActiveState;
      if (statusChanged || nextPhase === 'idle') {
        const settledToIdle = nextPhase === 'idle' && prevPhase !== 'idle';
        if (this._loadingHistory()) {
          this.deferredPollRefresh = {
            openToken,
            needsTranscript:
              (this.deferredPollRefresh?.needsTranscript ?? false) ||
              settledToIdle ||
              statusChanged,
          };
        } else {
          const topPage = await this.refreshTopRunsInternal(openToken);
          if (
            openToken !== this.openSequence ||
            mutationToken !== this.mutationSequence
          ) {
            return;
          }
          if (
            topPage &&
            (settledToIdle ||
              statusChanged ||
              computeRunsSignature(this._runs()) !== prevRunsKey)
          ) {
            await this.refreshTranscriptInternal(openToken, topPage);
            if (
              openToken !== this.openSequence ||
              mutationToken !== this.mutationSequence
            ) {
              return;
            }
          }
        }
      }
      await this.retryDueTranscriptPages(openToken, mutationToken, currentTick);
      if (
        openToken !== this.openSequence ||
        mutationToken !== this.mutationSequence
      ) {
        return;
      }
      this.syncPolling();
    } finally {
      this.pollInFlight = false;
    }
  }

  private stopPolling(): void {
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
    this.pollMode = 'none';
  }
}
