import { z } from 'zod';
import type { MCPToolDefinition, PtahAPI } from '../types';

const taskId = z.string().min(1).refine(
  (id) =>
    !id.startsWith('.') &&
    !/[\\/]/.test(id) &&
    !id.includes('\0') &&
    (process.platform !== 'win32' || !id.includes(':')),
);
export const TaskCloseOutArgsSchema = z
  .object({
    taskId,
    workspaceRoot: z.string().min(1),
    /**
     * Evidence-only close-out when no live session link exists (worktree or
     * session long gone): confirms via this branch's merged PR instead.
     * Ignored when a live link already has its own branch.
     */
    branch: z.string().trim().min(1).optional(),
    /** Optional cross-check against the resolved PR's own number. */
    prNumber: z.number().int().positive().optional(),
  })
  .strict();
export const TaskCloseOutStatusArgsSchema = z
  .object({ runId: z.string().min(1) })
  .strict();

export const taskCloseOutTool: MCPToolDefinition = {
  name: 'ptah_task_close_out',
  description:
    'After a merged PR, start or retry task close-out: memory curation, skill harvest, ' +
    'cleanup. Poll ptah_task_close_out_status with runId. No link? Pass branch ' +
    '(+prNumber) as merge evidence.',
  inputSchema: {
    type: 'object',
    properties: {
      taskId: { type: 'string' },
      workspaceRoot: { type: 'string' },
      branch: { type: 'string' },
      prNumber: { type: 'number' },
    },
    required: ['taskId', 'workspaceRoot'],
    additionalProperties: false,
  },
};

export const taskCloseOutStatusTool: MCPToolDefinition = {
  name: 'ptah_task_close_out_status',
  description:
    'Read the journal status and separate memory, learning, worktree, and branch outcomes of a close-out run.',
  inputSchema: {
    type: 'object',
    properties: { runId: { type: 'string' } },
    required: ['runId'],
    additionalProperties: false,
  },
};

export async function callTaskCloseOut(
  input: unknown,
  api: PtahAPI,
): Promise<string> {
  const parsed = TaskCloseOutArgsSchema.safeParse(input);
  if (!parsed.success)
    return JSON.stringify({
      status: 'refused',
      reason: 'Invalid task close-out arguments.',
    });
  return JSON.stringify(await api.tasks.closeOut(parsed.data));
}

export async function callTaskCloseOutStatus(
  input: unknown,
  api: PtahAPI,
): Promise<string> {
  const parsed = TaskCloseOutStatusArgsSchema.safeParse(input);
  if (!parsed.success)
    return JSON.stringify({ status: 'refused', reason: 'Invalid runId.' });
  return JSON.stringify(await api.tasks.closeOutStatus(parsed.data));
}
