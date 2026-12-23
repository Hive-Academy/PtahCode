/**
 * The file-system source reader (batch B5a).
 *
 * Reads a folder or a local repository from disk. It is the pipeline's only
 * contact with the file system, which is what lets every other stage be tested
 * without a temporary directory.
 *
 * Three guard rails, because this walks a path the user chose:
 *
 *  - **No symlink traversal.** A symlinked directory is skipped. A documents
 *    folder is not a place to follow links out of, and a repository with a link
 *    to `/` would otherwise walk the machine.
 *  - **A file-size ceiling.** A single enormous file is skipped with its path
 *    reported, rather than read into memory.
 *  - **No whole-repository buffer.** The walk returns paths. The consumer reads
 *    each file when it needs it, so memory holds one file at a time.
 *  - **`.git` and dependency directories are never walked.** They carry no
 *    prose and would dominate every count.
 */
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { KnowledgeSourceRow } from '../store/knowledge.store';
import {
  FILE_UNSTABLE,
  type DiscoveredFile,
  type KnowledgeSourceReader,
} from './knowledge-pipeline';

/** Files above this are skipped. 4 MiB of prose is already a large document. */
export const MAX_SOURCE_FILE_BYTES = 4 * 1024 * 1024;

/** Never walked, in any source kind. */
export const SKIPPED_DIRECTORIES: ReadonlySet<string> = new Set([
  '.git',
  '.hg',
  '.svn',
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.nx',
  '.angular',
  '.venv',
  '__pycache__',
]);

const DOCUMENT_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md',
  '.markdown',
  '.html',
  '.htm',
  '.xhtml',
]);

/**
 * Repository text worth ingesting. Deliberately a list, not "everything that
 * is not binary": a lock file or a minified bundle is text and is useless as
 * knowledge.
 */
const REPOSITORY_EXTENSIONS: ReadonlySet<string> = new Set([
  '.md',
  '.markdown',
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.py',
  '.go',
  '.rs',
  '.java',
  '.kt',
  '.cs',
  '.rb',
  '.php',
  '.cpp',
  '.c',
  '.h',
  '.hpp',
  '.sql',
  '.sh',
  '.yaml',
  '.yml',
  '.toml',
]);

const SKIPPED_FILES: ReadonlySet<string> = new Set([
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'cargo.lock',
  'poetry.lock',
]);

export interface FsReaderReport {
  /** Files skipped for being too large, with their size. */
  readonly oversized: readonly {
    readonly relativePath: string;
    readonly bytes: number;
  }[];
  readonly skippedSymlinks: readonly string[];
}

/** True when the name is a link, also one that points nowhere; false when it is gone. */
async function isLinkEntry(absolute: string): Promise<boolean> {
  return fs.lstat(absolute).then(
    (stat) => stat.isSymbolicLink(),
    (error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw error;
    },
  );
}

/**
 * The real path that a discovered file must still have. `realRoot` is the real
 * path of the source root when the walk began, so a root link that points
 * somewhere else later does not move the source.
 */
function expectedPath(realRoot: string, relativePath: string): string {
  return path.join(realRoot, ...relativePath.split('/'));
}

type FileHandle = Awaited<ReturnType<typeof fs.open>>;

/** A tries-left count for a name that a save replaced while it opened. */
const OPEN_ATTEMPTS = 3;

/**
 * Opens the file that a discovered path names now, or returns `null` and
 * reports a replacement by a link. The file opens by its real path, without
 * following a link in the last name. The opened file must be the regular file
 * that the real path names after the open, and the real path must not have
 * changed by then. This covers a link that replaced a folder or the file, and
 * the systems where the open flag does nothing. A save that replaced the file
 * by a new regular file (rename over the name) is not a link: the open starts
 * again, a few times. A folder swap in the very short time after the last
 * check cannot be detected without a folder handle.
 */
