import { injectable, inject } from 'tsyringe';
import {
  FlatStreamEventUnion,
  SessionId,
  HarnessStreamId,
  WizardPhaseId,
  type BackgroundTasksSnapshotEvent,
} from '@ptah-extension/shared';
import {
  Logger,
  TOKENS,
  type SubagentRegistryService,
} from '@ptah-extension/vscode-core';
import { SDK_TOKENS } from './di/tokens';
import { AUTH_PROVIDERS_TOKENS } from '@ptah-extension/auth-providers-tokens';
import type { IModelResolver } from './auth-env.port';
import type { SessionLifecycleManager } from './helpers/session-lifecycle-manager';
import type { LiveUsageTracker } from './helpers/live-usage-tracker';
import type { SessionTurnStateRegistry } from './helpers/session-turn-state.registry';
import { toTurnStateEvent } from './helpers/session-turn-state.registry';
import type { SdkAdapterEvents } from './helpers/sdk-adapter-events.service';
import {
  firstQueuedClientMessageId,
  takeAwaitingEcho,
} from './helpers/session-lifecycle/echo-identity';
import {
  isFailureTerminalReason,
  type HostAttentionCoordinator,
} from './permission/host-attention-coordinator';
import type { CompactionBoundaryGenerationRegistry } from './helpers/compaction-boundary-generation-registry';
import { SubagentStopNotices } from './helpers/compaction/subagent-stop-notices';
import { takeParentPeerEcho } from './helpers/subagent-message-dispatcher';
import {
  SDKMessage,
  isResultMessage,
  isSystemInit,
  isStreamEvent,
  isUserMessage,
  isReplayMessage,
  isAssistantMessage,
  isCompactBoundary,
  isLocalCommandOutput,
  isTaskStarted,
  isBackgroundTasksChanged,
  isTaskProgress,
  isTaskUpdated,
  isTaskNotification,
  narrowTerminalReason,
  type SDKMessageOrigin,
  type SDKResultMessage,
  type SDKUserMessage,
} from './types/sdk-types/claude-sdk.types';
import {
  AssistantMessageTransformer,
  UserMessageTransformer,
  StreamEventTransformer,
  SystemMessageTransformer,
  ResultMessageTransformer,
  isSkillOrMetaContent,
  userMessageHasToolResult,
} from './message-transform';
import type {
  BackgroundAnnounceOrigin,
  BackgroundTaskInfo,
  TransformerState,
  TransformerHelpers,
  WorkflowRunInfo,
} from './message-transform';
import { generateEventId } from './message-transform/message-transform-helpers';

export { isResultMessage as isSDKResultMessage };

/** The label shown when a peer sender reports no name of its own. */
export const NEUTRAL_PEER_LABEL = 'peer session';
const MAX_PENDING_BASH_COMMANDS = 64;
const MAX_BACKGROUND_COMMAND_LENGTH = 2_000;
/** Bound of the background-shell identity marks kept per transformer family. */
const MAX_BACKGROUND_SHELL_MARKS = 1_000;

/**
 * Remembers which tool_use ids launched a background shell command (Bash or
 * PowerShell with `run_in_background`). A `task_notification` carries no
 * `task_type`, so this is the only way to know, after a compact boundary or
 * in a later stream of the same session, that a terminal notification belongs
 * to a shell and not to a subagent. The root transformer shares one ledger
 * with every `createIsolated()` stream. It is never cleared by compaction and
 * is bounded (oldest entry first out).
 */
class BackgroundShellLedger {
  private readonly keys = new Set<string>();

  add(sessionId: string, toolUseId: string): void {
    const key = JSON.stringify([sessionId, toolUseId]);
    this.keys.delete(key);
    this.keys.add(key);
    if (this.keys.size > MAX_BACKGROUND_SHELL_MARKS) {
      const oldest = this.keys.values().next().value;
      if (oldest) this.keys.delete(oldest);
    }
  }

  has(sessionId: string, toolUseId: string): boolean {
    return this.keys.has(JSON.stringify([sessionId, toolUseId]));
  }
}

/**
 * Read the provenance stamp off any SDK message. Present on user turns and
 * their replays; absent on everything else.
 */
function readOrigin(message: SDKMessage): SDKMessageOrigin | undefined {
  return (message as { origin?: SDKMessageOrigin }).origin;
}

/**
 * The display label for a turn injected by another session, or `undefined`
 * when this is not such a turn.
 *
 * The label is the sender's self-reported `name`, and NEVER `from`. Both are
 * sender-authored and forgeable by any process running as the same user, and
 * there is no verified peer pid on Windows to check either against — so `from`
 * would read as an identity while being no more trustworthy than `name`, which
 * reads as what it is: a label. An absent name renders the neutral label and
 * the message is still shown; suppressing an unnamed peer would lose it
 * silently.
 */
