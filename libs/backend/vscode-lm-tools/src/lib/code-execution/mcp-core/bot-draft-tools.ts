import { z } from 'zod';
import {
  BOT_DRAFT_TOOL_NAMES,
  BotDraftStatusToolArgsSchema,
  BotGetToolArgsSchema,
  BotListToolArgsSchema,
  BotProposeToolArgsSchema,
  BotProposeUpdateToolArgsSchema,
  type BotDraftToolName,
} from '@ptah-extension/shared';
import type { MCPToolDefinition } from '../types';

export const BOT_LIST_TOOL_NAME = 'ptah_bot_list' as const;
export const BOT_GET_TOOL_NAME = 'ptah_bot_get' as const;
export const BOT_PROPOSE_TOOL_NAME = 'ptah_bot_propose' as const;
export const BOT_PROPOSE_UPDATE_TOOL_NAME = 'ptah_bot_propose_update' as const;
export const BOT_DRAFT_STATUS_TOOL_NAME = 'ptah_bot_draft_status' as const;

export { BOT_DRAFT_TOOL_NAMES, type BotDraftToolName };

const BOT_DRAFT_TOOL_NAME_SET: ReadonlySet<string> = new Set(
  BOT_DRAFT_TOOL_NAMES,
);

/** Design section 1 decision rule and creation-boundary invariant. */
export const BOT_DRAFT_SECTION_1_RULE =
  'Decide in order: 1) Skill (reusable knowledge/checklist), 2) Subagent (bounded job in one session), ' +
  '3) Bot only if the user asks for a named teammate, returns across days with its own memory, or will later use inactive schedule/message notes. ' +
  'Default zero bots; never wrap one skill or subagent; call ptah_bot_list first; refer to skills instead of copying text; include whyBot.';

export const BOT_DRAFT_PROPOSAL_BOUNDARY_NOTE =
  'You propose; the user creates. Never say that a bot exists before ptah_bot_draft_status returns created.';

const BOT_TOOL_SHARED_GUIDANCE = `${BOT_DRAFT_SECTION_1_RULE} ${BOT_DRAFT_PROPOSAL_BOUNDARY_NOTE}`;

/** True when `name` is one of the five `ptah_bot_*` host tools. */
export function isBotDraftTool(name: string): name is BotDraftToolName {
  return BOT_DRAFT_TOOL_NAME_SET.has(name);
}

function inputSchema(schema: z.ZodType): MCPToolDefinition['inputSchema'] {
  const generated = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
  }) as {
    properties?: Record<string, unknown>;
    required?: string[];
    definitions?: Record<string, unknown>;
  };
  return {
    type: 'object',
    properties: generated.properties ?? {},
    ...(generated.required !== undefined
      ? { required: generated.required }
      : {}),
    ...(generated.definitions !== undefined
      ? { definitions: generated.definitions }
      : {}),
    additionalProperties: false,
  };
}

const READ_ONLY_ANNOTATIONS = { readOnlyHint: true } as const;
const PROPOSAL_ANNOTATIONS = { destructiveHint: false } as const;

/** Build the `ptah_bot_list` tool definition. */
export function buildBotListTool(): MCPToolDefinition {
  return {
    name: BOT_LIST_TOOL_NAME,
    description:
      'List unarchived bots visible in this workspace and user scope (at most 50 rows, no instructions). ' +
      BOT_TOOL_SHARED_GUIDANCE,
    inputSchema: inputSchema(BotListToolArgsSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  };
}

/** Build the `ptah_bot_get` tool definition. */
export function buildBotGetTool(): MCPToolDefinition {
  return {
    name: BOT_GET_TOOL_NAME,
    description:
      'Read one visible unarchived bot by id, including saved instructions marked as data. ' +
      BOT_TOOL_SHARED_GUIDANCE,
    inputSchema: inputSchema(BotGetToolArgsSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  };
}

/** Build the `ptah_bot_propose` tool definition. */
export function buildBotProposeTool(): MCPToolDefinition {
  return {
    name: BOT_PROPOSE_TOOL_NAME,
    description:
      'Propose a new bot draft for user review in a card; returns pending-review immediately. ' +
      BOT_TOOL_SHARED_GUIDANCE,
    inputSchema: inputSchema(BotProposeToolArgsSchema),
    annotations: PROPOSAL_ANNOTATIONS,
  };
}

/** Build the `ptah_bot_propose_update` tool definition. */
export function buildBotProposeUpdateTool(): MCPToolDefinition {
  return {
    name: BOT_PROPOSE_UPDATE_TOOL_NAME,
    description:
      'Propose changes to an existing visible bot at expectedRevision for user review in a card. ' +
      BOT_TOOL_SHARED_GUIDANCE,
    inputSchema: inputSchema(BotProposeUpdateToolArgsSchema),
    annotations: PROPOSAL_ANNOTATIONS,
  };
}

/** Build the `ptah_bot_draft_status` tool definition. */
export function buildBotDraftStatusTool(): MCPToolDefinition {
  return {
    name: BOT_DRAFT_STATUS_TOOL_NAME,
    description:
      'Check the review status of a bot draft proposed in this session; call only if the user asks. ' +
      BOT_TOOL_SHARED_GUIDANCE,
    inputSchema: inputSchema(BotDraftStatusToolArgsSchema),
    annotations: READ_ONLY_ANNOTATIONS,
  };
}

/** Build the five `ptah_bot_*` MCP tool definitions in canonical order. */
export function buildBotDraftTools(): MCPToolDefinition[] {
  return [
    buildBotListTool(),
    buildBotGetTool(),
    buildBotProposeTool(),
    buildBotProposeUpdateTool(),
    buildBotDraftStatusTool(),
  ];
}
