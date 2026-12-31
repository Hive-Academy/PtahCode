/**
 * Chat stream broadcaster.
 *
 * Owns the webview broadcast loop (`streamEventsToWebview`). Moves
 * the events from `chat-rpc.handlers.ts` to each host. The streaming lifecycle
 * preserves:
 *
 *   - Typed provider failures and legacy abort classification.
 *   - Token-owned cleanup on stream exit, including a failed start or resume.
 *   - Every `MESSAGE_TYPES.CHAT_*` payload shape.
 *   - Ptah-CLI child-session metadata save.
 *   - Background-agent registration on `background_agent_started` events.
 *
 * ## Chunk coalescing (TASK_2026_323 B7)
 *
 * `CHAT_CHUNK` messages are buffered by {@link StreamBatchBuffer} and delivered
 * as `MESSAGE_TYPES.BATCH` envelopes. See that file for the ordering and
 * failure rules. Two invariants live HERE rather than there:
 *
 *  - **The loop never awaits each chunk's transport round-trip.** Below the
 *    transport cap, `push()` returns immediately; only a full in-flight window
 *    pauses the SDK drain until one send settles. Turn boundaries still await:
 *    the buffer is flushed before `CHAT_COMPLETE` and before `CHAT_ERROR`, so a
 *    completion can never overtake the chunks it completes.
 *  - **All three transports unwrap a batch.** `MessageRouterService` for the
 *    two webview hosts, `CliWebviewManagerAdapter` for CLI/TUI. The CLI one is
 *    load-bearing and easy to miss: that transport emits the message `type` as
 *    an EventEmitter event NAME, and four consumers subscribe to `'chat:chunk'`
 *    by name (`chat-bridge`, `session-submit.service`, `anthropic-proxy.service`,
 *    the TUI's `use-chat`). Without de-batching there they go silent — no
 *    error, no fallback.
 *
 * ## The per-event debug log is NOT level-guarded, deliberately
 *
 * `Logger.log` already returns on `!shouldLog(level)` BEFORE it stringifies its
 * args (`logger.ts:203`, ahead of the `JSON.stringify` at `:206-217`), so at the
 * default production level nothing is serialised. A level guard here would
 * therefore buy nothing, and `Logger` exposes no public level accessor to write
 * one with (`minLevel` and `shouldLog` are both private). What a per-event call
 * DOES cost unconditionally is the template literal, the rest-args array and the
 * context object — small, but paid on every event of every session. Sampling
 * every {@link DEBUG_LOG_EVERY_N_EVENTS}th event removes that without hiding
 * anything: turn boundaries and errors log their own totals regardless.
 */

