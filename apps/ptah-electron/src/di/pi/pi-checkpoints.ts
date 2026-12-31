import { createHash, randomUUID } from 'node:crypto';
import {
  accessSync,
  closeSync,
  fchmodSync,
  constants,
  fstatSync,
  fsyncSync,
  ftruncateSync,
  lstatSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
  writeSync,
} from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { z } from 'zod';
import type { SessionRewindResult } from '@ptah-extension/shared';
import { isPrivateMode } from './pi-files';

export interface PiCheckpoint {
  tool: 'edit' | 'write';
  target: string;
  original: string | null;
  after: string;
}

const record = z.strictObject({
  user: z.string(),
  protectedTarget: z.string().optional(),
  change: z
    .strictObject({
      target: z.string(),
      before: z.string().nullable().optional(),
      beforeHash: z.string().nullable().optional(),
      afterHash: z.string(),
    })
    .optional(),
});
type Row = z.infer<typeof record>;
const digest = (value: string | Buffer) =>
  createHash('sha256').update(value).digest('hex');
const flags = constants.O_NOFOLLOW | constants.O_NONBLOCK;
/** Rewind and fork read the whole archive, so its file contents are limited. */
const ARCHIVE_BYTES = 64 * 1024 * 1024;
/** Rows without file contents may pass that limit, up to this file size. */
const MAX_ARCHIVE_BYTES = ARCHIVE_BYTES + 16 * 1024 * 1024;
/** Pi writes at most 1 MiB of text; CRLF line endings can double it. */
const TARGET_BYTES = 4 * 1024 * 1024;

function checkFile(fd: number, path: string, privateFile = false) {
  const stat = fstatSync(fd);
  const entry = lstatSync(path);
  if (
    !stat.isFile() ||
    !entry.isFile() ||
    stat.nlink !== 1 ||
    stat.ino !== entry.ino ||
    stat.dev !== entry.dev ||
    realpathSync(path) !== path ||
    (privateFile && !isPrivateMode(stat.mode))
  )
    throw new Error('Unsafe Pi file');
}

/** Hashes the open file from its start. A larger file is not from Pi. */
function targetDigest(fd: number) {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(64 * 1024);
  for (let offset = 0; ;) {
    const n = readSync(fd, chunk, 0, chunk.length, offset);
    if (!n) return hash.digest('hex');
    offset += n;
    if (offset > TARGET_BYTES) throw new Error('Pi target changed');
    hash.update(chunk.subarray(0, n));
  }
}

function read(path: string): Row[] {
  if (!lstatSync(path, { throwIfNoEntry: false })) return [];
  const fd = openSync(path, flags | constants.O_RDONLY);
  try {
    checkFile(fd, path, true);
    if (fstatSync(fd).size > MAX_ARCHIVE_BYTES)
      throw new Error('Pi checkpoint archive is too large');
    const lines = readFileSync(fd, 'utf8').split('\n');
    lines.pop(); // A crash can leave an unterminated final record.
    return lines.map((line) => {
      const { body, checksum } = JSON.parse(line);
      const row = record.parse(body);
      if (digest(JSON.stringify(row)) !== checksum)
        throw new Error('Invalid Pi checkpoint');
      return row;
    });
  } finally {
    closeSync(fd);
  }
}

function completeSize(fd: number) {
  const size = fstatSync(fd).size;
  if (size > MAX_ARCHIVE_BYTES)
    throw new Error('Pi checkpoint archive is full');
  const chunk = Buffer.allocUnsafe(8192);
  for (let end = size; end > 0;) {
    const start = Math.max(0, end - chunk.length);
    const n = readSync(fd, chunk, 0, end - start, start);
    if (n !== end - start) throw new Error('Incomplete Pi checkpoint read');
    const newline = chunk.subarray(0, n).lastIndexOf(10);
    if (newline >= 0) return start + newline + 1;
    end = start;
  }
  return 0;
}

