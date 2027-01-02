/**
 * Audit log of desktop-control operations: one JSON line per operation in
 * `desktop-audit-YYYY-MM-DD.jsonl` (UTC date).
 *
 * Each record carries only five fixed-shape fields (UTC time, opaque session
 * label, opaque agent identifier, operation name, outcome enum). No arguments,
 * typed text, capture data, counts, or indices ever reach the file. Writing is
 * serialized per directory, uses append mode and directory-entry fsync, repairs
 * incomplete tails, anchors to a verified private directory, enforces exact
 * `07777`-masked permissions, requires workspace exclusions, and fails closed.
 */

import * as nodeFs from 'node:fs';
import * as path from 'node:path';
import type {
  DesktopAuditEntry,
  DesktopAuditOutcome,
  DesktopAuditRecord,
  DesktopAuditWriter,
  DesktopOperation,
} from '@ptah-extension/desktop-control-contracts';
import { DESKTOP_AUDIT_OUTCOMES, DESKTOP_OPERATIONS } from './operations';

export type DesktopAuditFs = Pick<
  typeof nodeFs,
  | 'mkdirSync'
  | 'openSync'
  | 'lstatSync'
  | 'fstatSync'
  | 'fchmodSync'
  | 'readSync'
  | 'writeSync'
  | 'ftruncateSync'
  | 'fsyncSync'
  | 'closeSync'
  | 'readdirSync'
  | 'unlinkSync'
>;

export interface DesktopAuditLogDeps {
  /** Must be an absolute path outside every workspace. */
  readonly logsDir: string;
  /**
   * Non-empty list of workspace/forbidden absolute root paths. Pass a function
   * when the list can change: it is read again for each append.
   */
  readonly forbiddenRoots: readonly string[] | (() => readonly string[]);
  readonly now?: () => Date;
  readonly fs?: DesktopAuditFs;
  readonly retentionDays?: number;
}

export const DEFAULT_DESKTOP_AUDIT_RETENTION_DAYS = 30;
export const MAX_DESKTOP_AUDIT_RETENTION_DAYS = 3650;

const FILE_NAME = /^desktop-audit-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const OPAQUE_LABEL_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_-]{1,63}$/;
const DAY_MS = 24 * 60 * 60 * 1000;
const TAIL_SCAN_CHUNK_BYTES = 4096;

const VALID_OPERATIONS: ReadonlySet<DesktopOperation> = new Set(
  DESKTOP_OPERATIONS,
);
const VALID_OUTCOMES: ReadonlySet<DesktopAuditOutcome> = new Set(
  DESKTOP_AUDIT_OUTCOMES,
);

const DIR_WRITE_QUEUES = new Map<string, Promise<void>>();
const PENDING_DIR_SYNCS = new Map<string, Set<string>>();

function addPendingDirSync(logsDir: string, targetDir: string): void {
  if (process.platform === 'win32') return;
  let set = PENDING_DIR_SYNCS.get(logsDir);
  if (!set) {
    set = new Set<string>();
    PENDING_DIR_SYNCS.set(logsDir, set);
  }
  set.add(targetDir);
}

function removePendingDirSync(logsDir: string, targetDir: string): void {
  const set = PENDING_DIR_SYNCS.get(logsDir);
  if (!set) return;
  set.delete(targetDir);
  if (set.size === 0) {
    PENDING_DIR_SYNCS.delete(logsDir);
  }
}

function dayOf(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function isValidUtcDay(day: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const date = Number(match[3]);
  const parsed = new Date(Date.UTC(year, month - 1, date));
  return (
    parsed.getUTCFullYear() === year &&
    parsed.getUTCMonth() === month - 1 &&
    parsed.getUTCDate() === date
  );
}

function isSubpathOrEqual(candidate: string, root: string): boolean {
  const rel = path.relative(root, candidate);
  if (rel === '') {
    return true;
  }
  const outside =
    rel === '..' || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel);
  return !outside;
}

/**
 * The path with its links resolved. A part that does not exist yet keeps its
 * name under the nearest part that does, so a log folder that is not created
 * yet is still placed. A path that cannot be resolved stays as it is.
 */
