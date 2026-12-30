/**
 * SdkStreamProcessor - Unified SDK message stream processing
 *
 * Extracts the common stream processing loop shared by:
 * - AgenticAnalysisService.processStream()
 * - ContentGenerationService.processGenerationStream()
 * - EnhancedPromptsService.processPromptDesignerStream()
 *
 * Each service creates a config with its own emitter, optional phase tracker,
 * and optional timeout. The processor handles:
 * - Text/thinking delta throttling (100ms)
 * - Tool call tracking (activeToolBlocks + completedToolNames)
 * - JSON input accumulation for tool calls
 * - Tool result extraction from user messages
 * - Structured output extraction from result messages
 *
 * This is a plain utility class (not injectable) — each service constructs
 * it with the appropriate config.
 */

import {
  DESKTOP_REDACTED_TEXT,
  isDesktopControlToolName,
  isDesktopSecretTool,
} from '@ptah-extension/shared';
import type {
  SDKMessage,
  ToolResultBlock,
} from '../types/sdk-types/claude-sdk.types';
import {
  isContentBlockDelta,
  isContentBlockStart,
  isContentBlockStop,
  isTextDelta,
  isInputJsonDelta,
  isThinkingDelta,
} from '../types/sdk-types/claude-sdk.types';
import type {
  SdkStreamProcessorConfig,
  StreamProcessorResult,
} from './sdk-stream-processor.types';

/** Throttle interval for text and thinking deltas */
const THROTTLE_MS = 100;
const FIXED_REDACTED_BUFFER = JSON.stringify({
  redacted: DESKTOP_REDACTED_TEXT,
});

interface ActiveToolBlock {
  readonly name: string;
  readonly toolCallId: string;
  readonly isDesktopSecret: boolean;
  inputBuffer: string;
}

interface StreamScopeState {
  messageId: string;
  synthesized: boolean;
  failClosed: boolean;
  readonly blocks: Map<number, ActiveToolBlock>;
}

function isValidBlockIndex(index: unknown): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0;
}

function getScopeMap(
  scopes: Map<string, Map<string, StreamScopeState>>,
  sessionKey: string,
): Map<string, StreamScopeState> {
  let byParent = scopes.get(sessionKey);
  if (!byParent) {
    byParent = new Map<string, StreamScopeState>();
    scopes.set(sessionKey, byParent);
  }
  return byParent;
}

export class SdkStreamProcessor {
  private readonly config: SdkStreamProcessorConfig;

  constructor(config: SdkStreamProcessorConfig) {
    this.config = config;
  }