function append(path: string, rows: Row[], exclusive = false) {
  if (!rows.length) return;
  const fd = openSync(
    path,
    flags |
      constants.O_RDWR |
      constants.O_CREAT |
      (exclusive ? constants.O_EXCL : 0),
    0o600,
  );
  try {
    checkFile(fd, path, true);
    const size = completeSize(fd);
    if (size !== fstatSync(fd).size) ftruncateSync(fd, size);
    try {
      let offset = size;
      for (const body of rows) {
        const bytes = Buffer.from(
          JSON.stringify({ body, checksum: digest(JSON.stringify(body)) }) +
            '\n',
        );
        if (offset + bytes.length > MAX_ARCHIVE_BYTES)
          throw new Error('Pi checkpoint archive is full');
        for (let sent = 0; sent < bytes.length;) {
          const written = writeSync(
            fd,
            bytes,
            sent,
            bytes.length - sent,
            offset,
          );
          if (!written) throw new Error('Incomplete Pi checkpoint');
          sent += written;
          offset += written;
        }
      }
      fsyncSync(fd);
    } catch (error) {
      ftruncateSync(fd, size);
      throw error;
    }
  } finally {
    closeSync(fd);
  }
}

function spelling(target: string) {
  try {
    const canonical = realpathSync.native(target);
    return canonical.toLowerCase() === target.toLowerCase() &&
      !lstatSync(target).isSymbolicLink()
      ? canonical
      : target;
  } catch {
    // degradation-audit: reported — restore validates unresolved paths and reports failures.
    return target;
  }
}

export function recordPiCheckpoint(
  path: string,
  user: string,
  input: PiCheckpoint | { protectedTarget: string },
  seen: Set<string>,
  archiveBytes = ARCHIVE_BYTES,
) {
  if ('protectedTarget' in input) {
    append(path, [{ user, protectedTarget: input.protectedTarget }]);
    seen.add(spelling(input.protectedTarget));
    return;
  }
  const { target, original, after } = input;
  let expected = after;
  if (input.tool === 'edit' && original !== null) {
    const crlf = original.indexOf('\r\n');
    if (crlf >= 0 && original.indexOf('\n') === crlf + 1)
      expected = after.replaceAll('\n', '\r\n');
    if (original.startsWith('\uFEFF')) expected = '\uFEFF' + expected;
  }
  const key = spelling(target);
  const stored = lstatSync(path, { throwIfNoEntry: false })?.size ?? 0;
  // Without the content, the edit still runs and rewind names the file.
  const full =
    original !== null &&
    stored + Buffer.byteLength(JSON.stringify(original)) > archiveBytes;
  const snapshot =
    seen.has(key) || full
      ? { beforeHash: original === null ? null : digest(original) }
      : { before: original };
  append(path, [
    { user, change: { target, ...snapshot, afterHash: digest(expected) } },
  ]);
  seen.add(key);
}

export function copyPiCheckpoints(
  path: string,
  destination: string,
  users: Set<string>,
) {
  append(
    destination,
    read(path).filter((row) => users.has(row.user)),
    true,
  );
}

export function deletePiCheckpoints(path: string) {
  if (lstatSync(path, { throwIfNoEntry: false })) unlinkSync(path);
}

interface Plan {
  target: string;
  before: string | null;
  /**
   * Each state that Pi read or wrote. A stopped approval or an earlier rewind
   * can leave any of them on disk; another state is a change from outside.
   */
  known: Set<string | null>;
}

function replace(
  fd: number,
  target: string,
  before: string,
  expected: string,
  close: () => void,
) {
  const temp = join(dirname(target), '.pi-' + randomUUID());
  const out = openSync(temp, 'wx', 0o600);
  let committed = false;
  try {
    try {
      writeFileSync(out, before);
      fchmodSync(out, fstatSync(fd).mode & 0o777);
      fsyncSync(out);
    } finally {
      closeSync(out);
    }
    if (targetDigest(fd) !== expected) throw new Error('Pi target changed');
    checkFile(fd, target);
    close(); // Windows refuses to replace an open file.
    renameSync(temp, target);
    committed = true;
  } finally {
    if (!committed) unlinkSync(temp);
  }
}

