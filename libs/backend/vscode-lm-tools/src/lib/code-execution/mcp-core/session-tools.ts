/**
 * `ptah_session_*` tool definitions (TASK_2026_584, plan Component 7).
 *
 * Follows `surface-tools.ts`: every input schema is GENERATED from the zod
 * contract the handler validates with (`session-tool-args.schema.ts`), so a
 * key or a bound cannot change in one place and stay stale in the other.
 *
 * The definitions are static: no caller, workspace or host value is
 * interpolated, so `tools/list` stays byte-identical for every caller.
 */
import { z } from 'zod';
import {
  SESSION_READ_DEFAULT_TAIL_KIB,
  SESSION_READ_MAX_TAIL_KIB,
} from '@ptah-extension/cli-agent-runtime';
import type { MCPToolDefinition } from '../types';
import {
  SessionClearFinishedArgsSchema,
  SessionCloseArgsSchema,
  SessionHandoffArgsSchema,
  SessionReadArgsSchema,
  SessionSendArgsSchema,
  SessionStartArgsSchema,
  SessionStatusArgsSchema,
  SessionStopArgsSchema,
} from './session-tool-args.schema';

export const SESSION_START_TOOL_NAME = 'ptah_session_start';
export const SESSION_SEND_TOOL_NAME = 'ptah_session_send';
export const SESSION_STATUS_TOOL_NAME = 'ptah_session_status';
export const SESSION_READ_TOOL_NAME = 'ptah_session_read';
export const SESSION_STOP_TOOL_NAME = 'ptah_session_stop';
export const SESSION_CLOSE_TOOL_NAME = 'ptah_session_close';
export const SESSION_CLEAR_FINISHED_TOOL_NAME = 'ptah_session_clear_finished';
export const SESSION_HANDOFF_TOOL_NAME = 'ptah_session_handoff';

export const SESSION_TOOL_NAMES = [
  SESSION_START_TOOL_NAME,
  SESSION_SEND_TOOL_NAME,
  SESSION_STATUS_TOOL_NAME,
  SESSION_READ_TOOL_NAME,
  SESSION_STOP_TOOL_NAME,
  SESSION_CLOSE_TOOL_NAME,
  SESSION_CLEAR_FINISHED_TOOL_NAME,
  SESSION_HANDOFF_TOOL_NAME,
] as const;

export type SessionToolName = (typeof SESSION_TOOL_NAMES)[number];

type InputSchema = MCPToolDefinition['inputSchema'];

/** The zod contract as an MCP `inputSchema` fragment (no `$schema` keyword). */
function inputSchemaOf(schema: z.ZodType): InputSchema {
  const generated: Record<string, unknown> = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-7',
  });
  const { $schema: _ignoredSchemaKeyword, ...fragment } = generated;
  return { ...fragment, type: 'object' } as InputSchema;
}

const FIX_BRIEF =
  'For fixes include write paths, read ranges and a verify command. ';

const HELD_NOTE =
  'Every ptah_session_* result ends with any completion a child produced ' +
  'while this session was not live ("Held while this session was not live").';

/**
 * A start can outlive the caller's MCP client deadline (TASK_2026_932 E2):
 * the host keeps starting the child, so a retry would start a second one.
 */
export const SESSION_START_TIMEOUT_NOTE =
  'On a timeout, call ptah_session_status first: a queued or starting child on your ' +
  'branch is your start; do not start again.';

/** Build the `ptah_session_start` tool definition. */
export function buildSessionStartTool(): MCPToolDefinition {
  return {
    name: SESSION_START_TOOL_NAME,
    description:
      'Start a child chat session on a new branch and worktree; attachToSessionId ' +
      '(same taskId and branch) shares one, kept on failure. phase and skills are ' +
      'optional. taskId needs a task.md. ' +
      'Low memory queues the start; stop cancels ' +
      "it. It runs unattended in the user's tab: file edits " +
      'and allowlisted Bash run without asking; other actions wait in that ' +
      'tab, then are denied. Steer with ptah_session_send; completion is pushed ' +
      'here after each turn. A task starting ' +
      'with "/" is a slash command. Children cannot start sessions. Succession ' +
      'sets handed-off status with succeededBy. The user owns merge, PR and cleanup. ' +
      'No permission, path or parent argument: you are ' +
      'the parent. Refusals include a code. Without model or effort the host ranks by ' +
      'phase.kind or workKind: code work gets a balanced model at high effort, ' +
      'investigation, security and design get the most capable model; set workKind ' +
      "'coordination' for Git, CI or status work only. " +
      FIX_BRIEF +
      SESSION_START_TIMEOUT_NOTE +
      ' ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionStartArgsSchema),
  };
}

