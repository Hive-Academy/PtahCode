import { z } from 'zod';
import type { MCPToolDefinition, PtahAPI } from '../types';

const taskId = z.string().min(1).refine(
  (id) =>
    !id.startsWith('.') &&
    !/[\\/]/.test(id) &&
    !id.includes('\0') &&
    (process.platform !== 'win32' || !id.includes(':')),
);

export const TaskCleanupCompletedArgsSchema = z
  .object({
    runId: z.string().min(1),
    taskId,
    workspaceRoot: z.string().min(1),
  })
  .strict();

export const taskCleanupCompletedTool: MCPToolDefinition = {
  name: 'ptah_task_cleanup_completed',
  description:
    'Retry cleanup for a completed merged task. Removal requires opt-in and a clean, merged worktree. Missing approval returns pending-user-approval; unsafe cleanup returns refused with a reason.',
  inputSchema: {
    type: 'object',
    properties: {
      runId: { type: 'string' },
      taskId: { type: 'string' },
      workspaceRoot: { type: 'string' },
    },
    required: ['runId', 'taskId', 'workspaceRoot'],
    additionalProperties: false,
  },
};

export async function callTaskCleanupCompleted(
  input: unknown,
  api: PtahAPI,
): Promise<string> {
  const parsed = TaskCleanupCompletedArgsSchema.safeParse(input);
  if (!parsed.success)
    return JSON.stringify({
      status: 'refused',
      reason: 'Invalid cleanup arguments.',
    });
  return JSON.stringify(await api.tasks.cleanupCompleted(parsed.data));
}