function restore(
  root: string,
  change: Plan,
  phase: 'preview' | 'check' | 'apply',
) {
  const { target, before, known } = change;
  const rel = relative(root, target);
  if (
    !rel ||
    isAbsolute(rel) ||
    rel === '..' ||
    rel.startsWith('..' + sep) ||
    realpathSync(root) !== root
  )
    throw new Error('Unsafe Pi path');
  if (before === null && !lstatSync(target, { throwIfNoEntry: false }))
    return false;
  if (realpathSync(target) !== target) throw new Error('Unsafe Pi path');
  const fd = openSync(target, flags | constants.O_RDONLY);
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    closeSync(fd);
  };
  try {
    checkFile(fd, target);
    const current = targetDigest(fd);
    if (before !== null && current === digest(before)) return false;
    if (!known.has(current)) throw new Error('Pi target changed');
    if (phase === 'preview') return true;
    accessSync(dirname(target), constants.W_OK);
    if (!(fstatSync(fd).mode & 0o222)) throw new Error('Read-only Pi file');
    const writable = openSync(target, flags | constants.O_RDWR);
    try {
      checkFile(writable, target);
    } finally {
      closeSync(writable);
    }
    if (phase === 'check') return true;
    checkFile(fd, target);
    if (before === null) {
      if (targetDigest(fd) !== current) throw new Error('Pi target changed');
      close();
      unlinkSync(target);
    } else replace(fd, target, before, current, close);
    return true;
  } finally {
    close();
  }
}

const warning =
  'Changes made by shell commands and other tools cannot be restored.';

export function rewindPiCheckpoints(
  path: string,
  root: string,
  users: Set<string>,
  dryRun: boolean,
  approvedTargets?: readonly string[],
): SessionRewindResult & { conflict?: true } {
  const changes = new Map<string, Plan>();
  const refused = new Set<string>();
  const protectedFiles = new Set<string>();
  for (const row of read(path)) {
    if (!users.has(row.user)) continue;
    if (row.protectedTarget) {
      protectedFiles.add(spelling(row.protectedTarget));
      continue;
    }
    if (!row.change) continue; // Old shell markers.
    const { target, before, beforeHash, afterHash } = row.change;
    const key = spelling(target);
    const first = changes.get(key);
    if (first) {
      const previous =
        before === undefined
          ? beforeHash
          : before === null
            ? null
            : digest(before);
      if (previous === undefined || !first.known.has(previous)) {
        refused.add(key);
        continue;
      }
      first.known.add(afterHash);
    } else if (before !== undefined) {
      changes.set(key, {
        target: key,
        before,
        known: new Set([before === null ? null : digest(before), afterHash]),
      });
    } else refused.add(key);
  }
  for (const key of protectedFiles) {
    changes.delete(key);
    refused.delete(key);
  }
  const notices = [warning];
  if (protectedFiles.size)
    notices.unshift(
      'Files containing protected values cannot be restored: ' +
        [...protectedFiles].join(', ') +
        '.',
    );
  // Keep the execution plan bounded even if an omitted file changes after preview.
  if (approvedTargets) {
    const approved = new Set(approvedTargets.map(spelling));
    for (const key of changes.keys())
      if (!approved.has(key)) changes.delete(key);
  }
  const filesChanged: string[] = [];
  const phases = dryRun
    ? (['preview'] as const)
    : (['check', 'apply'] as const);
  for (const phase of phases) {
    for (const change of changes.values()) {
      try {
        if (restore(root, change, phase) && phase !== 'check')
          filesChanged.push(change.target);
      } catch {
        // degradation-audit: reported — identify failed paths and completed restores below.
        refused.add(change.target);
      }
    }
    if (refused.size) {
      const restored = phase === 'apply' ? filesChanged : [];
      if (restored.length)
        notices.unshift('Files restored: ' + restored.join(', ') + '.');
      notices.unshift(
        'These files changed or could not be restored: ' +
          [...refused].join(', ') +
          '.',
      );
      return {
        conflict: true,
        canRewind: false,
        filesChanged: restored,
        error: notices.join(' '),
      };
    }
  }
  return {
    canRewind: changes.size > 0,
    filesChanged,
    error: notices.join(' '),
  };
}
