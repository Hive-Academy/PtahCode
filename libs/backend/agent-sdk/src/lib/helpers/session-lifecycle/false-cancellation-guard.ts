import type { Logger } from '@ptah-extension/vscode-core';

import {
  isReplayMessage,
  type SDKMessage,
  type SDKMessageOrigin,
} from '../../types/sdk-types/claude-sdk.types';

const CANCELLATION_PREFIX = "The user doesn't want to take this action right now";
const HOURLY_LIMIT = 2;
const HOUR_MS = 60 * 60 * 1000;
const DIAGNOSTIC_LIMIT = 8;

export const FALSE_CANCELLATION_CONTINUATION =
  '[Ptah automatic continuation] The Claude runtime cancelled the tool without a user decision. Retry the cancelled step through the usual tool permission flow and continue the task.';

interface AbortDiagnostic {
  readonly sessionId: string;
  readonly origin: string;
  readonly time: number;
}

interface Turn {
  trigger: string | undefined;
  readonly toolNames: Map<string, string>;
  readonly denied: Set<string>;
  candidate?: string;
  humanSteering: boolean;
  otherToolError: boolean;
  interrupted: boolean;
}

interface QueryState {
  turn: Turn;
  diagnostics: AbortDiagnostic[];
  humanInputCount: number;
}

export interface ContinuationAdmission {
  admit(): boolean;
  isCurrent(): boolean;
}

function newTurn(): Turn {
  return {
    trigger: undefined,
    toolNames: new Map(),
    denied: new Set(),
    humanSteering: false,
    otherToolError: false,
    interrupted: false,
  };
}

// The host action must still run when diagnostic recording or logging fails.
export function recordAbortSafely(logger: Pick<Logger, 'debug'>, record: () => void): void {
  try {
    record();
  } catch (error) {
    try {
      logger.debug('[SessionLifecycle] Failed to record host interrupt or abort', error);
    } catch {
      // Logging must not interfere with the host action either.
    }
  }
}

export class FalseCancellationGuard {
  private readonly queries = new WeakMap<object, QueryState>();
  // Shared across query replacements in this process. A host restart resets the quota.
  private readonly continuations = new Map<string, number[]>();

  constructor(
    private readonly logger: Pick<Logger, 'info' | 'warn'>,
    private readonly now: () => number,
  ) {}

  recordAbort(query: object, sessionId: string, origin: string): void {
    const state = this.state(query);
    state.turn.interrupted = true;
    const record = { sessionId, origin, time: this.now() };
    state.diagnostics.push(record);
    if (state.diagnostics.length > DIAGNOSTIC_LIMIT) state.diagnostics.shift();
    this.logger.info('[SessionLifecycle] Host interrupt or abort', record);
  }

  recentAborts(query: object): readonly AbortDiagnostic[] {
    return this.queries.get(query)?.diagnostics.slice() ?? [];
  }

  recordDeny(query: object, toolUseId: string): void {
    this.state(query).turn.denied.add(toolUseId);
  }

  recordHumanInput(query: object, turnInFlight = false): void {
    const state = this.state(query);
    state.humanInputCount++;
    if (turnInFlight || state.turn.candidate) state.turn.humanSteering = true;
  }

  recordHostTurn(query: object, trigger: SDKMessageOrigin['kind']): void {
    this.state(query).turn = { ...newTurn(), trigger };
  }

  /**
   * Return a single-use admission check on result. The pump calls it immediately
   * before yielding the continuation, after checking that it is still eligible.
   */
  observe(query: object, message: SDKMessage): ContinuationAdmission | undefined {
    const state = this.state(query);
    const turn = state.turn;
    if (message.type === 'result') {
      if (
        !turn.trigger && !turn.candidate && !turn.interrupted &&
        turn.toolNames.size === 0 && turn.denied.size === 0 &&
        !turn.humanSteering && !turn.otherToolError
      ) return;
      state.turn = newTurn();
      const toolUseId = turn.candidate;
      if (
        message.subtype !== 'success' || message.is_error === true ||
        !toolUseId || turn.interrupted || turn.denied.size > 0 || turn.otherToolError
      ) return;

      this.logger.warn('[SessionLifecycle] Claude runtime cancelled a tool without a Ptah deny', {
        sessionId: message.session_id,
        toolUseId,
        toolName: turn.toolNames.get(toolUseId) ?? 'unknown',
        turnTrigger: turn.trigger ?? 'sdk',
      });
      if (turn.humanSteering) return;
      const { humanInputCount } = state;
      const nextTurn = state.turn;
      const isCurrent = () =>
        state.turn === nextTurn &&
        nextTurn.trigger === undefined &&
        !nextTurn.interrupted &&
        state.humanInputCount === humanInputCount &&
        nextTurn.denied.size === 0;
      let consumed = false;
      return {
        isCurrent,
        admit: () => {
          if (consumed || !isCurrent()) return false;
          consumed = true;
          return this.reserveContinuation(message.session_id);
        },
      };
    }

    if (message.type === 'system') {
      if (message.subtype === 'task_notification' &&
          (!turn.trigger || turn.trigger === 'query-init')) {
        turn.trigger = 'task-notification';
      } else if (message.subtype === 'init') turn.trigger ??= 'query-init';
    } else if (message.type === 'assistant' && !message.parent_tool_use_id &&
               Array.isArray(message.message?.content)) {
      for (const block of message.message.content) {
        if (block.type === 'tool_use') turn.toolNames.set(block.id, block.name);
      }
    } else if (message.type === 'user' && !message.parent_tool_use_id && !isReplayMessage(message)) {
      if (message.origin?.kind === 'task-notification') turn.trigger = 'task-notification';
      const blocks = message.message?.content;
      if (!Array.isArray(blocks)) return;
      for (const block of blocks) {
        if (block.type !== 'tool_result' || block.is_error !== true) continue;
        const { content, tool_use_id: toolUseId } = block;
        const first = Array.isArray(content) ? content[0] : undefined;
        const text = first?.type === 'text' ? first.text : content;
        // The hosted cancellation was observed without a canUseTool callback.
        // SDK denials that bypass Ptah and use this same text are indistinguishable here.
        if (typeof text === 'string' && text.startsWith(CANCELLATION_PREFIX)) {
          turn.candidate ??= toolUseId;
        } else {
          turn.otherToolError = true;
        }
      }
    }
    return undefined;
  }

  private state(query: object): QueryState {
    let state = this.queries.get(query);
    if (!state) {
      state = { turn: newTurn(), diagnostics: [], humanInputCount: 0 };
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
    const times = this.continuations.get(sessionId)?.filter((time) => time > cutoff) ?? [];
    if (times.length >= HOURLY_LIMIT) return false;
    times.push(now);
    this.continuations.set(sessionId, times);
    return true;
  }
}
