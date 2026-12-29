import * as fs from 'node:fs/promises';
import path from 'node:path';

export type WriteExemption =
  'task-docs' | 'scratch' | 'handoff' | 'outside-repository' | 'conflict';

export interface ResolvedWriteTarget {
  readonly path: string;
  readonly exemption: WriteExemption | null;
}

/**
 * PATH_MAX on Linux. A longer path is not parsed or resolved, because node
 * normalizes a long path in square time.
 */
export const MAX_PATH_LENGTH = 4096;
const MAX_CONFLICT_BYTES = 2 * 1024 * 1024;
const MAX_LINE_COUNT_BYTES = 1024 * 1024;
const MAX_SYMLINK_HOPS = 40;

interface GitContext {
  readonly root: string;
  readonly commonDir: string;
}

export function normalizeGitBashPath(
  inputPath: string,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32') return inputPath;
  return inputPath.replace(/^\/([a-zA-Z])(?:\/|$)/, '$1:/');
}

function normalizeSeparators(p: string): string {
  const forward = p.replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? forward.toLowerCase() : forward;
}

function isInsideDir(
  candidatePath: string,
  dirPath: string,
  allowEqual = false,
): boolean {
  const rel = path.relative(dirPath, candidatePath);
  if (rel === '') return allowEqual;
  if (path.isAbsolute(rel)) return false;
  const normRel = rel.replace(/\\/g, '/');
  return normRel !== '..' && !normRel.startsWith('../');
}

/**
 * Resolves a possibly-new path through symlinks (including dangling symlinks)
 * by resolving the deepest existing ancestor with realpath and re-attaching
 * any non-existent trailing segments.
 */
async function resolveRealPath(
  absPath: string,
  hopsRemaining = MAX_SYMLINK_HOPS,
): Promise<string> {
  const normalized = path.normalize(absPath);
  const tail: string[] = [];
  let current = normalized;

  while (true) {
    try {
      const realBase = await fs.realpath(current);
      return tail.length === 0
        ? realBase
        : path.join(realBase, ...tail.reverse());
    } catch {
      // Check if `current` is a dangling symlink so escapes via broken links are still caught.
      try {
        const lstat = await fs.lstat(current);
        if (lstat.isSymbolicLink() && hopsRemaining > 0) {
          const linkTarget = await fs.readlink(current);
          const resolvedLink = path.resolve(path.dirname(current), linkTarget);
          const next =
            tail.length === 0
              ? resolvedLink
              : path.join(resolvedLink, ...tail.reverse());
          return resolveRealPath(next, hopsRemaining - 1);
        }
      } catch {
        // Ancestor does not exist yet; continue walking up.
      }
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return normalized;
    }
    tail.push(path.basename(current));
    current = parent;
  }
}

async function readGitDirPointer(dotGitFile: string): Promise<string | null> {
  try {
    const content = await fs.readFile(dotGitFile, 'utf8');
    for (const rawLine of content.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.toLowerCase().startsWith('gitdir:')) {
        const pointer = line.slice('gitdir:'.length).trim();
        return pointer.length > 0 ? pointer : null;
      }
    }
    return null;
  } catch {
    // degradation-audit: optional-capability - no readable git pointer means no
    // linked worktree; the caller uses the session root.
    return null;
  }
}

async function readCommonDirFromWorktreeGitDir(
  absGitDir: string,
): Promise<string> {
  const commonDirFile = path.join(absGitDir, 'commondir');
  try {
    const raw = (await fs.readFile(commonDirFile, 'utf8')).trim();
    if (raw.length > 0) {
      return resolveRealPath(path.resolve(absGitDir, raw));
    }
  } catch {
    // Not a linked worktree gitdir or no commondir file; gitdir itself is common.
  }
  return absGitDir;
}

async function findGitContext(startDir: string): Promise<GitContext | null> {
  let current = path.normalize(startDir);
  while (true) {
    const dotGit = path.join(current, '.git');
    try {
      const stat = await fs.stat(dotGit);
      if (stat.isDirectory()) {
        const realRoot = await resolveRealPath(current);
        const realCommon = await resolveRealPath(dotGit);
        return { root: realRoot, commonDir: realCommon };
      }
      if (stat.isFile()) {
        const pointer = await readGitDirPointer(dotGit);
        if (pointer !== null) {
          const absGitDir = await resolveRealPath(
            path.resolve(current, pointer),
          );
          const commonDir = await readCommonDirFromWorktreeGitDir(absGitDir);
          const realRoot = await resolveRealPath(current);
          return { root: realRoot, commonDir };
        }
      }
    } catch {
      // No .git at this level; walk up.
    }

    const parent = path.dirname(current);
    if (parent === current) {
      return null;
    }
    current = parent;
  }
}

