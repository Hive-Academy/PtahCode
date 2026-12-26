import {
  createEmptyStreamingState,
  type StreamingState,
} from '@ptah-extension/chat-types';
import {
  buildAgentNode,
  buildMessageNode,
  buildStreamingIndexes,
  buildToolChildren,
  buildToolNode,
  collectTools,
  findMessageStartEvent,
  type AgentStatsService,
  type BuilderDeps,
} from '@ptah-extension/chat-execution-tree';
import { stripSpokenBlock } from '@ptah-extension/shared';
import type {
  ExecutionNode,
  FlatStreamEventUnion,
  MessageStartEvent,
} from '@ptah-extension/shared';
import {
  transcriptRowId,
  type TranscriptEvents,
} from '../services/transcript-events';
import {
  initialSessionEventState,
  reduceTranscriptRecord,
  type SessionEventState,
} from '../services/session-event-reducer';
import { remoteMarkdown } from './remote-markdown';

/** File paths whose tool content the shared renderers show as markdown. */
const MARKDOWN_PATH = /\.(md|mdx|markdown)$/i;

/** What a host adds to a user prompt for the model. The local bubble hides it too. */
const HOST_REMINDER = /\s*<system-reminder>[\s\S]*?<\/system-reminder>/g;

/** One top-level message of a remote transcript, as the view renders it. */
export interface RemoteTranscriptItem {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly node: ExecutionNode;
}

/**
 * Turn a remote session's flat events into the execution trees the local
 * transcript renders (plan A7 fallback): the events fill a
 * {@link StreamingState} the way the local accumulator keys it, and the
 * `@ptah-extension/chat-execution-tree` builders do the rest, so remote and
 * local trees have the same shape (3.3).
 *
 * The events are already normalised (one event per slot, `transcript-events`),
 * so each text, thinking and tool-input slot is its whole accumulated value.
 *
 * Every string the shared renderers show as markdown passes through
 * {@link remoteMarkdown} (S6): text and thinking blocks, and the output and
 * written content of a tool call on a markdown file. Other tool content is
 * shown in a code block, which is already text.
 */
export function buildRemoteTranscript(
  events: TranscriptEvents,
  agentStats: AgentStatsService,
): readonly RemoteTranscriptItem[] {
  const state = toStreamingState(events);
  const deps = builderDeps(agentStats, buildStreamingIndexes(state));
  const items: RemoteTranscriptItem[] = [];
  for (const messageId of state.messageEventIds) {
    const start = findMessageStartEvent(state, messageId);
    if (start === undefined || start.parentToolUseId) continue;
    const node = buildMessageNode(deps, messageId, state);
    if (node === null) continue;
    items.push({
      id: messageId,
      role: start.role,
      node: inertTools(failedTools(node)),
    });
  }
  return items;
}

function toStreamingState(events: TranscriptEvents): StreamingState {
  const state = createEmptyStreamingState();
  for (const event of events) {
    state.events.set(event.id, event);
    const bucket = state.eventsByMessage.get(event.messageId) ?? [];
    bucket.push(event);
    state.eventsByMessage.set(event.messageId, bucket);
    accumulate(state, event);
  }
  return state;
}

function accumulate(state: StreamingState, event: FlatStreamEventUnion): void {
  switch (event.eventType) {
    case 'message_start': {
      const start = event as MessageStartEvent;
      if (!state.messageEventIds.includes(start.messageId)) {
        state.messageEventIds.push(start.messageId);
      }
      break;
    }
    case 'text_delta':
      state.textAccumulators.set(
        `${event.messageId}-block-${event.blockIndex}`,
        remoteMarkdown(
          findMessageStartEvent(state, event.messageId)?.role === 'assistant'
            ? stripSpokenBlock(event.delta)
            : event.delta.replace(HOST_REMINDER, ''),
        ),
      );
      break;
    case 'thinking_delta':
      state.textAccumulators.set(
        `${event.messageId}-thinking-${event.blockIndex}`,
        remoteMarkdown(event.delta),
      );
      break;
    case 'tool_delta':
      state.toolInputAccumulators.set(`${event.toolCallId}-input`, event.delta);
      break;
    default:
      break;
  }
}

/**
 * A copy of `node` where a tool call whose result is an error has
 * `status: 'error'`, so the shared header says "Failed" with its `failed`
 * chip instead of "Completed". The shared tool-node builder marks every call
 * with a result `complete` and keeps the error only in `isError`; a denied
 * permission comes back as such an error result (`is_error: true`), as does
 * a tool that ran and failed. The local agent monitor maps it the same way
 * (`agent-monitor-tree-builder.service.ts`). A call that succeeded keeps
 * `complete`.
 */
function failedTools(node: ExecutionNode): ExecutionNode {
  const children = node.children.map(failedTools);
  const failed =
    node.type === 'tool' && node.status === 'complete' && node.isError === true;
  return failed
    ? { ...node, status: 'error', children }
    : { ...node, children };
}

/** A copy of `node` whose markdown-file tool content is inert (see above). */
function inertTools(node: ExecutionNode): ExecutionNode {
  const children = node.children.map(inertTools);
  const path = node.toolInput?.['file_path'];
  if (
    node.type !== 'tool' ||
    typeof path !== 'string' ||
    !MARKDOWN_PATH.test(path)
  ) {
    return { ...node, children };
  }
  const input = node.toolInput ?? {};
  const content = input['content'];
  return {
    ...node,
    children,
    toolInput:
      typeof content === 'string'
        ? { ...input, content: remoteMarkdown(content) }
        : input,
    toolOutput:
      typeof node.toolOutput === 'string'
        ? remoteMarkdown(node.toolOutput)
        : node.toolOutput,
  };
}