  /**
   * Process an SDK message stream and return the terminal outcome and output.
   *
   * Iterates the async iterable, emitting events for live UI updates,
   * and captures the SDK result when one arrives.
   */
  async process(
    stream: AsyncIterable<SDKMessage>,
  ): Promise<StreamProcessorResult> {
    const { emitter, timeout, phaseTracker, logger, serviceTag } = this.config;
    const toolCallIdFactory =
      this.config.toolCallIdFactory ?? ((_, __, id) => id);
    let lastTextEmit = 0;
    let lastThinkingEmit = 0;
    let toolCallCount = 0;
    let synthMessageSeq = 0;
    const scopes = new Map<string, Map<string, StreamScopeState>>();
    const completedToolNames = new Map<string, string>();
    const clearAllScopes = (): void => {
      for (const byParent of scopes.values()) {
        for (const scope of byParent.values()) {
          scope.blocks.clear();
        }
        byParent.clear();
      }
      scopes.clear();
    };
    const abortSignal = timeout?.abortController.signal;
    const onAbort = (): void => {
      clearAllScopes();
    };
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (timeout) {
      timeoutId = setTimeout(() => {
        logger.warn(`${serviceTag} Stream timed out after ${timeout.ms}ms`);
        clearAllScopes();
        timeout.abortController.abort('analysis_timeout');
      }, timeout.ms);
    }

    try {
      for await (const message of stream) {
        if (message.type === 'result') {
          clearAllScopes();
          if (timeoutId !== undefined) clearTimeout(timeoutId);

          if (message.subtype === 'success') {
            logger.debug(`${serviceTag} Query completed`, {
              turns: message.num_turns,
              cost: message.total_cost_usd,
              inputTokens: message.usage.input_tokens,
              outputTokens: message.usage.output_tokens,
              hasStructuredOutput: !!message.structured_output,
            });

            const resultMeta = {
              turns: message.num_turns,
              cost: message.total_cost_usd,
              inputTokens: message.usage.input_tokens,
              outputTokens: message.usage.output_tokens,
            };
            const successResult = {
              resultMeta,
              resultText: message.result,
              terminal: { kind: 'success' as const },
            };
            if (this.config.skipStructuredOutput) {
              return { structuredOutput: null, ...successResult };
            }
            if (message.structured_output) {
              return {
                structuredOutput: message.structured_output,
                ...successResult,
              };
            }
            if (message.result) {
              logger.warn(
                `${serviceTag} No structured_output, falling back to text parsing`,
              );
              try {
                return {
                  structuredOutput: JSON.parse(message.result),
                  ...successResult,
                };
              } catch {
                logger.warn(
                  `${serviceTag} Could not parse result text as JSON`,
                );
              }
            }

            return { structuredOutput: null, ...successResult };
          }
          logger.error(`${serviceTag} Query failed`, {
            subtype: message.subtype,
            errorCount: message.errors?.length ?? 0,
          });
          return {
            structuredOutput: null,
            terminal: { kind: 'provider-error', subtype: message.subtype },
          };
        }
        if (message.type === 'stream_event') {
          const event = message.event;
          const eventType = (event as { type?: unknown })?.type;
          const sessionKey =
            typeof (message as { session_id?: unknown }).session_id === 'string'
              ? (message as { session_id: string }).session_id
              : '';
          const parentKey =
            typeof (message as { parent_tool_use_id?: unknown })
              .parent_tool_use_id === 'string'
              ? (message as { parent_tool_use_id: string }).parent_tool_use_id
              : '';

          if (eventType === 'message_start') {
            const eventMsg = (event as { message?: { id?: unknown } }).message;
            const incomingId =
              typeof eventMsg?.id === 'string' && eventMsg.id.length > 0
                ? eventMsg.id
                : message.uuid || `msg-${++synthMessageSeq}`;
            const byParent = getScopeMap(scopes, sessionKey);
            const existing = byParent.get(parentKey);
            if (existing?.synthesized) {
              existing.synthesized = false;
            } else {
              existing?.blocks.clear();
              byParent.set(parentKey, {
                messageId: incomingId,
                synthesized: false,
                failClosed: false,
                blocks: new Map(),
              });
            }
          } else if (eventType === 'message_stop' || eventType === 'error') {
            const byParent = scopes.get(sessionKey);
            const existing = byParent?.get(parentKey);
            if (existing) {
              existing.blocks.clear();
              byParent?.delete(parentKey);
            }
          } else if (isContentBlockDelta(event)) {
            if (isTextDelta(event.delta)) {
              const now = Date.now();
              if (now - lastTextEmit >= THROTTLE_MS) {
                const trimmed = event.delta.text.trim();
                if (trimmed.length > 0) {
                  lastTextEmit = now;
                  this.safeEmit(emitter, {
                    kind: 'text',
                    content: event.delta.text,
                    timestamp: now,
                  });
                }
              }
            }
            if (isInputJsonDelta(event.delta)) {
              const rawIndex = (event as { index?: unknown }).index;
              if (isValidBlockIndex(rawIndex)) {
                const scope = scopes.get(sessionKey)?.get(parentKey);
                if (scope && !scope.failClosed) {
                  const activeBlock = scope.blocks.get(rawIndex);
                  if (activeBlock && !activeBlock.isDesktopSecret) {
                    activeBlock.inputBuffer += event.delta.partial_json;
                  }
                }
              }
            }
            if (isThinkingDelta(event.delta)) {
              const now = Date.now();
              if (now - lastThinkingEmit >= THROTTLE_MS) {
                lastThinkingEmit = now;
                const thinkingPreview = event.delta.thinking.substring(0, 120);
                phaseTracker?.onThinking(thinkingPreview);
                this.safeEmit(emitter, {
                  kind: 'thinking',
                  content: event.delta.thinking,
                  timestamp: now,
                });
              }
            }
          } else if (isContentBlockStart(event)) {
            const rawIndex = (event as { index?: unknown }).index;
            const rawBlock = event.content_block as
              { type?: unknown; name?: unknown } | undefined;
            if (!isValidBlockIndex(rawIndex)) {
              if (
                isDesktopSecretTool(rawBlock?.name) ||
                (rawBlock?.type === 'tool_use' &&
                  typeof rawBlock?.name !== 'string')
              ) {
                const byParent = getScopeMap(scopes, sessionKey);
                let scope = byParent.get(parentKey);
                if (!scope) {
                  scope = {
                    messageId: message.uuid || `synth-${++synthMessageSeq}`,
                    synthesized: true,
                    failClosed: true,
                    blocks: new Map(),
                  };
                  byParent.set(parentKey, scope);
                } else {
                  scope.blocks.clear();
                  scope.failClosed = true;
                }
              }
            } else {
              const byParent = getScopeMap(scopes, sessionKey);
              let scope = byParent.get(parentKey);
              if (!scope) {
                scope = {
                  messageId: message.uuid || `synth-${++synthMessageSeq}`,
                  synthesized: true,
                  failClosed: false,
                  blocks: new Map(),
                };
                byParent.set(parentKey, scope);
              }
              // Clear any prior block at this index on block reuse.
              scope.blocks.delete(event.index);

              if (
                !scope.failClosed &&
                event.content_block.type === 'tool_use'
              ) {
                toolCallCount++;
                const toolCallId = toolCallIdFactory(
                  event.content_block.name,
                  event.index,
                  event.content_block.id,
                );
                const isSecret = isDesktopSecretTool(event.content_block.name);
                scope.blocks.set(event.index, {
                  name: event.content_block.name,
                  toolCallId,
                  isDesktopSecret: isSecret,
                  inputBuffer: isSecret ? FIXED_REDACTED_BUFFER : '',
                });

                phaseTracker?.onToolStart(
                  toolCallCount,
                  event.content_block.name,
                );

                this.safeEmit(emitter, {
                  kind: 'tool_start',
                  content: `Calling ${event.content_block.name}`,
                  toolName: event.content_block.name,
                  toolCallId,
                  timestamp: Date.now(),
                });
              }
            }
          } else if (
            isContentBlockStop(event) &&
            isValidBlockIndex((event as { index?: unknown }).index)
          ) {
            const scope = scopes.get(sessionKey)?.get(parentKey);
            const completedBlock = scope?.blocks.get(event.index);
            if (completedBlock) {
              scope?.blocks.delete(event.index);
              const safeBuffer = completedBlock.isDesktopSecret
                ? FIXED_REDACTED_BUFFER
                : completedBlock.inputBuffer;
              phaseTracker?.onToolStop(completedBlock.toolCallId, safeBuffer);

              this.safeEmit(emitter, {
                kind: 'tool_input',
                content: safeBuffer,
                toolName: completedBlock.name,
                toolCallId: completedBlock.toolCallId,
                timestamp: Date.now(),
              });

              completedToolNames.set(
                completedBlock.toolCallId,
                completedBlock.name,
              );
            }
          }
        }
        if (message.type === 'assistant') {
          logger.debug(`${serviceTag} Assistant message`, {
            contentBlocks: message.message.content.length,
            stopReason: message.message.stop_reason,
          });
        }
        if (message.type === 'user') {
          const content = (message as { message?: { content?: unknown } })
            .message?.content;
          if (Array.isArray(content)) {
            for (const block of content) {
              const typedBlock = block as { type?: string };
              if (typedBlock.type === 'tool_result') {
                const resultBlock = block as ToolResultBlock;
                const toolName =
                  completedToolNames.get(resultBlock.tool_use_id) || 'tool';
                const resultContent = isDesktopControlToolName(toolName)
                  ? DESKTOP_REDACTED_TEXT
                  : typeof resultBlock.content === 'string'
                    ? resultBlock.content
                    : JSON.stringify(resultBlock.content);
                this.safeEmit(emitter, {
                  kind: 'tool_result',
                  content: resultContent,
                  toolName,
                  toolCallId: resultBlock.tool_use_id,
                  isError: resultBlock.is_error ?? false,
                  timestamp: Date.now(),
                });
              }
            }
          }
        }
      }

      logger.warn(`${serviceTag} Stream ended without result`);
      return { structuredOutput: null };
    } finally {
      abortSignal?.removeEventListener('abort', onAbort);
      clearAllScopes();
      if (timeoutId !== undefined) clearTimeout(timeoutId);
    }
  }

  /**
   * Fire-and-forget emit — swallows callback errors.
   */
  private safeEmit(
    emitter: SdkStreamProcessorConfig['emitter'],
    event: Parameters<SdkStreamProcessorConfig['emitter']['emit']>[0],
  ): void {
    try {
      emitter.emit(event);
    } catch {
      // degradation-audit: optional-capability - a stream observer is an
      // optional subscriber; returning drops that one notification so a
      // throwing listener cannot tear down the stream it is watching.
      return;
    }
  }
}