function resolveInboundPeerLabel(
  origin: SDKMessageOrigin | undefined,
): { readonly label: string } | undefined {
  if (origin?.kind !== 'peer') {
    return undefined;
  }
  const name = origin.name?.trim();
  return { label: name && name.length > 0 ? name : NEUTRAL_PEER_LABEL };
}

/** True when a result reports an interrupted (aborted) turn. */
function reportsAbortedTurn(result: SDKResultMessage): boolean {
  const reason = narrowTerminalReason(result);
  return (
    result.subtype === 'error_during_execution' ||
    reason === 'aborted_streaming' ||
    reason === 'aborted_tools'
  );
}

@injectable()
export class SdkMessageTransformer implements TransformerState {
  private readonly currentMessageIdByContext: Map<string, string> = new Map();
  private readonly synthesizedMessageContexts: Set<string> = new Set();
  private readonly currentModelByContext: Map<string, string> = new Map();
  private readonly toolCallIdByContextAndBlock: Map<string, string> = new Map();
  private readonly backgroundTaskToolUseIds: Map<string, BackgroundTaskInfo> =
    new Map();
  private readonly taskIdToParentToolUseId: Map<string, string> = new Map();
  private readonly terminalTaskParents = new Map<string, string | undefined>();
  private readonly taskStartedEmitted: Set<string> = new Set();
  private readonly backgroundAnnouncedToolUseIds = new Map<
    string,
    BackgroundAnnounceOrigin
  >();
  /** Keyed by {@link taskLifecycleKey}: session-scoped like the task parents. */
  private readonly nonAgentTaskIds: Set<string> = new Set();
  /** Shared with isolated streams — see {@link BackgroundShellLedger}. */
  private backgroundShellLedger = new BackgroundShellLedger();
  private readonly pendingBashCommands = new Map<
    string,
    { sessionId: string; command: string }
  >();
  private readonly backgroundTaskCommands = new Map<
    string,
    Map<string, string>
  >();
  private readonly bashTaskToolUseIdsBySession = new Map<
    string,
    Map<string, string>
  >();
  private readonly lastBackgroundSnapshotBySession = new Map<
    string,
    BackgroundTasksSnapshotEvent
  >();
  private readonly backgroundSnapshotRefreshSessions = new Set<string>();
  private readonly activeSkillToolUseIds: Set<string> = new Set();
  private readonly workflowRunByToolUseId: Map<string, WorkflowRunInfo> =
    new Map();

