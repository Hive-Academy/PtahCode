/**
 * The plan file of a remote chat in Plan (TASK_2026_2589). Claude Code tells the
 * agent to write its plan to `<config dir>/plans/<name>.md` and fills
 * `ExitPlanMode` from that file, so the edit hook leaves this one edit to the CLI.
 * The CLI names a plan file with a fresh random slug, so a new name is the
 * session's own. A file that already exists is an exception only for the CLI
 * session that is proven to have created it: the result of its edit said so, and
 * the same file is still there. Any other existing file can be the plan of
 * another session, so the permission callback decides.
 */
import type { BigIntStats } from 'node:fs';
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
import type {
  HookInput,
  PostToolUseFailureHookInput,
  PostToolUseHookInput,
} from '../types/sdk-types/claude-sdk.types';

type PreToolUseHookInput = Extract<
  HookInput,
  { hook_event_name: 'PreToolUse' }
>;

const PLAN_FILE_TOOLS: readonly string[] = ['Write', 'Edit'];

/** The edit hooks of one CLI session, as far as they concern its plan file. */
export interface PlanFileClaims {
  /**
   * Whether the edit is for a plan file that the session may write without the
   * permission callback: a new file, or one that it wrote as a new file before.
   * With `allowNew` false it only follows an edit of an own file, because the
   * CLI can replace the file on the disk. Rejects when the path cannot be
   * checked.
   */
  admit(
    input: PreToolUseHookInput,
    options: { readonly allowNew: boolean },
  ): Promise<boolean>;
}

/**
 * The plan files per CLI session. A follow-up turn of a session is a new work
 * item with the same session id and plan file, so the record outlives a work
 * item. It keeps the newest `limit` sessions; a session that fell out, or a
 * worker that restarted, can only write a new plan file (a known limit).
 */
export interface PlanFileBook {
  of(sessionId: string): PlanFileClaims;
  /** Reads the result of an edit. Only a result proves that a file is own. */
  settle(
    input: PostToolUseHookInput | PostToolUseFailureHookInput,
  ): Promise<void>;
}

/** An admitted edit whose result is not known yet. It proves nothing. */
interface PendingEdit {
  readonly toolUseId: string;
  /** No file was there, so the edit must create it. */
  readonly isNew: boolean;
}
interface SessionPlans {
  /** The identity of each own file, by path key. */
  readonly own: Map<string, string>;
  readonly pending: Map<string, PendingEdit>;
  readonly claims: PlanFileClaims;
}

/** Most paths kept per session. A path that fell out needs the callback. */
const MAX_PATHS = 64;

/** Adds the entry as the newest one and drops the oldest above `limit`. */
function keepNewest<T>(
  map: Map<string, T>,
  key: string,
  value: T,
  limit: number,
): void {
  map.delete(key);
  map.set(key, value);
  for (const oldest of map.keys()) {
    if (map.size <= limit) break;
    map.delete(oldest);
  }
}

