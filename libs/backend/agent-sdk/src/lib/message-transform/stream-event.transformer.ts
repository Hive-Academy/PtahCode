import {
  FlatStreamEventUnion,
  MessageStartEvent,
  TextDeltaEvent,
  ThinkingStartEvent,
  ThinkingDeltaEvent,
  ToolStartEvent,
  ToolDeltaEvent,
  MessageCompleteEvent,
  MessageDeltaEvent,
  SignatureDeltaEvent,
  EventSource,
  isAgentDispatchTool,
  DESKTOP_REDACTED_TEXT,
  isDesktopSecretTool,
} from '@ptah-extension/shared';

import type { SDKPartialAssistantMessage } from '../types/sdk-types/claude-sdk.types';
import { generateEventId } from './message-transform-helpers';
import { toTurnStateEvent } from '../helpers/session-turn-state.registry';
import type {
  TransformerState,
  TransformerSessionId,
} from './transformer-state';
import type { TransformerHelpers } from './transformer-helpers';

/** The `message` payload of a `message_start` stream event. */
interface StreamStartMessage {
  id?: string;
  model?: string;
  usage?: {
    input_tokens?: number;
    output_tokens?: number;
    cache_read_input_tokens?: number;
    cache_creation_input_tokens?: number;
  };
}

interface ActiveStreamToolBlock {
  readonly toolCallId: string;
  readonly toolName: string;
  readonly isDesktopSecret: boolean;
}

function isValidBlockIndex(index: unknown): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0;
}

export class StreamEventTransformer {
  /** Scoped active tool blocks: sessionKey -> parentKey -> messageId -> blockIndex -> record. */
  private readonly activeBlocks = new Map<
    string,
    Map<string, Map<string, Map<number, ActiveStreamToolBlock>>>
  >();
  /**
   * Fail-closed message scopes triggered by an unindexable desktop tool start:
   * sessionKey -> parentKey -> messageId (or null before message_start).
   */
  private readonly failClosedScopes = new Map<
    string,
    Map<string, string | null>
  >();

  clearState(): void {
    for (const byParent of this.activeBlocks.values()) {
      for (const byMessage of byParent.values()) {
        for (const byIndex of byMessage.values()) {
          byIndex.clear();
        }
        byMessage.clear();
      }
      byParent.clear();
    }
    this.activeBlocks.clear();
    for (const byParent of this.failClosedScopes.values()) {
      byParent.clear();
    }
    this.failClosedScopes.clear();
  }

  private setActiveBlock(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId: string,
    blockIndex: number,
    record: ActiveStreamToolBlock,
  ): void {
    const sessionKey = sessionId ?? '';
    const parentKey = parentToolUseId ?? '';
    let byParent = this.activeBlocks.get(sessionKey);
    if (!byParent) {
      byParent = new Map();
      this.activeBlocks.set(sessionKey, byParent);
    }
    let byMessage = byParent.get(parentKey);
    if (!byMessage) {
      byMessage = new Map();
      byParent.set(parentKey, byMessage);
    }
    let byIndex = byMessage.get(messageId);
    if (!byIndex) {
      byIndex = new Map();
      byMessage.set(messageId, byIndex);
    }
    byIndex.set(blockIndex, record);
  }

  private getActiveBlock(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId: string,
    blockIndex: number,
  ): ActiveStreamToolBlock | undefined {
    return this.activeBlocks
      .get(sessionId ?? '')
      ?.get(parentToolUseId ?? '')
      ?.get(messageId)
      ?.get(blockIndex);
  }

  private deleteActiveBlock(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId: string,
    blockIndex: number,
  ): void {
    this.activeBlocks
      .get(sessionId ?? '')
      ?.get(parentToolUseId ?? '')
      ?.get(messageId)
      ?.delete(blockIndex);
  }

  private clearScopeBlocks(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId?: string,
  ): void {
    const byParent = this.activeBlocks.get(sessionId ?? '');
    const parentKey = parentToolUseId ?? '';
    const byMessage = byParent?.get(parentKey);
    if (!byMessage) return;
    if (messageId !== undefined) {
      byMessage.get(messageId)?.clear();
      byMessage.delete(messageId);
    } else {
      for (const byIndex of byMessage.values()) {
        byIndex.clear();
      }
      byMessage.clear();
      byParent?.delete(parentKey);
    }
  }

