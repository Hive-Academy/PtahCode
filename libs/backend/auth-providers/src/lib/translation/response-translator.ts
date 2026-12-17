/**
 * OpenAI Response Translator
 *
 * Stateful streaming translator that converts OpenAI Chat Completions
 * SSE chunks into Anthropic Messages API SSE events.
 *
 * Each instance tracks:
 * - Content block indices (incrementing for each new block)
 * - Whether the message_start event has been emitted
 * - Tool call delta accumulation buffers (by tool index)
 * - Token usage counters
 *
 * Create a new instance per request (stateful, not reusable).
 */

import type {
  OpenAIStreamChunk,
  OpenAIStreamChoice,
  OpenAIToolCallDelta,
} from './openai-translation.types';

interface ToolCallBuffer {
  /** Unique tool_use ID for Anthropic events */
  id: string;
  /** Tool function name (accumulated from first delta) */
  name: string;
  /** Accumulated JSON arguments string */
  arguments: string;
  /** Whether the content_block_start has been emitted for this tool */
  started: boolean;
  /** Assigned Anthropic block index for this tool (set on buffer creation) */
  assignedBlockIndex: number;
}

/**
 * Format a single Anthropic SSE event string.
 * Format: `event: <type>\ndata: <json>\n\n`
 */
function sseEvent(eventType: string, data: Record<string, unknown>): string {
  return `event: ${eventType}\ndata: ${JSON.stringify(data)}\n\n`;
}

/** Construction options for {@link OpenAIResponseTranslator}. */
export interface OpenAIResponseTranslatorOptions {
  /**
   * Buffer each tool call's arguments until the call ends, validate them, and
   * emit one already-valid `tool_use` block (or a text block explaining the
   * failure). Off by default: callers that do not opt in keep the legacy
   * live-streaming behavior byte-for-byte.
   */
  readonly hardenToolCalls?: boolean;
}

/** A tool call buffered by the hardened path until it ends. */
interface HardenedToolCallBuffer {
  /** OpenAI tool-call index this buffer belongs to */
  readonly openaiIndex: number;
  id: string;
  name: string;
  arguments: string;
  /** Anthropic block index reserved for this call's single output block */
  readonly assignedBlockIndex: number;
}

/** Wrapping Markdown code fence: ```json ... ``` or ``` ... ``` */
const CODE_FENCE_PATTERN = /^```[A-Za-z0-9_-]*[ \t]*\r?\n?([\s\S]*?)\r?\n?[ \t]*```$/;

/**
 * One conservative, deterministic repair pass over tool-call arguments.
 *
 * Only fixes damage at the edges: a wrapping code fence, trailing commas
 * before a closer, an unterminated final string, and missing closers at the
 * very end (truncation). Never invents field names or values; a mismatched
 * closer in the middle returns the text unchanged so it still fails to parse.
 */
export function repairToolArgumentsJson(raw: string): string {
  let text = raw.trim();
  const fence = CODE_FENCE_PATTERN.exec(text);
  if (fence) {
    text = fence[1].trim();
  }

  let out = '';
  const closers: string[] = [];
  let inString = false;
  let escaped = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      out += ch;
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      closers.push('}');
    } else if (ch === '[') {
      closers.push(']');
    } else if (ch === '}' || ch === ']') {
      if (closers[closers.length - 1] !== ch) {
        return text;
      }
      closers.pop();
    } else if (ch === ',') {
      let next = i + 1;
      while (next < text.length && /\s/.test(text[next])) {
        next++;
      }
      if (text[next] === '}' || text[next] === ']') {
        continue;
      }
    }
    out += ch;
  }

  if (inString) {
    if (escaped) {
      out = out.slice(0, -1);
    }
    out += '"';
  }
  if (closers.length > 0) {
    out = out.trimEnd();
    if (out.endsWith(',')) {
      out = out.slice(0, -1);
    }
    out += closers.reverse().join('');
  }
  return out;
}

/**
 * Parse tool-call arguments into an Anthropic `tool_use` input object.
 * Tries the raw text, then one repair pass. Returns `undefined` when neither
 * yields a plain JSON object.
 */
