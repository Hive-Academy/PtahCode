import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, readFile, readlink, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { withGitHostOptions } from '@ptah-extension/platform-core';

const sha = /^[0-9a-f]{40}$/;
const maxBytes = 32 * 1024 * 1024;
// Headroom for a filesystem mtime clock lagging the process clock by a few
// milliseconds, not for a file genuinely written moments before the run.
// Must only ever widen the window (more unknown, never more known).
const fineToleranceMs = 20;
// A filesystem that stores only whole seconds can report an mtime up to a
// second earlier than the true write time; 20 ms would miss that entirely.
const coarseToleranceMs = 1000;

function toleranceFor(mtimeMs: number): number {
  return mtimeMs % 1000 === 0 ? coarseToleranceMs : fineToleranceMs;
}

// execFile already rejects on a non-zero exit code. A warning on stderr
// (e.g. a rename-detection limit) is not a failed capture: judge success by
// exit code alone, never by whether stderr is non-empty.
//
// promisify(execFile) is built here, at the call site, not at module load: a
// caller that mocks node:child_process without exporting execFile (e.g. a
// spec exercising an unrelated module that merely imports this file
// transitively) must not crash on require() before any test even runs.
async function git(cwd: string, args: string[]): Promise<string> {
  const { stdout } = await promisify(execFile)('git', withGitHostOptions(['--no-optional-locks', ...args]), {
    cwd, windowsHide: true, timeout: 10000, maxBuffer: maxBytes, encoding: 'buffer',
  });
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(stdout);
}

function fields(output: string): string[] {
  if (!output) return [];
  if (!output.endsWith('\0')) throw new Error('Truncated Git output');
  return output.slice(0, -1).split('\0');
}

function safePath(path: string): string {
  if (!path || path.length > 4096 || /^[A-Za-z]:/.test(path) ||
    path.split(/[/\\]/).some(part => !part || part === '..' || part === '.')) {
    throw new Error('Invalid Git path');
  }
  return path;
}

interface FileState {
  // Absent map entry means equal to the pinned base. A deletion is a real entry.
  readonly hash: string | null;
  readonly lines: number | null;
  readonly lineHashes?: readonly string[];
  // Last-modified time of the entry: the file's own mtime, or for a
  // deletion, its containing directory's. Null only when neither stat
  // could be read.
  readonly mtimeMs: number | null;
}

// Keep only digests, never the contents of dirty files. Bound both memory
// and edit-distance work. A binary or oversized pair has no known line count.
function lineHashes(bytes: Buffer): string[] | undefined {
  if (bytes.length > 256 * 1024 || bytes.includes(0)) return undefined;
  const hashes: string[] = [];
  for (let at = 0; at < bytes.length;) {
    if (hashes.length >= 4096) return undefined;
    const newline = bytes.indexOf(10, at);
    const next = newline < 0 ? bytes.length : newline + 1;
    hashes.push(createHash('sha256').update(bytes.subarray(at, next)).digest('base64'));
    at = next;
  }
  return hashes;
}

function changedLines(before: FileState, after: FileState): number | null {
  const a = before.hash === null ? [] : before.lineHashes;
  const b = after.hash === null ? [] : after.lineHashes;
  if (!a || !b) return null;
  let first = 0;
  let left = a.length;
  let right = b.length;
  while (first < left && first < right && a[first] === b[first]) first++;
  while (left > first && right > first && a[left - 1] === b[right - 1]) {
    left--;
    right--;
  }
  if ((left - first) * (right - first) > 1_000_000) return null;
  // Insertions + deletions = total unmatched lines after a longest common subsequence.
  const common = new Uint16Array(right - first + 1);
  for (let i = first; i < left; i++) {
    let diagonal = 0;
    for (let j = first; j < right; j++) {
      const k = j - first + 1;
      const previous = common[k];
      common[k] = a[i] === b[j] ? diagonal + 1 : Math.max(previous, common[k - 1]);
      diagonal = previous;
    }
  }
  return left + right - 2 * (first + common[right - first]);
}

interface Snapshot {
  readonly root: string;
  readonly baseSha: string;
  readonly files: ReadonlyMap<string, FileState>;
  // A listed path was gone when it was read. At the start of a run this means
  // another writer was active while the baseline was read, so the baseline
  // cannot be cleared; at the end it needs no marker.
  readonly gone: boolean;
}