  private markScopeFailClosed(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId: string | undefined,
    state: TransformerState,
    context: string,
  ): void {
    this.clearScopeBlocks(sessionId, parentToolUseId, messageId);
    state.clearToolCallIdsForContext(context);
    const sessionKey = sessionId ?? '';
    const parentKey = parentToolUseId ?? '';
    let byParent = this.failClosedScopes.get(sessionKey);
    if (!byParent) {
      byParent = new Map();
      this.failClosedScopes.set(sessionKey, byParent);
    }
    byParent.set(parentKey, messageId ?? null);
  }

  private isScopeFailClosed(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
    messageId: string,
  ): boolean {
    const entry = this.failClosedScopes
      .get(sessionId ?? '')
      ?.get(parentToolUseId ?? '');
    if (entry === undefined) return false;
    return entry === null || entry === messageId;
  }

  private clearScopeFailClosed(
    sessionId: TransformerSessionId | undefined,
    parentToolUseId: string | undefined,
  ): void {
    const byParent = this.failClosedScopes.get(sessionId ?? '');
    if (!byParent) return;
    byParent.delete(parentToolUseId ?? '');
    if (byParent.size === 0) {
      this.failClosedScopes.delete(sessionId ?? '');
    }
  }

  transform(
    sdkMessage: SDKPartialAssistantMessage,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    const { event, parent_tool_use_id } = sdkMessage;

    if (!event || typeof event !== 'object') {
      return [];
    }

    const eventType = (event as { type?: string }).type;
    const rawIndex = (event as { index?: unknown }).index;
    const blockIndex = isValidBlockIndex(rawIndex) ? rawIndex : undefined;
    const parentToolUseId = parent_tool_use_id ?? undefined;
    const context = parentToolUseId || '';

    switch (eventType) {
      case 'message_start':
        return this.onMessageStart(
          event,
          sdkMessage,
          context,
          parentToolUseId,
          state,
          helpers,
          sessionId,
        );

      case 'message_delta':
        return this.onMessageDelta(event, context, state, helpers, sessionId);

      case 'message_stop':
        return this.onMessageStop(context, parentToolUseId, state, sessionId);

      case 'content_block_start':
        if (blockIndex === undefined) {
          const contentBlock = (
            event as { content_block?: { type?: unknown; name?: unknown } }
          ).content_block;
          if (
            isDesktopSecretTool(contentBlock?.name) ||
            (contentBlock?.type === 'tool_use' &&
              typeof contentBlock?.name !== 'string')
          ) {
            this.markScopeFailClosed(
              sessionId,
              parentToolUseId,
              state.getMessageId(context),
              state,
              context,
            );
          }
          return [];
        }
        return this.onContentBlockStart(
          event,
          sdkMessage,
          context,
          blockIndex,
          parentToolUseId,
          state,
          helpers,
          sessionId,
        );

      case 'content_block_delta':
        if (blockIndex === undefined) return [];
        return this.onContentBlockDelta(
          event,
          context,
          blockIndex,
          parentToolUseId,
          state,
          helpers,
          sessionId,
        );

      case 'content_block_stop': {
        if (blockIndex === undefined) return [];
        const currentMessageId = state.getMessageId(context);
        if (currentMessageId) {
          this.deleteActiveBlock(
            sessionId,
            parentToolUseId,
            currentMessageId,
            blockIndex,
          );
        }
        return [];
      }

      case 'ping':
        return [];

      case 'error': {
        this.clearScopeBlocks(sessionId, parentToolUseId);
        this.clearScopeFailClosed(sessionId, parentToolUseId);
        state.clearMessageId(context);
        state.clearCurrentModel(context);
        state.clearToolCallIdsForContext(context);
        const errorPayload = (event as { error?: { type?: unknown } }).error;
        helpers.logger.error('[SdkMessageTransformer] Stream error', {
          errorCode: 'STREAM_ERROR',
          hasErrorType: typeof errorPayload?.type === 'string',
        });
        return [];
      }

      default:
        helpers.logger.debug('[SdkMessageTransformer] Unknown event type', {
          errorCode: 'UNKNOWN_STREAM_EVENT',
        });
        return [];
    }
  }

