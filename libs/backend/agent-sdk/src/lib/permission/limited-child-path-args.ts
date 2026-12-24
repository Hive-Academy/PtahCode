/**
 * Path arguments of the free Ptah tools in a limited child session.
 *
 * A limited child may call a few free tools that take a directory argument.
 * When the directory is outside the child's writable root, the call needs
 * approval. An omitted argument is not trusted to default to the child's
 * worktree: the tools default to the main workspace checkout, so an omitted
 * argument needs approval too.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

const PTAH_PREFIX = 'mcp__ptah__';

const SPAWN_TOOL = `${PTAH_PREFIX}ptah_agent_spawn`;

/** Free tools with a directory argument, and the argument names to check. */
const PATH_ARGS_BY_TOOL: ReadonlyMap<string, readonly string[]> = new Map([
  [SPAWN_TOOL, ['workingDirectory', 'taskFolder']],
  [`${PTAH_PREFIX}ptah_task_create`, ['worktreePath']],
  [`${PTAH_PREFIX}ptah_task_update`, ['worktreePath']],
]);

export type PathArgCheck =
  | { readonly inside: true }
  | { readonly inside: false; readonly reason: string };

/** On POSIX a backslash is a character of a file name, not a separator. */
const FILE_SYSTEM_SEPARATORS = path.sep === '/' ? /\/+/ : /[\\/]+/;

/**
 * Resolve a path the way the file system does. Each segment is followed
 * through symbolic links before the next `..` applies. A segment that does
 * not exist is kept as written, and the rest of the path stays lexical.
 */
function resolveThroughLinks(base: string, value: string): string {
  const absolute = path.isAbsolute(value);
  const start = absolute ? path.parse(value).root : base;
  const rest = absolute ? value.slice(start.length) : value;
  // A relative value starts at `base`, which may not exist yet. Resolve it the same way.
  let current = absolute
    ? fs.realpathSync(start)
    : resolveThroughLinks(path.parse(base).root, base);
  let missing = false;
  for (const segment of rest.split(FILE_SYSTEM_SEPARATORS)) {
    if (segment === '' || segment === '.') {
      continue;
    }
    if (segment === '..') {
      current = path.dirname(current);
      if (missing) {
        // The parent may exist, and may be or hold a link. Resolve it again.
        try {
          current = fs.realpathSync(current);
          missing = false;
        } catch (error: unknown) {
          const code = (error as NodeJS.ErrnoException | undefined)?.code;
          if (code !== 'ENOENT' && code !== 'ENOTDIR') {
            throw error;
          }
        }
      }
      continue;
    }
    const next = path.join(current, segment);
    if (missing) {
      current = next;
      continue;
    }
    try {
      current = fs.realpathSync(next);
    } catch (error: unknown) {
      const code = (error as NodeJS.ErrnoException | undefined)?.code;
      if (code !== 'ENOENT' && code !== 'ENOTDIR') {
        throw error;
      }
      if (isDanglingLink(next)) {
        throw new Error('a symbolic link in the path has no target', { cause: error });
      }
      missing = true;
      current = next;
    }
  }
  return current;
}

function isDanglingLink(candidate: string): boolean {
  try {
    return fs.lstatSync(candidate).isSymbolicLink();
  } catch (error: unknown) {
    // A missing entry is no link. Any other read error counts as unsafe, so
    // the caller asks for approval instead of trusting the path.
    const code = (error as NodeJS.ErrnoException).code;
    return code !== 'ENOENT' && code !== 'ENOTDIR';
  }
}

function isInside(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return (
    relative === '' ||
    (relative !== '..' &&
      !relative.startsWith(`..${path.sep}`) &&
      !path.isAbsolute(relative))
  );
}

/**
 * Does the path hold a `..` segment? `path.resolve` collapses it as text
 * before links are followed, so `link/..` would name a place other than the
 * one the file system reaches. A path with such a segment is refused.
 */
function hasParentSegment(value: string): boolean {
  return value.split(/[\\/]+/).includes('..');
}

const PARENT_SEGMENT_REASON = 'has a ".." segment; use a path without ".."';

function outside(argName: string, reason: string): PathArgCheck {
  return { inside: false, reason: `the ${argName} argument ${reason}` };
}

/**
 * Check the directory arguments of a free Ptah tool against the writable root.
 * Symbolic links and `..` segments are resolved. Any failure fails closed.
 * Returns `{ inside: true }` for a tool without path arguments.
 *
 * A relative `workingDirectory` is refused: the host resolves it against its
 * own working directory, not the child worktree. A relative `taskFolder`
 * resolves against the lane working directory.
 */
