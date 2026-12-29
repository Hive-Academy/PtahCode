/**
 * createFlatStreamProjector — provider-session events as the flat stream
 * events the renderer builds its execution tree from (lane `onStreamEvent`
 * and chat `publish`).
 *
 * One projector per session. It keeps only the current turn's message state
 * (which blocks are open), and resets it when the turn id changes.
 *
 * User turns (`userText`, replayed by `session/load`) project to the shape the
 * Codex history projector produces for a user turn
 * (`agent-sdk/.../codex-history-projector.ts`): `message_start` with role
 * `user`, one `text_delta`, then `message_complete`, all `source: 'history'`.
 * Each user turn gets its own message id (its turn id plus its item id), so a
 * replayed conversation with several user turns keeps them apart.
 *
 * A failure is visible in the tree: an `error` event becomes an `Error: ...`
 * text block of the turn's assistant message, and a `failed` terminal with no
 * message yet still opens one with the terminal's error text (or a generic
 * failure line) and completes it, so a turn that failed before any output (a
 * refused handshake, a rejected prompt) is not an empty row.
 */
import {
  isDesktopSecretTool,
  redactDesktopToolInput,
  type EventSource,
  type FlatStreamEventUnion,
  type MessageTokenUsage,
} from '@ptah-extension/shared';
import type {
  ProviderSessionEvent,
  ProviderUsage,
} from './provider-session-events';

/** The same optional counters go to stream messages and turn results. */
export function providerMessageTokenUsage(
  usage: ProviderUsage,
): MessageTokenUsage {
  return {
    input: usage.inputTokens,
    output: usage.outputTokens,
    ...(typeof usage.cacheReadTokens === 'number' && {
      cacheRead: usage.cacheReadTokens,
    }),
    ...(typeof usage.cacheWriteTokens === 'number' && {
      cacheCreation: usage.cacheWriteTokens,
    }),
  };
}

export interface FlatStreamProjectorIds {
  /** Used when an event carries no session id; omitted when neither is known. */
  readonly sessionId?: string;
  /** Clock for event timestamps. Defaults to `Date.now`. */
  readonly now?: () => number;
}

export interface FlatStreamProjector {
  /** Never throws; an event with no stream row maps to `[]`. */
  project(event: ProviderSessionEvent): FlatStreamEventUnion[];
}

interface TurnState {
  readonly turnKey: string;
  messageId: string;
  priorRootId?: string;
  started: boolean;
  completed: boolean;
  textBlock: number;
  textItemId: string | undefined;
  thinkingBlock: number;
  thinkingItemId: string | undefined;
  readonly toolStarts: Map<
    string,
    Extract<FlatStreamEventUnion, { eventType: 'tool_start' }>
  >;
  /** The message each open tool started in; a steer can rotate the root before the result. */
  readonly toolOwners: Map<string, string>;
  /** Desktop text tool of each masked card. Once masked, a card stays masked. */
  readonly desktopTools: Map<string, string>;
}