  private onMessageStart(
    event: unknown,
    sdkMessage: SDKPartialAssistantMessage,
    context: string,
    parentToolUseId: string | undefined,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
    synthesized = false,
  ): FlatStreamEventUnion[] {
    const message = (event as { message?: StreamStartMessage }).message;

    if (sessionId && message?.usage) {
      helpers.usageTracker.recordSessionUsage(sessionId, {
        input: message.usage.input_tokens,
        output: message.usage.output_tokens,
        cacheRead: message.usage.cache_read_input_tokens,
        cacheCreation: message.usage.cache_creation_input_tokens,
      });
    }

    const activeMessageId = state.getMessageId(context);
    if (
      !synthesized &&
      activeMessageId &&
      state.isMessageSynthesized(context)
    ) {
      return this.reconcileSynthesizedStart(
        message,
        activeMessageId,
        context,
        parentToolUseId,
        state,
        helpers,
        sessionId,
      );
    }

    const messageId =
      message?.id || sdkMessage.uuid || `stream-msg-${Date.now()}`;

    if (synthesized) {
      state.setMessageId(context, messageId);
      state.markMessageSynthesized(context);
    } else {
      state.clearMessageSynthesized(context);
      state.setMessageId(context, messageId);
    }

    if (message?.model) {
      state.setCurrentModel(context, message.model);
    }

    state.clearToolCallIdsForContext(context);
    this.clearScopeBlocks(sessionId, parentToolUseId);
    if (!synthesized) {
      this.clearScopeFailClosed(sessionId, parentToolUseId);
    }

    if (state.activeSkillToolUseIdsCount() > 0) {
      helpers.logger.debug(
        '[SdkMessageTransformer] Clearing activeSkillToolUseIds on assistant message_start',
        { clearedIds: state.snapshotActiveSkillToolUseIds() },
      );
      state.clearActiveSkillToolUseIds();
    }

    const messageStartEvent: MessageStartEvent = {
      id: generateEventId(),
      eventType: 'message_start',
      timestamp: Date.now(),
      sessionId,
      source: 'stream' as EventSource,
      messageId,
      role: 'assistant',
      parentToolUseId,
    };

    // Root assistant turn start → 'generating', once per turn. Subagent
    // message_starts carry a parentToolUseId and never flip the phase.
    if (!parentToolUseId && sessionId) {
      const turn = helpers.turnState.markGenerating(sessionId);
      if (turn) {
        return [toTurnStateEvent(sessionId, turn), messageStartEvent];
      }
    }

    return [messageStartEvent];
  }

  /**
   * A real `message_start` for a context whose active message was synthesized
   * (D-5c). It describes the message that is ALREADY open, so it must not open
   * a second one.
   *
   * The synthesized id is kept rather than migrated to `message.id`. The id is
   * only a correlation key, and it was already published on the emitted
   * `message_start`, `tool_start` and `thinking_start`. Migrating it would mean
   * re-keying every consumer-side correlation as well, for no gain. So: no
   * second `message_start`, no `clearToolCallIdsForContext` (the early
   * `tool_use` mapping must survive so its `input_json_delta` still resolves
   * the real tool-call id), and no `clearActiveSkillToolUseIds` (a `Skill`
   * block in that same message is still active). Only the model is folded in,
   * because the synthesized start had none.
   */
  private reconcileSynthesizedStart(
    message: StreamStartMessage | undefined,
    activeMessageId: string,
    context: string,
    parentToolUseId: string | undefined,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    helpers.logger.debug(
      '[SdkMessageTransformer] real message_start for a synthesized message; ' +
        'reconciling into the open message instead of starting a second one',
      {
        context: context || 'root',
        messageId: activeMessageId,
        realMessageId: message?.id,
      },
    );

    if (message?.model) {
      state.setCurrentModel(context, message.model);
    }

    state.clearMessageSynthesized(context);

    // The synthesized start already flipped the root turn phase under the same
    // condition, and `markGenerating` is once per turn. This call therefore
    // returns null in the normal case; it only fires when the synthesis ran
    // without a session id.
    if (!parentToolUseId && sessionId) {
      const turn = helpers.turnState.markGenerating(sessionId);
      if (turn) {
        return [toTurnStateEvent(sessionId, turn)];
      }
    }

    return [];
  }