async function openChecked(
  realRoot: string,
  absolute: string,
  relativePath: string,
  skippedSymlinks: string[],
): Promise<FileHandle | typeof FILE_UNSTABLE | null> {
  const expected = expectedPath(realRoot, relativePath);
  for (let attempt = 1; attempt <= OPEN_ATTEMPTS; attempt++) {
    let real: string;
    try {
      real = await fs.realpath(absolute);
    } catch (error: unknown) {
      // A link that points nowhere is a replacement; a missing name is a delete.
      if (
        (error as NodeJS.ErrnoException).code === 'ENOENT' &&
        (await isLinkEntry(absolute))
      ) {
        skippedSymlinks.push(relativePath);
        return null;
      }
      throw error;
    }
    if (real !== expected) {
      skippedSymlinks.push(relativePath);
      return null;
    }
    const handle = await fs.open(
      expected,
      // O_NONBLOCK: a pipe that replaced the file must not block the open.
      // It has no effect on a regular file.
      fs.constants.O_RDONLY |
        (fs.constants.O_NOFOLLOW ?? 0) |
        (fs.constants.O_NONBLOCK ?? 0),
    );
    let verdict: 'same' | 'saved' | 'link';
    try {
      const opened = await handle.stat({ bigint: true });
      const named = await fs.lstat(expected, { bigint: true });
      const sameFile =
        opened.dev === named.dev &&
        (opened.ino === named.ino || opened.ino === 0n || named.ino === 0n);
      if (!opened.isFile() || !named.isFile()) verdict = 'link';
      else verdict = sameFile ? 'same' : 'saved';
      if (verdict === 'same' && (await fs.realpath(absolute)) !== expected)
        verdict = 'link';
    } catch (error: unknown) {
      await handle.close();
      throw error;
    }
    if (verdict === 'same') return handle;
    await handle.close();
    if (verdict === 'link') {
      skippedSymlinks.push(relativePath);
      return null;
    }
    // 'saved': another file took the name. Look again.
  }
  // The name kept changing: it is not stable enough to read now. The pipeline
  // keeps what it indexed for this path, and the next run reads the file. It is
  // reported with the skipped paths, so that the review screen shows it.
  skippedSymlinks.push(relativePath);
  return FILE_UNSTABLE;
}

/**
 * Reads one file, never more than the size limit. A file that grew past it
 * since the walk is added to the same oversized report and read as `null`; a
 * file that is gone is read as `null` too. A path that a link replaced since
 * the walk is read as `null` and added to the skipped links: the walk skipped
 * links, so the read must not follow one.
 */
async function readBounded(
  realRoot: string,
  absolute: string,
  relativePath: string,
  oversized: { relativePath: string; bytes: number }[],
  skippedSymlinks: string[],
): Promise<Uint8Array | typeof FILE_UNSTABLE | null> {
  let handle: FileHandle | typeof FILE_UNSTABLE | null;
  try {
    handle = await openChecked(
      realRoot,
      absolute,
      relativePath,
      skippedSymlinks,
    );
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return null;
    if (code === 'ELOOP') {
      skippedSymlinks.push(relativePath);
      return null;
    }
    throw error;
  }
  if (handle === FILE_UNSTABLE) return FILE_UNSTABLE;
  if (!handle) return null;
  try {
    // The buffer holds one byte above the limit at most, which is enough to
    // know that a file is too large. It starts at the size that the file has
    // now and grows only if the file did.
    let buffer = Buffer.allocUnsafe(
      Math.min((await handle.stat()).size, MAX_SOURCE_FILE_BYTES) + 1,
    );
    let length = 0;
    for (;;) {
      if (length === buffer.length) {
        if (buffer.length > MAX_SOURCE_FILE_BYTES) break;
        const grown = Buffer.allocUnsafe(
          Math.min(buffer.length * 2, MAX_SOURCE_FILE_BYTES + 1),
        );
        buffer.copy(grown, 0, 0, length);
        buffer = grown;
      }
      const { bytesRead } = await handle.read(
        buffer,
        length,
        buffer.length - length,
        length,
      );
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > MAX_SOURCE_FILE_BYTES) {
      oversized.push({ relativePath, bytes: (await handle.stat()).size });
      return null;
    }
    return buffer.subarray(0, length);
  } finally {
    await handle.close();
  }
}