async function hasConflictMarkers(filePath: string): Promise<boolean> {
  let handle: fs.FileHandle | null = null;
  try {
    // Stat first so opening a FIFO or special device cannot block the host process.
    const stat = await fs.stat(filePath);
    if (!stat.isFile()) return false;
    const readSize = Math.min(stat.size, MAX_CONFLICT_BYTES);
    if (readSize <= 0) return false;

    handle = await fs.open(filePath, 'r');
    const buffer = Buffer.allocUnsafe(readSize);
    const { bytesRead } = await handle.read(buffer, 0, readSize, 0);
    if (bytesRead === 0) return false;
    const text = buffer.toString('utf8', 0, bytesRead);

    let hasStart = false;
    let hasEnd = false;
    let lineStart = 0;

    while (lineStart <= text.length) {
      const nlIdx = text.indexOf('\n', lineStart);
      const lineEnd = nlIdx === -1 ? text.length : nlIdx;
      const line = text.slice(lineStart, lineEnd);

      if (line.startsWith('<<<<<<< ')) {
        hasStart = true;
      } else if (line.startsWith('>>>>>>> ')) {
        hasEnd = true;
      }
      if (hasStart && hasEnd) {
        return true;
      }
      if (nlIdx === -1) break;
      lineStart = nlIdx + 1;
    }
    return false;
  } catch {
    // degradation-audit: optional-capability - a new or unreadable file has no
    // conflict markers.
    return false;
  } finally {
    if (handle !== null) {
      // degradation-audit: optional-capability - the file was only read.
      await handle.close().catch(() => undefined);
    }
  }
}

export async function resolveWriteTarget(
  target: string,
  cwd: string,
  sessionRoot: string,
): Promise<ResolvedWriteTarget> {
  const normTarget = normalizeGitBashPath(target);
  const normCwd = normalizeGitBashPath(cwd);
  const normSessionRoot = normalizeGitBashPath(sessionRoot);

  const [resolvedTarget, resolvedSessionRoot] = await Promise.all([
    resolveRealPath(path.resolve(normCwd, normTarget)),
    resolveRealPath(path.resolve(normSessionRoot)),
  ]);

  const [sessionGit, targetGit] = await Promise.all([
    findGitContext(resolvedSessionRoot),
    findGitContext(resolvedTarget),
  ]);

  let repoRoot: string;
  if (sessionGit !== null) {
    if (
      targetGit === null ||
      normalizeSeparators(targetGit.commonDir) !==
        normalizeSeparators(sessionGit.commonDir)
    ) {
      return { path: resolvedTarget, exemption: 'outside-repository' };
    }
    repoRoot = targetGit.root;
  } else {
    if (!isInsideDir(resolvedTarget, resolvedSessionRoot, true)) {
      return { path: resolvedTarget, exemption: 'outside-repository' };
    }
    repoRoot = targetGit?.root ?? resolvedSessionRoot;
  }

  const specsDir = path.join(repoRoot, '.ptah', 'specs');
  if (isInsideDir(resolvedTarget, specsDir, true)) {
    return { path: resolvedTarget, exemption: 'task-docs' };
  }

  const tmpDir = path.join(repoRoot, '.ptah', 'tmp');
  if (isInsideDir(resolvedTarget, tmpDir, true)) {
    return { path: resolvedTarget, exemption: 'scratch' };
  }

  if (path.basename(resolvedTarget) === 'HANDOFF.md') {
    return { path: resolvedTarget, exemption: 'handoff' };
  }

  if (await hasConflictMarkers(resolvedTarget)) {
    return { path: resolvedTarget, exemption: 'conflict' };
  }

  return { path: resolvedTarget, exemption: null };
}

export async function countFileLines(filePath: string): Promise<number | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size > MAX_LINE_COUNT_BYTES) {
      return null;
    }
    const content = await fs.readFile(filePath, 'utf8');
    if (content.length === 0) return 0;

    let lines = 0;
    for (let i = 0; i < content.length; i++) {
      if (content.charCodeAt(i) === 10) {
        lines++;
      }
    }
    if (content.charCodeAt(content.length - 1) !== 10) {
      lines++;
    }
    return lines;
  } catch {
    // degradation-audit: optional-capability - the caller uses its default count.
    return null;
  }
}
