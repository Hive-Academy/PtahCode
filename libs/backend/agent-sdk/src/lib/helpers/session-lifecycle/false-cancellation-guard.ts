import { createHash, randomUUID } from 'node:crypto';

import type { TurnStopCause } from '@ptah-extension/shared';
import type { Logger } from '@ptah-extension/vscode-core';
import { attributeHostShutdownToolResult } from '../../message-transform/user-message.transformer';

import {
  isReplayMessage,
  type SDKMessage,
  type SDKMessageOrigin,
} from '../../types/sdk-types/claude-sdk.types';
import type { SessionEndCause } from '../session-end-callback-registry';
import { readBotId } from './bot-send-admission';
import type { SessionRecord } from './session-registry.service';

const CANCELLATION_PREFIX =
  "The user doesn't want to take this action right now";
const RUNNING_CANCELLATION_PREFIX =
  "The user doesn't want to proceed with this tool use.";
const RUNNING_CANCELLATION_CORRECTION = 'No permission prompt was involved';
const HOURLY_LIMIT = 2;
const HOST_HOURLY_LIMIT = 10;
const HOST_REPEAT_LIMIT = 3;
const HOUR_MS = 60 * 60 * 1000;
const DIAGNOSTIC_LIMIT = 8;
const CALLBACK_LIMIT = 32;
const STDERR_TAIL_LIMIT = 20;
const STDERR_LINE_LIMIT = 400;
// Credentials the CLI could print in a debug or error line.
// Matching runs on at most this many characters of a line.
const STDERR_SCAN_LIMIT = 2000;
// Applied in order. Every name pattern is anchored at a word start, so each
// pass stays linear in the line length.
const STDERR_REDACTIONS: ReadonlyArray<readonly [RegExp, string]> = [
  // Header values that can hold a scheme and several secrets: drop the rest of the line.
  // Prefixed (HTTP_COOKIE, X-Authorization) and JSON-quoted keys included.
  [
    /(?<![\w-])([\w-]*(?:cookie|authorization))(["']?\s*[:=]\s*)[^\r\n]*/gi,
    '$1$2[redacted]',
  ],
  // URL userinfo (scheme://user:password@host).
  [/(:\/\/)[^\s/@:]+:[^\s/@]+@/g, '$1[redacted]@'],
  // Known credential shapes.
  [
    /\b(?:sk-[\w-]{10,}|AIza[\w-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|github_pat_\w{20,}|xox[abprs]-[\w-]{10,}|eyJ[\w-]+\.[\w-]+\.[\w-]+)/g,
    '[redacted]',
  ],
  // Escaped JSON (\"api_key\": \"...): escape levels cannot be told apart
  // reliably, so drop the rest of the line.
  [
    /(?<![\w-])([\w-]*(?:token|secret|password|passwd|credential|api[_-]?key|key|bearer))(\\?["']?\s*[:=]\s*\\["'])[^\r\n]*/gi,
    '$1$2[redacted]',
  ],
  // A quoted value after a credential name ("api_key": " a b", password='x y'):
  // the whole quoted text, spaces and backslash escapes included, up to the
  // closing quote or the end of the line (a cut line can lose the closing quote).
  [
    /(?<![\w-])([\w-]*(?:token|secret|password|passwd|credential|api[_-]?key|key|bearer))(["']?\s*[:=]\s*|\s+)(["'])(?:\\[^\r\n]|(?!\3)[^\r\n\\])*\3?/gi,
    '$1$2$3[redacted]$3',
  ],
  // NAME=value / name: value / name value for any name ending in a credential
  // word (ANTHROPIC_AUTH_TOKEN, X_API_KEY, client_secret, ...).
  [
    /(?<![\w-])([\w-]*(?:token|secret|password|passwd|credential|api[_-]?key|key|bearer))(["']?\s*[:=]\s*["']?|\s+)(?:(?:Bearer|Basic|Digest|token)\s+)?[^\s"',}&]+/gi,
    '$1$2[redacted]',
  ],
];

export const FALSE_CANCELLATION_CONTINUATION =
  '[Ptah automatic continuation] The Ptah host cancelled the tool call(s). The user did not deny anything or ask you to stop. Continue the task. Re-issue the cancelled calls if still needed.';
const BACKSTOP_MESSAGE =
  'Ptah stopped auto-continuing because host-caused cancellation repeated. The user did not deny anything.';
const RUNNING_CANCELLATION_CHECK =
  ' Before running a cancelled call again, check whether it completed partly or fully, or started work that is still running.';

export type HostStopCause = TurnStopCause | SessionEndCause | 'human-steer';
export type PermissionDisposition =
  | 'allow'
  | 'user-deny'
  | 'policy-deny'
  | 'host-cancel'
  | 'hook-deny'
  | 'unknown';
/** Which SDK control callback consulted Ptah about a tool call. */
export type PermissionCallbackKind = 'can-use-tool' | 'pre-tool-use';

/** A yielded automatic continuation the CLI has not answered yet. */
export interface UndeliveredContinuation {
  readonly text: string;
  readonly yieldedAt: number;
}

interface CallbackTiming {
  readonly kind: PermissionCallbackKind;
  readonly receivedAt: number;
  repliedAt?: number;
}

type QueryIdentity = Pick<
  SessionRecord,
  'tabId' | 'realSessionId' | 'yieldSequence'
> & {
  readonly bot?: SessionRecord['bot'];
  readonly config?: Pick<SessionRecord['config'], 'botId'>;
};

function isBotMarkedQuery(query: QueryIdentity): boolean {
  return query.bot !== undefined || readBotId(query.config) !== undefined;
}
type CancellationShape = 'A' | 'B';

interface TurnIdentity {
  readonly sessionId: string;
  readonly tabId: string;
  readonly turnId: string;
  readonly turnSequence: number;
}

export interface AbortDiagnostic extends TurnIdentity {
  readonly origin: string;
  readonly stopCause: HostStopCause;
  readonly operationId: string;
  readonly toolUseIds: readonly string[];
}

interface PermissionAnswer {
  readonly disposition: PermissionDisposition;
  readonly origin: string;
  readonly operationId: string;
}

interface Turn {
  readonly id: string;
  trigger?: SDKMessageOrigin['kind'] | 'query-init';
  sessionId?: string;
  active: boolean;
  readonly activeToolIds: Set<string>;
  readonly toolSignatures: Map<string, string>;
  readonly candidates: Map<string, CancellationShape>;
  readonly hostCloses: Map<string, PermissionAnswer>;
  userDeny?: PermissionAnswer;
  hostAbort?: AbortDiagnostic;
  humanStop?: AbortDiagnostic;
  deliberateStop?: AbortDiagnostic;
  notificationPending?: boolean;
  humanSteering: boolean;
  otherToolError: boolean;
}

interface HostRecoveries {
  times: number[];
  lastSignature?: string;
  consecutive: number;
  reported: boolean;
}

interface QueryState {
  turn: Turn;
  hostShutdown?: AbortDiagnostic;
  finishedNativeTurn?: Turn;
  diagnostics: AbortDiagnostic[];
  humanInputCount: number;
  /** Recent control callbacks by tool use id, for the ambiguous-cancellation evidence. */
  callbacks: Map<string, CallbackTiming>;
  lastCallbackAt?: number;
  /** Last sanitized CLI stderr lines. */
  stderrTail: string[];
  /** Unterminated text of the last stderr chunk, redacted once its line ends. */
  stderrPartial: string;
  undelivered?: UndeliveredContinuation & {
    /** Uuid of the result that queued it; a repeat of that result answers nothing. */
    readonly afterResult?: string;
  };
}

function sanitizeStderrLine(line: string): string {
  // Cut before matching, then drop the token the cut split, so a long secret
  // cut mid-value cannot escape a pattern that needs its end.
  let redacted =
    line.length > STDERR_SCAN_LIMIT
      ? line.slice(0, STDERR_SCAN_LIMIT).replace(/\S*$/, '[cut]')
      : line;
  for (const [pattern, replacement] of STDERR_REDACTIONS) {
    redacted = redacted.replace(pattern, replacement);
  }
  return redacted.length > STDERR_LINE_LIMIT
    ? redacted.slice(0, STDERR_LINE_LIMIT) + '…'
    : redacted;
}

export interface ContinuationAdmission {
  readonly text: string;
  admit(trigger?: SDKMessageOrigin['kind']): boolean;
  isCurrent(): boolean;
  isNativeNotification(): boolean;
  veto(reason: 'queue' | 'record' | 'stale-turn'): void;
  yielded(): void;
}

export function isHostTurn(
  trigger?: SDKMessageOrigin['kind'] | 'query-init',
): boolean {
  return (
    trigger === 'task-notification' ||
    trigger === 'peer' ||
    trigger === 'coordinator'
  );
}

function toolSignature(name: string, input: unknown): string {
  const serialized = JSON.stringify([name, input], (_key, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(record)
        .sort()
        .map((key) => [key, record[key]]),
    );
  });
  return createHash('sha256').update(serialized).digest('base64url');
}

function newTurn(): Turn {
  return {
    id: randomUUID(),
    active: false,
    activeToolIds: new Set(),
    toolSignatures: new Map(),
    candidates: new Map(),
    hostCloses: new Map(),
    humanSteering: false,
    otherToolError: false,
  };
}

function cancellationShape(text: unknown): CancellationShape | undefined {
  if (typeof text !== 'string') return undefined;
  if (text.startsWith(CANCELLATION_PREFIX)) return 'A';
  if (
    text.startsWith(RUNNING_CANCELLATION_PREFIX) &&
    text.includes(RUNNING_CANCELLATION_CORRECTION)
  )
    return 'B';
  return undefined;
}

// Recording must never prevent a host action.
export function recordAbortSafely<T>(
  logger: Pick<Logger, 'debug'>,
  record: () => T,
): T | undefined {
  try {
    return record();
  } catch {
    // degradation-audit: optional-capability - recording a host abort is
    // diagnostic evidence; a failed record is logged and must never prevent
    // the host action itself.
    try {
      logger.debug(
        '[SessionLifecycle] Failed to record host interrupt or abort',
      );
    } catch {
      // Logging is best effort.
    }
    return undefined;
  }
}

export class FalseCancellationGuard {
  private readonly queries = new WeakMap<QueryIdentity, QueryState>();
  // Shared across query replacements in this process. A host restart resets the quota.
  private readonly continuations = new Map<string, number[]>();
  private readonly hostRecoveries = new Map<string, HostRecoveries>();

  constructor(
    private readonly logger: Pick<Logger, 'info' | 'debug'>,
    private readonly now: () => number,
  ) {}

  recordAbort(
    query: QueryIdentity,
    sessionId: string,
    origin: string,
    stopCause: HostStopCause = 'user-stop',
    operation?: AbortDiagnostic,
  ): AbortDiagnostic {
    const state = this.state(query);
    const turn = state.turn;
    const target = operation ?? {
      ...this.identity(query, turn),
      sessionId: turn.sessionId ?? sessionId,
      operationId: randomUUID(),
      toolUseIds: [...turn.activeToolIds],
    };
    const record = { ...target, origin, stopCause };
    // Quit applies for the lifetime of the query, including any late results
    // that arrive after a turn boundary or a subsequent teardown interrupt.
    if (stopCause === 'host-shutdown') state.hostShutdown ??= record;
    // A deliberate human or host stop owns what happens next: no redelivery.
    if (
      stopCause === 'host-shutdown' ||
      stopCause === 'user-stop' ||
      stopCause === 'send-now' ||
      stopCause === 'human-steer'
    ) {
      state.undelivered = undefined;
    }
    // An escalation still targets the operation's original turn even if it closed.
    if (turn.id === target.turnId) {
      turn.active = true;
      if (
        stopCause === 'user-stop' ||
        stopCause === 'send-now' ||
        stopCause === 'human-steer'
      ) {
        turn.humanStop = record;
      } else if (stopCause === 'internal-abort') {
        turn.hostAbort = record;
      } else {
        turn.deliberateStop = record;
      }
    }
    state.diagnostics.push(record);
    if (state.diagnostics.length > DIAGNOSTIC_LIMIT) state.diagnostics.shift();
    this.log('Host interrupt or abort', record);
    return record;
  }

  recordInterruptOutcome(
    operation: AbortDiagnostic | undefined,
    outcome: 'acknowledged' | 'timeout' | 'failed',
  ): void {
    if (operation)
      this.log('Host interrupt outcome', { ...operation, outcome });
  }

  recentAborts(query: QueryIdentity): readonly AbortDiagnostic[] {
    return this.queries.get(query)?.diagnostics.slice() ?? [];
  }

  recordLateResult(
    query: QueryIdentity,
    sessionId: string,
    turnSequence: number | null,
  ): void {
    const operation = this.queries
      .get(query)
      ?.diagnostics.slice()
      .reverse()
      .find((entry) => entry.turnSequence === turnSequence);
    this.log('Cancellation result classified', {
      ...operation,
      sessionId,
      tabId: query.tabId,
      turnSequence,
      classification: 'stale-turn',
    });
  }

  trackPermission(
    query: QueryIdentity,
    toolUseId: string,
    requestId?: string,
    callback: PermissionCallbackKind = 'can-use-tool',
  ) {
    const state = this.state(query);
    const turn = state.turn;
    const receivedAt = this.now();
    state.lastCallbackAt = receivedAt;
    const timing: CallbackTiming = { kind: callback, receivedAt };
    if (toolUseId) {
      turn.active = true;
      turn.activeToolIds.add(toolUseId);
      state.callbacks.delete(toolUseId);
      state.callbacks.set(toolUseId, timing);
      if (state.callbacks.size > CALLBACK_LIMIT) {
        const oldest = state.callbacks.keys().next().value;
        if (oldest !== undefined) state.callbacks.delete(oldest);
      }
    }
    const operationId = requestId ?? randomUUID();
    const identity = this.identity(query, turn);
    return (disposition: PermissionDisposition, origin: string): void => {
      const repliedAt = this.now();
      timing.repliedAt = repliedAt;
      state.lastCallbackAt = repliedAt;
      const answer = { disposition, origin, operationId };
      if (disposition === 'user-deny') {
        turn.active = true;
        turn.userDeny = answer;
      }
      if (disposition === 'host-cancel') {
        turn.active = true;
        turn.hostCloses.set(toolUseId, answer);
      }
      this.log(
        'Permission callback disposition',
        {
          ...identity,
          ...answer,
          toolUseIds: [toolUseId],
          callback,
          elapsedMs: repliedAt - receivedAt,
        },
        'debug',
      );
    };
  }

  /** Keep the last sanitized CLI stderr lines as evidence for an ambiguous cancellation. */
  recordCliStderr(query: QueryIdentity, data: string): void {
    const state = this.state(query);
    // A chunk need not end at a line end: hold the unterminated rest so a
    // credential split across chunks is redacted as one line.
    const lines = (state.stderrPartial + data).split(/\r?\n/);
    const partial = lines.pop() ?? '';
    // Bounded: beyond the scan limit nothing more of the line is kept.
    state.stderrPartial =
      partial.length > STDERR_SCAN_LIMIT
        ? partial.slice(0, STDERR_SCAN_LIMIT + 1)
        : partial;
    for (const line of lines) {
      if (!line.trim()) continue;
      state.stderrTail.push(sanitizeStderrLine(line));
    }
    if (state.stderrTail.length > STDERR_TAIL_LIMIT) {
      state.stderrTail.splice(0, state.stderrTail.length - STDERR_TAIL_LIMIT);
    }
  }

  /**
   * Hand over a yielded automatic continuation the CLI never answered with
   * output, at most once. The stream-exit teardown calls this so the host can
   * resume the session and deliver it again.
   */
  takeUndeliveredContinuation(
    query: QueryIdentity,
  ): UndeliveredContinuation | undefined {
    const state = this.queries.get(query);
    const undelivered = state?.undelivered;
    if (state) state.undelivered = undefined;
    return (
      undelivered && {
        text: undelivered.text,
        yieldedAt: undelivered.yieldedAt,
      }
    );
  }

  trackPermissionStop(query: QueryIdentity): () => boolean {
    const turn = this.state(query).turn;
    return () => Boolean(turn.humanStop ?? turn.deliberateStop);
  }

  recordHumanInput(query: QueryIdentity, turnInFlight = false): void {
    const state = this.state(query);
    state.humanInputCount++;
    state.undelivered = undefined;
    if (turnInFlight || state.turn.candidates.size > 0) {
      state.turn.active = true;
      state.turn.humanSteering = true;
    }
  }

  isNativeTurnActive(query: QueryIdentity): boolean {
    return this.queries.get(query)?.turn.active ?? false;
  }

  recordHostTurn(
    query: QueryIdentity,
    trigger: SDKMessageOrigin['kind'],
  ): void {
    this.state(query).turn = { ...newTurn(), trigger };
  }

  observe(
    query: QueryIdentity,
    message: SDKMessage,
    reportBackstop?: (message: string) => void,
  ): ContinuationAdmission | undefined {
    const state = this.state(query);
    const turn = state.turn;
    turn.sessionId = message.session_id ?? turn.sessionId;
    // Model output or a terminal result after the yield means the CLI took the
    // continuation. A repeat of the result that queued it answers nothing.
    if (message.type === 'assistant' && !message.parent_tool_use_id) {
      state.undelivered = undefined;
    } else if (message.type === 'result') {
      const uuid = (message as { uuid?: string }).uuid;
      if (uuid === undefined || uuid !== state.undelivered?.afterResult)
        state.undelivered = undefined;
    }
    if (message.type === 'result')
      return this.finishTurn(query, state, message, reportBackstop);

    if (message.type === 'system') {
      if (message.subtype === 'task_notification') {
        if (!turn.active && (!turn.trigger || turn.trigger === 'query-init')) {
          turn.trigger = 'task-notification';
        } else {
          turn.notificationPending = true;
        }
      } else if (message.subtype === 'init') turn.trigger ??= 'query-init';
    } else if (
      message.type === 'assistant' &&
      !message.parent_tool_use_id &&
      Array.isArray(message.message?.content)
    ) {
      for (const block of message.message.content) {
        if (block.type === 'tool_use') {
          turn.active = true;
          turn.activeToolIds.add(block.id);
          turn.toolSignatures.set(
            block.id,
            toolSignature(block.name, block.input),
          );
        }
      }
    } else if (
      message.type === 'user' &&
      !message.parent_tool_use_id &&
      !isReplayMessage(message)
    ) {
      const blocks = message.message?.content;
      if (
        message.origin?.kind === 'task-notification' &&
        turn.trigger !== 'human'
      ) {
        turn.trigger = 'task-notification';
      } else if (
        message.origin?.kind === 'human' &&
        (!Array.isArray(blocks) ||
          !blocks.some((block) => block.type === 'tool_result'))
      ) {
        turn.trigger = 'human';
      }
      if (!Array.isArray(blocks)) return;
      for (const block of blocks) {
        if (block.type !== 'tool_result') continue;
        const { content, tool_use_id: toolUseId } = block;
        turn.activeToolIds.delete(toolUseId);
        if (block.is_error !== true) {
          const recovery = this.hostRecoveries.get(
            this.identity(query, turn).sessionId,
          );
          if (recovery) {
            recovery.lastSignature = undefined;
            recovery.consecutive = 0;
            const cutoff = this.now() - HOUR_MS;
            if (
              recovery.times.filter((time) => time > cutoff).length <
              HOST_HOURLY_LIMIT
            ) {
              recovery.reported = false;
            }
          }
          continue;
        }
        turn.active = true;
        const text = Array.isArray(content)
          ? content
              .flatMap((part) => (part.type === 'text' ? [part.text] : []))
              .join('\n')
          : content;
        const shape = cancellationShape(text);
        if (shape) {
          if (shape === 'A' && state.hostShutdown)
            attributeHostShutdownToolResult(block);
          if (turn.candidates.has(toolUseId)) continue;
          turn.candidates.set(toolUseId, shape);
          const cause =
            turn.humanStop ??
            turn.deliberateStop ??
            turn.userDeny ??
            turn.hostAbort ??
            turn.hostCloses.get(toolUseId);
          this.log('Cancellation shape recognized', {
            ...this.identity(query, turn),
            toolUseIds: [toolUseId],
            shape,
            origin: cause?.origin,
            operationId: cause?.operationId,
          });
        } else {
          turn.otherToolError = true;
          this.log(
            'Tool result classified',
            {
              ...this.identity(query, turn),
              toolUseIds: [toolUseId],
              classification: 'other-tool-error',
            },
            'debug',
          );
        }
      }
    }
    return undefined;
  }

  private finishTurn(
    query: QueryIdentity,
    state: QueryState,
    message: Extract<SDKMessage, { type: 'result' }>,
    reportBackstop?: (message: string) => void,
  ): ContinuationAdmission | undefined {
    const turn = state.turn;
    // The SDK can repeat a terminal result. An empty window has no ownership
    // to retire, and replacing it would invalidate the just-queued recovery.
    if (!turn.active && !turn.trigger) return undefined;
    const nextTurn = (state.turn = newTurn());
    state.finishedNativeTurn =
      turn.trigger === 'task-notification' &&
      message.subtype === 'success' &&
      !message.is_error
        ? turn
        : undefined;
    if (turn.notificationPending) nextTurn.trigger = 'task-notification';
    if (!turn.candidates.size) return;

    const toolUseIds = [...turn.candidates.keys()];
    const hostCause =
      turn.hostAbort ??
      toolUseIds.map((id) => turn.hostCloses.get(id)).find(Boolean);
    const shutdown = toolUseIds.some((id) => turn.candidates.get(id) === 'A')
      ? state.hostShutdown
      : undefined;
    const cause =
      shutdown ??
      turn.humanStop ??
      turn.deliberateStop ??
      turn.userDeny ??
      hostCause;
    const diagnostic = {
      ...this.identity(query, turn),
      toolUseIds,
      origin: cause?.origin,
      stopCause: (
        shutdown ??
        turn.humanStop ??
        turn.deliberateStop ??
        turn.hostAbort
      )?.stopCause,
      operationId: cause?.operationId,
    };
    let classification = hostCause ? 'host-attributed' : 'ambiguous';
    if (shutdown) classification = 'host-shutdown';
    else if (turn.humanStop) classification = 'human-stop';
    else if (turn.deliberateStop) classification = 'deliberate-stop';
    else if (turn.userDeny) classification = 'user-deny';
    else if (turn.humanSteering) classification = 'human-steering';
    else if (message.subtype !== 'success' || message.is_error === true)
      classification = 'failed-result';
    else if (turn.otherToolError) classification = 'other-tool-error';
    this.log('Cancellation result classified', {
      ...diagnostic,
      classification,
      trigger: turn.trigger,
      ...(classification === 'ambiguous' || classification === 'host-attributed'
        ? this.cancellationEvidence(state, toolUseIds)
        : {}),
    });
    if (
      state.hostShutdown ||
      isBotMarkedQuery(query) ||
      (classification !== 'host-attributed' && classification !== 'ambiguous')
    )
      return;

    const { humanInputCount } = state;
    const isNativeNotification = () => nextTurn.trigger === 'task-notification';
    const isCurrent = () =>
      !state.hostShutdown &&
      (state.turn === nextTurn ||
        (state.finishedNativeTurn === nextTurn &&
          !state.turn.trigger &&
          !state.turn.active)) &&
      (nextTurn.trigger === undefined || isNativeNotification()) &&
      (isNativeNotification() || nextTurn.activeToolIds.size === 0) &&
      nextTurn.candidates.size === 0 &&
      state.humanInputCount === humanInputCount &&
      !nextTurn.humanStop &&
      !nextTurn.deliberateStop &&
      !nextTurn.userDeny &&
      !turn.userDeny;
    const veto: ContinuationAdmission['veto'] = (reason) =>
      this.log('Cancellation queue veto', { ...diagnostic, reason });
    let consumed = false;
    const stoppedWhileRunning = toolUseIds.some(
      (id) => turn.candidates.get(id) === 'B',
    );
    const text =
      FALSE_CANCELLATION_CONTINUATION +
      (stoppedWhileRunning ? RUNNING_CANCELLATION_CHECK : '');
    return {
      text,
      isCurrent,
      isNativeNotification,
      veto,
      admit: (trigger) => {
        if (consumed || !isCurrent()) {
          veto('stale-turn');
          return false;
        }
        consumed = true;
        const hostOrigin =
          hostCause?.origin ??
          (isNativeNotification()
            ? 'task-notification'
            : isHostTurn(trigger)
              ? trigger
              : undefined);
        if (hostOrigin) {
          const signatures = toolUseIds.map((id) =>
            turn.toolSignatures.get(id),
          );
          const signature = signatures.every((value) => value !== undefined)
            ? JSON.stringify([
                hostOrigin,
                diagnostic.stopCause,
                signatures.sort(),
              ])
            : undefined;
          return this.reserveHostRecovery(
            { ...diagnostic, origin: hostOrigin },
            signature,
            reportBackstop,
          );
        }
        if (!this.reserveContinuation(message.session_id)) {
          this.log('Cancellation quota veto', diagnostic);
          return false;
        }
        return true;
      },
      yielded: () => {
        const afterResult = (message as { uuid?: string }).uuid;
        state.undelivered = {
          text,
          yieldedAt: this.now(),
          ...(afterResult !== undefined ? { afterResult } : {}),
        };
        this.log('Cancellation continuation yielded', diagnostic);
      },
    };
  }

  /**
   * What the host saw around a cancellation it did not cause: whether each
   * cancelled call ever reached a Ptah control callback and how long the
   * answer took, the time since the last callback, and the CLI's last stderr.
   */
  private cancellationEvidence(
    state: QueryState,
    toolUseIds: readonly string[],
  ): object {
    const now = this.now();
    return {
      callbacks: toolUseIds.map((toolUseId) => {
        const timing = state.callbacks.get(toolUseId);
        if (!timing) return { toolUseId, reachedCallback: false };
        return {
          toolUseId,
          reachedCallback: true,
          callback: timing.kind,
          receivedAgoMs: now - timing.receivedAt,
          ...(timing.repliedAt !== undefined
            ? { elapsedMs: timing.repliedAt - timing.receivedAt }
            : { replied: false }),
        };
      }),
      msSinceLastCallback:
        state.lastCallbackAt === undefined ? null : now - state.lastCallbackAt,
      // The unterminated last line counts too: the CLI may have died mid-line.
      cliStderrTail: (state.stderrPartial.trim()
        ? [...state.stderrTail, sanitizeStderrLine(state.stderrPartial)]
        : state.stderrTail
      ).slice(-STDERR_TAIL_LIMIT),
    };
  }

  private identity(query: QueryIdentity, turn: Turn): TurnIdentity {
    return {
      sessionId: turn.sessionId ?? query.realSessionId ?? query.tabId,
      tabId: query.tabId,
      turnId: turn.id,
      turnSequence: query.yieldSequence ?? 0,
    };
  }

  private log(
    event: string,
    fields: object,
    level: 'info' | 'debug' = 'info',
  ): void {
    try {
      this.logger[level]('[SessionLifecycle] ' + event, fields);
    } catch {
      // Diagnostics must never change permission or recovery behavior.
    }
  }

  private state(query: QueryIdentity): QueryState {
    let state = this.queries.get(query);
    if (!state) {
      state = {
        turn: newTurn(),
        diagnostics: [],
        humanInputCount: 0,
        callbacks: new Map(),
        stderrTail: [],
        stderrPartial: '',
      };
      this.queries.set(query, state);
    }
    return state;
  }

  private reserveContinuation(sessionId: string): boolean {
    const now = this.now();
    const cutoff = now - HOUR_MS;
    for (const [id, times] of this.continuations) {
      const last = times.at(-1);
      if (last !== undefined && last <= cutoff) this.continuations.delete(id);
    }
    const times =
      this.continuations.get(sessionId)?.filter((time) => time > cutoff) ?? [];
    if (times.length >= HOURLY_LIMIT) return false;
    times.push(now);
    this.continuations.set(sessionId, times);
    return true;
  }

  private reserveHostRecovery(
    diagnostic: TurnIdentity & { origin: string; toolUseIds: string[] },
    signature: string | undefined,
    reportBackstop?: (message: string) => void,
  ): boolean {
    const now = this.now();
    const cutoff = now - HOUR_MS;
    const recovery = this.hostRecoveries.get(diagnostic.sessionId) ?? {
      times: [],
      consecutive: 0,
      reported: false,
    };
    this.hostRecoveries.set(diagnostic.sessionId, recovery);
    recovery.times = recovery.times.filter((time) => time > cutoff);
    const consecutive =
      signature !== undefined && recovery.lastSignature === signature
        ? recovery.consecutive
        : 0;
    const limit =
      consecutive >= HOST_REPEAT_LIMIT
        ? 'consecutive'
        : recovery.times.length >= HOST_HOURLY_LIMIT
          ? 'hourly'
          : undefined;
    if (limit) {
      if (!recovery.reported) {
        recovery.reported = true;
        this.log('Host cancellation recovery stopped', {
          ...diagnostic,
          limit,
          consecutive,
          recoveriesInHour: recovery.times.length,
        });
        reportBackstop?.(BACKSTOP_MESSAGE);
      }
      return false;
    }
    recovery.times.push(now);
    recovery.lastSignature = signature;
    recovery.consecutive = signature === undefined ? 0 : consecutive + 1;
    recovery.reported = false;
    return true;
  }
}