function parseToolArguments(raw: string): Record<string, unknown> | undefined {
  if (raw.trim() === '') {
    return {};
  }
  for (const candidate of [raw, repairToolArgumentsJson(raw)]) {
    try {
      const parsed: unknown = JSON.parse(candidate);
      if (
        parsed !== null &&
        typeof parsed === 'object' &&
        !Array.isArray(parsed)
      ) {
        return parsed as Record<string, unknown>;
      }
      return undefined;
    } catch {
      // degradation-audit: optional-capability - a parse failure moves on to
      // the repair candidate; a final failure is reported to the model as a
      // text block by the caller, never dropped.
      continue;
    }
  }
  return undefined;
}

/**
 * Translates OpenAI streaming chunks into Anthropic SSE event strings.
 *
 * Usage:
 * ```
 * const translator = new OpenAIResponseTranslator('claude-sonnet-4', 'req-123');
 * for (const chunk of openaiChunks) {
 *   const events = translator.translateChunk(chunk);
 *   for (const event of events) {
 *     response.write(event);
 *   }
 * }
 * const finalEvents = translator.finalize();
 * for (const event of finalEvents) {
 *   response.write(event);
 * }
 * ```
 */
export class OpenAIResponseTranslator {
  /** Current content block index (incrementing) */
  private blockIndex = 0;

  /** Whether the message_start event has been emitted */
  private messageStartSent = false;

  /** Whether we are currently in a text content block */
  private inTextBlock = false;

  /** Whether termination events have already been emitted */
  private finalized = false;

  /** Accumulated tool call deltas by OpenAI tool index */
  private readonly toolCallBuffers: Map<number, ToolCallBuffer> = new Map();

  /** Accumulated input token count */
  private inputTokens = 0;

  /** Accumulated output token count */
  private outputTokens = 0;

  /** Whether any tool calls were seen in this response (for correct stop_reason inference) */
  private hasToolCalls = false;

  /** Hardened path only: tool calls still being buffered, by OpenAI index */
  private readonly hardenedOpenToolCalls = new Map<
    number,
    HardenedToolCallBuffer
  >();

  /** Hardened path only: OpenAI tool indexes whose call was already emitted */
  private readonly hardenedCompletedToolIndexes = new Set<number>();

  /** Hardened path only: whether a real, valid tool_use block was emitted */
  private emittedToolUse = false;

  /** Whether the hardened tool-call path is enabled for this request */
  private readonly hardenToolCalls: boolean;

  /**
   * @param model - The model name to include in Anthropic events
   * @param requestId - Unique request identifier for generating tool_use IDs
   * @param options - Opt-in behavior; omitted keeps the legacy behavior
   */
  constructor(
    private readonly model: string,
    private readonly requestId: string,
    options?: OpenAIResponseTranslatorOptions,
  ) {
    this.hardenToolCalls = options?.hardenToolCalls === true;
  }

  /**
   * Translate a single OpenAI streaming chunk into zero or more
   * Anthropic SSE event strings.
   *
   * @param openaiChunk - A parsed OpenAI SSE chunk
   * @returns Array of SSE event strings (may be empty)
   */
  translateChunk(openaiChunk: OpenAIStreamChunk): string[] {
    const events: string[] = [];
    if (openaiChunk.usage) {
      this.inputTokens = openaiChunk.usage.prompt_tokens ?? this.inputTokens;
      this.outputTokens =
        openaiChunk.usage.completion_tokens ?? this.outputTokens;
    }
    if (openaiChunk.choices) {
      for (const choice of openaiChunk.choices) {
        events.push(...this.translateChoice(choice));
      }
    }

    return events;
  }