  private onMessageDelta(
    event: unknown,
    context: string,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    const usage = (
      event as {
        usage?: {
          input_tokens?: number;
          output_tokens?: number;
          cache_read_input_tokens?: number;
          cache_creation_input_tokens?: number;
        };
      }
    ).usage;

    if (sessionId && usage) {
      helpers.usageTracker.recordSessionUsage(sessionId, {
        input: usage.input_tokens,
        output: usage.output_tokens,
        cacheRead: usage.cache_read_input_tokens,
        cacheCreation: usage.cache_creation_input_tokens,
      });
    }

    const currentMessageId = state.getMessageId(context);
    if (!usage || !currentMessageId) {
      return [];
    }

    const messageDeltaEvent: MessageDeltaEvent = {
      id: generateEventId(),
      eventType: 'message_delta',
      timestamp: Date.now(),
      sessionId,
      source: 'stream' as EventSource,
      messageId: currentMessageId,
      tokenUsage: {
        input: usage.input_tokens ?? 0,
        output: usage.output_tokens ?? 0,
      },
    };

    return [messageDeltaEvent];
  }

  private onMessageStop(
    context: string,
    parentToolUseId: string | undefined,
    state: TransformerState,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    const currentMessageId = state.getMessageId(context);
    const events: FlatStreamEventUnion[] = [];

    if (currentMessageId) {
      const contextModel = state.getCurrentModel(context);
      const messageCompleteEvent: MessageCompleteEvent = {
        id: generateEventId(),
        eventType: 'message_complete',
        timestamp: Date.now(),
        sessionId,
        source: 'stream' as EventSource,
        messageId: currentMessageId,
        parentToolUseId,
        ...(contextModel && { model: contextModel }),
      };
      events.push(messageCompleteEvent);
    }

    state.clearMessageId(context);
    state.clearCurrentModel(context);
    state.clearToolCallIdsForContext(context);
    this.clearScopeBlocks(sessionId, parentToolUseId, currentMessageId);
    this.clearScopeFailClosed(sessionId, parentToolUseId);

    return events;
  }

  private onContentBlockStart(
    event: unknown,
    sdkMessage: SDKPartialAssistantMessage,
    context: string,
    blockIndex: number,
    parentToolUseId: string | undefined,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    const contentBlock = (
      event as {
        content_block?: {
          type?: string;
          text?: string;
          id?: string;
          name?: string;
          input?: unknown;
        };
      }
    ).content_block;

    const blockType = contentBlock?.type || 'text';
    let currentMessageId = state.getMessageId(context);
    const prelude: FlatStreamEventUnion[] = [];

    const safeBlockType =
      blockType === 'text' ||
      blockType === 'thinking' ||
      blockType === 'tool_use' ||
      blockType === 'tool_result'
        ? blockType
        : 'unsupported';

    if (!currentMessageId) {
      helpers.logger.debug(
        '[SdkMessageTransformer] content_block_start arrived before message_start; ' +
          'synthesizing one so the block is not dropped',
        { context: context || 'root', blockType: safeBlockType },
      );
      prelude.push(
        ...this.onMessageStart(
          { type: 'message_start', message: {} },
          sdkMessage,
          context,
          parentToolUseId,
          state,
          helpers,
          sessionId,
          true,
        ),
      );
      currentMessageId = state.getMessageId(context);
    }

    if (!currentMessageId) {
      return prelude;
    }

    // Clear any prior block state at this index before registering the new block.
    this.deleteActiveBlock(
      sessionId,
      parentToolUseId,
      currentMessageId,
      blockIndex,
    );

    if (blockType === 'thinking') {
      const thinkingStartEvent: ThinkingStartEvent = {
        id: generateEventId(),
        eventType: 'thinking_start',
        timestamp: Date.now(),
        sessionId,
        source: 'stream' as EventSource,
        messageId: currentMessageId,
        blockIndex,
        parentToolUseId,
      };

      return [...prelude, thinkingStartEvent];
    }

    if (blockType === 'tool_use' && contentBlock?.id && contentBlock?.name) {
      const isTaskTool = isAgentDispatchTool(contentBlock.name);

      if (contentBlock.name === 'Skill') {
        state.addActiveSkillToolUseId(contentBlock.id);
        helpers.logger.debug(
          '[SdkMessageTransformer] Tracking Skill tool_use (streaming) for content filtering',
          { toolCallId: contentBlock.id },
        );
      }

      const isDesktopSecret = isDesktopSecretTool(contentBlock.name);
      state.setToolCallId(context, blockIndex, contentBlock.id);
      this.setActiveBlock(
        sessionId,
        parentToolUseId,
        currentMessageId,
        blockIndex,
        {
          toolCallId: contentBlock.id,
          toolName: contentBlock.name,
          isDesktopSecret,
        },
      );

      const toolStartEvent: ToolStartEvent = {
        id: generateEventId(),
        eventType: 'tool_start',
        timestamp: Date.now(),
        sessionId,
        source: 'stream' as EventSource,
        messageId: currentMessageId,
        toolCallId: contentBlock.id,
        toolName: contentBlock.name,
        ...(isDesktopSecret
          ? { toolInput: { redacted: DESKTOP_REDACTED_TEXT } }
          : {}),
        isTaskTool,
        parentToolUseId,
      };

      return [...prelude, toolStartEvent];
    }

    return [...prelude];
  }

