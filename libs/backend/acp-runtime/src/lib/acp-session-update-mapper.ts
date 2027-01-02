import type { SessionUpdate } from '@agentclientprotocol/sdk';
import type { ProviderSessionEventBody } from '@ptah-extension/provider-session-contracts';
import {
  acpFrameNamesTool,
  antigravityMcpToolName,
  extractAcpMcpArguments,
  isAgentDispatchTool,
  isTaskToolInput,
  isUnresolvedAcpWrapper,
  maskAcpDesktopFields,
  maskAcpWrapperArguments,
  maskUnresolvedAcpWrapper,
  redactAcpDesktopInput,
} from '@ptah-extension/shared';
import {
  createAcpDesktopCallIdentities,
  type AcpDesktopCallIdentity,
} from './acp-desktop-call-identities';
import { isRecord } from './acp-session-helpers';

const MAX_TOOL_OUTPUT_CHARS = 64 * 1024;
const TRUNCATION_MARKER = '\n… [output truncated]';

/** Item ids for chunks that carry no message id of their own. */
const AGENT_MESSAGE_ITEM = 'agent-message';
const AGENT_THOUGHT_ITEM = 'agent-thought';
/** Prefix of a user turn's item id; a counter makes each turn distinct. */
const USER_MESSAGE_ITEM = 'user-message';

/**
 * What a tool's updates carried so far. ACP updates omit unchanged fields, so
 * the terminal update falls back to these (PR #1450 review).
 */
interface ToolCallDetails {
  readonly name?: string;
  readonly kind?: string;
  readonly title?: string;
  readonly output?: string;
  readonly input?: Record<string, unknown>;
  readonly path?: string;
  readonly diffs?: ReadonlyMap<string, ToolDiff>;
  readonly isTaskTool?: boolean;
  readonly canonicalDesktopToolName?: string;
  /** A label of another tool for a masked call; the card's tool name. */
  readonly conflictingToolName?: string;
  /** A frame of the call named its tool. */
  readonly isToolNamed: boolean;
  /** The shown wrapper arguments are masked until a frame names the tool. */
  readonly isUnresolvedWrapper: boolean;
}

interface ToolDiff {
  readonly path: string;
  readonly oldText?: string;
  readonly newText?: string;
  readonly patch?: string;
}

export interface AcpSessionUpdateMapper {
  /** Never throws; an update with nothing to show maps to `[]`. */
  map(update: SessionUpdate): ProviderSessionEventBody[];
  /**
   * Learn what a permission request says about its call. Returns the call's
   * identity for the approval (undefined for a request without a
   * `toolCallId`) and a `toolUpdated` when the request changes the identity
   * of a card that is already shown. Never throws.
   */
  observePermission(request: unknown): AcpPermissionObservation;
  /**
   * Forget the remembered tool metadata. A finished tool's entry is released
   * when it completes or fails; the runtime calls this at turn, replay and
   * generation boundaries for tools that never finished.
   */
  releaseTools(): void;
}

export interface AcpSessionUpdateMapperOptions {
  readonly extractExitCode?: (rawOutput: unknown) => number | undefined;
  /** Classify subagent/task calls from supported Antigravity tool metadata. */
  readonly classifyAntigravityTaskTool?: boolean;
}

/** What the approval needs to know about the call of a permission request. */
export interface AcpPermissionCallIdentity extends AcpDesktopCallIdentity {
  /** The request has wrapper arguments and no frame of the call named the tool. */
  readonly isUnresolvedWrapper?: true;
}

export interface AcpPermissionObservation {
  readonly identity?: AcpPermissionCallIdentity;
  readonly events: ProviderSessionEventBody[];
}