  /**
   * Emit final events when the stream ends.
   * Flushes any pending tool call buffers and emits the
   * message_delta + message_stop sequence.
   *
   * @returns Array of final SSE event strings
   */
  finalize(options?: { readonly abnormal?: boolean }): string[] {
    if (this.finalized) {
      return [];
    }

    const events: string[] = [];
    if (!this.messageStartSent) {
      events.push(...this.emitMessageStart());
    }
    if (this.hardenToolCalls) {
      // An abnormal end (upstream error or early close) cannot prove any open
      // call finished, so it takes the same failed path as a length cut-off.
      events.push(
        ...this.hardenedFlushToolCallBuffers(options?.abnormal === true),
      );
    } else {
      events.push(...this.flushToolCallBuffers());
    }
    if (this.inTextBlock) {
      events.push(
        sseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: this.blockIndex,
        }),
      );
      this.inTextBlock = false;
    }
    const stopReason = this.hardenToolCalls
      ? this.hardenedStopReason(undefined)
      : this.hasToolCalls
        ? 'tool_use'
        : 'end_turn';
    events.push(
      sseEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: this.outputTokens },
      }),
    );
    events.push(sseEvent('message_stop', { type: 'message_stop' }));

    this.finalized = true;
    return events;
  }

  /**
   * Translate a single OpenAI choice delta into Anthropic events.
   */
  private translateChoice(choice: OpenAIStreamChoice): string[] {
    const events: string[] = [];
    const delta = choice.delta;
    if (!this.messageStartSent) {
      events.push(...this.emitMessageStart());
    }
    if (delta.content != null && delta.content !== '') {
      if (this.hardenToolCalls) {
        // A text delta ends the buffered tool call, so its block is emitted
        // before the text block opens (keeps block indexes in emission order).
        events.push(...this.hardenedFlushToolCallBuffers(false));
      }
      events.push(...this.handleTextDelta(delta.content));
    }
    if (delta.tool_calls && delta.tool_calls.length > 0) {
      for (const toolDelta of delta.tool_calls) {
        if (this.hardenToolCalls) {
          events.push(...this.hardenedHandleToolCallDelta(toolDelta));
        } else {
          events.push(...this.handleToolCallDelta(toolDelta));
        }
      }
    }
    if (choice.finish_reason) {
      events.push(...this.handleFinishReason(choice.finish_reason));
    }

    return events;
  }

  /**
   * Emit the initial message_start event with model info and usage.
   */
  private emitMessageStart(): string[] {
    this.messageStartSent = true;
    return [
      sseEvent('message_start', {
        type: 'message_start',
        message: {
          id: `msg_${this.requestId}`,
          type: 'message',
          role: 'assistant',
          content: [],
          model: this.model,
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: this.inputTokens,
            output_tokens: 0,
          },
        },
      }),
    ];
  }

  /**
   * Handle an incremental text content delta.
   * Opens a text content block if one isn't already open.
   */
  private handleTextDelta(text: string): string[] {
    const events: string[] = [];
    if (this.toolCallBuffers.size > 0) {
      events.push(...this.flushToolCallBuffers());
    }
    if (!this.inTextBlock) {
      events.push(
        sseEvent('content_block_start', {
          type: 'content_block_start',
          index: this.blockIndex,
          content_block: { type: 'text', text: '' },
        }),
      );
      this.inTextBlock = true;
    }
    events.push(
      sseEvent('content_block_delta', {
        type: 'content_block_delta',
        index: this.blockIndex,
        delta: { type: 'text_delta', text },
      }),
    );

    return events;
  }

  /**
   * Accumulate a tool call delta. OpenAI sends tool calls incrementally:
   * - First delta for an index has `id`, `type`, `function.name`
   * - Subsequent deltas for the same index have `function.arguments` chunks
   *
   * We accumulate these and emit Anthropic events when we have enough data,
   * or when flushing at the end.
   */
  private handleToolCallDelta(toolDelta: OpenAIToolCallDelta): string[] {
    const events: string[] = [];
    const idx = toolDelta.index;
    if (this.inTextBlock) {
      events.push(
        sseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: this.blockIndex,
        }),
      );
      this.blockIndex++;
      this.inTextBlock = false;
    }
    this.hasToolCalls = true;

    let buffer = this.toolCallBuffers.get(idx);
    if (!buffer) {
      const assignedBlockIndex = this.blockIndex + this.toolCallBuffers.size;
      buffer = {
        id: toolDelta.id ?? `toolu_${this.requestId}_${idx}`,
        name: toolDelta.function?.name ?? '',
        arguments: '',
        started: false,
        assignedBlockIndex,
      };
      this.toolCallBuffers.set(idx, buffer);
    }
    if (toolDelta.function?.name) {
      buffer.name = toolDelta.function.name;
    }
    if (toolDelta.function?.arguments) {
      buffer.arguments += toolDelta.function.arguments;
    }
    if (!buffer.started && buffer.name) {
      buffer.started = true;
      events.push(
        sseEvent('content_block_start', {
          type: 'content_block_start',
          index: buffer.assignedBlockIndex,
          content_block: {
            type: 'tool_use',
            id: buffer.id,
            name: buffer.name,
            input: {},
          },
        }),
      );
    }
    if (buffer.started && toolDelta.function?.arguments) {
      events.push(
        sseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: buffer.assignedBlockIndex,
          delta: {
            type: 'input_json_delta',
            partial_json: toolDelta.function.arguments,
          },
        }),
      );
    }

    return events;
  }

  /**
   * Flush all accumulated tool call buffers, emitting any remaining events.
   */
  private flushToolCallBuffers(): string[] {
    const events: string[] = [];

    for (const [, buffer] of this.toolCallBuffers) {
      if (!buffer.started && buffer.name) {
        buffer.started = true;
        events.push(
          sseEvent('content_block_start', {
            type: 'content_block_start',
            index: buffer.assignedBlockIndex,
            content_block: {
              type: 'tool_use',
              id: buffer.id,
              name: buffer.name,
              input: {},
            },
          }),
        );
      }
      if (buffer.started) {
        events.push(
          sseEvent('content_block_stop', {
            type: 'content_block_stop',
            index: buffer.assignedBlockIndex,
          }),
        );
      }
    }
    if (this.toolCallBuffers.size > 0) {
      this.blockIndex += this.toolCallBuffers.size;
    }

    this.toolCallBuffers.clear();
    return events;
  }

  /**
   * Handle the finish_reason from OpenAI.
   * Maps OpenAI finish reasons to Anthropic stop reasons.
   */
  private handleFinishReason(finishReason: string): string[] {
    const events: string[] = [];
    if (this.hardenToolCalls) {
      events.push(
        ...this.hardenedFlushToolCallBuffers(finishReason === 'length'),
      );
    } else {
      events.push(...this.flushToolCallBuffers());
    }
    if (this.inTextBlock) {
      events.push(
        sseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: this.blockIndex,
        }),
      );
      this.inTextBlock = false;
    }
    let stopReason: string;
    if (this.hardenToolCalls) {
      stopReason = this.hardenedStopReason(finishReason);
    } else if (this.hasToolCalls) {
      stopReason = 'tool_use';
    } else {
      switch (finishReason) {
        case 'stop':
          stopReason = 'end_turn';
          break;
        case 'tool_calls':
          stopReason = 'tool_use';
          break;
        case 'length':
          stopReason = 'max_tokens';
          break;
        case 'content_filter':
          stopReason = 'end_turn';
          break;
        default:
          stopReason = 'end_turn';
      }
    }
    events.push(
      sseEvent('message_delta', {
        type: 'message_delta',
        delta: { stop_reason: stopReason, stop_sequence: null },
        usage: { output_tokens: this.outputTokens },
      }),
    );
    events.push(sseEvent('message_stop', { type: 'message_stop' }));

    this.finalized = true;
    return events;
  }

  /**
   * Hardened path: buffer a tool-call delta without emitting anything. Each
   * OpenAI index keeps its own open buffer, so deltas that interleave across
   * indexes still reassemble; calls end only at finish_reason, a text delta,
   * or the end of the stream.
   */
  private hardenedHandleToolCallDelta(toolDelta: OpenAIToolCallDelta): string[] {
    const events: string[] = [];
    const idx = toolDelta.index;
    if (this.hardenedCompletedToolIndexes.has(idx)) {
      // That call was already validated and emitted (or reported as failed);
      // a late fragment cannot change it, so it is ignored.
      return events;
    }
    if (this.inTextBlock) {
      events.push(
        sseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: this.blockIndex,
        }),
      );
      this.blockIndex++;
      this.inTextBlock = false;
    }
    let buffer = this.hardenedOpenToolCalls.get(idx);
    if (!buffer) {
      buffer = {
        openaiIndex: idx,
        id: toolDelta.id ?? `toolu_${this.requestId}_${idx}`,
        name: '',
        arguments: '',
        assignedBlockIndex: this.blockIndex,
      };
      this.blockIndex++;
      this.hardenedOpenToolCalls.set(idx, buffer);
    }
    if (toolDelta.function?.name) {
      buffer.name = toolDelta.function.name;
    }
    if (toolDelta.function?.arguments) {
      buffer.arguments += toolDelta.function.arguments;
    }
    return events;
  }

  /**
   * Hardened path: end every open tool call, in the order their blocks were
   * reserved, and emit each one's outcome.
   *
   * @param truncated - The upstream stopped at its length limit; the calls
   *   cannot be trusted even when their text happens to parse.
   */
  private hardenedFlushToolCallBuffers(truncated: boolean): string[] {
    const buffers = [...this.hardenedOpenToolCalls.values()].sort(
      (a, b) => a.assignedBlockIndex - b.assignedBlockIndex,
    );
    this.hardenedOpenToolCalls.clear();
    const events: string[] = [];
    for (const buffer of buffers) {
      this.hardenedCompletedToolIndexes.add(buffer.openaiIndex);
      events.push(...this.hardenedEmitToolCall(buffer, truncated));
    }
    return events;
  }

  /**
   * Hardened path: validate one ended tool call and emit either one complete
   * `tool_use` block or one text block explaining why the call was not made.
   */
  private hardenedEmitToolCall(
    buffer: HardenedToolCallBuffer,
    truncated: boolean,
  ): string[] {
    const input =
      truncated || !buffer.name
        ? undefined
        : parseToolArguments(buffer.arguments);
    if (input) {
      this.emittedToolUse = true;
      return [
        sseEvent('content_block_start', {
          type: 'content_block_start',
          index: buffer.assignedBlockIndex,
          content_block: {
            type: 'tool_use',
            id: buffer.id,
            name: buffer.name,
            input: {},
          },
        }),
        sseEvent('content_block_delta', {
          type: 'content_block_delta',
          index: buffer.assignedBlockIndex,
          delta: {
            type: 'input_json_delta',
            partial_json: JSON.stringify(input),
          },
        }),
        sseEvent('content_block_stop', {
          type: 'content_block_stop',
          index: buffer.assignedBlockIndex,
        }),
      ];
    }

    const toolLabel = buffer.name ? `"${buffer.name}"` : '(unnamed tool)';
    const reason = truncated
      ? 'its arguments were cut off before the call completed'
      : buffer.name
        ? 'its arguments were not valid JSON'
        : 'it had no tool name';
    const text =
      `[Tool call ${toolLabel} was not executed: ${reason}. ` +
      'Retry the tool call with complete, valid JSON arguments.]';
    return [
      sseEvent('content_block_start', {
        type: 'content_block_start',
        index: buffer.assignedBlockIndex,
        content_block: { type: 'text', text: '' },
      }),
      sseEvent('content_block_delta', {
        type: 'content_block_delta',
        index: buffer.assignedBlockIndex,
        delta: { type: 'text_delta', text },
      }),
      sseEvent('content_block_stop', {
        type: 'content_block_stop',
        index: buffer.assignedBlockIndex,
      }),
    ];
  }

  /**
   * Hardened path stop_reason: `tool_use` only when a real `tool_use` block
   * was emitted. Upstream `tool_calls` whose calls all failed ends the turn.
   */
  private hardenedStopReason(finishReason: string | undefined): string {
    if (this.emittedToolUse) {
      return 'tool_use';
    }
    return finishReason === 'length' ? 'max_tokens' : 'end_turn';
  }
}
