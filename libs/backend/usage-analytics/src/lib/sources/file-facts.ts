import * as fs from 'node:fs/promises';
import { createReadStream, type Stats } from 'node:fs';
import * as readline from 'node:readline';
import { worktreePathKey } from '@ptah-extension/persistence-sqlite';
import type { UsageContribution } from '../usage-source.types';

const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_LINE_BYTES = 1024 * 1024;
const OVERSIZED_HEAD_CHARS = 1024;
const MAX_ENTRIES = 4000;
const MAX_CACHED_FACTS = 100_000;

export interface ParsedFile {
  facts: UsageContribution[];
  malformed: number;
  partial: boolean;
}

/** Cache complete file projections; identity changes when a file is appended or replaced. */
export class FileFactsCache<T extends ParsedFile = ParsedFile> {
  private readonly entries = new Map<string, T>();
  private factCount = 0;

  /** `marker` is text that a parser must still see when it is past the head of an oversized line. */
  async read(
    file: string,
    parse: (lines: AsyncIterable<string>, mtimeMs: number) => Promise<T>,
    signal?: AbortSignal,
    marker?: RegExp,
  ): Promise<T | ParsedFile> {
    const stat = await fs.stat(file);
    if (stat.size > MAX_FILE_BYTES)
      return { facts: [], malformed: 0, partial: true };
    const key = fileVersionKey(file, stat);
    const cached = this.entries.get(key);
    if (cached) return cached;
    const stream = createReadStream(file, { encoding: 'utf8' });
    const reader = readline.createInterface({
      input: stream,
      crlfDelay: Infinity,
    });
    try {
      const lines = boundedLines(reader, marker);
      const parsed = await parse(lines, stat.mtimeMs);
      if (signal?.aborted || parsed.facts.length > MAX_CACHED_FACTS)
        return parsed;
      while (
        this.entries.size >= MAX_ENTRIES ||
        this.factCount + parsed.facts.length > MAX_CACHED_FACTS
      ) {
        const oldest = this.entries.keys().next().value;
        if (oldest === undefined) break;
        this.factCount -= this.entries.get(oldest)?.facts.length ?? 0;
        this.entries.delete(oldest);
      }
      this.entries.set(key, parsed);
      this.factCount += parsed.facts.length;
      return parsed;
    } finally {
      reader.close();
      stream.destroy();
    }
  }
}

/** Identifies one file version. A replacement can keep the size and the mtime, not the inode and ctime. */
export function fileVersionKey(
  file: string,
  {
    size,
    mtimeMs,
    ctimeMs,
    dev,
    ino,
  }: Pick<Stats, 'size' | 'mtimeMs' | 'ctimeMs' | 'dev' | 'ino'>,
): string {
  return JSON.stringify([file, size, mtimeMs, ctimeMs, dev, ino]);
}

/**
 * Cuts an oversized line to its head, so a parser can still see the record type, and the first match
 * of `marker` in the whole line, without its whitespace, which has no bound. The NUL is invalid
 * anywhere in JSON, so a head that happens to be a complete record is malformed too, never a fact.
 */
async function* boundedLines(
  reader: readline.Interface,
  marker?: RegExp,
): AsyncGenerator<string> {
  for await (const line of reader) {
    if (Buffer.byteLength(line) <= MAX_LINE_BYTES) {
      yield line;
      continue;
    }
    const found = marker?.exec(line)?.[0].replace(/\s+/g, '') ?? '';
    yield `${line.slice(0, OVERSIZED_HEAD_CHARS)}\0${found}`;
  }
}

export function inRange(
  facts: readonly UsageContribution[],
  since: number,
  until: number,
): UsageContribution[] {
  return facts.filter((f) => f.timestampMs >= since && f.timestampMs < until);
}

/**
 * Whether `actual` is the requested workspace or a path inside it, compared by
 * the ledger's worktree key: Windows paths fold separators and case, POSIX
 * paths keep their case, so `/a/Repo` and `/a/repo` are different workspaces.
 */
export function workspaceMatches(
  actual: string | undefined,
  requested: string,
): boolean {
  if (!requested) return true;
  if (!actual) return false;
  const root = worktreePathKey(requested);
  const value = worktreePathKey(actual);
  return (
    value === root || value.startsWith(root.endsWith('/') ? root : `${root}/`)
  );
}