export class FsKnowledgeSourceReader implements KnowledgeSourceReader {
  private readonly reports = new Map<string, FsReaderReport>();

  /** What the last walk of a source skipped, for the review screen. */
  report(sourceId: string): FsReaderReport {
    return this.reports.get(sourceId) ?? { oversized: [], skippedSymlinks: [] };
  }

  async walk(source: KnowledgeSourceRow): Promise<readonly DiscoveredFile[]> {
    const wanted =
      source.kind === 'local-repo'
        ? REPOSITORY_EXTENSIONS
        : DOCUMENT_EXTENSIONS;
    const found: DiscoveredFile[] = [];
    const realRoot = await fs.realpath(source.rootPath);
    const oversized: { relativePath: string; bytes: number }[] = [];
    const skippedSymlinks: string[] = [];

    const walkDir = async (absolute: string): Promise<void> => {
      const entries = await fs.readdir(absolute, { withFileTypes: true });
      // Sorted, so a re-run produces the same order and the same chunk ords.
      entries.sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        const child = path.join(absolute, entry.name);
        const relative = path
          .relative(source.rootPath, child)
          .split(path.sep)
          .join('/');
        if (entry.isSymbolicLink()) {
          skippedSymlinks.push(relative);
          continue;
        }
        if (entry.isDirectory()) {
          if (SKIPPED_DIRECTORIES.has(entry.name)) continue;
          await walkDir(child);
          continue;
        }
        if (!entry.isFile()) continue;
        if (SKIPPED_FILES.has(entry.name.toLowerCase())) continue;
        if (!wanted.has(path.extname(entry.name).toLowerCase())) continue;

        const stat = await fs.stat(child);
        if (stat.size > MAX_SOURCE_FILE_BYTES) {
          oversized.push({ relativePath: relative, bytes: stat.size });
          continue;
        }
        // The path only. The pipeline reads one file at a time, so a large
        // repository is never held in memory as a whole. The size is checked
        // again at the read: a file can grow between the walk and the read.
        found.push({
          relativePath: relative,
          read: () =>
            readBounded(realRoot, child, relative, oversized, skippedSymlinks),
        });
      }
    };

    await walkDir(source.rootPath);
    this.reports.set(source.id, { oversized, skippedSymlinks });
    return found;
  }

  /**
   * The repository `HEAD`, read from `.git` without running git.
   *
   * Spawning `git` would need a binary that may be absent and a process the
   * ingestion path has no other reason to start. `HEAD` plus one ref file is
   * enough for the stale-link check, and an unreadable `.git` resolves to
   * `null`, which the caller treats as "commit unknown" rather than an error.
   */
  async headCommit(source: KnowledgeSourceRow): Promise<string | null> {
    if (source.kind !== 'local-repo') return null;
    try {
      const head = (
        await fs.readFile(path.join(source.rootPath, '.git', 'HEAD'), 'utf8')
      ).trim();
      const ref = /^ref:\s*(.+)$/.exec(head);
      if (!ref) return /^[0-9a-f]{40}$/i.test(head) ? head : null;
      const resolved = (
        await fs.readFile(path.join(source.rootPath, '.git', ref[1]), 'utf8')
      ).trim();
      return /^[0-9a-f]{40}$/i.test(resolved) ? resolved : null;
    } catch {
      // degradation-audit: optional-capability - a repository whose HEAD
      // cannot be read is prepared without a commit revision. Code citations
      // then carry no commit, which the citation renderer handles, and the
      // alternative is refusing to prepare the repository at all.
      return null;
    }
  }
}