export interface WorktreeChanges {
  readonly source: 'git' | null;
  readonly paths: string[] | null;
  readonly filesChanged: number | null;
  readonly linesChanged: number | null;
}

const unknown: WorktreeChanges = {
  source: null, paths: null, filesChanged: null, linesChanged: null,
};

async function fileState(root: string, path: string, lines?: number | null): Promise<FileState> {
  const file = join(root, path);
  if (await realpath(dirname(file)) !== dirname(file)) throw new Error('Indirect Git path');
  const stat = await lstat(file);
  if ((!stat.isFile() && !stat.isSymbolicLink()) || stat.size > maxBytes) {
    throw new Error('Unsupported worktree entry');
  }
  const bytes = stat.isSymbolicLink() ? await readlink(file, { encoding: 'buffer' }) : await readFile(file);
  const hash = createHash('sha256').update(String(stat.mode & 0o170100)).update(bytes).digest('hex');
  if (lines !== undefined) return { hash, lines, lineHashes: lineHashes(bytes), mtimeMs: stat.mtimeMs };
  if (bytes.includes(0)) return { hash, lines: null, mtimeMs: stat.mtimeMs };
  let count = 0;
  for (const byte of bytes) if (byte === 10) count++;
  if (bytes.length && bytes[bytes.length - 1] !== 10) count++;
  return { hash, lines: count, lineHashes: lineHashes(bytes), mtimeMs: stat.mtimeMs };
}

