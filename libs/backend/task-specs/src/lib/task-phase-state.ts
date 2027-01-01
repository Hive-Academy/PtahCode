import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  CONTEXT_FILE,
  isSingleTaskPathSegment,
  readPhaseTables,
  type PhaseTableState,
  type TaskPhaseReading,
} from '@ptah-extension/shared';

const MAX_CONTEXT_BYTES = 1024 * 1024;
const UNREADABLE: TaskPhaseReading = {
  state: 'unreadable',
  unprotected: false,
};

/**
 * What the phase tables say in a task's `context.md`, for the callers that read a
 * merged pull request as the end of the task. Only an absent file (or task
 * folder) is `none`. Everything that stops a read is `unreadable`, so a file
 * that cannot be checked holds the task back and never closes it.
 */
export async function readTaskPhaseReading(
  workspaceRoot: string,
  taskId: string,
): Promise<TaskPhaseReading> {
  if (!isSingleTaskPathSegment(taskId)) return UNREADABLE;
  const file = join(workspaceRoot, '.ptah', 'specs', taskId, CONTEXT_FILE);
  try {
    const stat = await lstat(file);
    if (!stat.isFile() || stat.size > MAX_CONTEXT_BYTES) return UNREADABLE;
    const bytes = await readFile(file);
    const { state, unprotected } = readPhaseTables(
      new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    );
    return { state, unprotected };
  } catch (error: unknown) {
    // No log here: the callers report a held task with its state.
    const absent =
      error !== null &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'ENOENT';
    return absent ? { state: 'none', unprotected: false } : UNREADABLE;
  }
}

/** The state alone, for a caller that only holds or lets go. */
export async function readTaskPhaseState(
  workspaceRoot: string,
  taskId: string,
): Promise<PhaseTableState> {
  return (await readTaskPhaseReading(workspaceRoot, taskId)).state;
}
