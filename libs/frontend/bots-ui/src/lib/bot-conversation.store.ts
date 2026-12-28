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
  BotsMessageResult,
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
  buildAssistantRepliesByRunId,
  computeRunsSignature,
  mergeRunsNewestFirst,
  mergeTranscriptEntries,
  resolveConversationPollMode,
  type BotRolloverNotice,
} from './bot-conversation-store.helpers';
import { BotsClient } from './bots-client';
import { botErrorMessage, type BotFailure } from './bot-error-messages';
import { safeRpcCall } from './bots-store-helpers';

export type { BotRolloverNotice };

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
  private historySequence = 0;
  private transcriptSequence = 0;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private pollMode: 'none' | 'active' | 'idle' = 'none';
  private pollInFlight = false;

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
    this.destroyRef.onDestroy(() => this.stopPolling());
  }

  public start(botId: string, workspaceRoot: string): Promise<boolean> {
    return this.open(botId, workspaceRoot);
  }

  public async open(botId: string, workspaceRoot: string): Promise<boolean> {
    const token = ++this.openSequence;
    ++this.mutationSequence;
    ++this.statusSequence;
    ++this.sendSequence;
    ++this.stopSequence;
    ++this.rolloverSequence;
    ++this.historySequence;
    ++this.transcriptSequence;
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
    await this.refreshStatusInternal(token, mutationToken);
    if (
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    await this.refreshTopRunsInternal(token);
    if (
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    await this.refreshTranscriptInternal(token);
    if (
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    this.syncPolling();
    return true;
  }

  public async refresh(): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return;
    const token = this.openSequence;
    const mutationToken = this.mutationSequence;
    const applied = await this.refreshStatusInternal(token, mutationToken);
    if (
      !applied ||
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return;
    }
    await this.refreshTopRunsInternal(token);
    if (
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return;
    }
    await this.refreshTranscriptInternal(token);
    if (
      token !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return;
    }
    this.syncPolling();
  }

  public async send(
    prompt: string,
    mode: BotMessageMode = 'queue',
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

    let result: RpcResult<BotsMessageResult>;
    try {
      const clientMessageId = crypto.randomUUID();
      result = await safeRpcCall(() =>
        this.client.message({
          botId,
          workspaceRoot,
          prompt,
          clientMessageId,
          mode,
        }),
      );
    } finally {
      if (openToken === this.openSequence && sendToken === this.sendSequence) {
        this._sending.set(false);
      }
    }

    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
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
      return false;
    }

    this._conversation.set(result.data.conversation);
    await this.refreshStatusInternal(openToken, mutationToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    await this.refreshTopRunsInternal(openToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    await this.refreshTranscriptInternal(openToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return false;
    }
    this.syncPolling();
    return true;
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

    await this.refreshStatusInternal(openToken, mutationToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return result.data;
    }
    await this.refreshTopRunsInternal(openToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return result.data;
    }
    await this.refreshTranscriptInternal(openToken);
    if (
      openToken !== this.openSequence ||
      mutationToken !== this.mutationSequence
    ) {
      return result.data;
    }
    this.syncPolling();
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

    await this.refreshStatusInternal(openToken, activeMutation);
    if (
      openToken !== this.openSequence ||
      activeMutation !== this.mutationSequence
    ) {
      return result.data;
    }
    await this.refreshTopRunsInternal(openToken);
    if (
      openToken !== this.openSequence ||
      activeMutation !== this.mutationSequence
    ) {
      return result.data;
    }
    await this.refreshTranscriptInternal(openToken);
    if (
      openToken !== this.openSequence ||
      activeMutation !== this.mutationSequence
    ) {
      return result.data;
    }
    this.syncPolling();
    return result.data;
  }

  public async loadMoreHistory(): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    const cursor = this._nextCursor();
    if (!botId || !workspaceRoot || !cursor || this._loadingHistory()) return;

    const openToken = this.openSequence;
    const historyToken = ++this.historySequence;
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
        historyToken === this.historySequence
      ) {
        this._loadingHistory.set(false);
      }
    }
    if (
      openToken !== this.openSequence ||
      historyToken !== this.historySequence
    ) {
      return;
    }

    if (!result.isSuccess()) {
      this._historyError.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      return;
    }

    this._runs.update((current) =>
      mergeRunsNewestFirst(current, result.data.runs),
    );
    this._links.set(result.data.links);
    this._nextCursor.set(result.data.nextCursor);
    await this.refreshTranscriptInternal(openToken, cursor);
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
    ++this.historySequence;
    ++this.transcriptSequence;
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
    if (result.isSuccess() && result.data.conversation !== null) {
      this._conversation.set(result.data.conversation);
    }
    return true;
  }

  private async refreshTopRunsInternal(openToken: number): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return;
    const historyToken = ++this.historySequence;
    this._loadingHistory.set(true);
    let result: RpcResult<BotsRunsResult>;
    try {
      result = await safeRpcCall(() =>
        this.client.runs({ botId, workspaceRoot, limit: HISTORY_PAGE_SIZE }),
      );
    } finally {
      if (
        openToken === this.openSequence &&
        historyToken === this.historySequence
      ) {
        this._loadingHistory.set(false);
      }
    }
    if (
      openToken !== this.openSequence ||
      historyToken !== this.historySequence
    ) {
      return;
    }
    if (!result.isSuccess()) {
      this._historyError.set({
        code: result.errorCode,
        message: botErrorMessage(result.errorCode),
      });
      return;
    }
    this._historyError.set(null);
    const wasEmpty = this._runs().length === 0;
    this._runs.update((current) =>
      wasEmpty
        ? result.data.runs
        : mergeRunsNewestFirst(current, result.data.runs),
    );
    this._links.set(result.data.links);
    if (wasEmpty) {
      this._nextCursor.set(result.data.nextCursor);
    }
  }

  private async refreshTranscriptInternal(
    openToken: number,
    cursor?: string,
  ): Promise<void> {
    const botId = this._botId();
    const workspaceRoot = this._workspaceRoot();
    if (!botId || !workspaceRoot) return;
    const transcriptToken =
      cursor === undefined
        ? ++this.transcriptSequence
        : this.transcriptSequence;
    const result: RpcResult<BotsTranscriptResult> = await safeRpcCall(() =>
      this.client.transcript({
        botId,
        workspaceRoot,
        ...(cursor !== undefined ? { cursor } : {}),
        limit: HISTORY_PAGE_SIZE,
      }),
    );
    if (
      openToken !== this.openSequence ||
      (cursor === undefined && transcriptToken !== this.transcriptSequence)
    ) {
      return;
    }
    if (!result.isSuccess()) {
      return;
    }
    this._transcriptByRunId.update((current) =>
      mergeTranscriptEntries(current, result.data.entries),
    );
  }

  private syncPolling(): void {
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
    if (this.pollInFlight) return;
    const openToken = this.openSequence;
    const mutationToken = this.mutationSequence;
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
        await this.refreshTopRunsInternal(openToken);
        if (
          openToken !== this.openSequence ||
          mutationToken !== this.mutationSequence
        ) {
          return;
        }
        const settledToIdle = nextPhase === 'idle' && prevPhase !== 'idle';
        if (
          settledToIdle ||
          statusChanged ||
          computeRunsSignature(this._runs()) !== prevRunsKey
        ) {
          await this.refreshTranscriptInternal(openToken);
          if (
            openToken !== this.openSequence ||
            mutationToken !== this.mutationSequence
          ) {
            return;
          }
        }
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