export function checkLimitedChildPathArgs(
  toolName: string,
  input: Record<string, unknown> | undefined,
  writableRoot: string,
): PathArgCheck {
  const argNames = PATH_ARGS_BY_TOOL.get(toolName);
  if (!argNames) {
    return { inside: true };
  }
  if (typeof writableRoot !== 'string' || writableRoot.trim() === '') {
    return { inside: false, reason: 'no writable root is configured' };
  }
  const lexicalRoot = path.resolve(writableRoot);
  let laneDirectory = lexicalRoot;
  let lexicalLaneDirectory = lexicalRoot;
  for (const argName of argNames) {
    const raw = input?.[argName];
    if (raw === undefined || raw === null) {
      // The host defaults an omitted lane directory or task worktree to the
      // main workspace checkout. A `taskFolder` is optional.
      if (argName === 'taskFolder') {
        continue;
      }
      return outside(argName, 'is missing; give an absolute path inside the child worktree');
    }
    const value = typeof raw === 'string' ? raw : '';
    if (value.trim().length === 0) {
      return outside(argName, 'is not a usable path');
    }
    // The tools use the value as written, so a trimmed copy could name another place.
    if (value !== value.trim()) {
      return outside(argName, 'starts or ends with a blank; remove it');
    }
    if (hasParentSegment(value)) {
      return outside(argName, `${value} ${PARENT_SEGMENT_REASON}`);
    }
    const isAbsolute = path.isAbsolute(value);
    if (!isAbsolute && argName !== 'taskFolder') {
      return outside(
        argName,
        `${value} is a relative path; use an absolute path inside the child worktree`,
      );
    }
    try {
      const root = fs.realpathSync(lexicalRoot);
      // Some consumers resolve ".." as plain text, others follow links first.
      // Both results must stay inside the worktree.
      const lexicalTarget = path.resolve(lexicalLaneDirectory, value);
      const target = resolveThroughLinks(laneDirectory, value);
      if (
        !(
          isInside(lexicalRoot, lexicalTarget) || isInside(root, lexicalTarget)
        ) ||
        !isInside(root, target)
      ) {
        return outside(argName, `${value} is outside the child worktree`);
      }
      if (argName === 'workingDirectory') {
        laneDirectory = target;
        lexicalLaneDirectory = lexicalTarget;
      }
    } catch (error: unknown) {
      return outside(
        argName,
        `could not be checked (${
          error instanceof Error ? error.message : String(error)
        })`,
      );
    }
  }
  return { inside: true };
}

export const PROTECTED_SETTINGS_REFUSAL =
  'holds permission, tool or git settings; only a parent session without limits may change it';

const PROTECTED_DIRECTORIES: ReadonlySet<string> = new Set([
  '.claude', '.git', '.codex', '.cursor', '.gemini', '.opencode', '.pi', '.grok', '.kimi',
  '.antigravity', '.agents', '.copilot', '.husky', '.githooks', '.vscode',
]);
const PROTECTED_FILES: ReadonlySet<string> = new Set([
  '.mcp.json', '.claude.json', '.gitmodules', '.gitattributes', 'opencode.json', 'opencode.jsonc',
  '.npmrc',
]);

// A Windows 8.3 short name, such as GIT~1 or PROGRA~1.TXT.
const SHORT_NAME = /^[^~]{1,6}~\d+(\.[^.]{0,3})?$/;

const squash = (name: string): string => name.replace(/[. ]/g, '');

const PROTECTED_SQUASHED: readonly string[] = [
  ...PROTECTED_DIRECTORIES,
  ...PROTECTED_FILES,
].map(squash);

/** Could this segment be the 8.3 short name of a protected entry? */
function aliasesProtectedName(segment: string): boolean {
  if (!SHORT_NAME.test(segment)) {
    return false;
  }
  const prefix = squash(segment.slice(0, segment.indexOf('~')));
  return PROTECTED_SQUASHED.some((name) => name.startsWith(prefix));
}

/**
 * Does a path, relative to the worktree, name a file that holds permission
 * rules, tool servers, hooks or git settings? Names compare without case, at
 * any depth. A `.git` entry is a directory or a file that points to one.
 *
 * Windows spellings of the same entry are refused too: trailing dots or
 * spaces (`.git.`), a colon after the drive prefix (`.git::$INDEX_ALLOCATION`,
 * `name:stream`) and 8.3 short names that could alias a protected name
 * (`GIT~1`). Both separators are accepted.
 */
export function isProtectedSettingsPath(relative: string): boolean {
  const raw = relative.split(/[\\/]+/).filter((part) => part.length > 0);
  const segments = raw.map((part) => {
    const lower = part.toLowerCase();
    return lower === '.' || lower === '..' ? lower : lower.replace(/[. ]+$/, '');
  });
  return segments.some((part, index) => {
    const original = raw[index];
    if (original.includes(':') && !(index === 0 && /^[a-z]:$/i.test(original))) {
      return true;
    }
    return (
      PROTECTED_DIRECTORIES.has(part) ||
      (index === segments.length - 1 && PROTECTED_FILES.has(part)) ||
      aliasesProtectedName(part)
    );
  });
}

/**
 * Check that a file target stays inside the writable root after symbolic
 * links are followed. The root itself is not a file target. Any failure
 * fails closed. The caller runs its own lexical check first.
 */
export function checkPhysicalWriteTarget(
  writableRoot: string,
  target: string,
  protectSettings = false,
): PathArgCheck {
  try {
    if (hasParentSegment(target)) {
      return { inside: false, reason: `the target ${target} ${PARENT_SEGMENT_REASON}` };
    }
    const lexicalRoot = path.resolve(writableRoot);
    // A root that does not exist has no links; resolve it like any path.
    const root = resolveThroughLinks(path.parse(lexicalRoot).root, lexicalRoot);
    const resolved = resolveThroughLinks(lexicalRoot, target);
    const relative = path.relative(root, resolved);
    if (protectSettings && relative.length > 0 && isProtectedSettingsPath(relative)) {
      return { inside: false, reason: `the target ${target} ${PROTECTED_SETTINGS_REFUSAL}` };
    }
    return relative.length > 0 && isInside(root, resolved)
      ? { inside: true }
      : { inside: false, reason: `the target ${target} is outside the writable root` };
  } catch (error: unknown) {
    return {
      inside: false,
      reason: `the target could not be checked (${
        error instanceof Error ? error.message : String(error)
      })`,
    };
  }
}
