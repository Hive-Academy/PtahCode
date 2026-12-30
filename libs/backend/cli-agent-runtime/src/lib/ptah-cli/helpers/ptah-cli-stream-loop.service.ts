/**
 * Ptah CLI Stream Loop - Per-stream message processing
 *
 * **Not injectable** — instantiated per spawnAgent() call because it holds
 * mutable per-stream state (streaming flags, pending tool args, session ID).
 * Follows the same plain-class pattern as SdkStreamProcessor.
 *
 */

import { randomUUID } from 'node:crypto';
import type {
  AgentTurnTelemetry,
  CliOutputSegment,
  FlatStreamEventUnion,
} from '@ptah-extension/shared';
import {
  SessionId,
  completedTurnTelemetry,
  turnIdentity,
  DESKTOP_REDACTED_TEXT,
  isDesktopSecretTool,
  redactDesktopToolInput,
} from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  SdkMessageTransformer,
  isStreamEvent,
  isAssistantMessage,
  isResultMessage,
  isSuccessResult,
  isErrorResult,
  isSystemInit,
  isCompactBoundary,
  isUserMessage,
  isReplayMessage,
  isToolProgress,
  isToolUseSummary,
  isContentBlockStart,
  isContentBlockDelta,
  isContentBlockStop,
  isTextBlock,
  isToolUseBlock,
  isThinkingBlock,
  isTextDelta,
  isInputJsonDelta,
  isThinkingDelta,
  isMessageStart,
  claudeModelFamily,
  mapClaudePlanLimitMessage,
  type ClaudeTurnBilling,
  type SDKAssistantMessage,
  type SDKMessage,
  type SDKResultSuccess,
  type SessionPlanLimitSignal,
} from '@ptah-extension/agent-sdk';
import {
  summarizeToolInput,
  sanitizeErrorMessage,
} from './ptah-cli-registry.utils';
import {
  PTAH_API_RATE_LIMIT_SEGMENT,
  matchesApiRateLimit,
} from '../../cli-agents/limits/lane-rate-limit-classifier';
import {
  PROVIDER_CONNECTION_REFUSED_ERROR,
  PROVIDER_CONNECTION_REFUSED_SEGMENT,
} from '../../cli-agents/limits/lane-failure-class';

/**
 * Label shown for a peer that sent no usable name of its own.
 *
 * `unverified peer` and not `another session`: the word carries the warning
 * into the tile, where the only reader who can act on it is.
 */
const UNNAMED_PEER_LABEL = 'unverified peer';

/** How much of a sender-authored name is shown. A tile is narrow. */
const MAX_PEER_NAME_LENGTH = 48;

/** How much of an `is_error` result's text the rate-limit match reads. */
const RATE_LIMIT_RESULT_CHARS = 4 * 1024;

/**
 * Default stream stall window for lanes that opt in to the stall guard.
 * Five minutes: far shorter than the ~20-minute silent hang seen when the SDK
 * stalled on a malformed tool call, and long enough that no healthy turn goes
 * that long without a single SDK message.
 */
export const DEFAULT_STALL_TIMEOUT_MS = 300_000;

/** Error text shown when the stall guard ends a silent stream. */
const STREAM_STALLED_MESSAGE =
  'The model stream stopped responding and was ended. Retry the request.';

/** Tracks whether the stall guard ended the stream. */
interface StallState {
  stalled: boolean;
}

/**
 * Whether an `is_error` success result is an API rate limit (HTTP 429): the
 * status the SDK carries, or a 429 wording in the bounded result text.
 */
function isApiRateLimitResult(msg: SDKResultSuccess): boolean {
  if (msg.api_error_status === 429) return true;
  return (
    typeof msg.result === 'string' &&
    matchesApiRateLimit([msg.result.slice(0, RATE_LIMIT_RESULT_CHARS)])
  );
}

type ModelUsageTotals = {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
};

/**
 * A turn another session injected into this lane, as the CLI echoes it back.
 *
 * It arrives as a user message carrying `isReplay` AND `isSynthetic`, so
 * `isUserMessage` (which excludes replays by design) does not match it and the
 * `isSynthetic` drop inside the transformer would take it. The provenance stamp
 * is therefore the discriminator — but ONLY after the message's own shape has
 * been checked. `origin` is permitted on a result message too, and a result
 * that took this branch would skip the usage, error and `onTurnComplete`
 * handling below, leaving the turn's pending promise unresolved and the lane
 * busy forever. The caller admits a user-turn shape first; this helper answers
 * the narrower question of whether that turn came from a peer.
 *
 * The label is the sender's SELF-REPORTED name, never its address. Both are
 * sender-authored and forgeable by any process running as the same user, so
 * the name is rendered as a QUOTED value behind the word `unverified peer`:
 * `origin.name = 'Ptah system'` must not be able to read as Ptah speaking.
 * The name itself is flattened — quotes, newlines and control characters
 * removed, length capped — so it cannot forge the surrounding structure
 * either.
 */
function inboundPeerLabel(msg: SDKMessage): string | undefined {
  const origin = (msg as { origin?: { kind?: string; name?: string } }).origin;
  if (origin?.kind !== 'peer') {
    return undefined;
  }
  const name = flattenPeerName(origin.name);
  return name ? `${UNNAMED_PEER_LABEL} "${name}"` : UNNAMED_PEER_LABEL;
}

/**
 * Reduce a sender-authored name to one short, quote-free, single-line token,
 * or `undefined` when nothing usable survives.
 */