  private onContentBlockDelta(
    event: unknown,
    context: string,
    blockIndex: number,
    parentToolUseId: string | undefined,
    state: TransformerState,
    helpers: TransformerHelpers,
    sessionId?: TransformerSessionId,
  ): FlatStreamEventUnion[] {
    const delta = (
      event as {
        delta?: {
          type?: string;
          text?: string;
          partial_json?: string;
          thinking?: string;
          signature?: string;
        };
      }
    ).delta;

    const currentMessageId = state.getMessageId(context);

    if (!delta || !currentMessageId) {
      return [];
    }

    switch (delta.type) {
      case 'text_delta': {
        if (!delta.text) return [];

        const textDeltaEvent: TextDeltaEvent = {
          id: generateEventId(),
          eventType: 'text_delta',
          timestamp: Date.now(),
          sessionId,
          source: 'stream' as EventSource,
          messageId: currentMessageId,
          delta: delta.text,
          blockIndex,
          parentToolUseId,
        };

        return [textDeltaEvent];
      }

      case 'input_json_delta': {
        if (delta.partial_json === undefined) return [];

        if (
          this.isScopeFailClosed(sessionId, parentToolUseId, currentMessageId)
        ) {
          return [];
        }

        const activeBlock = this.getActiveBlock(
          sessionId,
          parentToolUseId,
          currentMessageId,
          blockIndex,
        );
        if (!activeBlock || activeBlock.isDesktopSecret) {
          return [];
        }

        const realToolCallId = state.getToolCallId(context, blockIndex);
        if (!realToolCallId || realToolCallId !== activeBlock.toolCallId) {
          return [];
        }

        const toolDeltaEvent: ToolDeltaEvent = {
          id: generateEventId(),
          eventType: 'tool_delta',
          timestamp: Date.now(),
          sessionId,
          source: 'stream' as EventSource,
          messageId: currentMessageId,
          toolCallId: realToolCallId,
          delta: delta.partial_json,
          parentToolUseId,
        };

        return [toolDeltaEvent];
      }

      case 'thinking_delta': {
        if (!delta.thinking) return [];

        const thinkingDeltaEvent: ThinkingDeltaEvent = {
          id: generateEventId(),
          eventType: 'thinking_delta',
          timestamp: Date.now(),
          sessionId,
          source: 'stream' as EventSource,
          messageId: currentMessageId,
          delta: delta.thinking,
          blockIndex,
          signature: delta.signature,
          parentToolUseId,
        };

        return [thinkingDeltaEvent];
      }

      case 'signature_delta': {
        if (!delta.signature) return [];

        const signatureDeltaEvent: SignatureDeltaEvent = {
          id: generateEventId(),
          eventType: 'signature_delta',
          timestamp: Date.now(),
          sessionId,
          source: 'stream' as EventSource,
          messageId: currentMessageId,
          blockIndex,
          signature: delta.signature,
          parentToolUseId,
        };

        return [signatureDeltaEvent];
      }

      default:
        helpers.logger.debug('[SdkMessageTransformer] Unknown delta type', {
          errorCode: 'UNKNOWN_STREAM_DELTA',
        });
        return [];
    }
  }
}