/** Build the `ptah_session_send` tool definition. */
export function buildSessionSendTool(): MCPToolDefinition {
  return {
    name: SESSION_SEND_TOOL_NAME,
    description:
      'Message your child session. ' +
      FIX_BRIEF +
      '"queue" (default) and "steer" start a turn if idle. If busy, ' +
      'the message is held until turn end and the call returns once it is held; ' +
      '"steer" does not join the running turn. "if-idle" refuses busy sessions. ' +
      'Returns effect or refusal reason. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionSendArgsSchema),
  };
}

/** Build the `ptah_session_status` tool definition. */
export function buildSessionStatusTool(): MCPToolDefinition {
  return {
    name: SESSION_STATUS_TOOL_NAME,
    description:
      'Status of your child sessions: working, waiting, awaiting-permission ' +
      '(with the denial time), idle, or finished with its outcome (kind, ' +
      'reason, time, successor / succeededBy); branch, worktree, turns ' +
      'settled, reports and the last completion. Without sessionId, lists ' +
      'live children in full and finished children as counts per outcome ' +
      'plus one short line each; includeFinished: true gives full records. ' +
      'Prefer waiting for the pushed completion turn over polling. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionStatusArgsSchema),
    annotations: { readOnlyHint: true },
  };
}

/** Build the `ptah_session_read` tool definition. */
export function buildSessionReadTool(): MCPToolDefinition {
  return {
    name: SESSION_READ_TOOL_NAME,
    description:
      "The tail of a child session's transcript, tailKiB KiB of text " +
      `(default ${SESSION_READ_DEFAULT_TAIL_KIB}, max ${SESSION_READ_MAX_TAIL_KIB}). ` +
      'Before the child has a transcript it says so. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionReadArgsSchema),
    annotations: { readOnlyHint: true },
  };
}

/** Build the `ptah_session_stop` tool definition. */
export function buildSessionStopTool(): MCPToolDefinition {
  return {
    name: SESSION_STOP_TOOL_NAME,
    description:
      'End the running child or cancel a queued start. ' +
      'Keeps the finished record and tab. Use ptah_session_close after the PR merges. ' +
      'On a handed-off id it refuses and names the successor unless followHandoff: true. ' +
      'Tab, transcript, worktree and branch remain. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionStopArgsSchema),
  };
}

/** Build the `ptah_session_close` tool definition. */
export function buildSessionCloseTool(): MCPToolDefinition {
  return {
    name: SESSION_CLOSE_TOOL_NAME,
    description:
      'Close a child session in one step: ends it if quiet, clears it from the child list, ' +
      'and closes its renderer tab (defers tab close if a turn is still ending). ' +
      'Refuses with a code on a live turn, queued messages, unsent input, pending permission, ' +
      'or pending handoff. Worktrees, branches and transcripts remain. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionCloseArgsSchema),
  };
}

/** Build the `ptah_session_clear_finished` tool definition. */
export function buildSessionClearFinishedTool(): MCPToolDefinition {
  return {
    name: SESSION_CLEAR_FINISHED_TOOL_NAME,
    description:
      "Removes only finished children from the caller's session list and reports cleared and skipped ids. " +
      'Optional closeTabs: true also closes the renderer tabs of cleared sessions. ' +
      'Tabs with unsent input, a live turn, queued messages or background work stay open and are reported. ' +
      'Transcripts stay in Previous sessions. Worktrees and branches are never deleted. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionClearFinishedArgsSchema),
  };
}

/**
 * Build the `ptah_session_handoff` tool definition (TASK_2026_655). Listed
 * always-on by the dispatcher, outside the `agent` group: the budget
 * banner's handoff action relies on it.
 */
export function buildSessionHandoffTool(): MCPToolDefinition {
  return {
    name: SESSION_HANDOFF_TOOL_NAME,
    description:
      'Hand this session off to a new chat session. A child starts its successor ' +
      'in the same worktree and branch, passes on running lanes, and notifies ' +
      'its parent. The successor receives prompt as its first message. Write the ' +
      'handoff document first: handoffPath must be an existing absolute file ' +
      'path, and prompt must name it. Call once. The result states tabOpened ' +
      '(false: no window took the tab; it is ' +
      'in the session list). Refusals are returned as text with a code. ' +
      HELD_NOTE,
    inputSchema: inputSchemaOf(SessionHandoffArgsSchema),
  };
}