/** The callback bag the builders recurse through, as `ExecutionTreeBuilderService` wires it. */
function builderDeps(
  agentStats: AgentStatsService,
  indexes: ReturnType<typeof buildStreamingIndexes>,
): BuilderDeps {
  const deps: BuilderDeps = {
    // A remote transcript has no local background-agent registry.
    backgroundAgentStore: { isBackgroundAgent: () => false },
    agentStats,
    loggedUnmatchedToolCallIds: new Set<string>(),
    // One build over one state: the indexes are computed once.
    getIndexes: () => indexes,
    buildMessageNode: (messageId, st, depth = 0) =>
      buildMessageNode(deps, messageId, st, depth),
    findMessageStartEvent: (st, messageId) =>
      findMessageStartEvent(st, messageId),
    buildToolNode: (toolStart, st, depth = 0) =>
      buildToolNode(deps, toolStart, st, depth),
    buildToolChildren: (toolCallId, st, depth = 0) =>
      buildToolChildren(deps, toolCallId, st, depth),
    collectTools: (messageId, st, depth) =>
      collectTools(deps, messageId, st, depth),
    buildAgentNode: (agentStart, toolCallId, st, depth) =>
      buildAgentNode(deps, agentStart, toolCallId, st, depth),
  };
  return deps;
}

type Owner = Readonly<{
  ownerId: string;
  revision: number;
  target:
    | { readonly kind: 'local' | 'choosing' | 'quarantined' }
    | {
        readonly kind: 'remote';
        readonly location: {
          readonly machineId: string;
          readonly workspaceId: string;
          readonly workerId: string;
        };
        readonly binding:
          | { readonly phase: 'bound'; readonly sessionId: string }
          | { readonly phase: 'draft' | 'starting' | 'unbound' };
      };
}>;

type RenderRow = Readonly<{ eventId: string; kind: string; safeText: string }>;

function ownerKey(owner: Owner): string | null {
  const target = owner.target;
  if (target.kind !== 'remote' || target.binding.phase !== 'bound') return null;
  const { machineId, workspaceId, workerId } = target.location;
  return JSON.stringify([
    owner.ownerId,
    owner.revision,
    machineId,
    workerId,
    workspaceId,
    target.binding.sessionId,
  ]);
}

/** One closure per view lifetime. Discard it when the owner is released. */
export function createRemoteTranscriptProject(
  boundOwner: Owner,
): (owner: Owner, event: unknown) => readonly RenderRow[] {
  const key = ownerKey(boundOwner);
  const target = boundOwner.target;
  if (target.kind !== 'remote' || target.binding.phase !== 'bound')
    return () => [];
  const machineId = target.location.machineId;
  let state: SessionEventState = {
    ...initialSessionEventState(target.binding.sessionId),
    mode: 'log',
  };
  let rows: readonly RenderRow[] = [];
  return (owner, event) => {
    if (ownerKey(owner) !== key) return [];
    const next = reduceTranscriptRecord(state, machineId, event);
    if (next.events !== state.events) rows = remoteTranscriptRows(next.events);
    state = next;
    return rows;
  };
}

/** safeText is plain text for interpolation. A row grants no HTML, link or file capability. */
export function remoteTranscriptRows(
  events: TranscriptEvents,
): readonly RenderRow[] {
  const rows: RenderRow[] = [];
  const roles = new Map<string, string>();
  for (const event of events) {
    let kind: string = event.eventType;
    let safeText: string;
    switch (event.eventType) {
      case 'message_start':
        roles.set(event.messageId, event.role);
        safeText = event.role;
        break;
      case 'text_delta':
        safeText =
          roles.get(event.messageId) === 'assistant'
            ? stripSpokenBlock(event.delta)
            : event.delta.replace(HOST_REMINDER, '');
        break;
      case 'thinking_delta':
      case 'tool_delta':
        safeText = event.delta;
        break;
      case 'tool_start':
        safeText = event.toolInput
          ? event.toolName + '\n' + JSON.stringify(event.toolInput)
          : event.toolName;
        break;
      case 'tool_result':
        if (event.isError) kind = 'tool_error';
        safeText =
          typeof event.output === 'string'
            ? event.output
            : (JSON.stringify(event.output) ?? '');
        break;
      case 'agent_start':
      case 'background_agent_started':
        safeText = event.agentDescription ?? event.agentType;
        break;
      case 'agent_progress':
        safeText = event.summary ?? event.description;
        break;
      case 'agent_status':
        safeText = [event.status, event.description, event.errorMessage]
          .filter(Boolean)
          .join(' ');
        break;
      case 'agent_completed':
        safeText = [event.status, event.summary].join(' ');
        break;
      case 'background_agent_completed':
        safeText = event.result ?? event.status ?? event.agentId;
        break;
      case 'background_agent_stopped':
        safeText = event.agentId;
        break;
      case 'message_complete':
      case 'message_delta':
        if (!event.tokenUsage) continue;
        kind = 'usage';
        safeText = `${event.tokenUsage.input} input tokens, ${event.tokenUsage.output} output tokens`;
        break;
      default:
        continue;
    }
    rows.push({ eventId: transcriptRowId(event), kind, safeText });
  }
  return rows;
}