  private readonly assistantTransformer: AssistantMessageTransformer;
  private readonly userTransformer: UserMessageTransformer;
  private readonly streamEventTransformer: StreamEventTransformer;
  private readonly systemTransformer: SystemMessageTransformer;
  private readonly resultTransformer: ResultMessageTransformer;
  private readonly helpers: TransformerHelpers;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.SUBAGENT_REGISTRY_SERVICE)
    private readonly subagentRegistry: SubagentRegistryService,
    @inject(AUTH_PROVIDERS_TOKENS.SDK_MODEL_RESOLVER)
    private readonly modelResolver: IModelResolver,
    @inject(SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER)
    private readonly sessionLifecycle: SessionLifecycleManager,
    @inject(SDK_TOKENS.SDK_LIVE_USAGE_TRACKER)
    private readonly usageTracker: LiveUsageTracker,
    @inject(SDK_TOKENS.SDK_SESSION_TURN_STATE_REGISTRY)
    private readonly turnState: SessionTurnStateRegistry,
    @inject(SDK_TOKENS.SDK_COMPACTION_BOUNDARY_GENERATION_REGISTRY)
    private readonly compactionBoundaryRegistry: CompactionBoundaryGenerationRegistry,
    @inject(SDK_TOKENS.SDK_SUBAGENT_STOP_NOTICES)
    private readonly stopNotices: SubagentStopNotices,
    @inject(SDK_TOKENS.HOST_ATTENTION_COORDINATOR, { isOptional: true })
    private readonly hostAttention?: HostAttentionCoordinator,
    @inject(SDK_TOKENS.SDK_ADAPTER_EVENTS, { isOptional: true })
    private readonly adapterEvents?: SdkAdapterEvents,
  ) {
    this.helpers = {
      logger: this.logger,
      subagentRegistry: this.subagentRegistry,
      stopNotices: this.stopNotices,
      modelResolver: this.modelResolver,
      sessionLifecycle: this.sessionLifecycle,
      usageTracker: this.usageTracker,
      turnState: this.turnState,
      compactionBoundaryRegistry: this.compactionBoundaryRegistry,
    };
    this.assistantTransformer = new AssistantMessageTransformer();
    this.userTransformer = new UserMessageTransformer();
    this.streamEventTransformer = new StreamEventTransformer();
    this.systemTransformer = new SystemMessageTransformer();
    this.resultTransformer = new ResultMessageTransformer(this.adapterEvents);
  }

  createIsolated(): SdkMessageTransformer {
    const isolated = new SdkMessageTransformer(
      this.logger,
      this.subagentRegistry,
      this.modelResolver,
      this.sessionLifecycle,
      this.usageTracker,
      this.turnState,
      this.compactionBoundaryRegistry,
      this.stopNotices,
      this.hostAttention,
      this.adapterEvents,
    );
    // A shell started in an earlier stream of the session (resume, query
    // restart, worker_restart) must still be known as a shell here.
    isolated.backgroundShellLedger = this.backgroundShellLedger;
    return isolated;
  }

  getCumulativeTokens(sessionId: string): number {
    return this.usageTracker.getCumulativeTokens(sessionId);
  }

  clearSessionTokenSnapshot(sessionId: string): void {
    this.usageTracker.clearSessionTokenSnapshot(sessionId);
  }

  settleInterruptedTurn(
    sessionId: SessionId,
    clientMessageId: string,
  ): FlatStreamEventUnion {
    return {
      ...toTurnStateEvent(
        sessionId,
        this.turnState.settleTurn(sessionId, 'aborted_streaming', {
          clientMessageId,
        }),
      ),
      consumedClientMessageId: clientMessageId,
      stopCause: this.adapterEvents?.peekStopCause(sessionId),
    };
  }

  retirePromptOnly(
    sessionId: SessionId,
    clientMessageId: string,
  ): FlatStreamEventUnion {
    const state = this.turnState.get(sessionId);
    if (!state)
      throw new Error(`Missing turn state for prompt retirement: ${sessionId}`);
    return {
      ...toTurnStateEvent(sessionId, state),
      consumedClientMessageId: clientMessageId,
      retirementOnly: true,
    };
  }

  transform(
    sdkMessage: SDKMessage,
    callerSessionId?: SessionId | HarnessStreamId | WizardPhaseId,
  ): FlatStreamEventUnion[] {
    // The single session-id resolution for every sub-transformer. They now all
    // spread this value straight onto `FlatStreamEvent.sessionId` (optional
    // since TASK_2026_295 Wave 2), so "no id" travels as `undefined` and no
    // emit site has to invent one.
    //
    // `||` not `??`: the caller can hand us `''` — the Ptah CLI agent path
    // passes `this.effectiveSessionId || undefined` until the SDK reports the
    // real id — and `''` is not an id, so it must fall through to the payload
    // rather than suppress the fallback.
    //
    // The caller's id still wins where it exists: for harness and wizard
    // streams it is a HarnessStreamId / WizardPhaseId, i.e. the routing key the
    // frontend subscribed with, which no SDK payload carries.
    const sessionId =
      callerSessionId ||
      ((sdkMessage as { session_id?: string }).session_id as
        SessionId | undefined) ||
      undefined;

    try {
      if (isAssistantMessage(sdkMessage)) {
        const events = this.assistantTransformer.transform(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
        return [...events, ...this.takeBackgroundTaskRefreshes()];
      }

      // Attribute queued and direct echoes before the generic user/replay paths.
      const isReplay = isReplayMessage(sdkMessage);
      const isUserTurn = isReplay || isUserMessage(sdkMessage);
      const rec =
        isUserTurn && sessionId
          ? this.sessionLifecycle.find?.(sessionId)
          : undefined;
      if (isReplay) {
        const turn = takeAwaitingEcho(rec, sdkMessage);
        const originKind =
          turn?.message.origin?.kind ?? readOrigin(sdkMessage)?.kind;
        this.logger.debug('[SdkMessageTransformer] Replay echo', {
          matched: turn ? 'uuid' : 'none',
          inFlight: Boolean(rec?.awaitingEcho || turn),
          originKind,
        });
        if (turn) {
          if (turn.message.origin?.kind === 'peer') {
            const peer = resolveInboundPeerLabel(turn.message.origin);
            const beforeClientMessageId = firstQueuedClientMessageId(rec);
            return this.userTransformer.transform(
              sdkMessage,
              this,
              this.helpers,
              sessionId,
              peer
                ? {
                    ...peer,
                    ...(beforeClientMessageId !== undefined
                      ? { beforeClientMessageId }
                      : {}),
                  }
                : undefined,
            );
          }
          if (turn.message.origin && turn.message.origin.kind !== 'human')
            return [];
          if (sdkMessage.isSynthetic === true) return [];
          if (
            this.activeSkillToolUseIds.size > 0 &&
            !userMessageHasToolResult(sdkMessage)
          )
            return [];
          if (isSkillOrMetaContent(sdkMessage)) return [];
          return this.userTransformer.transform(
            sdkMessage,
            this,
            this.helpers,
            sessionId,
            undefined,
            turn.clientMessageId,
          );
        }
      }
      const directPeer = isUserTurn
        ? takeParentPeerEcho(rec, sdkMessage.uuid)
        : undefined;
      if (directPeer === null) return [];
      const inboundPeer = isUserTurn
        ? resolveInboundPeerLabel(directPeer ?? readOrigin(sdkMessage))
        : undefined;
      if (inboundPeer) {
        this.logger.debug(
          '[SdkMessageTransformer] Rendering inbound peer message',
          {
            label: inboundPeer.label,
            isReplay: isReplayMessage(sdkMessage),
          },
        );
        return this.userTransformer.transform(
          sdkMessage as SDKUserMessage,
          this,
          this.helpers,
          sessionId,
          inboundPeer,
        );
      }

      if (isUserMessage(sdkMessage)) {
        if (sessionId && !isReplayMessage(sdkMessage)) {
          this.hostAttention?.releaseSessionFailure(sessionId);
        }
        if (sdkMessage.isSynthetic === true) {
          this.logger.debug(
            '[SdkMessageTransformer] Skipping synthetic user message (skill/meta content)',
          );
          return [];
        }

        if (this.activeSkillToolUseIds.size > 0) {
          const hasToolResult = userMessageHasToolResult(sdkMessage);
          if (!hasToolResult) {
            this.logger.debug(
              '[SdkMessageTransformer] Skipping user message during active Skill tool execution (skill content injection)',
              { activeSkillTools: [...this.activeSkillToolUseIds] },
            );
            return [];
          }
        }

        if (isSkillOrMetaContent(sdkMessage)) {
          this.logger.debug(
            '[SdkMessageTransformer] Skipping user message detected as skill/meta content by pattern',
          );
          return [];
        }

        return this.userTransformer.transform(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      // Replayed transcript turns. `isUserMessage` deliberately excludes them
      // (`claude-sdk.types.ts:371`), so without this branch every one of them
      // falls past all narrowing below and lands on the `Unknown message type`
      // warn — which is how a resumed `/orchestrate` produced
      // `<command-message>orchestrate</command-message>` at WARN level
      // (log.log:2376, TASK_2026_350).
      //
      // Dropping is the correct handling, not merely the current one: the SDK
      // replays the prior transcript on every resume, while Ptah has already
      // rendered that history from JSONL via `chat:resume`. Emitting a replayed
      // turn would duplicate it in the UI. What changes here is only the
      // classification — a known message quietly skipped instead of an unknown
      // one warned about.
      //
      // The drop stays for everything whose origin is not `peer` — the peer
      // branch above already took those. It is load-bearing:
      // `--replay-user-messages` is on and the frontend adds the user bubble
      // optimistically, so a blanket un-drop double-renders every typed prompt.
      if (isReplayMessage(sdkMessage)) {
        this.logger.debug(
          '[SdkMessageTransformer] Skipping replayed user message (history already rendered from JSONL)',
          { originKind: readOrigin(sdkMessage)?.kind },
        );
        return [];
      }

      if (isSystemInit(sdkMessage)) {
        return [];
      }

      if (isCompactBoundary(sdkMessage)) {
        return this.systemTransformer.transformCompactBoundary(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      if (isLocalCommandOutput(sdkMessage)) {
        return this.systemTransformer.transformLocalCommandOutput(
          sdkMessage,
          this.helpers,
          sessionId,
        );
      }

      if (isResultMessage(sdkMessage)) {
        // A result that may close either an interrupted turn or the current
        // one still settles the turn state, marked so a bound run keeps waiting.
        // Only an aborted result can be the interrupted turn's.
        const unattributed =
          sessionId !== undefined &&
          this.sessionLifecycle.wasLastResultUnattributed?.(sessionId) ===
            true &&
          reportsAbortedTurn(sdkMessage);
        const events = this.resultTransformer.transform(
          sdkMessage,
          this.helpers,
          sessionId,
          unattributed ? { unattributed: true } : undefined,
        );
        const turn = sessionId ? this.turnState.get(sessionId) : undefined;
        if (
          sessionId &&
          turn &&
          (turn.phase === 'failed' ||
            isFailureTerminalReason(turn.terminalReason))
        ) {
          void this.hostAttention?.presentSessionFailure(sessionId, Date.now());
        }
        return events.map((event) =>
          event.eventType === 'turn_state' &&
          (event.terminalReason === 'aborted_streaming' ||
            event.terminalReason === 'aborted_tools')
            ? {
                ...event,
                stopCause: sessionId
                  ? this.adapterEvents?.peekStopCause(sessionId)
                  : undefined,
              }
            : event,
        );
      }

      if (isStreamEvent(sdkMessage)) {
        return this.streamEventTransformer.transform(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      if (isTaskStarted(sdkMessage)) {
        const events = this.systemTransformer.transformTaskStarted(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
        return [...events, ...this.takeBackgroundTaskRefreshes()];
      }

      if (isBackgroundTasksChanged(sdkMessage)) {
        const owner = sessionId?.trim() ? sessionId : sdkMessage.session_id;
        if (!owner?.trim()) return [];
        const snapshots =
          this.systemTransformer.transformBackgroundTasksChanged(
            sdkMessage,
            this,
            owner as SessionId,
          );
        const liveAgents = sdkMessage.tasks.filter(
          (task) => task.task_type === 'local_agent',
        );
        this.subagentRegistry.reconcileBackground(
          owner,
          new Set(liveAgents.map((task) => task.task_id)),
        );
        const tasks = snapshots[0].tasks.map(
          ({ taskId, taskType, ...summary }) => ({
            ...summary,
            id: taskId,
            type: taskType,
          }),
        );
        const next = this.turnState.applySnapshot(owner, tasks, {
          levelSignal: true,
        });
        return next ? [...snapshots, toTurnStateEvent(owner, next)] : snapshots;
      }

      if (isTaskProgress(sdkMessage)) {
        return this.systemTransformer.transformTaskProgress(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      if (isTaskUpdated(sdkMessage)) {
        return this.systemTransformer.transformTaskUpdated(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      if (isTaskNotification(sdkMessage)) {
        return this.systemTransformer.transformTaskNotification(
          sdkMessage,
          this,
          this.helpers,
          sessionId,
        );
      }

      const rawMsg = sdkMessage as {
        type?: unknown;
        subtype?: unknown;
        uuid?: unknown;
      };
      const safeType =
        typeof rawMsg?.type === 'string' &&
        /^[a-z0-9_]{1,32}$/.test(rawMsg.type)
          ? rawMsg.type
          : 'invalid';
      this.logger.warn('[SdkMessageTransformer] Unknown message type', {
        errorCode: 'UNKNOWN_SDK_MESSAGE',
        type: safeType,
        hasSubtype: typeof rawMsg?.subtype === 'string',
        hasUuid: typeof rawMsg?.uuid === 'string',
      });
      return [];
    } catch (error) {
      this.logger.error('[SdkMessageTransformer] Transformation failed', {
        errorCode: 'TRANSFORM_FAILED',
        isErrorInstance: error instanceof Error,
      });
      return [];
    }
  }

  clearStreamingState(): void {
    this.streamEventTransformer.clearState();
    this.currentMessageIdByContext.clear();
    this.synthesizedMessageContexts.clear();
    this.currentModelByContext.clear();
    this.toolCallIdByContextAndBlock.clear();
    this.backgroundTaskToolUseIds.clear();
    this.activeSkillToolUseIds.clear();
    // backgroundAnnouncedToolUseIds is deliberately NOT cleared here: a
    // compact boundary can land while a background task is still settling,
    // and clearing the mark would lose its terminal
    // background_agent_completed/stopped event and leave the tray entry
    // `running` forever. Each mark is removed per id when that terminal
    // event fires. For the same reason an announced task keeps its
    // task → parent mapping. Keys contain the session id, so identical SDK
    // task ids in concurrent sessions cannot resolve each other's rows. A
    // task_notification may omit tool_use_id and then resolves its parent
    // through this map (task_notification clears the entry per task, so
    // nothing leaks). Terminal task keys also survive compaction to suppress
    // a duplicate notification; the set is bounded to 1000 entries.
    for (const [key, parent] of this.taskIdToParentToolUseId) {
      if (!this.backgroundAnnouncedToolUseIds.has(parent)) {
        this.taskIdToParentToolUseId.delete(key);
      }
    }
    this.taskStartedEmitted.clear();
    // nonAgentTaskIds is deliberately NOT cleared: a background shell can
    // settle after a compact boundary, and without the mark its
    // task_notification became a phantom "Sub-agent" card. Each mark is
    // removed per task by clearTaskParent; the set is bounded on insert.
    this.workflowRunByToolUseId.clear();
  }

  getMessageId(contextKey: string): string | undefined {
    return this.currentMessageIdByContext.get(contextKey);
  }

  getCurrentModel(contextKey: string): string | undefined {
    return this.currentModelByContext.get(contextKey);
  }

  isMessageSynthesized(contextKey: string): boolean {
    return this.synthesizedMessageContexts.has(contextKey);
  }

  getToolCallId(contextKey: string, blockIndex: number): string | undefined {
    return this.toolCallIdByContextAndBlock.get(`${contextKey}:${blockIndex}`);
  }

  hasBackgroundTaskToolUseId(toolUseId: string): boolean {
    return this.backgroundTaskToolUseIds.has(toolUseId);
  }

  getBackgroundTaskInfo(toolUseId: string): BackgroundTaskInfo | undefined {
    return this.backgroundTaskToolUseIds.get(toolUseId);
  }

  getTaskParentToolUseId(
    taskId: string,
    sessionId?: string,
  ): string | undefined {
    return this.taskIdToParentToolUseId.get(
      this.taskLifecycleKey(taskId, sessionId),
    );
  }

  isTaskTerminalEmitted(
    taskId: string,
    sessionId?: string,
    parentToolUseId?: string,
  ): boolean {
    const key = this.taskLifecycleKey(taskId, sessionId);
    return (
      this.terminalTaskParents.has(key) &&
      (parentToolUseId === undefined ||
        this.terminalTaskParents.get(key) === parentToolUseId)
    );
  }

  isTaskStartedEmitted(toolUseId: string): boolean {
    return this.taskStartedEmitted.has(toolUseId);
  }

  isBackgroundAnnounced(toolUseId: string): boolean {
    return this.backgroundAnnouncedToolUseIds.has(toolUseId);
  }

  getBackgroundAnnounceOrigin(
    toolUseId: string,
  ): BackgroundAnnounceOrigin | undefined {
    return this.backgroundAnnouncedToolUseIds.get(toolUseId);
  }

  isNonAgentTask(taskId: string, sessionId?: string): boolean {
    return this.nonAgentTaskIds.has(this.taskLifecycleKey(taskId, sessionId));
  }

  getShellTaskToolUseId(
    taskId: string,
    sessionId?: string,
  ): string | undefined {
    if (!sessionId) return undefined;
    return this.bashTaskToolUseIdsBySession.get(sessionId)?.get(taskId);
  }

  isBackgroundShellToolUse(
    toolUseId: string | undefined,
    sessionId: string | undefined,
  ): boolean {
    if (!toolUseId || !sessionId) return false;
    if (this.backgroundShellLedger.has(sessionId, toolUseId)) return true;
    if (this.pendingBashCommands.get(toolUseId)?.sessionId === sessionId)
      return true;
    for (const linked of this.bashTaskToolUseIdsBySession
      .get(sessionId)
      ?.values() ?? []) {
      if (linked === toolUseId) return true;
    }
    return false;
  }

  hasActiveSkillToolUseId(toolUseId: string): boolean {
    return this.activeSkillToolUseIds.has(toolUseId);
  }

  activeSkillToolUseIdsCount(): number {
    return this.activeSkillToolUseIds.size;
  }

  snapshotActiveSkillToolUseIds(): string[] {
    return [...this.activeSkillToolUseIds];
  }

  setMessageId(contextKey: string, messageId: string): void {
    this.currentMessageIdByContext.set(contextKey, messageId);
  }

  clearMessageId(contextKey: string): void {
    this.currentMessageIdByContext.delete(contextKey);
    this.synthesizedMessageContexts.delete(contextKey);
  }

  markMessageSynthesized(contextKey: string): void {
    this.synthesizedMessageContexts.add(contextKey);
  }

  clearMessageSynthesized(contextKey: string): void {
    this.synthesizedMessageContexts.delete(contextKey);
  }

  setCurrentModel(contextKey: string, model: string): void {
    this.currentModelByContext.set(contextKey, model);
  }

  clearCurrentModel(contextKey: string): void {
    this.currentModelByContext.delete(contextKey);
  }

  setToolCallId(
    contextKey: string,
    blockIndex: number,
    toolUseId: string,
  ): void {
    this.toolCallIdByContextAndBlock.set(
      `${contextKey}:${blockIndex}`,
      toolUseId,
    );
  }

  clearToolCallIdsForContext(contextKey: string): void {
    const prefix = `${contextKey}:`;
    for (const key of this.toolCallIdByContextAndBlock.keys()) {
      if (key.startsWith(prefix)) {
        this.toolCallIdByContextAndBlock.delete(key);
      }
    }
  }

  addBackgroundTaskToolUseId(
    toolUseId: string,
    info?: BackgroundTaskInfo,
  ): void {
    this.backgroundTaskToolUseIds.set(toolUseId, info ?? {});
  }

  removeBackgroundTaskToolUseId(toolUseId: string): void {
    this.backgroundTaskToolUseIds.delete(toolUseId);
  }

  setTaskParent(
    taskId: string,
    parentToolUseId: string,
    sessionId?: string,
  ): void {
    const key = this.taskLifecycleKey(taskId, sessionId);
    this.taskIdToParentToolUseId.set(key, parentToolUseId);
    // A start or progress event after a terminal begins a new task lifecycle.
    this.terminalTaskParents.delete(key);
  }

  clearTaskParent(taskId: string, sessionId?: string): void {
    this.taskIdToParentToolUseId.delete(
      this.taskLifecycleKey(taskId, sessionId),
    );
    this.nonAgentTaskIds.delete(this.taskLifecycleKey(taskId, sessionId));
    if (sessionId) {
      const links = this.bashTaskToolUseIdsBySession.get(sessionId);
      if (links?.delete(taskId) && !links.size) {
        this.bashTaskToolUseIdsBySession.delete(sessionId);
      }
    }
  }

  markTaskTerminalEmitted(
    taskId: string,
    sessionId?: string,
    parentToolUseId?: string,
  ): void {
    const key = this.taskLifecycleKey(taskId, sessionId);
    if (
      !this.terminalTaskParents.has(key) &&
      this.terminalTaskParents.size >= 1000
    ) {
      const oldest = this.terminalTaskParents.keys().next().value;
      if (oldest) this.terminalTaskParents.delete(oldest);
    }
    this.terminalTaskParents.set(key, parentToolUseId);
  }

  private taskLifecycleKey(taskId: string, sessionId?: string): string {
    return JSON.stringify([sessionId ?? null, taskId]);
  }

  markNonAgentTask(
    taskId: string,
    toolUseId?: string,
    sessionId?: string,
  ): void {
    this.nonAgentTaskIds.add(this.taskLifecycleKey(taskId, sessionId));
    if (this.nonAgentTaskIds.size > MAX_BACKGROUND_SHELL_MARKS) {
      const oldest = this.nonAgentTaskIds.values().next().value;
      if (oldest) this.nonAgentTaskIds.delete(oldest);
    }
    if (!toolUseId || !sessionId) return;
    this.backgroundShellLedger.add(sessionId, toolUseId);
    const links =
      this.bashTaskToolUseIdsBySession.get(sessionId) ??
      new Map<string, string>();
    links.set(taskId, toolUseId);
    this.bashTaskToolUseIdsBySession.set(sessionId, links);
    const pending = this.pendingBashCommands.get(toolUseId);
    if (pending?.sessionId === sessionId)
      this.attachBackgroundTaskCommand(sessionId, taskId, pending.command);
  }

  recordBackgroundBashCommand(
    sessionId: string,
    toolUseId: string,
    command: string,
  ): void {
    const boundedCommand =
      command.length > MAX_BACKGROUND_COMMAND_LENGTH
        ? `${command.slice(0, MAX_BACKGROUND_COMMAND_LENGTH - 1)}…`
        : command;
    this.backgroundShellLedger.add(sessionId, toolUseId);
    this.pendingBashCommands.set(toolUseId, {
      sessionId,
      command: boundedCommand,
    });
    if (this.pendingBashCommands.size > MAX_PENDING_BASH_COMMANDS) {
      const oldest = this.pendingBashCommands.keys().next().value;
      if (oldest) this.pendingBashCommands.delete(oldest);
    }
    for (const [
      taskId,
      linkedToolUseId,
    ] of this.bashTaskToolUseIdsBySession.get(sessionId) ?? []) {
      if (linkedToolUseId === toolUseId)
        this.attachBackgroundTaskCommand(sessionId, taskId, boundedCommand);
    }
  }

  getBackgroundTaskCommand(
    sessionId: string,
    taskId: string,
  ): string | undefined {
    const direct = this.backgroundTaskCommands.get(sessionId)?.get(taskId);
    if (direct !== undefined) return direct;
    const toolUseId = this.bashTaskToolUseIdsBySession
      .get(sessionId)
      ?.get(taskId);
    const pending = toolUseId
      ? this.pendingBashCommands.get(toolUseId)
      : undefined;
    return pending?.sessionId === sessionId ? pending.command : undefined;
  }

  retainBackgroundTaskCommands(
    sessionId: string,
    taskIds: readonly string[],
  ): void {
    if (taskIds.length === 0) {
      this.clearBackgroundTaskSession(sessionId);
      return;
    }
    const activeIds = new Set(taskIds);
    const sessionCommands = this.backgroundTaskCommands.get(sessionId);
    if (sessionCommands) {
      for (const taskId of sessionCommands.keys()) {
        if (!activeIds.has(taskId)) sessionCommands.delete(taskId);
      }
      if (!sessionCommands.size) this.backgroundTaskCommands.delete(sessionId);
    }
    const links = this.bashTaskToolUseIdsBySession.get(sessionId);
    if (links) {
      for (const taskId of links.keys()) {
        if (!activeIds.has(taskId)) links.delete(taskId);
      }
      if (!links.size) this.bashTaskToolUseIdsBySession.delete(sessionId);
    }
  }

  cacheBackgroundTasksSnapshot(event: BackgroundTasksSnapshotEvent): void {
    if (event.tasks.length === 0) {
      this.clearBackgroundTaskSession(event.sessionId);
      return;
    }
    this.lastBackgroundSnapshotBySession.set(event.sessionId, event);
  }

  clearBackgroundTaskSession(sessionId: string): void {
    this.backgroundTaskCommands.delete(sessionId);
    this.bashTaskToolUseIdsBySession.delete(sessionId);
    this.lastBackgroundSnapshotBySession.delete(sessionId);
    this.backgroundSnapshotRefreshSessions.delete(sessionId);
    for (const [toolUseId, pending] of this.pendingBashCommands) {
      if (pending.sessionId === sessionId)
        this.pendingBashCommands.delete(toolUseId);
    }
  }

  private attachBackgroundTaskCommand(
    sessionId: string,
    taskId: string,
    command: string,
  ): void {
    const commands =
      this.backgroundTaskCommands.get(sessionId) ?? new Map<string, string>();
    if (commands.get(taskId) === command) return;
    commands.set(taskId, command);
    this.backgroundTaskCommands.set(sessionId, commands);
    const snapshot = this.lastBackgroundSnapshotBySession.get(sessionId);
    if (
      snapshot?.tasks.some(
        (task) => task.taskId === taskId && task.command !== command,
      )
    )
      this.backgroundSnapshotRefreshSessions.add(sessionId);
  }

  private takeBackgroundTaskRefreshes(): BackgroundTasksSnapshotEvent[] {
    const events: BackgroundTasksSnapshotEvent[] = [];
    for (const sessionId of this.backgroundSnapshotRefreshSessions) {
      const prior = this.lastBackgroundSnapshotBySession.get(sessionId);
      if (!prior) continue;
      const tasks = prior.tasks.map((task) => {
        const command = this.getBackgroundTaskCommand(sessionId, task.taskId);
        return command === undefined ? task : { ...task, command };
      });
      const refreshed = {
        ...prior,
        id: generateEventId(),
        timestamp: Date.now(),
        tasks,
      };
      this.lastBackgroundSnapshotBySession.set(sessionId, refreshed);
      events.push(refreshed);
    }
    this.backgroundSnapshotRefreshSessions.clear();
    return events;
  }

  markTaskStartedEmitted(toolUseId: string): void {
    this.taskStartedEmitted.add(toolUseId);
  }

  markBackgroundAnnounced(
    toolUseId: string,
    origin: BackgroundAnnounceOrigin,
  ): void {
    this.backgroundAnnouncedToolUseIds.set(toolUseId, origin);
  }

  clearBackgroundAnnounced(toolUseId: string): void {
    this.backgroundAnnouncedToolUseIds.delete(toolUseId);
  }

  addActiveSkillToolUseId(toolUseId: string): void {
    this.activeSkillToolUseIds.add(toolUseId);
  }

  clearActiveSkillToolUseIds(): void {
    this.activeSkillToolUseIds.clear();
  }

  getWorkflowRun(toolUseId: string): WorkflowRunInfo | undefined {
    return this.workflowRunByToolUseId.get(toolUseId);
  }

  registerWorkflowRunRoot(toolUseId: string, name?: string): void {
    const existing = this.workflowRunByToolUseId.get(toolUseId);
    this.workflowRunByToolUseId.set(toolUseId, {
      runId: toolUseId,
      name: name ?? existing?.name,
    });
  }

  associateWorkflowRunChild(
    childToolUseId: string,
    parentToolUseId: string,
  ): void {
    const parent = this.workflowRunByToolUseId.get(parentToolUseId);
    if (!parent) {
      return;
    }
    // Never clobber an existing entry (e.g. a run root that is itself a child
    // of another run) — first-writer wins keeps the runId stable.
    if (this.workflowRunByToolUseId.has(childToolUseId)) {
      return;
    }
    this.workflowRunByToolUseId.set(childToolUseId, {
      runId: parent.runId,
      name: parent.name,
    });
  }
}