function resolvedPath(target: string): string {
  const rest: string[] = [];
  let head = target;
  for (;;) {
    try {
      return path.join(nodeFs.realpathSync(head), ...rest.reverse());
    } catch {
      // degradation-audit: optional-capability - an unresolvable part falls
      // back to the lexical path, which the check above already covers.
      const parent = path.dirname(head);
      if (parent === head) return target;
      rest.push(path.basename(head));
      head = parent;
    }
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validateLogsDir(
  logsDir: string,
  roots: DesktopAuditLogDeps['forbiddenRoots'],
): string {
  const forbiddenRoots = typeof roots === 'function' ? roots() : roots;
  if (typeof logsDir !== 'string' || logsDir.trim().length === 0) {
    throw new Error('Desktop audit logs directory must be non-empty.');
  }
  if (!path.isAbsolute(logsDir)) {
    throw new Error('Desktop audit logs directory must be an absolute path.');
  }
  const segments = logsDir.split(/[\\/]/);
  if (segments.includes('..')) {
    throw new Error('Desktop audit logs directory must not contain "..".');
  }
  if (!Array.isArray(forbiddenRoots) || forbiddenRoots.length === 0) {
    throw new Error(
      'Desktop audit forbiddenRoots must be a non-empty list of workspace paths.',
    );
  }
  const normalized = path.normalize(logsDir);
  for (const root of forbiddenRoots) {
    if (
      typeof root !== 'string' ||
      root.trim().length === 0 ||
      !path.isAbsolute(root)
    ) {
      throw new Error('Forbidden root must be an absolute path.');
    }
    const normalizedRoot = path.normalize(root);
    // A link can place either path inside the other: compare the resolved
    // paths as well as the written ones.
    if (
      isSubpathOrEqual(normalized, normalizedRoot) ||
      isSubpathOrEqual(resolvedPath(normalized), resolvedPath(normalizedRoot))
    ) {
      throw new Error(
        'Desktop audit logs directory must be outside workspaces.',
      );
    }
  }
  return normalized;
}

/**
 * Serialized, fail-closed JSONL audit writer for desktop control operations.
 * Enforces exact `0700`/`0600` POSIX modes (mask `07777`), verifies every path
 * component against symlinks and ownership, anchors opens and pruning to a
 * verified directory handle, rejects FIFOs and hard links, repairs incomplete
 * tails, syncs new directory entries and reservations before dispatch, and
 * prunes verified expired UTC log files.
 */
export class DesktopAuditLog implements DesktopAuditWriter {
  private readonly logsDir: string;
  private readonly forbiddenRoots: DesktopAuditLogDeps['forbiddenRoots'];
  private readonly now: () => Date;
  private readonly fs: DesktopAuditFs;
  private readonly retentionDays: number;
  private lastSweptDay?: string;

  constructor(deps: DesktopAuditLogDeps) {
    if (!isRecord(deps)) {
      throw new Error('DesktopAuditLogDeps is required.');
    }
    this.logsDir = validateLogsDir(deps.logsDir, deps.forbiddenRoots);
    this.forbiddenRoots = deps.forbiddenRoots;
    this.now = deps.now ?? ((): Date => new Date());
    this.fs = deps.fs ?? nodeFs;

    const retention =
      deps.retentionDays ?? DEFAULT_DESKTOP_AUDIT_RETENTION_DAYS;
    if (
      typeof retention !== 'number' ||
      !Number.isSafeInteger(retention) ||
      retention < 1 ||
      retention > MAX_DESKTOP_AUDIT_RETENTION_DAYS
    ) {
      throw new Error('Desktop audit retentionDays must be a valid integer.');
    }
    this.retentionDays = retention;
  }

  /**
   * Appends one audit record to the current UTC day's JSONL file, serialized
   * across concurrent writers for the same `logsDir`, and resolves only after
   * `fsyncSync` durability completes. Rejects on any error.
   */
  append(entry: DesktopAuditEntry): Promise<void> {
    const previous = DIR_WRITE_QUEUES.get(this.logsDir) ?? Promise.resolve();
    const next = previous
      .catch(() => {
        // degradation-audit: optional-capability - the earlier write already
        // rejected to its own caller; this only keeps the write queue running.
        return undefined;
      })
      .then(() => {
        this.appendSyncInternal(entry);
      });
    const tail = next
      .catch(() => {
        // degradation-audit: optional-capability - queue bookkeeping only; the
        // returned `next` promise still rejects to the caller of append().
        return undefined;
      })
      .finally(() => {
        if (DIR_WRITE_QUEUES.get(this.logsDir) === tail) {
          DIR_WRITE_QUEUES.delete(this.logsDir);
        }
      });
    DIR_WRITE_QUEUES.set(this.logsDir, tail);
    return next;
  }

  /**
   * Deletes verified audit files older than `days` days (UTC) and returns
   * the number of removed files. An invalid `days` value deletes nothing.
   */
  prune(days: number = this.retentionDays): number {
    if (
      typeof days !== 'number' ||
      !Number.isSafeInteger(days) ||
      days < 1 ||
      days > MAX_DESKTOP_AUDIT_RETENTION_DAYS
    ) {
      return 0;
    }
    validateLogsDir(this.logsDir, this.forbiddenRoots);
    const time = this.readValidNow();
    const anchor = this.openExistingSecureDir();
    if (!anchor) {
      return 0;
    }
    try {
      return this.pruneAnchored(days, time, anchor.stat);
    } finally {
      this.fs.closeSync(anchor.fd);
    }
  }

  private appendSyncInternal(entry: DesktopAuditEntry): void {
    validateLogsDir(this.logsDir, this.forbiddenRoots);
    const time = this.readValidNow();
    const record = this.toRecord(entry, time);
    const line = Buffer.from(`${JSON.stringify(record)}\n`, 'utf8');
    const today = dayOf(time);

    const dirAnchor = this.ensureAndOpenSecureDir();
    try {
      this.appendToAnchoredDir(today, line, dirAnchor.stat, dirAnchor.fd);
      if (this.lastSweptDay !== today) {
        this.pruneAnchored(this.retentionDays, time, dirAnchor.stat);
        this.lastSweptDay = today;
      }
    } finally {
      this.fs.closeSync(dirAnchor.fd);
    }
  }

  private readValidNow(): Date {
    const value = this.now();
    if (!(value instanceof Date) || !Number.isFinite(value.getTime())) {
      throw new Error('Desktop audit clock returned an invalid Date.');
    }
    return value;
  }

  private openLogFileAnchored(
    filePath: string,
    dirStat: nodeFs.Stats,
    dirFd: number,
  ): number {
    const { O_APPEND, O_CREAT, O_EXCL, O_NOFOLLOW, O_NONBLOCK, O_RDWR } =
      nodeFs.constants;
    const baseFlags =
      O_RDWR | (O_APPEND ?? 0) | (O_NOFOLLOW ?? 0) | (O_NONBLOCK ?? 0);

    try {
      const existingStat = this.fs.lstatSync(filePath);
      if (
        existingStat.isSymbolicLink() ||
        !existingStat.isFile() ||
        existingStat.nlink !== 1
      ) {
        throw new Error(
          existingStat.nlink !== 1 && existingStat.isFile()
            ? 'The desktop audit log must not be hard-linked.'
            : 'The desktop audit log is not a regular file.',
        );
      }
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    this.assertDirUnchanged(dirStat);
    try {
      return this.fs.openSync(filePath, baseFlags, 0o600);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
      this.assertDirUnchanged(dirStat);
      const createFlags = baseFlags | O_CREAT | O_EXCL;
      const createdFd = this.fs.openSync(filePath, createFlags, 0o600);
      if (process.platform !== 'win32') {
        addPendingDirSync(this.logsDir, this.logsDir);
        try {
          this.fs.fsyncSync(dirFd);
          removePendingDirSync(this.logsDir, this.logsDir);
        } catch (syncError) {
          this.fs.closeSync(createdFd);
          throw syncError;
        }
      }
      return createdFd;
    }
  }

  private appendToAnchoredDir(
    today: string,
    line: Buffer,
    dirStat: nodeFs.Stats,
    dirFd: number,
  ): void {
    const fileName = `desktop-audit-${today}.jsonl`;
    const matched = FILE_NAME.exec(fileName)?.[1];
    if (matched === undefined || !isValidUtcDay(matched)) {
      throw new Error('Desktop audit filename must be a valid UTC date log.');
    }
    const filePath = path.join(this.logsDir, fileName);
    const fd = this.openLogFileAnchored(filePath, dirStat, dirFd);
    try {
      this.assertDirUnchanged(dirStat);
      if (
        process.platform !== 'win32' &&
        PENDING_DIR_SYNCS.get(this.logsDir)?.has(this.logsDir)
      ) {
        this.fs.fsyncSync(dirFd);
        removePendingDirSync(this.logsDir, this.logsDir);
      }

      const stat = this.fs.fstatSync(fd);
      if (!stat.isFile()) {
        throw new Error('The desktop audit log is not a regular file.');
      }
      if (stat.nlink !== 1) {
        throw new Error('The desktop audit log must not be hard-linked.');
      }
      this.assertOwnedAndExactMode(fd, stat, 0o600);

      const cleanSize = this.repairIncompleteTail(fd, stat.size);
      this.assertDirUnchanged(dirStat);

      const written = this.fs.writeSync(fd, line, 0, line.length, null);
      if (written !== line.length) {
        try {
          this.fs.ftruncateSync(fd, cleanSize);
          this.fs.fsyncSync(fd);
        } catch {
          // Best-effort tail cleanup before failing closed.
        }
        throw new Error(
          'The desktop audit log line was not written completely.',
        );
      }
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
  }

  private repairIncompleteTail(fd: number, initialSize: number): number {
    if (initialSize <= 0) {
      return 0;
    }
    const probe = Buffer.alloc(1);
    const readLast = this.fs.readSync(fd, probe, 0, 1, initialSize - 1);
    if (readLast === 1 && probe[0] === 0x0a) {
      return initialSize;
    }

    let cursor = initialSize;
    let cleanSize = 0;
    while (cursor > 0) {
      const chunkStart = Math.max(0, cursor - TAIL_SCAN_CHUNK_BYTES);
      const chunkLen = cursor - chunkStart;
      const chunk = Buffer.alloc(chunkLen);
      const bytesRead = this.fs.readSync(fd, chunk, 0, chunkLen, chunkStart);
      if (bytesRead <= 0) {
        break;
      }
      const newlineIdx = chunk.lastIndexOf(0x0a, bytesRead - 1);
      if (newlineIdx >= 0) {
        cleanSize = chunkStart + newlineIdx + 1;
        break;
      }
      cursor = chunkStart;
    }

    this.fs.ftruncateSync(fd, cleanSize);
    this.fs.fsyncSync(fd);
    return cleanSize;
  }

  private pruneAnchored(
    days: number,
    nowDate: Date,
    dirStat: nodeFs.Stats,
  ): number {
    const oldestKept = dayOf(new Date(nowDate.getTime() - days * DAY_MS));
    this.assertDirUnchanged(dirStat);
    const entries = this.fs.readdirSync(this.logsDir);
    let removed = 0;

    for (const name of entries) {
      if (
        typeof name !== 'string' ||
        name.includes('/') ||
        name.includes('\\') ||
        name === '.' ||
        name === '..'
      ) {
        continue;
      }
      const day = FILE_NAME.exec(name)?.[1];
      if (day === undefined || !isValidUtcDay(day) || day >= oldestKept) {
        continue;
      }
      this.assertDirUnchanged(dirStat);
      const candidate = path.join(this.logsDir, name);
      const candidateStat = this.fs.lstatSync(candidate);
      if (
        candidateStat.isSymbolicLink() ||
        !candidateStat.isFile() ||
        candidateStat.nlink !== 1
      ) {
        throw new Error(
          'Desktop audit pruning encountered an unsafe file entry.',
        );
      }
      this.assertDirUnchanged(dirStat);
      this.fs.unlinkSync(candidate);
      removed += 1;
    }
    return removed;
  }

  private ensureAndOpenSecureDir(): { fd: number; stat: nodeFs.Stats } {
    this.verifyPathComponents(true);
    return this.openVerifiedLeafDir();
  }

  private openExistingSecureDir():
    { fd: number; stat: nodeFs.Stats } | undefined {
    try {
      this.fs.lstatSync(this.logsDir);
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      throw error;
    }
    this.verifyPathComponents(false);
    return this.openVerifiedLeafDir();
  }

  private verifyPathComponents(createMissing: boolean): void {
    const parsed = path.parse(this.logsDir);
    const rest = this.logsDir.slice(parsed.root.length);
    const parts = rest.split(path.sep).filter((p) => p.length > 0);
    const uid =
      process.platform !== 'win32' && typeof process.getuid === 'function'
        ? process.getuid()
        : undefined;

    let current = parsed.root;
    this.verifyExistingComponent(current, false, uid);

    for (let i = 0; i < parts.length; i += 1) {
      const parentDir = current;
      current = path.join(current, parts[i]);
      const isLeaf = i === parts.length - 1;
      let exists = true;
      try {
        this.verifyExistingComponent(current, isLeaf, uid);
      } catch (error: unknown) {
        if (
          (error as NodeJS.ErrnoException).code === 'ENOENT' &&
          createMissing
        ) {
          exists = false;
        } else {
          throw error;
        }
      }
      if (!exists) {
        this.fs.mkdirSync(current, { mode: 0o700 });
        addPendingDirSync(this.logsDir, parentDir);
        this.syncDirEntry(parentDir);
        removePendingDirSync(this.logsDir, parentDir);
        this.verifyExistingComponent(current, isLeaf, uid);
      } else if (PENDING_DIR_SYNCS.get(this.logsDir)?.has(parentDir)) {
        this.syncDirEntry(parentDir);
        removePendingDirSync(this.logsDir, parentDir);
      }
    }
  }

  private syncDirEntry(dirPath: string): void {
    if (process.platform === 'win32') {
      return;
    }
    const { O_DIRECTORY, O_NOFOLLOW, O_RDONLY } = nodeFs.constants;
    const fd = this.fs.openSync(
      dirPath,
      O_RDONLY | (O_DIRECTORY ?? 0) | (O_NOFOLLOW ?? 0),
    );
    try {
      this.fs.fsyncSync(fd);
    } finally {
      this.fs.closeSync(fd);
    }
  }

  private verifyExistingComponent(
    dirPath: string,
    isLeaf: boolean,
    uid: number | undefined,
  ): void {
    const stat = this.fs.lstatSync(dirPath);
    if (stat.isSymbolicLink()) {
      throw new Error('Desktop audit path must not traverse symlinks.');
    }
    if (!stat.isDirectory()) {
      throw new Error('Desktop audit path component is not a directory.');
    }
    if (process.platform === 'win32' || uid === undefined) {
      return;
    }
    if (isLeaf) {
      if (stat.uid !== uid) {
        throw new Error(
          'Desktop audit directory is not owned by the current user.',
        );
      }
      return;
    }
    if (stat.uid !== uid && stat.uid !== 0) {
      throw new Error('Desktop audit parent directory has untrusted owner.');
    }
    const mode = stat.mode & 0o7777;
    if ((mode & 0o022) !== 0 && (mode & 0o1000) === 0) {
      throw new Error(
        'Desktop audit parent directory is writable without sticky bit.',
      );
    }
  }

  private openVerifiedLeafDir(): { fd: number; stat: nodeFs.Stats } {
    const { O_DIRECTORY, O_NOFOLLOW, O_RDONLY } = nodeFs.constants;
    const flags = O_RDONLY | (O_DIRECTORY ?? 0) | (O_NOFOLLOW ?? 0);
    const fd = this.fs.openSync(this.logsDir, flags);
    try {
      const stat = this.fs.fstatSync(fd);
      if (!stat.isDirectory()) {
        throw new Error('Desktop audit logsDir is not a directory.');
      }
      this.assertOwnedAndExactMode(fd, stat, 0o700);
      const refreshed = this.fs.fstatSync(fd);
      this.assertDirUnchanged(refreshed);
      return { fd, stat: refreshed };
    } catch (error) {
      this.fs.closeSync(fd);
      throw error;
    }
  }

  private assertOwnedAndExactMode(
    fd: number,
    stat: nodeFs.Stats,
    expectedMode: number,
  ): void {
    if (process.platform === 'win32') {
      return;
    }
    if (typeof process.getuid === 'function' && stat.uid !== process.getuid()) {
      throw new Error('Desktop audit target is not owned by the current user.');
    }
    if ((stat.mode & 0o7777) !== expectedMode) {
      this.fs.fchmodSync(fd, expectedMode);
      const updated = this.fs.fstatSync(fd);
      if ((updated.mode & 0o7777) !== expectedMode) {
        throw new Error(
          'Failed to enforce exact POSIX mode on desktop audit target.',
        );
      }
    }
  }

  private assertDirUnchanged(expected: nodeFs.Stats): void {
    const current = this.fs.lstatSync(this.logsDir);
    if (
      current.isSymbolicLink() ||
      !current.isDirectory() ||
      current.dev !== expected.dev ||
      current.ino !== expected.ino
    ) {
      throw new Error('Desktop audit directory changed unexpectedly.');
    }
  }

  private toRecord(entry: DesktopAuditEntry, time: Date): DesktopAuditRecord {
    if (!isRecord(entry)) {
      throw new Error('Desktop audit entry must be an object.');
    }
    const sessionLabel = entry['sessionLabel'];
    const agentId = entry['agentId'];
    const operation = entry['operation'] as DesktopOperation;
    const outcome = entry['outcome'] as DesktopAuditOutcome;

    if (
      typeof sessionLabel !== 'string' ||
      !OPAQUE_LABEL_PATTERN.test(sessionLabel)
    ) {
      throw new Error(
        'Desktop audit entry requires a validated opaque sessionLabel.',
      );
    }
    if (typeof agentId !== 'string' || !OPAQUE_LABEL_PATTERN.test(agentId)) {
      throw new Error(
        'Desktop audit entry requires a validated opaque agentId.',
      );
    }
    if (!VALID_OPERATIONS.has(operation)) {
      throw new Error('Desktop audit entry has an invalid operation.');
    }
    if (!VALID_OUTCOMES.has(outcome)) {
      throw new Error('Desktop audit entry has an invalid outcome.');
    }
    return {
      time: time.toISOString(),
      sessionLabel,
      agentId,
      operation,
      outcome,
    };
  }
}
