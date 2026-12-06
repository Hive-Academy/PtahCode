/**
 * Path identity for "is this the same checkout?" (TASK_2026_2412 S1).
 *
 * Two rules share one spelling so that the per-task read admission
 * (`tasks-rpc.handlers.ts`) and the task link resolver never disagree about
 * which worktree a path names:
 *
 * - {@link pathIdentity}: the normalised spelling — {@link normalizeWorkspaceRoot}
 *   (absolute, host separators, no trailing separator), lower-cased on Windows.
 *   No I/O.
 * - {@link canonicalPath}: the same, applied to `realpath(value)`, so a
 *   symlink, a junction or an 8.3 short name resolves to the directory it
 *   points at. `null` when the path cannot be resolved.
 */
import { realpath } from 'node:fs/promises';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';

/** Normalised spelling of a path, case-insensitive on Windows. No I/O. */
export function pathIdentity(value: string): string {
  const normalized = normalizeWorkspaceRoot(value);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/**
 * Identity of an existing path through `realpath`, or `null` when it cannot
 * be resolved (it does not exist, or cannot be read).
 */
export async function canonicalPath(value: string): Promise<string | null> {
  try {
    return pathIdentity(await realpath(value));
  } catch {
    // degradation-audit: optional-capability - an unresolvable path has no
    // canonical identity; each caller decides what that means (the admission
    // path refuses it, the link resolver falls back to its spelling).
    return null;
  }
}