export function createFlatStreamProjector(
  ids: FlatStreamProjectorIds = {},
): FlatStreamProjector {
  const now = ids.now ?? Date.now;
  let turn: TurnState | undefined;
  const children = new Map<string, TurnState>();

  const turnFor = (event: ProviderSessionEvent): TurnState => {
    const turnKey = event.turnId ?? `${event.contextId}:setup`;
    const parent =
      'parentToolUseId' in event ? event.parentToolUseId : undefined;
    if (turn?.turnKey !== turnKey) children.clear();
    const current = parent ? children.get(parent) : turn;
    if (current?.turnKey !== turnKey) {
      const state: TurnState = {
        turnKey,
        messageId: parent
          ? `${turnKey}:assistant:${parent}`
          : `${turnKey}:assistant`,
        started: false,
        completed: false,
        textBlock: -1,
        textItemId: undefined,
        thinkingBlock: -1,
        thinkingItemId: undefined,
        toolStarts: new Map(),
        toolOwners: new Map(),
        desktopTools: new Map(),
      };
      if (parent) children.set(parent, state);
      else turn = state;
      return state;
    }
    return current;
  };

  const project = (event: ProviderSessionEvent): FlatStreamEventUnion[] => {
    const sessionId = event.sessionId ?? ids.sessionId;
    const source: EventSource = event.replayed ? 'history' : 'stream';
    const timestamp = now();
    // The turn (or, outside a turn, the context and whether it is replay)
    // leads the id: a `session/load` replay and the live turns after it share
    // the context, the generation and a sequence that restarts per process,
    // so `contextId:generation:sequence` alone named a live chunk exactly
    // like a replayed one, and the renderer replaced the history row instead
    // of showing the reply (bug 5).
    const scope =
      event.turnId ?? `${event.contextId}${event.replayed ? ':replay' : ''}`;
    const base = (messageId: string, suffix: string) => ({
      id: `${scope}:${event.processGeneration}:${event.sequence}:${suffix}`,
      timestamp,
      messageId,
      source,
      ...('parentToolUseId' in event && event.parentToolUseId
        ? { parentToolUseId: event.parentToolUseId }
        : {}),
      ...(sessionId ? { sessionId } : {}),
    });

    const assistant = (): {
      state: TurnState;
      out: FlatStreamEventUnion[];
    } => {
      const state = turnFor(event);
      const out: FlatStreamEventUnion[] = [];
      if (!state.started || state.completed) {
        state.started = true;
        state.completed = false;
        out.push({
          ...base(state.messageId, 'start'),
          eventType: 'message_start',
          role: 'assistant',
        });
      }
      return { state, out };
    };

    switch (event.type) {
      case 'steerInjected': {
        const state = turnFor(event);
        if (state.started) state.priorRootId = state.messageId;
        state.messageId = `${state.turnKey}:steer-root:${event.sequence}`;
        state.started = false;
        state.completed = false;
        state.textBlock = -1;
        state.textItemId = undefined;
        state.thinkingBlock = -1;
        state.thinkingItemId = undefined;
        return [
          {
            ...base(event.clientMessageId, 'steer-start'),
            source: 'complete',
            eventType: 'message_start',
            role: 'user',
            messageId: event.clientMessageId,
            clientMessageId: event.clientMessageId,
            promptBoundary: 'steered',
            steeredText: event.text,
            imageCount:
              event.attachments?.filter((item) => item.kind === 'image')
                .length ?? 0,
            attachmentNames:
              event.attachments?.flatMap((item) =>
                item.kind === 'file' && item.name ? [item.name] : [],
              ) ?? [],
          },
        ];
      }
      case 'userText': {
        const messageId = `${event.turnId ?? event.contextId}:user:${event.itemId}`;
        return [
          {
            ...base(messageId, 'start'),
            eventType: 'message_start',
            role: 'user',
            ...(event.attachments?.length
              ? {
                  imageCount: event.attachments.filter(
                    (item) => item.kind === 'image',
                  ).length,
                }
              : {}),
          },
          {
            ...base(messageId, 'text'),
            eventType: 'text_delta',
            delta: event.text,
            blockIndex: 0,
          },
          { ...base(messageId, 'complete'), eventType: 'message_complete' },
        ];
      }
      case 'textDelta': {
        const { state, out } = assistant();
        if (state.textItemId !== event.itemId) {
          state.textItemId = event.itemId;
          state.textBlock += 1;
        }
        out.push({
          ...base(state.messageId, 'text'),
          eventType: 'text_delta',
          delta: event.delta,
          blockIndex: state.textBlock,
        });
        return out;
      }
      case 'reasoning': {
        const { state, out } = assistant();
        if (state.thinkingItemId !== event.itemId) {
          state.thinkingItemId = event.itemId;
          state.thinkingBlock += 1;
          out.push({
            ...base(state.messageId, 'thinking-start'),
            eventType: 'thinking_start',
            blockIndex: state.thinkingBlock,
          });
        }
        out.push({
          ...base(state.messageId, 'thinking'),
          eventType: 'thinking_delta',
          delta: event.text,
          blockIndex: state.thinkingBlock,
        });
        return out;
      }
      case 'toolStarted': {
        const { state, out } = assistant();
        const desktopCanonicalName = isDesktopSecretTool(
          event.presentation?.toolName,
        )
          ? event.presentation!.toolName
          : isDesktopSecretTool(event.toolName)
            ? event.toolName
            : undefined;
        // The event names the operation, also a label of another tool; the
        // input of a desktop text tool stays masked.
        const toolName = event.presentation?.toolName ?? event.toolName;
        const rawInput = event.presentation
          ? event.presentation.input
          : event.input;
        const input = desktopCanonicalName
          ? (redactDesktopToolInput(
              desktopCanonicalName,
              rawInput ?? {},
            ) as Record<string, unknown>)
          : redactDesktopToolInput(
              event.toolName,
              redactDesktopToolInput(toolName, rawInput),
            );
        const start: Extract<
          FlatStreamEventUnion,
          { eventType: 'tool_start' }
        > = {
          ...base(state.messageId, 'tool-start'),
          eventType: 'tool_start',
          toolCallId: event.toolId,
          isTaskTool: !!event.isTaskTool,
          ...(event.isTaskTool && {
            agentType:
              typeof input?.['subagent_type'] === 'string'
                ? input['subagent_type']
                : 'general',
            ...(typeof input?.['description'] === 'string' && {
              agentDescription: input['description'],
            }),
            ...(typeof input?.['prompt'] === 'string' && {
              agentPrompt: input['prompt'],
            }),
          }),
          toolName,
          ...(input === undefined ? {} : { toolInput: input }),
        };
        if (event.presentation || event.isTaskTool)
          state.toolStarts.set(event.toolId, start);
        if (desktopCanonicalName)
          state.desktopTools.set(event.toolId, desktopCanonicalName);
        state.toolOwners.set(event.toolId, state.messageId);
        out.push(start);
        if (event.isTaskTool)
          out.push({
            ...base(state.messageId, 'agent-start'),
            eventType: 'agent_start',
            toolCallId: event.toolId,
            parentToolUseId: event.toolId,
            agentType: start.agentType ?? 'general',
            agentDescription: start.agentDescription,
            agentPrompt: start.agentPrompt,
          });
        return out;
      }
      case 'toolUpdated': {
        const { toolStarts, desktopTools } = turnFor(event);
        const start = toolStarts.get(event.toolId);
        if (!start || !event.presentation) return [];
        const desktopCanonicalName = isDesktopSecretTool(
          event.presentation.toolName,
        )
          ? event.presentation.toolName
          : (desktopTools.get(event.toolId) ??
            (isDesktopSecretTool(start.toolName) ? start.toolName : undefined));
        if (desktopCanonicalName)
          desktopTools.set(event.toolId, desktopCanonicalName);
        const safeInput = desktopCanonicalName
          ? (redactDesktopToolInput(
              desktopCanonicalName,
              event.presentation.input ?? {},
            ) as Record<string, unknown>)
          : redactDesktopToolInput(
              start.toolName,
              redactDesktopToolInput(
                event.presentation.toolName,
                event.presentation.input,
              ),
            );
        // Replace the full presentation while preserving card identity and order.
        // The event names the operation; a masked card keeps its masked input.
        const updated = {
          ...start,
          toolName: event.presentation.toolName,
          toolInput: safeInput,
        };
        toolStarts.set(event.toolId, updated);
        return [updated];
      }
      case 'toolCompleted': {
        const state = turnFor(event);
        const owner = state.toolOwners.get(event.toolId);
        // A result for an earlier root must not open the root after the steer.
        const out: FlatStreamEventUnion[] =
          owner && owner !== state.messageId ? [] : assistant().out;
        const task = state.toolStarts.get(event.toolId)?.isTaskTool;
        state.toolStarts.delete(event.toolId);
        state.toolOwners.delete(event.toolId);
        state.desktopTools.delete(event.toolId);
        const child = children.get(event.toolId);
        if (child) {
          children.delete(event.toolId);
          out.push({
            ...base(child.messageId, 'child-complete'),
            parentToolUseId: event.toolId,
            eventType: 'message_complete',
          });
        }
        // The journal keeps the task result, but not the child transcript.
        // The agent card renders child messages, including failures, as its body.
        const failed = event.status !== 'completed';
        const output =
          task && failed ? event.errorText || event.output : event.output;
        if (task && output && (failed || (!child && event.replayed))) {
          const resultRow = (suffix: string) => ({
            ...base(`${state.messageId}:result:${event.toolId}`, suffix),
            parentToolUseId: event.toolId,
          });
          out.push(
            {
              ...resultRow('result-start'),
              eventType: 'message_start',
              role: 'assistant',
            },
            {
              ...resultRow('result-text'),
              eventType: 'text_delta',
              blockIndex: 0,
              delta: output,
            },
            { ...resultRow('result-complete'), eventType: 'message_complete' },
          );
        }
        out.push({
          ...base(owner ?? state.messageId, 'tool-result'),
          eventType: 'tool_result',
          toolCallId: event.toolId,
          output,
          isError: event.status !== 'completed' || (event.exitCode ?? 0) !== 0,
        });
        return out;
      }
      case 'usageProgress': {
        if (!event.cumulative) return [];
        const state = turnFor(event);
        if (state.completed) return [];
        return [
          {
            ...base(state.messageId, 'progress'),
            eventType: 'message_delta',
            tokenUsage: providerMessageTokenUsage(event.usage),
          },
        ];
      }
      case 'usage': {
        const state = turnFor(event);
        if (!state.started && state.priorRootId) {
          state.messageId = state.priorRootId;
          state.started = true;
        }
        if (!state.started || state.completed) return [];
        state.completed = true;
        const usage = event.usage;
        return [
          {
            ...base(state.messageId, 'complete'),
            eventType: 'message_complete',
            ...(usage
              ? {
                  tokenUsage: providerMessageTokenUsage(usage),
                  ...(usage.model ? { model: usage.model } : {}),
                  ...(usage.costUsd === undefined
                    ? {}
                    : { cost: usage.costUsd }),
                }
              : {}),
          },
        ];
      }
      case 'error': {
        const { state, out } = assistant();
        state.textItemId = `error:${event.sequence}`;
        state.textBlock += 1;
        out.push({
          ...base(state.messageId, 'error'),
          eventType: 'text_delta',
          delta: `Error: ${event.error.message}`,
          blockIndex: state.textBlock,
        });
        return out;
      }
      case 'terminal': {
        const state = turnFor(event);
        if (!state.started && state.priorRootId && event.status !== 'failed') {
          state.messageId = state.priorRootId;
          state.started = true;
        }
        state.toolStarts.clear();
        state.toolOwners.clear();
        state.desktopTools.clear();
        if (state.completed) return [];
        if (!state.started && event.status !== 'failed') return [];
        // A failed turn with no output yet: the message it opens says why,
        // instead of being an empty row (PR #1445 review). A turn whose error
        // event already opened the message keeps that text only.
        const opensFailure = !state.started;
        const { out } = assistant();
        if (opensFailure) {
          state.textItemId = `error:${event.sequence}`;
          state.textBlock += 1;
          out.push({
            ...base(state.messageId, 'error'),
            eventType: 'text_delta',
            delta: `Error: ${event.error?.message || 'the turn failed'}`,
            blockIndex: state.textBlock,
          });
        }
        state.completed = true;
        out.push({
          ...base(state.messageId, 'complete'),
          eventType: 'message_complete',
          stopReason: event.status,
          ...(event.usage && {
            tokenUsage: providerMessageTokenUsage(event.usage),
          }),
        });
        return out;
      }
      case 'sessionUsage':
      case 'fileChange':
      case 'plan':
      case 'approvalRequested':
      case 'approvalSettled':
      case 'modeChanged':
      case 'configChanged':
      case 'info':
      case 'diagnostic':
      case 'backgroundActivity':
      case 'turnStalled':
        return [];
      default: {
        const unknownEvent: never = event;
        void unknownEvent;
        return [];
      }
    }
  };

  return {
    project(event) {
      try {
        return project(event);
      } catch {
        // degradation-audit: optional-capability - a malformed event from an
        // untyped producer loses its stream row; the stream itself goes on.
        return [];
      }
    },
  };
}
