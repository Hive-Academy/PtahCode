import { z } from 'zod';
import { SpaceNavigateParamsSchema } from '@ptah-extension/shared/mcp-apps-contracts';
import type { MCPToolDefinition } from '../types';

export const SPACE_GET_STATE_TOOL_NAME = 'ptah_space_get_state';
export const SPACE_NAVIGATE_TOOL_NAME = 'ptah_space_navigate';
export const SpaceGetStateInputSchema = z.strictObject({});

export function isSpaceTool(name: string): boolean {
  return (
    name === SPACE_GET_STATE_TOOL_NAME || name === SPACE_NAVIGATE_TOOL_NAME
  );
}

function inputSchema(schema: z.ZodObject): MCPToolDefinition['inputSchema'] {
  const { properties = {}, required } = z.toJSONSchema(schema, {
    target: 'draft-7',
    io: 'input',
  });
  return { type: 'object', properties, required, additionalProperties: false };
}

export function buildSpaceGetStateTool(): MCPToolDefinition {
  return {
    name: SPACE_GET_STATE_TOOL_NAME,
    description:
      'Read the snapshot shared with the latest message in the Space dock.',
    inputSchema: inputSchema(SpaceGetStateInputSchema),
  };
}

export function buildSpaceNavigateTool(): MCPToolDefinition {
  return {
    name: SPACE_NAVIGATE_TOOL_NAME,
    description:
      'Open a path in the Space beside this session and optionally highlight items.',
    inputSchema: inputSchema(SpaceNavigateParamsSchema),
  };
}
