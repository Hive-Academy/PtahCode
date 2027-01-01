/**
 * The plan file of a remote chat in Plan (TASK_2026_2589). Claude Code tells the
 * agent to write its plan to `<config dir>/plans/<name>.md` and fills
 * `ExitPlanMode` from that file, so the edit hook leaves this one edit to the CLI.
 */
import { lstat, realpath } from 'node:fs/promises';
import { dirname, extname, isAbsolute, join, resolve } from 'node:path';
import { resolveClaudeConfigDir } from '../helpers/synced-claude-skills.reader';

const PLAN_FILE_TOOLS: readonly string[] = ['Write', 'Edit'];

function plansDirectory(): string {
  return join(resolveClaudeConfigDir([process.env]), 'plans');
}

/** The result of a file lookup, or null when nothing is there. */
async function ifPresent<T>(lookup: Promise<T>): Promise<T | null> {
  try {
    return await lookup;
  } catch (error) {
    if (
      typeof error === 'object' &&
      error !== null &&
      'code' in error &&
      error.code === 'ENOENT'
    )
      return null;
    throw error;
  }
}

/**
 * Whether the call writes a `.md` file directly inside the plans directory. A
 * relative path, a `..` segment or a link never counts. This does not know which
 * session owns the file, so it is no reason to allow the edit. Rejects when the
 * path cannot be checked.
 */
export async function isPlanFileEdit(
  toolName: string,
  toolInput: unknown,
): Promise<boolean> {
  if (!PLAN_FILE_TOOLS.includes(toolName)) return false;
  if (typeof toolInput !== 'object' || toolInput === null) return false;
  const file = 'file_path' in toolInput ? toolInput.file_path : undefined;
  if (
    typeof file !== 'string' ||
    !isAbsolute(file) ||
    file.split(/[\\/]/).includes('..') ||
    extname(file) !== '.md'
  )
    return false;
  const target = resolve(file);
  const root = resolve(plansDirectory());
  const parent = await ifPresent(realpath(dirname(target)));
  // The first plan of a machine: Claude Code creates the directory.
  if (parent === null)
    return dirname(target) === root && (await ifPresent(lstat(root))) === null;
  if (parent !== (await ifPresent(realpath(root)))) return false;
  const existing = await ifPresent(lstat(target));
  return existing === null || existing.isFile();
}
