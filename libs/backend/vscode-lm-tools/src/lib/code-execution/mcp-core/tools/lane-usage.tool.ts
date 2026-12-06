/**
 * `ptah_lane_usage` (TASK_2026_2405, Component 5): plan usage and the limit
 * verdict per CLI lane, with the local evidence behind it.
 */
import { z } from 'zod';
import type { MCPToolDefinition } from '../types/mcp-protocol.types';

export const LANE_USAGE_TOOL_NAME = 'ptah_lane_usage';

/** U1: strict arguments; an unknown key or an out-of-range value is a tool error. */
export const LaneUsageArgsSchema = z
  .object({
    lanes: z
      // The length bound runs before the trim, so padding cannot exceed it.
      .array(z.string().max(128).trim().min(1))
      .min(1)
      .max(32)
      .optional()
      .describe(
        'Lanes to report: a cli id, a ptahCliId or a Ptah CLI agent name (case-insensitive). Omit for every lane.',
      ),
    refresh: z
      .boolean()
      .default(false)
      .describe(
        'Re-read every usage source, skipping caches. May run a provider CLI probe; readers keep their own pacing and billing guards.',
      ),
    includeLocalEvidence: z
      .boolean()
      .default(true)
      .describe(
        'Read recent lane outcomes and stops (usage-limit failures, last stop, spend).',
      ),
    recentWindowHours: z
      .number()
      .int()
      .min(1)
      .max(72)
      .default(24)
      .describe('How far back local evidence counts, in hours.'),
  })
  .strict();

export type LaneUsageArgs = z.output<typeof LaneUsageArgsSchema>;

function laneUsageInputSchema(): MCPToolDefinition['inputSchema'] {
  const generated = z.toJSONSchema(LaneUsageArgsSchema, {
    io: 'input',
    target: 'draft-7',
  }) as Record<string, unknown>;
  // An MCP inputSchema is a fragment, not a document.
  const { $schema: _ignoredSchemaKeyword, ...fragment } = generated;
  return fragment as MCPToolDefinition['inputSchema'];
}

export function buildLaneUsageTool(): MCPToolDefinition {
  return {
    name: LANE_USAGE_TOOL_NAME,
    description:
      'Plan usage and limit verdict per CLI lane (system CLIs and Ptah CLI agents): windows with source and age, ' +
      'ledger evidence, recent usage-limit failures and last stop, plus a suggested action. ' +
      'Use when ptah_agent_list shows unknown or no usage source. ' +
      'refresh:true re-reads every source and may run a provider CLI probe.',
    inputSchema: laneUsageInputSchema(),
    annotations: { readOnlyHint: true, openWorldHint: true },
  };
}