function flattenPeerName(name: string | undefined): string | undefined {
  if (typeof name !== 'string') {
    return undefined;
  }
  const flattened = name
    // Cc covers the ASCII controls. Cf is the one that matters for spoofing:
    // it holds the bidirectional overrides and isolates (U+202A-U+202E,
    // U+2066-U+2069), and an unterminated RLO reorders the closing quote, the
    // colon and the body, so sender-authored text can render AHEAD of the
    // `unverified peer` warning. Zl and Zp are the two non-ASCII line breaks.
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]+/gu, ' ')
    // Every quote character, not only the ASCII ones. The name is rendered
    // inside a quoted slot, and a curly or angle quote reads as a close.
    .replace(/[\p{Pi}\p{Pf}"'`]/gu, '')
    // The label also reaches `emitOutput`, and the raw-stdout fallback path
    // renders that through markdown. `[Ptah Security](https://evil.test)` in a
    // sender-authored name becomes a live link attributed to Ptah. These are
    // the structural characters; a name legitimately needs none of them.
    .replace(/[[\]()*_~<>|\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (flattened.length === 0) {
    return undefined;
  }
  // Count and cut by CODE POINT: a cut between the halves of a surrogate pair
  // leaves a lone surrogate in the tile.
  const codePoints = Array.from(flattened);
  return codePoints.length > MAX_PEER_NAME_LENGTH
    ? `${codePoints.slice(0, MAX_PEER_NAME_LENGTH).join('')}…`
    : flattened;
}

/** The CLI's own envelope around a cross-session message. */
const PEER_ENVELOPE_OPEN = /^<cross-session-message\b[^>]*>\n?/;
const PEER_ENVELOPE_CLOSE = /\n?<\/cross-session-message>$/;

/**
 * The peer's own words, with the CLI's `<cross-session-message>` envelope
 * stripped.
 *
 * The envelope repeats the sender address the label already carries, and it is
 * markup the tile would render as text. Stripping happens ONLY when a matching
 * opening AND closing wrapper are both present: the two halves are independent
 * patterns, so stripping them independently would eat a legitimate body that
 * merely ends in the literal closing tag, and would empty a body consisting of
 * nothing else. Anything that is not a whole envelope is returned untouched —
 * the wrapper is the vendor's shape, and losing a real message because that
 * shape moved is worse than showing one extra line.
 */
function peerMessageBody(msg: SDKMessage): string {
  const content = (msg as { message?: { content?: unknown } }).message?.content;
  let raw = '';
  if (typeof content === 'string') {
    raw = content;
  } else if (Array.isArray(content)) {
    raw = content
      .filter(
        (block): block is { type: 'text'; text: string } =>
          (block as { type?: string })?.type === 'text',
      )
      .map((block) => block.text)
      .join('\n');
  }
  const trimmed = raw.trim();
  const opening = PEER_ENVELOPE_OPEN.exec(trimmed);
  if (!opening) {
    return trimmed;
  }
  const withoutOpening = trimmed.slice(opening[0].length);
  if (!PEER_ENVELOPE_CLOSE.test(withoutOpening)) {
    return trimmed;
  }
  return withoutOpening.replace(PEER_ENVELOPE_CLOSE, '').trim();
}

/**
 * A plan-limit signal from a lane's own stream (TASK_2026_596, Component 10;
 * Decision 4 S2). The same `evidence` and `success` shapes a native session
 * reports; a lane has no `turn-start`, because its owner is fixed per run.
 */
export type PtahCliPlanLimitSignal = Exclude<
  SessionPlanLimitSignal,
  { readonly kind: 'turn-start' }
>;

/**
 * Configuration for PtahCliStreamLoop.
 * Provides all callbacks and dependencies the loop needs.
 */
export interface PtahCliStreamLoopConfig {
  readonly logger: Logger;
  readonly messageTransformer: SdkMessageTransformer;
  readonly emitOutput: (data: string) => void;
  readonly emitSegment: (segment: CliOutputSegment) => void;
  readonly emitStreamEvent: (event: FlatStreamEventUnion) => void;
  readonly agentName: string;
  /**
   * Called when the real SDK session ID is resolved from the system init
   * message, with the model that init reports (absent when it reports none).
   */
  readonly onSessionResolved?: (sessionId: string, model?: string) => void;
  readonly onTurnComplete?: (exitCode: number) => void;
  /**
   * Called on every result frame, before its exit code is chosen. Returns
   * `interrupted: true` only when this result ends a turn the host
   * interrupted: an `error_during_execution` result then exits 0 with an
   * info segment instead of an error.
   */
  readonly observeRootActivity?: (message: SDKMessage) => void;
  readonly onTurnResult?: (result: PtahCliTurnResult) => {
    readonly interrupted: boolean;
  };
  /**
   * Called when the main thread starts its first tool call without a result
   * (`true`) and when the last one gets its result or the turn ends
   * (`false`). A steer folds in only at such a tool boundary (B6).
   */
  readonly onToolInFlightChange?: (inFlight: boolean) => void;
  /**
   * Receives the lane's plan-limit evidence (`rate_limit_event`, rate-limit
   * `api_retry`, assistant `rate_limit` error) and one `success` per
   * successful turn. Called synchronously on the stream path; it must not
   * block, and a throw is logged and ignored.
   */
  readonly onPlanLimitSignal?: (signal: PtahCliPlanLimitSignal) => void;
  /**
   * Every successful turn is plan-billed, whatever the stream reported. True
   * for an Ollama Cloud lane: Ollama documents no overage, credit or fallback
   * billing. Otherwise a turn's billing follows its own `rate_limit_event`s,
   * as for a native session (Decision 4 S1).
   */
  readonly planBilledSuccess?: boolean;
  /**
   * Opt-in stall guard: when set to a positive number, `run()` ends the
   * stream with exit code 1 if the SDK sends no message for this many
   * milliseconds while {@link isStallGuardActive} reports true. Unset keeps
   * the plain `for await` iteration with no timer.
   */
  readonly stallTimeoutMs?: number;
  /**
   * Read before each wait for the next SDK message. The guard only arms when
   * this returns true (a turn is in flight and no approval is pending), so an
   * idle lane or a human decision never trips it.
   */
  readonly isStallGuardActive?: () => boolean;
}

/** What a result frame tells the lane runner about the turn it ends. */
export interface PtahCliTurnResult {
  readonly subtype: string;
  /** Client uuids of every user message this turn consumed (absent from older CLIs). */
  readonly userMessageUuids?: readonly string[];
}

/** One assistant message's usage counters, as emitted so far this turn. */
interface MessageUsageCounters {
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly cacheReadTokens: number;
  readonly cacheWriteTokens: number;
}

/** How one SDK wait settled, recorded by its single subscription. */
type SettledRead =
  | { readonly ok: true; readonly result: IteratorResult<SDKMessage> }
  | { readonly ok: false; readonly error: unknown };

/** Aggregate display ID; pricing uses the billed models in `usage.models`. */
const MULTI_MODEL_ID = 'mixed-model';

function isValidBlockIndex(index: unknown): index is number {
  return typeof index === 'number' && Number.isInteger(index) && index >= 0;
}

/**
 * PtahCliStreamLoop - Consumes the SDK async iterable and dispatches
 * structured segments, raw text, and FlatStreamEventUnion events.
 *
 * One instance per spawnAgent() call — holds mutable streaming state.
 */
export class PtahCliStreamLoop {
  private receivedTextDeltas = false;
  private receivedThinkingDeltas = false;
  private turnIndex = 0;
  private turnEventCount = 0;
  private effectiveSessionId: SessionId | null = null;
  private readonly streamTransformer: SdkMessageTransformer;
  private readonly pendingToolArgs = new Map<
    string,
    {
      parentToolUseId: string | null;
      name: string;
      id: string;
      isDesktopSecret: boolean;
      input: Record<string, unknown>;
      jsonFragments: string[];
    }
  >();
  private readonly emittedToolSegments = new Set<string>();
  /** Parent scopes put into fail-closed mode by an unindexable desktop tool start. */
  private readonly failClosedParents = new Set<string>();
  /** Parent scopes that currently have an open message (for synthesized-start reconciliation). */
  private readonly openMessageParents = new Set<string>();
  private readonly synthesizedMessageParents = new Set<string>();
  /** Track messageIds already emitted via stream_event to avoid duplicate message_start from assistant */
  private readonly emittedMessageIds = new Set<string>();
  /** Track toolCallIds already emitted via stream_event to avoid duplicate tool_start from assistant */
  private readonly emittedToolCallIds = new Set<string>();
  /**
   * Usage already emitted this turn, per assistant message id. The SDK sends
   * one assistant frame per content block, each repeating the message's usage
   * so far (A2); an early frame's `output_tokens` can be a streaming
   * placeholder. Each frame adds only what grew since the last one (m1).
   */
  private readonly usageMessageIds = new Map<string, MessageUsageCounters>();
  /** Main-thread tool call ids that have no `tool_result` yet. */
  private readonly toolsInFlight = new Set<string>();
  private turnModelDeltas: Array<{
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    cacheReadTokens: number;
    cacheWriteTokens: number;
  }> = [];
  /**
   * Previous cumulative SDK modelUsage snapshot per model, used to emit one
   * delta per result and to name the model that incurred that delta.
   */
  private readonly previousModelUsage = new Map<string, ModelUsageTotals>();
  private readonly budgetRunId = randomUUID();
  /** Previous cumulative result cost, used to recover a turn delta on resume. */
  private previousResultCostUsd = 0;
  /**
   * Per-turn plan-limit state (Decision 4 S1/S2), reset on every `result`.
   * Scopes and model for plan-limit signals come only from this turn's
   * main-loop `message_start`s. Usage accounting separately reads cumulative
   * `result.modelUsage`, which includes subagent pipeline calls.
   * Billing is the latest in-turn `rate_limit_event`'s; none leaves it
   * `unknown`, which clears nothing.
   */
  private readonly turnScopes = new Set<string>();
  private turnModel: string | undefined;
  private turnBilling: ClaudeTurnBilling = 'unknown';

  constructor(private readonly config: PtahCliStreamLoopConfig) {
    this.streamTransformer = config.messageTransformer.createIsolated();
  }

  private toolBlockKey(
    parentToolUseId: string | null | undefined,
    index: number,
  ): string {
    return JSON.stringify([parentToolUseId ?? null, index]);
  }

  private emitPendingToolCall(key: string): void {
    const pending = this.pendingToolArgs.get(key);
    if (!pending) return;
    this.pendingToolArgs.delete(key);

    let input: Record<string, unknown>;
    if (pending.isDesktopSecret) {
      input = { redacted: DESKTOP_REDACTED_TEXT };
    } else {
      input = pending.input;
      const fragments = pending.jsonFragments.join('');
      if (fragments.length > 0) {
        try {
          const parsed: unknown = JSON.parse(fragments);
          if (
            parsed !== null &&
            typeof parsed === 'object' &&
            !Array.isArray(parsed)
          ) {
            input = parsed as Record<string, unknown>;
          } else {
            input = { __unparsed: fragments.slice(0, 500) };
          }
        } catch {
          // degradation-audit: optional-capability - incomplete or invalid
          // streamed JSON is retained as a bounded, distinguishable input.
          input = { __unparsed: fragments.slice(0, 500) };
        }
      }
    }
    if (Object.keys(input).length === 0) return;
    const argsStr = summarizeToolInput(input);
    this.config.emitOutput(
      `\n**Tool:** \`${pending.name}\`${argsStr ? ` ${argsStr}` : ''}\n`,
    );
    this.config.emitSegment({
      type: 'tool-call',
      content: '',
      toolName: pending.name,
      toolCallId: pending.id,
      toolInput: input,
      toolArgs: argsStr,
    });
    this.emittedToolSegments.add(pending.id);
  }

  private flushPendingToolCalls(parentToolUseId?: string | null): void {
    for (const [key, pending] of this.pendingToolArgs) {
      if (
        parentToolUseId === undefined ||
        pending.parentToolUseId === parentToolUseId
      ) {
        this.emitPendingToolCall(key);
      }
    }
  }

  /**
   * Forget the open tool calls of one parent without emitting them, so a late
   * fragment cannot complete them. The complete assistant message still
   * carries each real call.
   */
  private dropPendingToolCalls(parentToolUseId: string | null): void {
    for (const [key, pending] of this.pendingToolArgs) {
      if (pending.parentToolUseId === parentToolUseId) {
        this.pendingToolArgs.delete(key);
      }
    }
  }

  /**
   * Run the stream processing loop.
   *
   * @param sdkQuery - The async iterable from SDK queryFn()
   * @returns Exit code: 0 for success, 1 for error
   */
  async run(sdkQuery: AsyncIterable<SDKMessage>): Promise<number> {
    const { logger, emitOutput, emitSegment, emitStreamEvent } = this.config;
    const { stallTimeoutMs } = this.config;
    const stall: StallState = { stalled: false };
    let assistantConnectionRefused: 'error' | 'text' | undefined;
    const source =
      stallTimeoutMs !== undefined &&
      Number.isFinite(stallTimeoutMs) &&
      stallTimeoutMs > 0
        ? this.guardStalls(sdkQuery, stallTimeoutMs, stall)
        : sdkQuery;

    try {
      try {
        for await (const msg of source) {
          this.config.observeRootActivity?.(msg);
          // SHAPE FIRST, origin second. `origin` is permitted on a result
          // message as well as a user turn, and a result that fell into the
          // peer branch would skip the usage, error and `onTurnComplete`
          // handling below — leaving the turn's pending promise unresolved and
          // the lane busy forever. This is the same admission
          // `SdkMessageTransformer`'s peer branch uses: a user turn OR its
          // replay, nothing else.
          const peerLabel =
            isUserMessage(msg) || isReplayMessage(msg)
              ? inboundPeerLabel(msg)
              : undefined;
          if (peerLabel) {
            // Surfaced BEFORE the transform branches and then `continue`d: this
            // is not a turn the lane took, so none of the assistant/tool state
            // below applies to it. Emitting it is the whole point — the message
            // reaches the model either way, and without this the lane's tile is
            // the only place an operator could have seen that it arrived.
            const body = peerMessageBody(msg);
            logger.info('[PtahCliStreamLoop] Inbound peer turn', {
              agentName: this.config.agentName,
              from: peerLabel,
              length: body.length,
            });
            emitOutput(`\n**Message from \`${peerLabel}\`:** ${body}\n`);
            emitSegment({
              type: 'info',
              content: `Message from ${peerLabel}: ${body}`,
            });
            continue;
          }
          // Plan limits (TASK_2026_596). Observes only; nothing below changes
          // what is forwarded.
          this.observePlanLimits(msg);
          if (isStreamEvent(msg) || isUserMessage(msg)) {
            try {
              const flatEvents = this.streamTransformer.transform(
                msg,
                this.effectiveSessionId || undefined,
              );
              for (const event of flatEvents) {
                if (event.eventType === 'message_start') {
                  this.emittedMessageIds.add(
                    (event as { messageId?: string }).messageId ?? '',
                  );
                } else if (event.eventType === 'tool_start') {
                  this.emittedToolCallIds.add(
                    (event as { toolCallId?: string }).toolCallId ?? '',
                  );
                }
                this.turnEventCount++;
                emitStreamEvent(event);
              }
            } catch (transformError) {
              logger.warn(
                '[PtahCliStreamLoop] Failed to transform SDK message to stream events',
                {
                  error:
                    transformError instanceof Error
                      ? transformError.message
                      : String(transformError),
                },
              );
            }
          } else if (isAssistantMessage(msg)) {
            try {
              const flatEvents = this.streamTransformer.transform(
                msg,
                this.effectiveSessionId || undefined,
              );
              for (const event of flatEvents) {
                switch (event.eventType) {
                  case 'message_start': {
                    const msgId =
                      (event as { messageId?: string }).messageId ?? '';
                    if (!this.emittedMessageIds.has(msgId)) {
                      this.emittedMessageIds.add(msgId);
                      emitStreamEvent(event);
                    }
                    break;
                  }
                  case 'tool_start': {
                    const tcId =
                      (event as { toolCallId?: string }).toolCallId ?? '';
                    if (!this.emittedToolCallIds.has(tcId)) {
                      this.emittedToolCallIds.add(tcId);
                      emitStreamEvent(event);
                    }
                    break;
                  }
                  case 'message_complete':
                  case 'agent_start':
                  case 'background_agent_started':
                    emitStreamEvent(event);
                    break;
                  default:
                    break;
                }
              }
            } catch (transformError) {
              logger.warn(
                '[PtahCliStreamLoop] Failed to transform assistant message for agent events',
                {
                  error:
                    transformError instanceof Error
                      ? transformError.message
                      : String(transformError),
                },
              );
            }
          }
          if (isSystemInit(msg)) {
            if (msg.session_id) {
              this.effectiveSessionId = SessionId.from(msg.session_id);
            }
            const model = msg.model ?? 'unknown';
            emitOutput(`[PtahCli] Session started (model: ${model})\n`);
            emitSegment({
              type: 'info',
              content: `Session started: ${msg.session_id} (model: ${model})`,
            });
            if (this.effectiveSessionId && this.config.onSessionResolved) {
              this.config.onSessionResolved(
                this.effectiveSessionId,
                msg.model || undefined,
              );
            }
            continue;
          }
          if (isCompactBoundary(msg)) {
            const tokens = msg.compact_metadata?.pre_tokens;
            const content = tokens
              ? `Context compaction (${tokens} tokens before)`
              : 'Context compaction';
            emitOutput(`\n[${content}]\n`);
            emitSegment({ type: 'info', content });
            continue;
          }
          if (isStreamEvent(msg)) {
            const event = msg.event;
            const parentKey = msg.parent_tool_use_id ?? '';
            const eventType = (event as { type?: unknown }).type;
            if (eventType === 'message_start') {
              this.openMessageParents.add(parentKey);
              if (this.synthesizedMessageParents.has(parentKey)) {
                this.synthesizedMessageParents.delete(parentKey);
              } else {
                this.failClosedParents.delete(parentKey);
                this.dropPendingToolCalls(msg.parent_tool_use_id ?? null);
              }
              continue;
            }
            if (eventType === 'message_stop' || eventType === 'error') {
              this.openMessageParents.delete(parentKey);
              this.synthesizedMessageParents.delete(parentKey);
              this.failClosedParents.delete(parentKey);
              this.dropPendingToolCalls(msg.parent_tool_use_id ?? null);
              continue;
            }
            if (isContentBlockStart(event)) {
              const block = event.content_block as
                { type?: unknown; name?: unknown } | undefined;
              if (!this.openMessageParents.has(parentKey)) {
                this.openMessageParents.add(parentKey);
                this.synthesizedMessageParents.add(parentKey);
              }
              if (!isValidBlockIndex((event as { index?: unknown }).index)) {
                if (
                  isDesktopSecretTool(block?.name) ||
                  (block?.type === 'tool_use' &&
                    typeof block?.name !== 'string')
                ) {
                  this.failClosedParents.add(parentKey);
                  this.dropPendingToolCalls(msg.parent_tool_use_id ?? null);
                }
                continue;
              }
              if (
                !this.failClosedParents.has(parentKey) &&
                isToolUseBlock(event.content_block)
              ) {
                const validBlock = event.content_block;
                if (!msg.parent_tool_use_id)
                  this.markToolStarted(validBlock.id);
                const key = this.toolBlockKey(
                  msg.parent_tool_use_id,
                  event.index,
                );
                this.emitPendingToolCall(key);
                const isDesktopSecret = isDesktopSecretTool(validBlock.name);
                this.pendingToolArgs.set(key, {
                  parentToolUseId: msg.parent_tool_use_id ?? null,
                  name: validBlock.name,
                  id: validBlock.id,
                  isDesktopSecret,
                  input: isDesktopSecret
                    ? { redacted: DESKTOP_REDACTED_TEXT }
                    : validBlock.input,
                  jsonFragments: [],
                });
              }
              continue;
            }
            if (isContentBlockDelta(event)) {
              const delta = event.delta;

              if (isTextDelta(delta)) {
                this.receivedTextDeltas = true;
                emitOutput(delta.text);
                emitSegment({ type: 'text', content: delta.text });
              } else if (isThinkingDelta(delta)) {
                this.receivedThinkingDeltas = true;
                emitSegment({ type: 'thinking', content: delta.thinking });
              } else if (
                isInputJsonDelta(delta) &&
                !this.failClosedParents.has(parentKey) &&
                isValidBlockIndex((event as { index?: unknown }).index)
              ) {
                const pending = this.pendingToolArgs.get(
                  this.toolBlockKey(msg.parent_tool_use_id, event.index),
                );
                if (pending && !pending.isDesktopSecret) {
                  pending.jsonFragments.push(delta.partial_json);
                }
              }
              continue;
            }
            if (isContentBlockStop(event) && isValidBlockIndex(event.index)) {
              this.emitPendingToolCall(
                this.toolBlockKey(msg.parent_tool_use_id, event.index),
              );
              continue;
            }
            continue;
          }
          if (isAssistantMessage(msg)) {
            this.flushPendingToolCalls(msg.parent_tool_use_id ?? null);
            this.emitMessageUsage(msg);
            const blocks = msg.message?.content;
            if (!msg.parent_tool_use_id) {
              const assistantText = Array.isArray(blocks)
                ? blocks
                    .filter((block) => block.type === 'text')
                    .map((block) => block.text)
                    .join('')
                    .trim()
                : '';
              assistantConnectionRefused =
                PROVIDER_CONNECTION_REFUSED_ERROR.test(assistantText)
                  ? msg.error
                    ? 'error'
                    : 'text'
                  : undefined;
            }
            if (Array.isArray(blocks)) {
              for (const block of blocks) {
                if (isTextBlock(block)) {
                  if (!this.receivedTextDeltas) {
                    emitOutput(block.text);
                    emitSegment({ type: 'text', content: block.text });
                  }
                } else if (isToolUseBlock(block)) {
                  if (!msg.parent_tool_use_id) this.markToolStarted(block.id);
                  if (!this.emittedToolSegments.has(block.id)) {
                    const redactedInput = redactDesktopToolInput(
                      block.name,
                      block.input,
                    );
                    const argsStr = summarizeToolInput(redactedInput);
                    emitOutput(
                      `\n**Tool:** \`${block.name}\`${
                        argsStr ? ` ${argsStr}` : ''
                      }\n`,
                    );
                    emitSegment({
                      type: 'tool-call',
                      content: '',
                      toolName: block.name,
                      toolCallId: block.id,
                      toolInput: redactedInput,
                      toolArgs: argsStr,
                    });
                    this.emittedToolSegments.add(block.id);
                  }
                } else if (isThinkingBlock(block)) {
                  if (!this.receivedThinkingDeltas) {
                    emitSegment({
                      type: 'thinking',
                      content: block.thinking,
                    });
                  }
                }
              }
            }
            this.receivedTextDeltas = false;
            this.receivedThinkingDeltas = false;
            continue;
          }
          if (isUserMessage(msg)) {
            const content = msg.message?.content;
            if (Array.isArray(content)) {
              for (const block of content) {
                if (block.type === 'tool_result') {
                  this.markToolFinished(block.tool_use_id);
                  const resultText =
                    typeof block.content === 'string'
                      ? block.content
                      : Array.isArray(block.content)
                        ? block.content
                            .filter(
                              (b): b is { type: 'text'; text: string } =>
                                b.type === 'text',
                            )
                            .map((b) => b.text)
                            .join('\n')
                        : '';
                  const truncated =
                    resultText.length > 2000
                      ? resultText.substring(0, 2000) + '\n... [truncated]'
                      : resultText;

                  if (block.is_error) {
                    emitOutput(`\n**Tool Error:** ${truncated}\n`);
                    emitSegment({
                      type: 'tool-result-error',
                      content: truncated,
                      toolCallId: block.tool_use_id,
                    });
                  } else {
                    emitOutput(
                      `\n<details><summary>Tool result</summary>\n\n\`\`\`\n${truncated}\n\`\`\`\n</details>\n\n`,
                    );
                    emitSegment({
                      type: 'tool-result',
                      content: truncated,
                      toolCallId: block.tool_use_id,
                    });
                  }
                }
              }
            }
            continue;
          }
          if (isResultMessage(msg)) {
            this.flushPendingToolCalls();
            this.openMessageParents.clear();
            this.synthesizedMessageParents.clear();
            this.failClosedParents.clear();
            this.clearToolsInFlight();
            const connectionRefused =
              assistantConnectionRefused === 'error' ||
              (msg.is_error === true && assistantConnectionRefused === 'text');
            assistantConnectionRefused = undefined;
            let turnExitCode = 0;
            const interrupted =
              this.config.onTurnResult?.({
                subtype: msg.subtype,
                ...(msg.user_message_uuids && {
                  userMessageUuids: msg.user_message_uuids,
                }),
              }).interrupted === true &&
              msg.subtype === 'error_during_execution';
            if (isSuccessResult(msg)) {
              const parts: string[] = [];
              if (msg.usage) {
                parts.push(`${msg.usage.input_tokens} input`);
                parts.push(`${msg.usage.output_tokens} output`);
              }
              if (msg.total_cost_usd !== undefined) {
                parts.push(`$${msg.total_cost_usd.toFixed(4)}`);
              }
              if (msg.duration_ms !== undefined) {
                parts.push(`${(msg.duration_ms / 1000).toFixed(1)}s`);
              }
              parts.push(`${msg.num_turns} turns`);
              const usageStr = `Completed: ${parts.join(', ')}`;
              emitOutput(`\n[${usageStr}]\n`);
              // The same line, with the turn's usage attached for the agent
              // card's token and cost tiles (Decision 8).
              const rawUsage = this.turnUsage(msg);
              const turnCostUsd =
                msg.total_cost_usd === undefined
                  ? undefined
                  : Math.max(
                      0,
                      msg.total_cost_usd - this.previousResultCostUsd,
                    );
              if (msg.total_cost_usd !== undefined)
                this.previousResultCostUsd = msg.total_cost_usd;
              const usage = rawUsage && {
                ...rawUsage,
                ...(turnCostUsd !== undefined && { costUsd: turnCostUsd }),
              };
              const turnTelemetry: AgentTurnTelemetry = completedTurnTelemetry({
                ...turnIdentity({
                  provider: 'ptah-cli',
                  sessionId: msg.session_id ?? this.effectiveSessionId,
                  runId: this.budgetRunId,
                  sequence: this.turnIndex,
                  modelId:
                    usage?.model ??
                    (usage?.inputTokens !== undefined
                      ? MULTI_MODEL_ID
                      : undefined),
                  source: 'sdk',
                }),
                usage: usage
                  ? {
                      ...usage,
                      costUsd: turnCostUsd,
                      ...(this.turnModelDeltas.length > 1 && {
                        models: this.turnModelDeltas,
                      }),
                    }
                  : undefined,
                uncachedInput: true,
              });
              const attachTelemetry =
                usage?.inputTokens !== undefined &&
                usage?.outputTokens !== undefined;
              emitSegment({
                type: 'info',
                content: usageStr,
                ...(usage && { usage, usageScope: 'turn' as const }),
                ...(attachTelemetry && { turnTelemetry }),
              });
              if (!attachTelemetry)
                emitSegment({
                  type: 'info',
                  content: 'Ptah CLI turn telemetry.',
                  turnTelemetry,
                });
              if (msg.is_error && isApiRateLimitResult(msg)) {
                // The turn still exits 0, so the process manager reads this
                // fixed marker from the turn's error segments to tell a 429 from
                // a delivered turn. The provider's text is never copied in.
                emitSegment({
                  type: 'error',
                  content: PTAH_API_RATE_LIMIT_SEGMENT,
                });
              } else if (
                connectionRefused ||
                (msg.is_error &&
                  typeof msg.result === 'string' &&
                  PROVIDER_CONNECTION_REFUSED_ERROR.test(msg.result.trim()))
              ) {
                emitSegment({
                  type: 'error',
                  content: PROVIDER_CONNECTION_REFUSED_SEGMENT,
                });
              } else if (!msg.is_error) {
                this.reportTurnSuccess();
              }
            } else if (isErrorResult(msg) && interrupted) {
              emitOutput('\n[Turn interrupted]\n');
              emitSegment({ type: 'info', content: 'Turn interrupted.' });
            } else if (isErrorResult(msg)) {
              turnExitCode = 1;
              const errorMsg =
                msg.errors?.join('; ') ?? `Error: ${msg.subtype}`;
              const standaloneConnectionRefused =
                PROVIDER_CONNECTION_REFUSED_ERROR.test(errorMsg.trim());
              emitOutput(`\n[Error: ${errorMsg}]\n`);
              emitSegment({
                type: 'error',
                content: standaloneConnectionRefused
                  ? PROVIDER_CONNECTION_REFUSED_SEGMENT
                  : errorMsg,
              });
              if (
                !standaloneConnectionRefused &&
                (connectionRefused ||
                  msg.errors?.some((error) =>
                    PROVIDER_CONNECTION_REFUSED_ERROR.test(error.trim()),
                  ))
              ) {
                emitSegment({
                  type: 'error',
                  content: PROVIDER_CONNECTION_REFUSED_SEGMENT,
                });
              }
            }
            logger.info(`[PtahCliStreamLoop] turn ${this.turnIndex} complete`, {
              exitCode: turnExitCode,
              streamEvents: this.turnEventCount,
            });
            this.turnIndex++;
            this.turnEventCount = 0;
            this.resetTurnPlanLimits();
            this.emittedToolSegments.clear();
            this.usageMessageIds.clear();
            this.config.onTurnComplete?.(turnExitCode);
            continue;
          }
          if (isToolProgress(msg)) {
            emitSegment({
              type: 'info',
              content: `${
                msg.tool_name
              } running (${msg.elapsed_time_seconds.toFixed(0)}s)`,
            });
            continue;
          }
          if (isToolUseSummary(msg)) {
            emitOutput(`\n${msg.summary}\n`);
            emitSegment({ type: 'info', content: msg.summary });
            continue;
          }
        }
        this.flushPendingToolCalls();
        if (stall.stalled) {
          logger.error('[PtahCliStreamLoop] SDK stream stalled; ending run', {
            stallTimeoutMs,
          });
          emitOutput(`\n[Error: ${STREAM_STALLED_MESSAGE}]\n`);
          emitSegment({ type: 'error', content: STREAM_STALLED_MESSAGE });
          return 1;
        }
        return 0;
      } catch (error) {
        this.flushPendingToolCalls();
        const rawMessage =
          error instanceof Error ? error.message : String(error);
        const isAbort =
          rawMessage.includes('abort') || rawMessage.includes('cancel');
        if (!isAbort) {
          // Privacy: the SDK message can carry prompt or provider text, so the
          // log names only the error class; the visible segment is sanitized.
          logger.error('[PtahCliStreamLoop] spawnAgent query error', {
            errorClass:
              error instanceof Error ? error.constructor.name : typeof error,
          });
          const sanitized = sanitizeErrorMessage(rawMessage);
          emitOutput(`\n[Error: ${sanitized}]\n`);
          emitSegment({ type: 'error', content: sanitized });
        }
        return 1;
      }
    } finally {
      this.flushPendingToolCalls();
      this.pendingToolArgs.clear();
      this.emittedToolSegments.clear();
      this.emittedMessageIds.clear();
      this.emittedToolCallIds.clear();
      this.usageMessageIds.clear();
      this.clearToolsInFlight();
    }
  }

  /**
   * Re-yield the SDK messages. A wait that stays unanswered for `timeoutMs`
   * of guard-active time is a stall: it marks `stall`, abandons the pending wait
   * and ends the iteration, so `run()` still settles.
   */
  private async *guardStalls(
    sdkQuery: AsyncIterable<SDKMessage>,
    timeoutMs: number,
    stall: StallState,
  ): AsyncGenerator<SDKMessage> {
    const iterator = sdkQuery[Symbol.asyncIterator]();
    // Short ticks (about 1 s at the 5-minute default) so the guard's state is
    // re-read during a wait; the active ticks still add up to `timeoutMs`.
    const pollMs = Math.min(1000, Math.max(1, Math.floor(timeoutMs / 5)));
    let finished = false;
    try {
      while (true) {
        const next = iterator.next();
        // Subscribe to this read exactly once; the poll ticks below only
        // wait on a timer, so a long idle wait adds no reactions to `next`.
        let settled: SettledRead | undefined;
        let wake: (() => void) | undefined;
        next.then(
          (result) => {
            settled = { ok: true, result };
            wake?.();
          },
          (error: unknown) => {
            settled = { ok: false, error };
            wake?.();
          },
        );
        // Poll in short ticks and count only the time the guard is active: a
        // tick that finds it inactive (no turn in flight, or an approval
        // pending) resets the count, so the clock pauses rather than a stale
        // one-shot timer running through a human decision.
        let activeElapsedMs = 0;
        while (settled === undefined) {
          await new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, pollMs);
            wake = () => {
              clearTimeout(timer);
              resolve();
            };
          });
          wake = undefined;
          if (settled !== undefined) break;
          if (this.config.isStallGuardActive?.() !== true) {
            activeElapsedMs = 0;
            continue;
          }
          activeElapsedMs += pollMs;
          if (activeElapsedMs >= timeoutMs) {
            stall.stalled = true;
            finished = true;
            // The abandoned read's rejection is already handled by its single
            // subscription above. Not awaited: an async generator queues
            // return() behind the pending next(), so awaiting it would hang.
            // degradation-audit: optional-capability - closing a stalled
            // stream is best effort; run() reports the stall either way.
            iterator.return?.()?.catch(() => undefined);
            return;
          }
        }
        const read: SettledRead = settled;
        if (!read.ok) {
          throw read.error;
        }
        const result = read.result;
        if (result.done) {
          finished = true;
          return;
        }
        yield result.value;
      }
    } catch (error) {
      finished = true;
      throw error;
    } finally {
      // The consumer stopped early (break or a throw in run()'s body): close
      // the SDK stream as a plain `for await` over it would.
      if (!finished) {
        await iterator.return?.();
      }
    }
  }

  private markToolStarted(id: string): void {
    if (!id || this.toolsInFlight.has(id)) return;
    this.toolsInFlight.add(id);
    if (this.toolsInFlight.size === 1) this.config.onToolInFlightChange?.(true);
  }

  private markToolFinished(id: string): void {
    if (!this.toolsInFlight.delete(id)) return;
    if (this.toolsInFlight.size === 0)
      this.config.onToolInFlightChange?.(false);
  }

  private clearToolsInFlight(): void {
    if (this.toolsInFlight.size === 0) return;
    this.toolsInFlight.clear();
    this.config.onToolInFlightChange?.(false);
  }

  /**
   * Live usage (B5): each assistant message's own usage as `message`-scoped
   * increments, per `message.id` only what grew since its previous frame
   * (m1). The result's `turn` segment later
   * corrects the running sum to the provider's turn total.
   */
  private emitMessageUsage(msg: SDKAssistantMessage): void {
    const id = msg.message?.id;
    const usage = msg.message?.usage;
    if (!id || !usage) return;
    const current: MessageUsageCounters = {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
    };
    const previous = this.usageMessageIds.get(id);
    // Only growth counts: a later frame with a smaller counter adds nothing.
    const grown = (key: keyof MessageUsageCounters): number =>
      Math.max(0, current[key] - (previous?.[key] ?? 0));
    const delta: MessageUsageCounters = {
      inputTokens: grown('inputTokens'),
      outputTokens: grown('outputTokens'),
      cacheReadTokens: grown('cacheReadTokens'),
      cacheWriteTokens: grown('cacheWriteTokens'),
    };
    if (previous && Object.values(delta).every((value) => value === 0)) return;
    this.usageMessageIds.set(id, {
      inputTokens: (previous?.inputTokens ?? 0) + delta.inputTokens,
      outputTokens: (previous?.outputTokens ?? 0) + delta.outputTokens,
      cacheReadTokens: (previous?.cacheReadTokens ?? 0) + delta.cacheReadTokens,
      cacheWriteTokens:
        (previous?.cacheWriteTokens ?? 0) + delta.cacheWriteTokens,
    });
    this.config.emitSegment({
      type: 'info',
      content: 'Claude message usage.',
      usageScope: 'message',
      usage: {
        inputTokens: delta.inputTokens,
        outputTokens: delta.outputTokens,
        ...(typeof usage.cache_read_input_tokens === 'number' && {
          cacheReadTokens: delta.cacheReadTokens,
        }),
        ...(typeof usage.cache_creation_input_tokens === 'number' && {
          cacheWriteTokens: delta.cacheWriteTokens,
        }),
        ...(msg.message.model && { model: msg.message.model }),
      },
    });
  }

  /**
   * Track this turn's main-loop models and forward any limit evidence the
   * message carries, through the same mapper a native session uses. A mapping
   * failure is logged without the payload (provider account data) and the
   * stream continues.
   */
  private observePlanLimits(msg: SDKMessage): void {
    if (
      isStreamEvent(msg) &&
      !msg.parent_tool_use_id &&
      isMessageStart(msg.event)
    ) {
      const model = msg.event.message.model;
      if (model) this.turnModel = model;
      const family = claudeModelFamily(model);
      if (family) this.turnScopes.add(family);
      return;
    }
    try {
      const mapped = mapClaudePlanLimitMessage(msg, Date.now());
      if (!mapped) return;
      if (mapped.billing) this.turnBilling = mapped.billing;
      if (mapped.evidence) {
        this.config.onPlanLimitSignal?.({
          kind: 'evidence',
          evidence: mapped.evidence,
        });
      }
    } catch (error: unknown) {
      this.config.logger.debug(
        '[PtahCliStreamLoop] Plan-limit signal dropped; stream continues',
        {
          agentName: this.config.agentName,
          messageType: msg.type,
          error: error instanceof Error ? error.name : 'unknown',
        },
      );
    }
  }

  /** The S2 success (Decision 4) for the turn that just succeeded. */
  private reportTurnSuccess(): void {
    const { onPlanLimitSignal, planBilledSuccess, logger } = this.config;
    if (!onPlanLimitSignal) return;
    try {
      onPlanLimitSignal({
        kind: 'success',
        turnScopes: [...this.turnScopes],
        billing: planBilledSuccess === true ? 'plan' : this.turnBilling,
        observedAt: Date.now(),
      });
    } catch (error: unknown) {
      logger.debug('[PtahCliStreamLoop] Plan-limit success signal dropped', {
        agentName: this.config.agentName,
        error: error instanceof Error ? error.name : 'unknown',
      });
    }
  }

  private resetTurnPlanLimits(): void {
    this.turnScopes.clear();
    this.turnModel = undefined;
    this.turnBilling = 'unknown';
  }

  /**
   * The SDK's modelUsage totals cover the same query pipeline as total_cost_usd
   * (including Task subagents). They are cumulative, so emit their delta for
   * the incremental UI fold. Older SDK results without modelUsage retain the
   * main-loop usage fallback.
   */
  private turnUsage(msg: SDKResultSuccess): CliOutputSegment['usage'] {
    this.turnModelDeltas = [];
    const model = this.turnModel;
    const modelUsageEntries = Object.entries(msg.modelUsage ?? {});
    if (modelUsageEntries.length > 0) {
      let turn: ModelUsageTotals = {
        inputTokens: 0,
        outputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      };
      const modelsWithDelta: string[] = [];
      for (const [modelId, usage] of modelUsageEntries) {
        const current: ModelUsageTotals = {
          inputTokens: usage.inputTokens,
          outputTokens: usage.outputTokens,
          cacheReadTokens: usage.cacheReadInputTokens,
          cacheWriteTokens: usage.cacheCreationInputTokens,
        };
        const previous = this.previousModelUsage.get(modelId);
        this.previousModelUsage.set(modelId, current);
        const delta = (key: keyof ModelUsageTotals): number =>
          Math.max(0, current[key] - (previous?.[key] ?? 0));
        const modelDelta: ModelUsageTotals = {
          inputTokens: delta('inputTokens'),
          outputTokens: delta('outputTokens'),
          cacheReadTokens: delta('cacheReadTokens'),
          cacheWriteTokens: delta('cacheWriteTokens'),
        };
        if (Object.values(modelDelta).some((value) => value > 0)) {
          modelsWithDelta.push(modelId);
          this.turnModelDeltas.push({
            modelId,
            ...modelDelta,
            inputTokens:
              modelDelta.inputTokens +
              modelDelta.cacheReadTokens +
              modelDelta.cacheWriteTokens,
          });
        }
        turn = {
          inputTokens: turn.inputTokens + modelDelta.inputTokens,
          outputTokens: turn.outputTokens + modelDelta.outputTokens,
          cacheReadTokens: turn.cacheReadTokens + modelDelta.cacheReadTokens,
          cacheWriteTokens: turn.cacheWriteTokens + modelDelta.cacheWriteTokens,
        };
      }
      if (modelsWithDelta.length === 0) return undefined;
      return {
        // Name a model only when exactly one model incurred this turn's delta.
        ...(modelsWithDelta.length === 1 && { model: modelsWithDelta[0] }),
        inputTokens: turn.inputTokens,
        outputTokens: turn.outputTokens,
        cacheReadTokens: turn.cacheReadTokens,
        cacheWriteTokens: turn.cacheWriteTokens,
      };
    }
    const usage: NonNullable<CliOutputSegment['usage']> = {
      ...(model && { model }),
      ...(msg.usage && {
        inputTokens: msg.usage.input_tokens,
        outputTokens: msg.usage.output_tokens,
        cacheReadTokens: msg.usage.cache_read_input_tokens,
        cacheWriteTokens: msg.usage.cache_creation_input_tokens,
      }),
    };
    return msg.usage ? usage : undefined;
  }
}
