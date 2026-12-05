/**
 * `ptah_lane_usage` call path (TASK_2026_2405, Component 5): parse, list,
 * match, look up limits with evidence, render. The MCP tool and the
 * `execute_code` twin (`ptah.agent.usage`) share {@link runLaneUsage}.
 */
import type { CliDetectionResult } from '@ptah-extension/shared';
import { ZodError } from 'zod';
import type { AgentNamespace } from '../../types';
import { getRequestAbortSignal } from '../mcp-request-context';
import { LANE_USAGE_TOOL_NAME, LaneUsageArgsSchema } from './lane-usage.tool';
import {
  buildLaneUsageReport,
  renderLaneUsageReport,
  type LaneUsageReport,
} from './lane-usage.report';

export type LaneUsageAgent = Pick<AgentNamespace, 'list' | 'limits'>;

export interface LaneUsageReply {
  readonly isError: boolean;
  readonly text: string;
}

const LANE_LOOKUP_UNAVAILABLE = 'lane limit lookup unavailable on this host';

/**
 * The host has no agent namespace or no limit lookup: an expected tool
 * error, unlike an unexpected failure, which the caller's error boundary
 * logs and reports.
 */
export class LaneUsageUnavailableError extends Error {
  override readonly name = 'LaneUsageUnavailableError';
}

/** U1: a `lanes` entry matches a cli id, a ptahCliId or an agent name. */
function matchRows(
  rows: readonly CliDetectionResult[],
  lanes: readonly string[] | undefined,
): { rows: CliDetectionResult[]; unmatched: string[] } {
  if (!lanes) return { rows: [...rows], unmatched: [] };
  const wanted = lanes.map((entry) => entry.toLowerCase());
  const keys = (row: CliDetectionResult): string[] =>
    [row.cli, row.ptahCliId, row.ptahCliName]
      .filter((key): key is string => typeof key === 'string')
      .map((key) => key.toLowerCase());
  return {
    rows: rows.filter((row) => keys(row).some((key) => wanted.includes(key))),
    unmatched: lanes.filter(
      (_entry, index) =>
        !rows.some((row) => keys(row).includes(wanted[index])),
    ),
  };
}

/**
 * The report object. Throws a `ZodError` for invalid arguments and an
 * `Error` when the host has no limit lookup; every source failure is a
 * per-lane `unknown` instead (U11).
 */
export async function runLaneUsage(
  input: unknown,
  agent: LaneUsageAgent,
  clock: () => number = Date.now,
): Promise<LaneUsageReport> {
  const args = LaneUsageArgsSchema.parse(input ?? {});
  if (!agent.limits) throw new LaneUsageUnavailableError(LANE_LOOKUP_UNAVAILABLE);
  const startedAt = clock();
  // The MCP request's (or execute_code run's) signal: a client that
  // disconnects stops the pending provider reads (PR #1680 review).
  const signal = getRequestAbortSignal();
  const { rows, unmatched } = matchRows(await agent.list(), args.lanes);
  const limits =
    rows.length === 0
      ? []
      : await agent.limits(rows, {
          refresh: args.refresh,
          allowCliFallback: true,
          includeLocalEvidence: args.includeLocalEvidence,
          recentWindowMs: args.recentWindowHours * 3_600_000,
          ...(signal && { signal }),
        });
  if (!limits) throw new LaneUsageUnavailableError(LANE_LOOKUP_UNAVAILABLE);
  return buildLaneUsageReport(limits, {
    startedAt,
    now: clock(),
    refresh: args.refresh,
    windowHours: args.recentWindowHours,
    unmatched,
    filtered: args.lanes !== undefined,
  });
}

/**
 * `path: message` per issue, as `describeZodIssues` in
 * `route-tool-handlers.ts` words it. Not imported from there: that module
 * loads the lane-routing container, which the agent namespace must not pull in.
 */
function describeIssues(error: ZodError): string {
  return error.issues
    .map((issue) => {
      const path =
        issue.path.length > 0 ? issue.path.map(String).join('.') : '(root)';
      return `${path}: ${issue.message}`;
    })
    .join('; ');
}

function laneUsageErrorText(error: unknown): string {
  if (error instanceof ZodError) {
    return `Error: invalid ${LANE_USAGE_TOOL_NAME} arguments — ${describeIssues(error)}`;
  }
  const message =
    error instanceof Error && error.message.trim().length > 0
      ? error.message.trim()
      : 'unknown error';
  return `${LANE_USAGE_TOOL_NAME} failed: ${message}`;
}

/**
 * The MCP path: a tool error only for invalid args or a missing lookup. Any
 * other failure is rethrown so the dispatcher's tool boundary logs it and
 * sends the error notification (PR #1680 review).
 */
export async function handleLaneUsageToolCall(
  args: unknown,
  agent: LaneUsageAgent | undefined,
  clock: () => number = Date.now,
): Promise<LaneUsageReply> {
  try {
    if (!agent) {
      LaneUsageArgsSchema.parse(args ?? {});
      throw new LaneUsageUnavailableError('agent namespace unavailable');
    }
    const report = await runLaneUsage(args, agent, clock);
    return { isError: false, text: renderLaneUsageReport(report) };
  } catch (error: unknown) {
    if (
      error instanceof ZodError ||
      error instanceof LaneUsageUnavailableError
    ) {
      return { isError: true, text: laneUsageErrorText(error) };
    }
    throw error;
  }
}