import { randomUUID } from 'node:crypto';
import { redactPersonaError } from '../session/redact-persona-error';
import { injectable, inject } from 'tsyringe';
import {
  Logger,
  TOKENS,
  SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import type { SentryService } from '@ptah-extension/vscode-core';
import {
  SDK_TOKENS,
  ProviderTurnEndError,
  SessionMetadataStore,
  SessionTurnStateRegistry,
  toTurnStateEvent,
  isWebviewReportedError,
} from '@ptah-extension/agent-sdk';
import type {
  IAgentAdapter,
  SessionEndCause,
  SessionId,
  FlatStreamEventUnion,
  BackgroundAgentStartedEvent,
  TurnStateEvent,
} from '@ptah-extension/shared';
import { isTerminalTurnPhase, MESSAGE_TYPES } from '@ptah-extension/shared';

import { CHAT_TOKENS } from '../tokens';
import type { ChatPtahCliService } from '../ptah-cli/chat-ptah-cli.service';
import { StreamBatchBuffer } from './stream-batch-buffer';
import type { ChatStreamDeliveryCoordinator } from './chat-stream-delivery-coordinator.service';

/**
 * Same symbol as `CLI_AGENT_RUNTIME_TOKENS.HANDOFF_TURN_FLUSH`. Inlined so
 * this class does not value-import the cli-agent-runtime barrel: several
 * rpc-handlers specs replace that barrel with a partial `jest.mock`.
 */
const HANDOFF_TURN_FLUSH = Symbol.for('HandoffTurnFlush');

interface HandoffTurnFlushHook {
  onCallerTurnFlushed(notice: {
    readonly tabId: string;
    readonly sessionId: string;
  }): void;
}

export interface WebviewManager {
  sendMessage(viewType: string, type: string, payload: unknown): Promise<void>;
  broadcastMessage(type: string, payload: unknown): Promise<void>;
}

/**
 * Emit the per-event debug line once every N events. See the class doc for why
 * this is sampling rather than a level guard.
 */
export const DEBUG_LOG_EVERY_N_EVENTS = 100;

/** One `turn_state` event as a stream loop published it, before visibility routing. */
export interface TurnStateObservation {
  readonly tabId: string;
  readonly sessionId: string | undefined;
  readonly event: TurnStateEvent;
}

/** While active, no loop of this session sends anything to this tab. */
interface TabDetachment {
  readonly tabId: string;
  readonly sessionId: string;
  active: boolean;
}

/** What {@link ChatStreamBroadcaster.detachTab} returns; call one of the two. */
export interface DetachedTab {
  /** The tab stays with the session: its loops send to the tab again. */
  reattach(): void;
  /** The session ended: only a loop that starts later is attached again. */
  ended(): void;
}

/** One stream loop. */
interface StreamRun {
  sessionId: string;
  readonly tabId: string;
  stopped: boolean;
  detachment?: TabDetachment;
}

export type TurnStateListener = (observation: TurnStateObservation) => void;

@injectable()
export class ChatStreamBroadcaster {
  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.WEBVIEW_MANAGER)
    private readonly webviewManager: WebviewManager,
    @inject(TOKENS.AGENT_ADAPTER)
    private readonly sdkAdapter: IAgentAdapter,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly subagentRegistry: SubagentRegistryService,
    @inject(TOKENS.SENTRY_SERVICE)
    private readonly sentryService: SentryService,
    @inject(SDK_TOKENS.SDK_SESSION_METADATA_STORE)
    private readonly sessionMetadataStore: SessionMetadataStore,
    @inject(CHAT_TOKENS.PTAH_CLI)
    private readonly ptahCli: ChatPtahCliService,
    @inject(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY)
    private readonly turnState: SessionTurnStateRegistry,
    @inject(CHAT_TOKENS.STREAM_DELIVERY_COORDINATOR, { isOptional: true })
    private readonly deliveryCoordinator: ChatStreamDeliveryCoordinator | null = null,
    @inject(HANDOFF_TURN_FLUSH, { isOptional: true })
    private readonly handoffTurnFlush: HandoffTurnFlushHook | null = null,
  ) {}

  private readonly streamingSessionIds = new Map<string, StreamRun>();
  private readonly activeTileStreamBySession = new Map<string, StreamRun>();
  private readonly streamRunsByTab = new Map<string, StreamRun>();
  private readonly tabDetachments = new Set<TabDetachment>();
  private readonly streamEnds = new Map<
    string,
    {
      readonly tabId: string;
      readonly endedAt: number;
      readonly clean: boolean;
      stopped: boolean;
      tabRebound?: boolean;
    }
  >();
  // One wrapper object per registration, so registering the same function
  // twice yields two independent disposers.
  private readonly turnStateListeners = new Set<{
    readonly listener: TurnStateListener;
  }>();

  /**
   * Observe every `turn_state` event any stream loop publishes, including the
   * synthetic idle this loop forces at its end (P2-D28). Listeners run before
   * the delivery coordinator's visibility routing, so they also see the
   * non-terminal and `retirementOnly` events it drops for hidden tabs. A
   * throwing listener is logged and never interrupts the stream. The returned
   * disposer removes this one registration; calling it again does nothing.
   */
  onTurnState(listener: TurnStateListener): () => void {
    const entry = { listener };
    this.turnStateListeners.add(entry);
    return () => {
      this.turnStateListeners.delete(entry);
    };
  }

  private notifyTurnState(
    tabId: string,
    sessionId: string | undefined,
    event: TurnStateEvent,
  ): void {
    if (this.turnStateListeners.size === 0) return;
    const observation: TurnStateObservation = { tabId, sessionId, event };
    // Snapshot: a listener may dispose itself or register another mid-call.
    for (const { listener } of [...this.turnStateListeners]) {
      try {
        listener(observation);
      } catch (error: unknown) {
        this.logger.error(
          '[RPC] Turn state listener failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    }
  }

  getStreamEnd(sessionId: string) {
    return this.streamEnds.get(sessionId);
  }

  invalidateStreamEndsForTab(tabId: string, boundSessionId: string): void {
    for (const [sessionId, end] of this.streamEnds) {
      if (end.tabId === tabId && sessionId !== boundSessionId)
        end.tabRebound = true;
    }
  }

  noteUserStop(id: string): void {
    for (const [tabId, run] of this.streamRunsByTab) {
      if (tabId === id || run.sessionId === id) run.stopped = true;
    }
    for (const [sessionId, end] of this.streamEnds) {
      if (sessionId === id || end.tabId === id) end.stopped = true;
    }
  }

  /**
   * Mark stopped only the run/end record that is still exactly this
   * (tabId, sessionId) pair (#1577). Unlike `noteUserStop`, this never
   * touches a run or end whose session no longer matches: `tabId` may
   * already be rebound to a different session by the time this
   * fire-and-forget `chat:tab-closed` notification arrives, and a plain
   * tabId match (as `noteUserStop` does) would then wrongly stop that
   * newer, unrelated session's run or stream-end record.
   */
  noteTabClosed(tabId: string, sessionId: string): void {
    const run = this.streamRunsByTab.get(tabId);
    if (run?.sessionId === sessionId) run.stopped = true;
    const end = this.streamEnds.get(sessionId);
    if (end?.tabId === tabId) end.stopped = true;
  }

  /**
   * The tab continues with another session (provider carry-over) and this one
   * is about to end. Its loops then send nothing more to the tab: a late idle
   * state, completion or error would settle the new chat's turn. Call it
   * before the new session starts: that start can abort this one, and it
   * replaces the loop registered under the tab id. A loop this session starts
   * later is covered too, because a native runtime opens one for each turn.
   */
  detachTab(tabId: string, sessionId: string): DetachedTab {
    const detachment: TabDetachment = { tabId, sessionId, active: true };
    this.tabDetachments.add(detachment);
    for (const run of this.streamingSessionIds.values()) {
      if (run.tabId === tabId && run.sessionId === sessionId)
        run.detachment = detachment;
    }
    return {
      reattach: () => {
        detachment.active = false;
        this.tabDetachments.delete(detachment);
      },
      ended: () => {
        this.tabDetachments.delete(detachment);
      },
    };
  }

  /**
   * True while a broadcast loop is attached to this id — the liveness signal
   * that registry presence (`isSessionActive`) is NOT. Callers deciding
   * "continue into the live session vs. resume it" must consult this, since a
   * registered session whose loop has exited can no longer deliver events.
   *
   * Keyed by whatever `streamEventsToWebview` was called with: the tabId for a
   * fresh `chat:start`, the real session UUID for a resume. Callers holding
   * both should check both.
   */
  isStreaming(sessionId: string): boolean {
    return this.streamingSessionIds.has(sessionId);
  }

  /**
   * Stream flat events to webview
   * Handles SDK AsyncIterable<FlatStreamEventUnion> → webview messages.
   *
   * The webview rebuilds ExecutionNode trees at render time from these flat events.
   * Events include tabId for routing and sessionId (real SDK UUID) for storage.
   *
   * IMPORTANT: With streaming input mode, the for-await-of loop may never complete
   * because SDK keeps the session open for multi-turn. We must send chat:complete
   * on message_complete event for proper turn-level completion.
   */
  async streamEventsToWebview(
    sessionId: SessionId,
    stream: AsyncIterable<FlatStreamEventUnion>,
    tabId: string,
    surfaceMode?: boolean,
    preferences?: string,
  ): Promise<void> {
    this.logger.info(
      `[RPC] streamExecutionNodesToWebview STARTED for session ${sessionId}, tabId ${tabId}`,
    );
    let eventCount = 0;
    let turnCompleteSent = false;
    let childMetadataSaved = false;
    const isPtahCliSession = this.ptahCli.hasSession(tabId);
    let streamExitedNormally = false;
    let endCause: SessionEndCause = 'stream-exit';
    let recordReplaced = false;
    let sessionConfirmedEnded = false;
    let endedByThisLoop = false;
    // The id the turn state is keyed under. `sessionId` is the tabId for a
    // fresh session; the events carry the real SDK UUID once known, and the
    // registry's alias (`rekey`) covers the gap either way (TASK_2026_360).
    let turnSessionId: string = sessionId;
    const run: StreamRun = {
      sessionId: turnSessionId,
      tabId,
      stopped: false,
      detachment: [...this.tabDetachments].find(
        (entry) => entry.tabId === tabId && entry.sessionId === sessionId,
      ),
    };
    // Identity of the record this loop is the consumer OF, captured before any
    // registration or event when the stream carries explicit bot ownership
    // metadata (`createdSessionToken`). If it no longer matches the active
    // record (e.g. a cancelled bot resume retired and replaced before attach),
    // skip attachment so this loop can neither hijack the tab/session maps nor
    // end the replacement query on exit. Ordinary streams carry no
    // `createdSessionToken` and keep their original single lookup + attachment.
    const createdToken = (
      stream as AsyncIterable<FlatStreamEventUnion> & {
        readonly createdSessionToken?: string;
      }
    ).createdSessionToken;
    let recordToken: string | null | undefined;
    if (createdToken !== undefined) {
      recordToken = this.sdkAdapter.getSessionToken(sessionId);
      if (recordToken !== createdToken) {
        this.logger.info(
          `[RPC] Skipping stale stream attachment for session ${sessionId} before broadcast`,
        );
        return;
      }
    }
    const isDetached = (): boolean => run.detachment?.active === true;
    // A detached loop never takes the tab from the loop of its new session.
    if (!isDetached() || !this.streamRunsByTab.has(tabId))
      this.streamRunsByTab.set(tabId, run);
    for (const [id, end] of this.streamEnds) {
      if (id === sessionId || end.tabId === tabId) this.streamEnds.delete(id);
    }
    this.streamingSessionIds.set(sessionId, run);
    this.activeTileStreamBySession.set(turnSessionId, run);
    let isAntigravityGeneratingStream = false;
    let hasOutstandingTiles = false;
    let streamTurnRevision = this.turnState.get(turnSessionId)?.revision ?? 0;
    if (recordToken === undefined) {
      recordToken = this.sdkAdapter.getSessionToken(sessionId);
    }
    const batch = this.deliveryCoordinator
      ? null
      : new StreamBatchBuffer({
          sink: (type, payload) =>
            this.webviewManager.broadcastMessage(type, payload),
          onError: (error: unknown) =>
            this.logger.warn(
              `[RPC] Failed to deliver a chat batch for session ${sessionId}`,
              { error: error instanceof Error ? error.message : String(error) },
            ),
        });
    const publish = (
      event: FlatStreamEventUnion,
      eventSessionId: string | undefined,
    ): void | Promise<void> => {
      if (isDetached()) return;
      // Ahead of the coordinator: its visibility routing drops non-terminal
      // and retirement-only turn states of hidden tabs.
      if (event.eventType === 'turn_state') {
        this.notifyTurnState(tabId, eventSessionId, event);
      }
      return this.deliveryCoordinator
        ? this.deliveryCoordinator.publish(
            tabId,
            eventSessionId,
            event,
            surfaceMode,
          )
        : batch?.push({
            type: MESSAGE_TYPES.CHAT_CHUNK,
            payload: {
              tabId,
              sessionId: eventSessionId,
              event,
              ...(surfaceMode ? { surfaceMode: true } : {}),
            },
          });
    };
    const flush = (): Promise<void> =>
      this.deliveryCoordinator
        ? this.deliveryCoordinator.flushBeforeTerminal(tabId)
        : (batch?.flush() ?? Promise.resolve());
    const settle = (): Promise<void> =>
      this.deliveryCoordinator
        ? this.deliveryCoordinator.settle()
        : (batch?.settle() ?? Promise.resolve());
    const publishTerminal = async (
      type: string,
      payload: unknown,
    ): Promise<void> => {
      if (isDetached()) return;
      await (this.deliveryCoordinator
        ? this.deliveryCoordinator.publishTerminal(tabId, type, payload)
        : this.webviewManager.broadcastMessage(type, payload));
    };
    const notifyHandoffFlushed = (): void => {
      const hook = this.handoffTurnFlush;
      if (!hook || isDetached()) return;
      try {
        hook.onCallerTurnFlushed({
          tabId,
          sessionId: String(sessionId),
        });
      } catch (error: unknown) {
        this.logger.error(
          '[RPC] Handoff turn flush hook failed',
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    };
    const pushTurnState = (
      state: ReturnType<SessionTurnStateRegistry['forceIdle']>,
    ): void => {
      streamTurnRevision = Math.max(streamTurnRevision, state.revision);
      void publish(toTurnStateEvent(turnSessionId, state), turnSessionId);
    };
    const isStreamCurrentOwner = (): boolean => {
      if (this.streamingSessionIds.get(sessionId) !== run) return false;
      if (this.activeTileStreamBySession.get(turnSessionId) !== run)
        return false;
      if (recordReplaced) return false;
      if (recordToken !== null) {
        const currentToken = this.sdkAdapter.getSessionToken(sessionId);
        if (currentToken !== null && currentToken !== recordToken) return false;
      }
      const currentState = this.turnState.get(turnSessionId);
      if (
        currentState?.phase === 'generating' &&
        currentState.revision > streamTurnRevision
      ) {
        return false;
      }
      return true;
    };
    // A newer loop of the same session owns its turn state. A provider
    // session keeps one token for all its turns, so the token cannot show
    // this. A loop that failed before its first event knows no provider yet,
    // so the check does not depend on the provider. The tab id key of a
    // detached loop names the tab's new chat, so only the key of its own
    // session counts.
    const isSupersededByNewerLoop = (): boolean =>
      (!isDetached() &&
        this.streamingSessionIds.has(sessionId) &&
        this.streamingSessionIds.get(sessionId) !== run) ||
      (this.activeTileStreamBySession.has(turnSessionId) &&
        this.activeTileStreamBySession.get(turnSessionId) !== run);
    // Only an Antigravity stream can overlap the next turn of its session.
    // Every other stream ends its own turn, unless a newer loop owns it.
    const mayForceIdle = (): boolean =>
      !isSupersededByNewerLoop() &&
      (!isAntigravityGeneratingStream || isStreamCurrentOwner());
    const clearOutstandingAntigravityTiles = (): boolean => {
      if (!hasOutstandingTiles || !isStreamCurrentOwner()) return false;
      hasOutstandingTiles = false;
      void publish(
        {
          id: randomUUID(),
          eventType: 'background_tasks_snapshot',
          timestamp: Date.now(),
          sessionId: turnSessionId,
          source: 'stream',
          messageId: `bg-tasks-${turnSessionId}`,
          tasks: [],
        },
        turnSessionId,
      );
      return true;
    };
    try {
      for await (const event of stream) {
        eventCount++;
        if (event.sessionId && event.sessionId !== turnSessionId) {
          if (this.activeTileStreamBySession.get(turnSessionId) === run) {
            this.activeTileStreamBySession.delete(turnSessionId);
          }
          turnSessionId = event.sessionId;
          run.sessionId = turnSessionId;
          this.activeTileStreamBySession.set(turnSessionId, run);
          if (streamTurnRevision === 0) {
            streamTurnRevision =
              this.turnState.get(turnSessionId)?.revision ?? 0;
          }
          if (this.streamRunsByTab.get(tabId) === run)
            this.streamEnds.delete(turnSessionId);
        }
        if (event.eventType === 'turn_state') {
          streamTurnRevision = Math.max(streamTurnRevision, event.revision);
          if (event.generatingTasks !== undefined) {
            isAntigravityGeneratingStream = true;
            hasOutstandingTiles = event.generatingTasks.length > 0;
          } else if (isTerminalTurnPhase(event.phase)) {
            hasOutstandingTiles = false;
          }
        } else if (
          event.eventType === 'background_tasks_snapshot' &&
          (isAntigravityGeneratingStream ||
            this.turnState.get(turnSessionId)?.generatingTasks !== undefined)
        ) {
          isAntigravityGeneratingStream = true;
          hasOutstandingTiles = event.tasks.length > 0;
        }
        if (eventCount % DEBUG_LOG_EVERY_N_EVENTS === 0) {
          this.logger.debug(
            `[RPC] Streaming event #${eventCount} type=${event.eventType} to webview`,
            {
              sessionId,
              tabId,
              eventType: event.eventType,
              messageId: event.messageId,
            },
          );
        }
        if (
          isPtahCliSession &&
          !childMetadataSaved &&
          event.sessionId &&
          event.sessionId !== tabId
        ) {
          childMetadataSaved = true;
          // The folder chat:start ran in, not the active one: the user may
          // have switched projects since (PTAH-37).
          const workspacePath = this.ptahCli.getWorkspacePath(tabId);
          const ptahCliAgentId = this.ptahCli.getAgentId(tabId);
          const sessionName = this.ptahCli.getSessionName(tabId);
          // Record the resolved SDK id before the metadata write: a failed
          // write must not leave the tab without its session, or every
          // continue on it would be refused (recheck C).
          this.ptahCli.setSdkSessionId(tabId, event.sessionId);
          if (ptahCliAgentId) {
            this.ptahCli.setSdkSessionId(ptahCliAgentId, event.sessionId);
          }
          try {
            if (!workspacePath) {
              this.logger.warn(
                '[RPC] Ptah CLI session folder unknown — child metadata was not replaced',
                { tabId, sessionId: event.sessionId },
              );
            } else if (sessionName?.trim()) {
              await this.sessionMetadataStore.createChild(
                event.sessionId,
                workspacePath,
                sessionName,
              );
            } else {
              this.logger.warn(
                '[RPC] Ptah CLI session name unavailable — child metadata was not replaced',
                { tabId, sessionId: event.sessionId },
              );
            }
          } catch (err: unknown) {
            this.logger.warn(
              '[RPC] Failed to save child session metadata — session may appear in sidebar',
              { error: err instanceof Error ? err.message : String(err) },
            );
          }
        }
        const backPressure = publish(event, event.sessionId);
        // Most events stay on the allocation-free path. Once the send window is
        // retained by the transport, pause the SDK drain until one releases;
        // this is a bounded overlap, not the old per-send transport await.
        if (backPressure !== undefined) {
          await backPressure;
        }
        if (event.eventType === 'message_start' && !event.parentToolUseId) {
          turnCompleteSent = false;
        }
        if (event.eventType === 'background_agent_started') {
          const bgEvent = event as BackgroundAgentStartedEvent;
          if (bgEvent.toolCallId) {
            this.subagentRegistry.update(bgEvent.toolCallId, {
              status: 'background',
              isBackground: true,
              outputFilePath: bgEvent.outputFilePath,
              backgroundStartedAt: Date.now(),
            });
          }
        }

        if (
          event.eventType === 'message_complete' &&
          !event.parentToolUseId &&
          !turnCompleteSent
        ) {
          turnCompleteSent = true;
          // A turn boundary is the one place the buffer MUST NOT wait for its
          // timer: `chat:complete` closes the turn in the UI, so it arriving
          // ahead of the chunks it completes renders a truncated message.
          await flush();
          await publishTerminal(MESSAGE_TYPES.CHAT_COMPLETE, {
            tabId,
            sessionId,
            code: 0,
            ...(surfaceMode ? { surfaceMode: true } : {}),
          });
          notifyHandoffFlushed();
        }
      }

      await flush();
      if (!turnCompleteSent) {
        await publishTerminal(MESSAGE_TYPES.CHAT_COMPLETE, {
          tabId,
          sessionId,
          code: 0,
          ...(surfaceMode ? { surfaceMode: true } : {}),
        });
        notifyHandoffFlushed();
      }
      streamExitedNormally = true;
    } catch (cause) {
      const error = redactPersonaError(cause, preferences);
      // Deliver whatever arrived before the failure. These chunks are real
      // output the user already paid for, and the error message reads as a
      // non-sequitur without them.
      await flush();
      const errorMessage =
        error instanceof Error ? error.message : String(error);
      const lowerMessage = errorMessage.toLowerCase();
      const providerFailure =
        cause instanceof ProviderTurnEndError ? cause : null;
      const isUserAbort =
        !providerFailure &&
        (lowerMessage.includes('abort') ||
          lowerMessage.includes('cancelled') ||
          lowerMessage.includes('canceled'));
      endCause =
        providerFailure?.endCause ??
        (lowerMessage.includes('compaction did not finish')
          ? 'compaction-abort'
          : lowerMessage.includes('no stream activity')
            ? 'no-activity-timeout'
            : isUserAbort
              ? 'internal-abort'
              : 'provider-error');

      if (isUserAbort) {
        this.logger.info(
          `[RPC] Session ${sessionId} stream aborted after ${eventCount} events`,
          { endCause },
        );
      } else {
        this.logger.error(
          `[RPC] Error streaming flat events for session ${sessionId}, tabId ${tabId} after ${eventCount} events`,
          error instanceof Error ? error : new Error(String(error)),
        );
        this.sentryService.captureException(
          error instanceof Error ? error : new Error(String(error)),
          { errorSource: 'ChatRpcHandlers.streamExecutionNodesToWebview' },
        );
      }
      // The turn is over whatever happened; tell the UI IN the chunk stream so
      // the idle state lands after the chunks and before CHAT_ERROR.
      clearOutstandingAntigravityTiles();
      if (
        this.turnState.get(turnSessionId)?.phase !== 'failed' &&
        mayForceIdle()
      )
        pushTurnState(
          this.turnState.forceIdle(
            turnSessionId,
            isUserAbort ? 'aborted_streaming' : undefined,
          ),
        );
      await flush();
      notifyHandoffFlushed();
      const isZeroEventFailure = eventCount === 0 && !isUserAbort;
      const isFailedStart = isZeroEventFailure && sessionId === tabId;
      if (isZeroEventFailure) {
        this.logger.warn(
          isFailedStart
            ? `[RPC] Session ${sessionId} failed to start (0 events). Original error: ${errorMessage}`
            : `[RPC] Session ${sessionId} failed during resume (0 events). Original error: ${errorMessage}`,
        );
        // Token-owned streams use the single atomic teardown in finally.
        // Preserve cleanup for adapters that do not expose a token. The SDK
        // adapter has no record to end when neither token lookup finds one.
        if (
          recordToken === null &&
          this.sdkAdapter.getSessionToken(sessionId) === null
        ) {
          try {
            await this.sdkAdapter.endSession(sessionId, endCause);
          } catch (cleanupErr) {
            this.logger.warn(
              `[RPC] Failed to clean up failed session ${sessionId}`,
              cleanupErr instanceof Error
                ? cleanupErr
                : new Error(String(cleanupErr)),
            );
          }
        }
      }
      if (!isUserAbort && !isWebviewReportedError(error)) {
        await publishTerminal(MESSAGE_TYPES.CHAT_ERROR, {
          tabId,
          sessionId,
          error:
            providerFailure || !isZeroEventFailure
              ? errorMessage
              : isFailedStart
                ? `The session could not start: ${errorMessage}`
                : 'Session could not be resumed. The conversation data may be corrupted. Please start a new session.',
          ...(surfaceMode ? { surfaceMode: true } : {}),
        });
      }
    } finally {
      const endedAt = Date.now();
      // A loop that exits mid-turn (clean end with no `result`) leaves the UI
      // believing the agent still generates. Settle it before teardown.
      const clearedTiles = clearOutstandingAntigravityTiles();
      const forcedIdle =
        this.turnState.get(turnSessionId)?.phase === 'generating' &&
        mayForceIdle();
      if (forcedIdle) {
        pushTurnState(this.turnState.forceIdle(turnSessionId));
      }
      if (clearedTiles || forcedIdle) {
        await flush();
      }
      // Release the timer and let any size-triggered flush that is still in
      // flight land before teardown ends the session underneath it.
      batch?.dispose();
      await settle();
      if (this.streamingSessionIds.get(sessionId) === run)
        this.streamingSessionIds.delete(sessionId);
      if (this.activeTileStreamBySession.get(turnSessionId) === run) {
        this.activeTileStreamBySession.delete(turnSessionId);
      }
      if (this.activeTileStreamBySession.get(sessionId) === run) {
        this.activeTileStreamBySession.delete(sessionId);
      }
      this.ptahCli.deleteSession(sessionId as string);
      this.ptahCli.deleteSession(tabId);
      // This loop is the session's ONLY consumer, so its exit — for any
      // reason, not just the clean `for await` completion — leaves nothing
      // reading the SDK query, and the record must be torn down.
      //
      // But it may tear down ONLY the record it actually streamed. Ids are
      // reused: `executeSlashCommandQuery` ends the old record and registers a
      // NEW one under the SAME id, then spends ~2s on harness preflight before
      // the fresh query starts. The old loop sees that end as a thrown abort
      // and arrives here meanwhile, while a presence check by id
      // (`isSessionActive`) says "active", because the NEW record is. Ending on
      // that answer aborted the replacement's AbortController and the
      // follow-up slash command died with "Operation aborted".
      // `endSessionIfTokenMatches` compares record identity and tears down
      // atomically, so a newer record under the same id is never touched, while
      // the idempotency that matters for the user-abort path (where
      // `chat:abort` already ended the session) still holds: the record is gone
      // and there is nothing to match.
      if (recordToken !== null) {
        try {
          const ended = await this.sdkAdapter.endSessionIfTokenMatches(
            sessionId,
            recordToken,
            endCause,
          );
          if (ended) {
            endedByThisLoop = true;
            sessionConfirmedEnded = true;
            this.logger.info(
              `[RPC] Session ${sessionId} cleaned up after stream exit`,
              { normalExit: streamExitedNormally, eventCount },
            );
          } else {
            // `false` has TWO causes and they need opposite teardown
            // (TASK_2026_374). A NEWER record owns the id (the slash follow-up
            // race above) — leave its turn state alone. Or NOTHING is
            // registered, which is what a user abort produces: `chat:abort`
            // already ended the record, so there is nothing to match. Treating
            // that as "replaced" skipped both `turnState.clear` calls below, so
            // the `TurnRecord` outlived the process' interest in it and
            // `session:status` kept answering with a `turnState` for a session
            // that ended long ago.
            //
            // A second `getSessionToken` separates them: a token is minted per
            // registration (`randomUUID`), so a value that is present and
            // different is a genuine replacement, and `null` is an id nobody
            // holds.
            //
            // A detached loop can be keyed by the tab id, which names the new
            // chat now, so it asks for its own session.
            const currentToken = this.sdkAdapter.getSessionToken(
              isDetached() ? (turnSessionId as SessionId) : sessionId,
            );
            recordReplaced =
              currentToken !== null && currentToken !== recordToken;
            sessionConfirmedEnded = currentToken === null;
            this.logger.info(
              recordReplaced
                ? `[RPC] Session ${sessionId} record was replaced before stream exit — leaving the newer query alone`
                : `[RPC] Session ${sessionId} was already ended before stream exit`,
              { normalExit: streamExitedNormally, eventCount },
            );
          }
        } catch (cleanupErr) {
          this.logger.warn(
            `[RPC] Failed to clean up session ${sessionId} after stream exit`,
            cleanupErr instanceof Error
              ? cleanupErr
              : new Error(String(cleanupErr)),
          );
        }
      }
      // Asked here, after the last wait of the teardown: the next turn can
      // start during it, and the token check above must not undo the answer.
      if (isSupersededByNewerLoop()) recordReplaced = true;
      // The turn state dies with the session — but not when a newer record
      // under the same id is already streaming its own (slash follow-up race).
      const stopped = run.stopped || isDetached();
      if (this.streamRunsByTab.get(tabId) === run) {
        this.streamRunsByTab.delete(tabId);
        if (
          !recordReplaced &&
          this.sdkAdapter.getSessionToken(sessionId) === null
        ) {
          this.streamEnds.delete(turnSessionId);
          this.streamEnds.set(turnSessionId, {
            tabId,
            endedAt,
            clean: streamExitedNormally && endedByThisLoop && !stopped,
            stopped,
          });
          if (this.streamEnds.size > 128) {
            const oldest = this.streamEnds.keys().next();
            if (!oldest.done) this.streamEnds.delete(oldest.value);
          }
        }
      }
      if (!recordReplaced) {
        this.turnState.clear(turnSessionId);
        // The tab id of a detached loop names the new chat's state.
        if (!isDetached()) this.turnState.clear(sessionId);
        if (sessionConfirmedEnded) {
          try {
            await this.webviewManager.broadcastMessage(
              MESSAGE_TYPES.CHAT_SESSION_ENDED,
              {
                // The tab id would mark the tab's new chat as idle.
                ...(isDetached() ? {} : { tabId }),
                sessionId: turnSessionId,
              },
            );
          } catch (error: unknown) {
            this.logger.warn(
              `[RPC] Failed to broadcast session end for ${turnSessionId}`,
              error instanceof Error ? error : new Error(String(error)),
            );
          }
        }
      }
    }
  }
}