/** A notice a stop reason adds to the turn (rendered as an info or error row). */
export interface AcpStopNotice {
  readonly type: 'info' | 'error';
  readonly content: string;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!isRecord(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function safeStringify(value: unknown): string {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

function capOutput(content: string): string {
  if (content.length <= MAX_TOOL_OUTPUT_CHARS) return content;
  return (
    content.slice(0, MAX_TOOL_OUTPUT_CHARS - TRUNCATION_MARKER.length) +
    TRUNCATION_MARKER
  );
}

function textFromContent(content: unknown): string | undefined {
  if (!isRecord(content)) return undefined;
  const block = content['type'] === 'content' ? content['content'] : content;
  if (
    !isRecord(block) ||
    block['type'] !== 'text' ||
    typeof block['text'] !== 'string'
  ) {
    return undefined;
  }
  return block['text'];
}

/** The chunk's own message id when the agent sent one. */
function itemIdOf(update: Record<string, unknown>, fallback: string): string {
  const id = update['messageId'];
  return typeof id === 'string' && id ? id : fallback;
}

function fileChanges(diffs: readonly ToolDiff[]): ProviderSessionEventBody[] {
  return diffs.map(({ path, oldText }) => ({
    type: 'fileChange',
    path,
    changeKind: oldText === undefined ? 'added' : 'modified',
  }));
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function toolDiffs(content: unknown): ToolDiff[] {
  if (!Array.isArray(content)) return [];
  return content.flatMap((block: unknown) => {
    if (!isRecord(block) || block['type'] !== 'diff') return [];
    const path = stringValue(block['path']);
    if (!path) return [];
    return [
      {
        path,
        oldText: stringValue(block['oldText']),
        newText: stringValue(block['newText']),
      },
    ];
  });
}

/** agy names Ptah's own MCP attachment `ptah_lane`; its cards read `mcp__ptah__*`. */
const AGY_PTAH_SERVER = 'ptah_lane';

/** The title of a Ptah tool agy loaded up front and calls directly. */
const AGY_DIRECT_PTAH_TITLE = /^Run mcp_ptah_lane_(\w+)$/;

/** A string field that agy may send JSON-quoted (`"\"ptah_lane\""`). */
function unquoted(value: unknown): string | undefined {
  const text = stringValue(value);
  return text?.replace(/^"(.*)"$/, '$1') || undefined;
}

/**
 * The card of an Antigravity MCP call. agy reports each one as
 * `MCP Tool <tool>` or `call_mcp_tool` with kind `execute` and the server
 * and arguments in its input, so without this the call would show as a
 * `Bash` row with no command. A tool agy loaded up front is titled
 * `Run mcp_ptah_lane_<tool>` instead.
 */
function presentAgyMcpTool(
  title: string | undefined,
  name: string | undefined,
  input: Record<string, unknown> | undefined,
): { toolName: string; input?: Record<string, unknown> } | undefined {
  const direct =
    (title && AGY_DIRECT_PTAH_TITLE.exec(title)?.[1]) ??
    (name && /^mcp_ptah_lane_(\w+)$/.exec(name)?.[1]);
  if (direct) return { toolName: `mcp__ptah__${direct}`, input };
  const server = unquoted(input?.['ServerName'] ?? input?.['serverName']);
  const tool =
    (title && antigravityMcpToolName(title, input)) ||
    (name && antigravityMcpToolName(name, input)) ||
    (server ? antigravityMcpToolName('call_mcp_tool', input) : undefined);
  if (!tool) return undefined;
  if (!server) return { toolName: title ?? name ?? tool, input };
  return {
    toolName: `mcp__${server === AGY_PTAH_SERVER ? 'ptah' : server}__${tool}`,
    input: extractAcpMcpArguments(input?.['Arguments']) ?? input,
  };
}

/**
 * Explicit Antigravity task/subagent classification from supported tool
 * metadata only (never by `title` alone, and never capturing MCP tools).
 */
function classifyAgyTaskTool(details: {
  readonly name?: string;
  readonly kind?: string;
  readonly input?: Record<string, unknown>;
  readonly isMcp: boolean;
}): boolean {
  if (details.isMcp) return false;
  if (isTaskToolInput(details.input)) return true;
  const camelType = details.input?.['subagentType'];
  if (typeof camelType === 'string' && camelType.trim().length > 0) return true;
  if (
    typeof details.name === 'string' &&
    (isAgentDispatchTool(details.name) ||
      details.name === 'invoke_subagent' ||
      details.name === 'browser_subagent')
  ) {
    return true;
  }
  return details.kind === 'agent' || details.kind === 'subagent';
}

function presentTool(
  details: Omit<ToolCallDetails, 'isToolNamed' | 'isUnresolvedWrapper'>,
): {
  toolName: string;
  input?: Record<string, unknown>;
} {
  const { kind, title, name, input } = details;
  const mcpCall = presentAgyMcpTool(title, name, input);
  if (mcpCall) return mcpCall;
  if (details.isTaskTool) {
    return {
      toolName: title && isAgentDispatchTool(title) ? title : (title ?? 'Task'),
      ...(input === undefined ? {} : { input }),
    };
  }
  const diffs = Array.from(details.diffs?.values() ?? []);
  if (kind === 'execute') {
    const command =
      stringValue(input?.['command']) ?? stringValue(input?.['CommandLine']);
    return {
      toolName: 'Bash',
      input: command === undefined ? undefined : { command },
    };
  }
  if (kind !== 'edit' && kind !== 'delete' && diffs.length === 0)
    return { toolName: title ?? kind ?? 'Tool', input };

  const path =
    stringValue(input?.['file_path']) ??
    stringValue(input?.['path']) ??
    details.path;
  if (details.diffs === undefined && path) {
    diffs.push({
      path,
      oldText:
        stringValue(input?.['old_string']) ?? stringValue(input?.['oldText']),
      newText:
        stringValue(input?.['new_string']) ?? stringValue(input?.['newText']),
      patch: stringValue(input?.['diff']),
    });
  }
  if (diffs.length === 1 && (kind === 'edit' || kind === 'delete')) {
    const { path: file_path, oldText, newText } = diffs[0];
    if (oldText !== undefined && (newText !== undefined || kind === 'delete')) {
      return {
        toolName: 'Edit',
        input: { file_path, old_string: oldText, new_string: newText ?? '' },
      };
    }
  }
  if (!diffs.length) return { toolName: 'FileChange' };
  return {
    toolName: 'FileChange',
    input: {
      ...(diffs.length === 1 ? { file_path: diffs[0].path } : {}),
      changes: diffs.map(({ path, oldText, newText, patch }) => {
        if (kind === 'delete')
          return {
            path,
            kind: { type: 'delete' },
            diff: oldText ?? patch ?? '',
          };
        if (oldText === undefined && newText !== undefined)
          return { path, kind: { type: 'add' }, diff: newText };
        return {
          path,
          kind: { type: 'update' },
          diff: patch ?? snapshotDiff(oldText, newText),
        };
      }),
    },
  };
}

function snapshotDiff(
  oldText: string | undefined,
  newText: string | undefined,
): string {
  const lines = (value: string | undefined) =>
    value ? value.replace(/\r?\n$/, '').split(/\r?\n/) : [];
  const oldLines = lines(oldText);
  const newLines = lines(newText);
  if (!oldLines.length && !newLines.length) return '';
  return [
    `@@ -${oldLines.length ? 1 : 0},${oldLines.length} +${newLines.length ? 1 : 0},${newLines.length} @@`,
    ...oldLines.map((line) => `-${line}`),
    ...newLines.map((line) => `+${line}`),
  ].join('\n');
}

/** The output an update carries, or `undefined` when it carries none. */
function outputFromToolUpdate(
  update: Record<string, unknown>,
): string | undefined {
  const content = Array.isArray(update['content'])
    ? update['content']
        .map(textFromContent)
        .filter((text): text is string => text !== undefined)
        .join('')
    : '';
  if (content) return capOutput(content);
  if (update['rawOutput'] === undefined || update['rawOutput'] === null) {
    return undefined;
  }
  return capOutput(safeStringify(update['rawOutput']));
}

function isTerminalToolStatus(
  status: unknown,
): status is 'completed' | 'failed' | 'cancelled' {
  return (
    status === 'completed' || status === 'failed' || status === 'cancelled'
  );
}

/** Updates that belong to the agent's side of a turn. */
const AGENT_TURN_UPDATES: ReadonlySet<string> = new Set([
  'agent_message_chunk',
  'agent_thought_chunk',
  'tool_call',
  'tool_call_update',
  'plan',
]);

function errorNotice(content: string): AcpStopNotice {
  return { type: 'error', content };
}

/**
 * Maps ACP session updates to provider-session events.
 *
 * ACP agents are external processes, so this deliberately treats runtime
 * notifications as untrusted even though the public signature is typed.
 */
export function createAcpSessionUpdateMapper(
  options: AcpSessionUpdateMapperOptions = {},
): AcpSessionUpdateMapper {
  const tools = new Map<string, ToolCallDetails>();
  /**
   * Calls whose approval request was masked before any tool card existed. A
   * grant that ends later does not lift the mask of that call.
   */
  const maskedPermissionCalls = new Set<string>();
  const namedPermissionCalls = new Set<string>();
  /** Shared by updates and permission requests of this session only. */
  const desktopCalls = createAcpDesktopCallIdentities();
  /**
   * User turns seen so far. A replayed history sends its user chunks without
   * a message id, so a new user turn is detected by a role change (any other
   * update since the last user chunk) and numbered (M-1).
   */
  let userTurns = 0;
  let lastWasUser = false;
  /**
   * Tool calls seen so far. Chunks without a message id on the two sides of a
   * tool call are different blocks, so each side gets its own fallback id.
   */
  let toolCalls = 0;
  const chunkItemId = (
    update: Record<string, unknown>,
    fallback: string,
  ): string =>
    itemIdOf(update, toolCalls === 0 ? fallback : `${fallback}-${toolCalls}`);

  /**
   * Remember what a non-final update carried; on a final status emit the
   * `toolCompleted`, the update's own values first, and forget the tool.
   * Shared by `tool_call` (which may already carry a final status) and
   * `tool_call_update`.
   */
  const trackTool = (
    update: Record<string, unknown>,
    toolCallId: string,
  ): ProviderSessionEventBody[] => {
    const remembered = tools.get(toolCallId);
    const name =
      typeof update['name'] === 'string' ? update['name'] : remembered?.name;
    const kind =
      typeof update['kind'] === 'string' ? update['kind'] : remembered?.kind;
    const title =
      typeof update['title'] === 'string' ? update['title'] : remembered?.title;
    const output = outputFromToolUpdate(update) ?? remembered?.output;
    const rawInput = isPlainObject(update['rawInput'])
      ? update['rawInput']
      : undefined;
    const candidateInput = rawInput
      ? { ...remembered?.input, ...rawInput }
      : remembered?.input;
    const location: unknown = Array.isArray(update['locations'])
      ? update['locations'][0]
      : undefined;
    const path =
      (isRecord(location) ? stringValue(location['path']) : undefined) ??
      remembered?.path;
    const content = update['content'];
    const changes = toolDiffs(content);
    const replacesDiffs =
      Array.isArray(content) &&
      (changes.length > 0 || remembered?.diffs !== undefined);
    const diffs = replacesDiffs
      ? new Map(changes.map((change) => [change.path, change]))
      : remembered?.diffs;
    const isMcp =
      Boolean(presentAgyMcpTool(title, name, candidateInput)) ||
      (typeof name === 'string' && /^mcp_/.test(name));
    const isTaskTool =
      remembered?.isTaskTool ??
      (options.classifyAntigravityTaskTool
        ? classifyAgyTaskTool({ name, kind, input: candidateInput, isMcp })
        : undefined);
    const observed = desktopCalls.observe(
      toolCallId,
      { title, name, input: candidateInput },
      // Text input is not merged or shown, but it still names the tool.
      { title, name, input: rawInput ? undefined : update['rawInput'] },
    );
    // The card's earlier identity covers a call the bounded store dropped:
    // once masked, a card stays masked.
    const desktopIdentity = observed ?? remembered?.canonicalDesktopToolName;
    const conflictingToolName =
      desktopCalls.identityOf(toolCallId).conflictingToolName ??
      remembered?.conflictingToolName;
    const isDesktopSecret = desktopIdentity !== undefined;
    const isToolNamed =
      remembered?.isToolNamed === true ||
      namedPermissionCalls.has(toolCallId) ||
      acpFrameNamesTool({ title, name, input: candidateInput }) ||
      acpFrameNamesTool({ input: update['rawInput'] });
    // While a desktop grant is active, wrapper arguments that arrive before
    // the tool name may be typed text of a desktop tool, and a shown event
    // cannot be recalled. Their values stay hidden (keys, tool name and the
    // other fields stay visible) until a frame names the tool; the remembered
    // input stays as it came. With no grant nothing is masked here.
    // Once a card was masked it stays masked, also when the grant ends
    // before a frame names the tool: the first frame was hidden on the
    // assumption that a later frame may name a desktop tool.
    const wrapperMask =
      isDesktopSecret || isToolNamed
        ? undefined
        : remembered?.isUnresolvedWrapper ||
            maskedPermissionCalls.has(toolCallId)
          ? maskAcpWrapperArguments(candidateInput)
          : maskUnresolvedAcpWrapper(candidateInput);
    // Remember the unresolved call independently of the current input shape.
    const isUnresolvedWrapper =
      !isDesktopSecret &&
      !isToolNamed &&
      (remembered?.isUnresolvedWrapper === true ||
        maskedPermissionCalls.has(toolCallId) ||
        wrapperMask !== undefined);
    const maskedArguments = isUnresolvedWrapper
      ? (wrapperMask ??
        maskAcpDesktopFields(
          'mcp__ptah__ptah_desktop_type_text',
          extractAcpMcpArguments(candidateInput) ?? candidateInput,
        ))
      : undefined;
    const rawPresentation = presentTool({
      name,
      kind,
      title,
      output,
      input: maskedArguments ?? candidateInput,
      path,
      diffs,
      ...(isTaskTool !== undefined ? { isTaskTool } : {}),
    });
    const safeInput = isDesktopSecret
      ? redactAcpDesktopInput(
          desktopIdentity,
          rawPresentation.input ?? candidateInput ?? {},
        )
      : candidateInput;
    // A label of another tool names the operation; the input keeps the full
    // mask, because the tool-call card goes to the session history. The
    // approval card is the only place that shows the other tool's input,
    // with only the desktop typed fields masked (`maskAcpDesktopFields`).
    const presentation = isDesktopSecret
      ? {
          ...rawPresentation,
          toolName: conflictingToolName ?? desktopIdentity,
          input: safeInput,
        }
      : rawPresentation;
    const details: ToolCallDetails = {
      name,
      kind,
      title,
      output,
      input: safeInput,
      path,
      diffs,
      ...(isTaskTool !== undefined ? { isTaskTool } : {}),
      ...(isDesktopSecret ? { canonicalDesktopToolName: desktopIdentity } : {}),
      ...(isDesktopSecret && conflictingToolName
        ? { conflictingToolName }
        : {}),
      isToolNamed,
      isUnresolvedWrapper,
    };
    const events: ProviderSessionEventBody[] = [];
    if (update['sessionUpdate'] === 'tool_call' && title !== undefined) {
      events.push({
        type: 'toolStarted',
        ...(isTaskTool ? { isTaskTool: true } : {}),
        toolId: toolCallId,
        toolName: kind === 'edit' || kind === 'delete' ? kind : title,
        kind,
        input: isDesktopSecret
          ? safeInput
          : rawInput && (maskedArguments ?? rawInput),
        presentation,
      });
    } else if (
      remembered &&
      (rawInput ||
        replacesDiffs ||
        path !== remembered.path ||
        kind !== remembered.kind ||
        title !== remembered.title ||
        desktopIdentity !== remembered.canonicalDesktopToolName ||
        details.conflictingToolName !== remembered.conflictingToolName ||
        isUnresolvedWrapper !== remembered.isUnresolvedWrapper)
    ) {
      events.push({
        type: 'toolUpdated',
        toolId: toolCallId,
        presentation,
      });
    }
    events.push(...fileChanges(changes));
    const status = update['status'];
    if (!isTerminalToolStatus(status)) {
      tools.set(toolCallId, details);
      return events;
    }
    // The final update: its metadata has no further use.
    tools.delete(toolCallId);
    maskedPermissionCalls.delete(toolCallId);
    namedPermissionCalls.delete(toolCallId);
    desktopCalls.release(toolCallId);
    const isCommand = status === 'completed' && kind === 'execute';
    // A shell card reads only the command in its input. Put a reported patch
    // in its output so a shell edit still has one card.
    const commandDiffs =
      kind === 'execute' && details.diffs
        ? Array.from(
            details.diffs.values(),
            ({ path, oldText, newText }) =>
              `${path}\n${snapshotDiff(oldText, newText)}`,
          ).join('\n')
        : undefined;
    const safeOutput = isDesktopSecret
      ? status === 'cancelled'
        ? 'Tool cancelled.'
        : status === 'failed'
          ? 'Desktop control tool failed.'
          : ''
      : status === 'cancelled'
        ? 'Tool cancelled.'
        : commandDiffs
          ? capOutput(output ? `${output}\n${commandDiffs}` : commandDiffs)
          : (output ?? '');
    events.push({
      type: 'toolCompleted',
      toolId: toolCallId,
      status,
      toolName: title,
      kind,
      output: safeOutput,
      exitCode: isCommand
        ? options.extractExitCode?.(update['rawOutput'])
        : undefined,
    });
    return events;
  };

  const map = (update: SessionUpdate): ProviderSessionEventBody[] => {
    if (!isRecord(update) || typeof update.sessionUpdate !== 'string') {
      return [];
    }
    // Only an agent-side update ends a user turn; one that maps to no event
    // (usage, commands, ...) must not split a user message in two (M-3).
    if (update.sessionUpdate === 'user_message_chunk') {
      if (!lastWasUser) userTurns++;
      lastWasUser = true;
    } else if (AGENT_TURN_UPDATES.has(update.sessionUpdate)) {
      lastWasUser = false;
    }

    switch (update.sessionUpdate) {
      case 'agent_message_chunk': {
        const content: unknown = update.content;
        if (!isRecord(content)) return [];
        if (content['type'] === 'text' && typeof content['text'] === 'string') {
          return [
            {
              type: 'textDelta',
              itemId: chunkItemId(update, AGENT_MESSAGE_ITEM),
              delta: content['text'],
            },
          ];
        }
        return [
          {
            type: 'info',
            message: `[${String(content['type'] ?? 'unknown')} content]`,
          },
        ];
      }

      case 'agent_thought_chunk': {
        const content: unknown = update.content;
        return isRecord(content) && typeof content['text'] === 'string'
          ? [
              {
                type: 'reasoning',
                itemId: chunkItemId(update, AGENT_THOUGHT_ITEM),
                text: content['text'],
                phase: 'delta',
              },
            ]
          : [];
      }

      case 'user_message_chunk': {
        // Only history replay (`session/load`) sends user turns back; a lane
        // has no row for them, the stream projector rebuilds the scrollback.
        const content: unknown = update.content;
        return isRecord(content) &&
          content['type'] === 'text' &&
          typeof content['text'] === 'string'
          ? [
              {
                type: 'userText',
                itemId: itemIdOf(update, `${USER_MESSAGE_ITEM}-${userTurns}`),
                text: content['text'],
              },
            ]
          : [];
      }

      case 'tool_call': {
        toolCalls++;
        if (
          typeof update.toolCallId !== 'string' ||
          typeof update.title !== 'string'
        ) {
          return fileChanges(toolDiffs(update.content));
        }
        return trackTool(update, update.toolCallId);
      }

      case 'tool_call_update': {
        if (typeof update.toolCallId !== 'string')
          return fileChanges(toolDiffs(update.content));
        return trackTool(update, update.toolCallId);
      }

      case 'plan':
        return Array.isArray(update.entries)
          ? [
              {
                type: 'plan',
                entries: update.entries.filter(isRecord).map((entry) => ({
                  status:
                    typeof entry.status === 'string' ? entry.status : 'pending',
                  content:
                    typeof entry.content === 'string' ? entry.content : '',
                })),
              },
            ]
          : [];

      default:
        return [];
    }
  };

  return {
    map(update) {
      try {
        return map(update);
      } catch {
        // degradation-audit: optional-capability - an untrusted agent update
        // that breaks the mapper shows nothing; the turn itself goes on.
        return [];
      }
    },
    observePermission(request) {
      try {
        desktopCalls.observePermission(request);
        const call = isRecord(request) ? request['toolCall'] : undefined;
        const toolCallId = isRecord(call)
          ? stringValue(call['toolCallId'])
          : undefined;
        if (!isRecord(call) || toolCallId === undefined) return { events: [] };
        const labels = {
          title: stringValue(call['title']),
          name: stringValue(call['name']),
          input: call['rawInput'],
        };
        const remembered = tools.get(toolCallId);
        if (acpFrameNamesTool(labels)) {
          namedPermissionCalls.add(toolCallId);
          maskedPermissionCalls.delete(toolCallId);
          if (remembered)
            tools.set(toolCallId, { ...remembered, isToolNamed: true });
        }
        const current = tools.get(toolCallId);
        const identity = desktopCalls.identityOf(toolCallId);
        // A card that was masked stays masked, also when the grant has
        // ended since: the approval must not show what the card hid.
        const isUnresolvedWrapper =
          identity.desktopToolName === undefined &&
          !current?.isToolNamed &&
          !namedPermissionCalls.has(toolCallId) &&
          !acpFrameNamesTool(labels) &&
          (current?.isUnresolvedWrapper === true ||
            maskedPermissionCalls.has(toolCallId) ||
            isUnresolvedAcpWrapper(labels));
        if (isUnresolvedWrapper) maskedPermissionCalls.add(toolCallId);
        return {
          identity: isUnresolvedWrapper
            ? { ...identity, isUnresolvedWrapper }
            : identity,
          // An empty update re-renders a shown card with what is known now.
          events: tools.has(toolCallId)
            ? trackTool(
                { sessionUpdate: 'tool_call_update', toolCallId },
                toolCallId,
              )
            : [],
        };
      } catch {
        // degradation-audit: optional-capability - an untrusted request that
        // breaks the mapper updates no card; the approval reads the request
        // on its own.
        return { events: [] };
      }
    },
    releaseTools() {
      tools.clear();
      maskedPermissionCalls.clear();
      namedPermissionCalls.clear();
      desktopCalls.clear();
    },
  };
}

/** Map a completed ACP prompt's reason to Ptah's lane exit convention. */
export function mapStopReason(input: {
  stopReason: string;
  aborted: boolean;
  refusedPermissionTitle?: string;
  displayName: string;
}): { exitCode: 0 | 1; segment?: AcpStopNotice } {
  try {
    const displayName =
      typeof input?.displayName === 'string' && input.displayName
        ? input.displayName
        : 'Agent';
    const stopReason =
      typeof input?.stopReason === 'string' ? input.stopReason : 'unknown';

    switch (stopReason) {
      case 'end_turn':
        return { exitCode: 0 };
      case 'max_tokens':
        return {
          exitCode: 0,
          segment: { type: 'info', content: 'Token limit reached.' },
        };
      case 'max_turn_requests':
        return {
          exitCode: 0,
          segment: { type: 'info', content: 'Turn request limit reached.' },
        };
      case 'refusal':
        return {
          exitCode: 1,
          segment: errorNotice(`${displayName} refused the turn.`),
        };
      case 'cancelled':
        if (input?.aborted) return { exitCode: 1 };
        if (
          typeof input?.refusedPermissionTitle === 'string' &&
          input.refusedPermissionTitle
        ) {
          return {
            exitCode: 1,
            segment: errorNotice(
              `${displayName} stopped the turn: permission refused for ${input.refusedPermissionTitle}`,
            ),
          };
        }
        return {
          exitCode: 1,
          segment: errorNotice('turn cancelled by the agent'),
        };
      default:
        return {
          exitCode: 1,
          segment: errorNotice(
            `${displayName} stopped for unknown reason: ${stopReason}`,
          ),
        };
    }
  } catch {
    return {
      exitCode: 1,
      segment: errorNotice('Agent stopped for unknown reason.'),
    };
  }
}