export function createPlanFileBook(limit = 256): PlanFileBook {
  const sessions = new Map<string, SessionPlans>();

  const isHeldByAnother = (session: SessionPlans, key: string): boolean => {
    for (const other of sessions.values())
      if (other !== session && other.pending.get(key)?.isNew) return true;
    return false;
  };

  const open = (): SessionPlans => {
    const session: SessionPlans = {
      own: new Map(),
      pending: new Map(),
      claims: {
        async admit(input, { allowNew }) {
          if (!allowNew && session.own.size === 0) return false;
          const plan = await findPlanFile(input);
          if (plan === null) return false;
          const { key, file } = plan;
          const isNew = file === 'absent';
          // No await from here on, so two sessions cannot both take a name.
          if (isNew) {
            if (!allowNew || isHeldByAnother(session, key)) return false;
          } else if (file === null || session.own.get(key) !== file)
            return false;
          const pending = { toolUseId: input.tool_use_id, isNew };
          keepNewest(session.pending, key, pending, MAX_PATHS);
          return true;
        },
      },
    };
    return session;
  };

  return {
    of(sessionId) {
      const session = sessions.get(sessionId) ?? open();
      keepNewest(sessions, sessionId, session, limit);
      return session.claims;
    },
    async settle(input) {
      const session = sessions.get(input.session_id);
      if (!session) return;
      const edit = [...session.pending].find(
        ([, { toolUseId }]) => toolUseId === input.tool_use_id,
      );
      if (!edit) return;
      const [key, { isNew }] = edit;
      try {
        if (
          input.hook_event_name !== 'PostToolUse' ||
          !wroteFile(input.tool_response, isNew)
        )
          return;
        const plan = await findPlanFile(input);
        if (plan?.key === key && plan.file !== null && plan.file !== 'absent')
          keepNewest(session.own, key, plan.file, MAX_PATHS);
      } finally {
        // Until here the name stays held. A later edit can have replaced it.
        if (session.pending.get(key) === edit[1]) session.pending.delete(key);
      }
    },
  };
}

/**
 * Whether the result of an edit says that the file is on the disk, and with
 * `created` also that the edit made it. `Edit` does not report that, so a file
 * that it created is not proven to be new.
 */
function wroteFile(response: unknown, created: boolean): boolean {
  if (typeof response !== 'object' || response === null) return false;
  if ('staged' in response && response.staged === true) return false;
  return !created || ('type' in response && response.type === 'create');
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

interface PlanFile {
  /**
   * The real parent and the name, so a link above the file is no second key.
   * In one letter case, as the file system may ignore it: names that differ
   * only in case then share a key, and the file identity tells them apart.
   */
  readonly key: string;
  /** The identity of the regular file, or null when it cannot be proven. */
  readonly file: string | 'absent' | null;
}

/**
 * The identity of a regular file. It stays when the content changes, and it is
 * another one for a file that took the name later. An inode number is used
 * again after a deletion, so a file system without a birth time proves nothing.
 */
function identityOf(stats: BigIntStats): string | null {
  return stats.isFile() && stats.birthtimeNs > 0n
    ? `${stats.dev}:${stats.ino}:${stats.birthtimeNs}`
    : null;
}

/**
 * The plan file that an edit is for, or null. It is a `.md` file directly
 * inside the plans directory of the running query. A relative path or a `..`
 * segment never counts. Rejects when the path cannot be checked.
 */
async function findPlanFile(
  input:
    PreToolUseHookInput | PostToolUseHookInput | PostToolUseFailureHookInput,
): Promise<PlanFile | null> {
  if (!PLAN_FILE_TOOLS.includes(input.tool_name)) return null;
  const toolInput = input.tool_input;
  if (typeof toolInput !== 'object' || toolInput === null) return null;
  const path = 'file_path' in toolInput ? toolInput.file_path : undefined;
  if (
    typeof path !== 'string' ||
    !isPlainAbsolute(path) ||
    extname(path) !== '.md'
  )
    return null;
  const target = resolve(path);
  const root = resolve(join(configDirOf(input.transcript_path), 'plans'));
  const keyIn = (dir: string): string =>
    join(dir, basename(target)).normalize('NFC').toLowerCase();
  const parent = await ifPresent(realpath(dirname(target)));
  // The first plan of a machine: Claude Code creates the directory. The key is
  // where the file will be once it exists, so a link above the config dir
  // gives the same key before and after.
  if (parent === null) {
    if (dirname(target) !== root || (await ifPresent(lstat(root))) !== null)
      return null;
    const base = (await ifPresent(realpath(dirname(root)))) ?? dirname(root);
    return { key: keyIn(join(base, basename(root))), file: 'absent' };
  }
  if (parent !== (await ifPresent(realpath(root)))) return null;
  const stats = await ifPresent(lstat(target, { bigint: true }));
  return {
    key: keyIn(parent),
    file: stats === null ? 'absent' : identityOf(stats),
  };
}
