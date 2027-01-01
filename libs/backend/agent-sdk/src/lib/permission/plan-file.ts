/**
 * The plan file of a remote chat in Plan (TASK_2026_2589). Claude Code tells the
 * agent to write its plan to `<config dir>/plans/<name>.md` and fills
 * `ExitPlanMode` from that file, so the edit hook leaves this one edit to the CLI.
 * The exception belongs to one work item: a plan file that already exists and
 * that this work item did not create is another session's, so it is no exception.
 */
import { lstat, realpath } from 'node:fs/promises';
import {
  basename,
  dirname,
  extname,
  isAbsolute,
  join,
  resolve,
} from 'node:path';
import { resolveClaudeConfigDir } from '../helpers/synced-claude-skills.reader';

const PLAN_FILE_TOOLS: readonly string[] = ['Write', 'Edit'];

/**
 * The plan files that one work item wrote as new files. A `Set` of resolved
 * paths fits.
 */
export interface WrittenPlanFiles {
  has(path: string): boolean;
  add(path: string): unknown;
}

/**
 * The plan files per CLI session. A follow-up turn of a session is a new work
 * item with the same session id and plan file, so the record outlives a work
 * item. It keeps the newest `limit` sessions; a session that fell out, or a
 * worker that restarted, can only write a new plan file (a known limit).
 */
export interface PlanFileBook {
  of(sessionId: string): Set<string>;
}

export function createPlanFileBook(limit = 256): PlanFileBook {
  const sessions = new Map<string, Set<string>>();
  return {
    of(sessionId) {
      const known = sessions.get(sessionId);
      // Reinsert, so the oldest entry is the least recently used.
      if (known) sessions.delete(sessionId);
      const files = known ?? new Set<string>();
      sessions.set(sessionId, files);
      for (const oldest of sessions.keys()) {
        if (sessions.size <= limit) break;
        sessions.delete(oldest);
      }
      return files;
    },
  };
}

function isPlainAbsolute(path: string): boolean {
  return isAbsolute(path) && !path.split(/[\\/]/).includes('..');
}

/**
 * The config dir of the running query. The CLI keeps its transcript at
 * `<config dir>/projects/<encoded cwd>/<session id>.jsonl`, and a named account
 * launch sets its own `CLAUDE_CONFIG_DIR` that the host env does not carry. A
 * transcript path of another shape falls back to the host env.
 */
function configDirOf(transcriptPath: unknown): string {
  if (
    typeof transcriptPath === 'string' &&
    isPlainAbsolute(transcriptPath) &&
    extname(transcriptPath) === '.jsonl'
  ) {
    const projects = dirname(dirname(transcriptPath));
    if (basename(projects) === 'projects') return dirname(projects);
  }
  return resolveClaudeConfigDir([process.env]);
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
 * The resolved path of the plan file that this call may write without the
 * permission callback, or null. It is a `.md` file directly inside the plans
 * directory of the running query, and it is either new (the CLI names a plan
 * file with a fresh random slug, so a new name is the session's own) or a file
 * that `written` holds. A relative path, a `..` segment or a link never counts,
 * and neither does any other existing file, as it can be another session's plan.
 * The caller records the path when it leaves the edit to the CLI. Rejects when
 * the path cannot be checked.
 */
export async function ownPlanFile(
  toolName: string,
  toolInput: unknown,
  transcriptPath: unknown,
  written?: WrittenPlanFiles,
): Promise<string | null> {
  if (!PLAN_FILE_TOOLS.includes(toolName)) return null;
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const file = 'file_path' in toolInput ? toolInput.file_path : undefined;
  if (
    typeof file !== 'string' ||
    !isPlainAbsolute(file) ||
    extname(file) !== '.md'
  )
    return null;
  const target = resolve(file);
  const root = resolve(join(configDirOf(transcriptPath), 'plans'));
  const parent = await ifPresent(realpath(dirname(target)));
  // The first plan of a machine: Claude Code creates the directory. The key is
  // where the file will be once it exists, so a link above the config dir
  // gives the same key before and after.
  if (parent === null) {
    if (dirname(target) !== root || (await ifPresent(lstat(root))) !== null)
      return null;
    const base = (await ifPresent(realpath(dirname(root)))) ?? dirname(root);
    return join(base, basename(root), basename(target));
  }
  if (parent !== (await ifPresent(realpath(root)))) return null;
  const existing = await ifPresent(lstat(target));
  // The record key is the real parent, so a link or case spelling of the plans
  // directory cannot make the same file two keys.
  const key = join(parent, basename(target));
  if (existing === null) return key;
  return existing.isFile() && written?.has(key) ? key : null;
}