// A path that Git listed can be gone by the time it is read: another writer
// in the same worktree (a temporary file that is renamed, an editor swap file)
// removed it in between. That is a fact about the worktree, not a failed
// capture; any other read error still is one.
function isGone(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

// A deleted path has no mtime of its own: its containing directory's mtime
// is the closest available signal for when the deletion happened.
async function deletionMtime(root: string, path: string): Promise<number | null> {
  try {
    return (await lstat(join(root, dirname(path)))).mtimeMs;
  } catch {
    // degradation-audit: optional-capability — an unreadable directory makes the deletion's timing unknown, never safe to assume as settled.
    return null;
  }
}

/**
 * Extend GitChangeSetNumstatReader's diff + ls-files strategy to discover
 * paths. Its supplied-path API resolves HEAD anew and tolerates partial reads,
 * neither of which is safe for attribution. Never write the index or objects.
 */
export class WorktreeChangeTracker {
  async head(cwd: string): Promise<string | null> {
    try {
      const value = (await git(cwd, ['rev-parse', '--verify', 'HEAD'])).trim();
      return sha.test(value) ? value : null;
    } catch {
      // degradation-audit: optional-capability — head_sha is best-effort telemetry; an unreadable HEAD is unknown, never guessed.
      return null;
    }
  }

  /** Use the remote default branch, never the feature branch's tracking tip. */
  async baseCommit(cwd: string, headSha: string | null): Promise<string | null> {
    if (!headSha || !sha.test(headSha)) return null;
    try {
      const remoteHead = (await git(cwd, [
        'for-each-ref', '--format=%(symref)', 'refs/remotes/origin/HEAD',
      ])).trim();
      const baseRef = remoteHead || 'refs/remotes/origin/main';
      if (!baseRef.startsWith('refs/remotes/origin/')) return null;
      const base = (await git(cwd, ['merge-base', '--all', headSha, baseRef])).trim();
      // base_commit and head_sha are different facts and may legitimately hold the same SHA
      // (the run started on the default branch's own tip): do not discard a known value.
      return sha.test(base) ? base : null;
    } catch {
      // degradation-audit: optional-capability — base_commit is best-effort telemetry; an unreadable remote ref is unknown, never guessed.
      return null;
    }
  }

  async snapshot(cwd: string, baseSha: string | null): Promise<Snapshot | null> {
    if (!baseSha || !sha.test(baseSha)) return null;
    try {
      const root = await realpath((await git(cwd, ['rev-parse', '--show-toplevel'])).replace(/\n$/, ''));
      const raw = fields(await git(root, [
        'diff', '--no-ext-diff', '--no-textconv', '--raw', '--numstat', '-z',
        '--find-renames', '--ignore-submodules=none', '--end-of-options', baseSha, '--',
      ]));
      const untracked = fields(await git(root, ['ls-files', '-z', '--others', '--exclude-standard', '--full-name']));
      const deleted = new Set<string>();
      // Paths that are not in the base (added, or the new side of a rename).
      const notInBase = new Set<string>();
      const files = new Map<string, FileState>();
      let gone = false;
      let cursor = 0;
      let expected = 0;
      while (raw[cursor]?.startsWith(':')) {
        const status = raw[cursor++].split(' ').pop() ?? '';
        const path = safePath(raw[cursor++]);
        if (status === 'D') deleted.add(path);
        else if (status.startsWith('R')) notInBase.add(safePath(raw[cursor++]));
        else if (status === 'A') notInBase.add(path);
        else if (!['M', 'T'].includes(status)) return null;
        expected++;
      }
      while (cursor < raw.length) {
        const match = /^(\d+|-)\t(\d+|-)\t(.*)$/s.exec(raw[cursor++]);
        if (!match) return null;
        const lines = match[1] === '-' || match[2] === '-' ? null : Number(match[1]) + Number(match[2]);
        let path = match[3];
        if (!path) {
          // Rename numstat carries old and new names separately. Count the edit once.
          const oldPath = safePath(raw[cursor++]);
          files.set(oldPath, { hash: null, lines: 0, mtimeMs: await deletionMtime(root, oldPath) });
          path = raw[cursor++];
        }
        safePath(path);
        if (deleted.has(path)) {
          files.set(path, { hash: null, lines, mtimeMs: await deletionMtime(root, path) });
        } else {
          try {
            files.set(path, await fileState(root, path, lines));
          } catch (error: unknown) {
            if (!isGone(error)) throw error;
            gone = true;
            // Listed as changed, then removed. A path of the base is a
            // deletion now; a path that was never in the base left nothing.
            if (!notInBase.has(path)) {
              files.set(path, { hash: null, lines, mtimeMs: await deletionMtime(root, path) });
            }
          }
        }
        expected--;
      }
      if (expected !== 0) return null;
      for (const path of untracked) {
        safePath(path);
        try {
          files.set(path, await fileState(root, path));
        } catch (error: unknown) {
          // Listed, then removed before it was read: it left no change behind.
          if (!isGone(error)) throw error;
          gone = true;
        }
      }
      return { root, baseSha, files, gone };
    } catch {
      // degradation-audit: optional-capability — partial captures cannot establish ownership; never log repository paths.
      return null;
    }
  }

  diff(
    start: Snapshot | null,
    end: Snapshot | null,
    baseline: { readonly startedAtMs: number },
  ): WorktreeChanges {
    if (!start || !end || start.baseSha !== end.baseSha || start.root !== end.root) return unknown;
    // A path that vanished while the baseline was read: a writer was active
    // then, and its next write cannot be told from this run's.
    if (start.gone) return unknown;
    // Admission can start writing before this run's own baseline finishes
    // reading the worktree, so a race-window edit already looks like
    // pre-run state there. Read from the baseline's own files, never from
    // the end snapshot: an end-of-run mtime shows only the last write and
    // would hide an earlier edit that landed inside the race window and
    // was then edited again, or reverted, later (both stay fully observed
    // and known once the baseline has actually been read). A path the
    // baseline never recorded cannot have raced it. A missing mtime (a
    // path the run deleted before the baseline could read it, whose
    // directory stat also failed) cannot be cleared either way.
    for (const state of start.files.values()) {
      const mtime = state.mtimeMs;
      if (mtime === null || mtime >= baseline.startedAtMs - toleranceFor(mtime)) {
        return unknown;
      }
    }
    const paths: string[] = [];
    let linesChanged: number | null = 0;
    for (const path of new Set([...start.files.keys(), ...end.files.keys()])) {
      const before = start.files.get(path);
      const after = end.files.get(path);
      if (before?.hash === after?.hash) continue;
      paths.push(path);
      // Two different dirty versions have no exact pairwise numstat against the base.
      const lines = before && after ? changedLines(before, after) : (before ?? after)?.lines;
      if (lines == null) linesChanged = null;
      else if (linesChanged !== null) linesChanged += lines;
    }
    return { source: 'git', paths: paths.sort(), filesChanged: paths.length, linesChanged };
  }
}
