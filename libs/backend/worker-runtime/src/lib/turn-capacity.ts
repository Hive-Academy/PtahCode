import { randomBytes } from 'node:crypto';
import {
  open as openFile,
  readFile,
  rename,
  rm,
  type FileHandle,
} from 'node:fs/promises';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Capacity, Failure, Ref } from '@ptah-extension/worker-protocol';
import {
  ensureWorkerDirectory,
  turnCapacityPath,
  type WorkerPaths,
} from './paths';

export const DEFAULT_TURN_CAPACITY = 4;
export const MIN_TURN_CAPACITY = 1;
export const MAX_TURN_CAPACITY = 1024;

export type CycleKey = Ref & Readonly<{ cycle: number }>;

export type CapacityAcquireResult =
  | Readonly<{ ok: true; counted: boolean; capacity: Capacity }>
  | Readonly<{ ok: false; error: Failure }>;

export type CapacityReleaseResult = Readonly<{
  released: boolean;
  capacity: Capacity;
}>;

export type CapacityReleaseAllResult = Readonly<{
  releasedCount: number;
  capacity: Capacity;
}>;

export class InvalidCapacityLimitError extends Error {
  readonly code = 'INVALID_PARAMS' as const;
  constructor(message = 'Turn capacity limit must be a whole number 1–1024') {
    super(message);
    this.name = 'InvalidCapacityLimitError';
  }
}

export class CapacityStorageError extends Error {
  readonly code = 'STORAGE' as const;
  constructor(message = 'Failed to persist turn capacity', cause?: unknown) {
    super(message, cause !== undefined ? { cause } : undefined);
    this.name = 'CapacityStorageError';
  }
}

const SavedCapacitySchema = z.strictObject({
  v: z.literal(1),
  limit: z.number().int().min(MIN_TURN_CAPACITY).max(MAX_TURN_CAPACITY),
  revision: z.number().int().nonnegative(),
  updatedAt: z.number().finite(),
});

type SavedCapacityFile = z.infer<typeof SavedCapacitySchema>;

export interface TurnCapacityOptions {
  /** CLI-supplied initial limit; overridden by a saved atomic file at restart. */
  cliLimit?: number;
  /** Clock seam for deterministic timestamps. */
  now?: () => number;
  /** Test seam replacing the file fsync before atomic rename. */
  syncFile?: (handle: FileHandle, path: string) => Promise<void>;
  /** Test seam replacing the parent directory fsync after atomic rename. */
  syncDirectory?: (dirPath: string) => Promise<void>;
  /** Reports listener failures; the sink must not throw. */
  onError?: (error: unknown) => void;
}

/**
 * Strict validator for turn capacity limits: accepts only whole safe integers
 * in [1, 1024], with no coercion or truncation.
 */
export function parseCapacityLimit(value: unknown): number {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    value < MIN_TURN_CAPACITY ||
    value > MAX_TURN_CAPACITY
  ) {
    throw new InvalidCapacityLimitError();
  }
  return value;
}

function workRefKey(ref: Ref): string {
  return `${ref.workspaceId}\0${ref.workId}\0${ref.generation}`;
}

function cycleMapKey(key: CycleKey): string {
  return `${key.workspaceId}\0${key.workId}\0${key.generation}\0${key.cycle}`;
}

function isValidCycle(cycle: number): boolean {
  return Number.isSafeInteger(cycle) && cycle >= 0;
}

function isMissing(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    error.code === 'ENOENT'
  );
}

async function defaultSyncDirectory(dirPath: string): Promise<void> {
  let dirHandle: FileHandle | undefined;
  try {
    dirHandle = await openFile(dirPath, 'r');
    await dirHandle.sync();
  } catch (error) {
    const code =
      typeof error === 'object' && error !== null && 'code' in error
        ? error.code
        : undefined;
    // Windows and some filesystems do not support fsync on a directory handle.
    if (
      code === 'EINVAL' ||
      code === 'EISDIR' ||
      code === 'EBADF' ||
      code === 'EPERM'
    ) {
      return;
    }
    throw error;
  } finally {
    await dirHandle?.close();
  }
}

async function writeDurableSnapshot(
  path: string,
  payload: SavedCapacityFile,
  syncFile: (handle: FileHandle, filePath: string) => Promise<void>,
  syncDirectory: (dirPath: string) => Promise<void>,
): Promise<void> {
  const temporary = `${path}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  let handle: FileHandle | undefined;
  try {
    handle = await openFile(temporary, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(payload), 'utf8');
    await syncFile(handle, temporary);
    await handle.close();
    handle = undefined;
    await rename(temporary, path);
    await syncDirectory(dirname(path));
  } catch (error) {
    if (handle) {
      // degradation-audit: reported - best-effort handle cleanup before
      // throwing CapacityStorageError so it does not mask the write error.
      await handle.close().catch(() => undefined);
    }
    // degradation-audit: reported - best-effort temp-file cleanup before
    // throwing CapacityStorageError so it does not mask the write error.
    await rm(temporary, { force: true }).catch(() => undefined);
    throw new CapacityStorageError('Failed to sync turn capacity file', error);
  }
}

/**
 * Worker-wide durable turn capacity allocator shared across grants, profiles,
 * and workspaces.
 *
 * - Counts starts and admitted background wakes at most once per `CycleKey`.
 * - Wakes run above `limit`; only new starts/continues refuse with `FULL`.
 * - Lowering `limit` stops nothing; `used` may exceed `limit` until turns end.
 * - Saved atomic `capacity.json` overrides CLI defaults on restart.
 */
export class TurnCapacity {
  private readonly filePath: string;
  private readonly now: () => number;
  private readonly syncFile: (
    handle: FileHandle,
    path: string,
  ) => Promise<void>;
  private readonly syncDirectory: (dirPath: string) => Promise<void>;
  private readonly onError: (error: unknown) => void;

  private limitValue: number;
  private revisionValue: number;
  private savedOverride: boolean;
  private closing = false;

  private readonly activeCycles = new Map<string, CycleKey>();
  private readonly closedCycles = new Set<string>();
  private readonly tombstonedRefs = new Set<string>();
  private readonly listeners = new Set<(capacity: Capacity) => void>();
  private writeTail: Promise<void> = Promise.resolve();

  private constructor(
    private readonly paths: WorkerPaths,
    limit: number,
    revision: number,
    savedOverride: boolean,
    options: TurnCapacityOptions,
  ) {
    this.filePath = turnCapacityPath(paths);
    this.limitValue = limit;
    this.revisionValue = revision;
    this.savedOverride = savedOverride;
    this.now = options.now ?? Date.now;
    this.syncFile = options.syncFile ?? ((handle) => handle.sync());
    this.syncDirectory = options.syncDirectory ?? defaultSyncDirectory;
    this.onError = options.onError ?? (() => undefined);
  }

  static async open(
    paths: WorkerPaths,
    options: TurnCapacityOptions = {},
  ): Promise<TurnCapacity> {
    const cliLimit =
      options.cliLimit !== undefined
        ? parseCapacityLimit(options.cliLimit)
        : DEFAULT_TURN_CAPACITY;
    const filePath = turnCapacityPath(paths);
    try {
      const raw = await readFile(filePath, 'utf8');
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(raw) as unknown;
      } catch (error) {
        throw new CapacityStorageError('Invalid JSON in capacity file', error);
      }
      const checked = SavedCapacitySchema.safeParse(parsedJson);
      if (!checked.success) {
        throw new CapacityStorageError('Invalid turn capacity file schema');
      }
      return new TurnCapacity(
        paths,
        checked.data.limit,
        checked.data.revision,
        true,
        options,
      );
    } catch (error) {
      if (isMissing(error)) {
        return new TurnCapacity(paths, cliLimit, 0, false, options);
      }
      if (error instanceof CapacityStorageError) throw error;
      throw new CapacityStorageError(
        'Failed to read turn capacity file',
        error,
      );
    }
  }

  get hasSavedOverride(): boolean {
    return this.savedOverride;
  }

  get isClosing(): boolean {
    return this.closing;
  }

  setClosing(closing: boolean): void {
    this.closing = closing;
  }

  snapshot(): Capacity {
    return {
      limit: this.limitValue,
      used: this.activeCycles.size,
      revision: this.revisionValue,
    };
  }

  onChange(listener: (capacity: Capacity) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  isTombstoned(ref: Ref): boolean {
    return this.tombstonedRefs.has(workRefKey(ref));
  }

  isCycleActive(key: CycleKey): boolean {
    return this.activeCycles.has(cycleMapKey(key));
  }

  activeCyclesForRef(ref: Ref): readonly number[] {
    const target = workRefKey(ref);
    const cycles: number[] = [];
    for (const active of this.activeCycles.values()) {
      if (workRefKey(active) === target) {
        cycles.push(active.cycle);
      }
    }
    return cycles.sort((a, b) => a - b);
  }

  /**
   * Reserves one turn slot for a new start or continuation (default cycle 0).
   * Refuses with `CLOSING` during shutdown or `FULL` when `used >= limit`.
   */
  reserveStart(ref: Ref, cycle = 0): CapacityAcquireResult {
    if (!isValidCycle(cycle)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          reason: 'Turn cycle must be a nonnegative integer',
        },
      };
    }
    if (this.closing) {
      return {
        ok: false,
        error: {
          code: 'CLOSING',
          reason: 'Worker is shutting down',
          capacity: this.snapshot(),
        },
      };
    }
    const rKey = workRefKey(ref);
    if (this.tombstonedRefs.has(rKey)) {
      return {
        ok: false,
        error: {
          code: 'STALE',
          reason: 'Work generation has already ended',
          capacity: this.snapshot(),
        },
      };
    }
    const key: CycleKey = { ...ref, cycle };
    const cKey = cycleMapKey(key);
    if (this.activeCycles.has(cKey)) {
      return { ok: true, counted: false, capacity: this.snapshot() };
    }
    if (this.closedCycles.has(cKey)) {
      return {
        ok: false,
        error: {
          code: 'STALE',
          reason: 'Turn cycle was already released',
          capacity: this.snapshot(),
        },
      };
    }
    if (this.activeCycles.size >= this.limitValue) {
      return {
        ok: false,
        error: {
          code: 'FULL',
          reason: 'Worker turn capacity is full',
          capacity: this.snapshot(),
        },
      };
    }
    this.activeCycles.set(cKey, key);
    this.revisionValue += 1;
    const capacity = this.snapshot();
    this.emitChange(capacity);
    return { ok: true, counted: true, capacity };
  }

  /**
   * Undoes an unpersisted in-memory reservation when durable journal sync fails
   * before admission completes. Does not close or tombstone the cycle.
   */
  rollbackReservation(ref: Ref, cycle = 0): void {
    const cKey = cycleMapKey({ ...ref, cycle });
    if (this.activeCycles.delete(cKey)) {
      this.revisionValue += 1;
      this.emitChange(this.snapshot());
    }
  }

  /**
   * Counts an admitted background wake once per `CycleKey`, even when
   * `used >= limit`. Late wakes on tombstoned work are rejected as `STALE`.
   */
  countWake(key: CycleKey): CapacityAcquireResult {
    if (!isValidCycle(key.cycle)) {
      return {
        ok: false,
        error: {
          code: 'INVALID_PARAMS',
          reason: 'Wake cycle must be a nonnegative integer',
        },
      };
    }
    const rKey = workRefKey(key);
    if (this.tombstonedRefs.has(rKey)) {
      return {
        ok: false,
        error: {
          code: 'STALE',
          reason: 'Work generation has already ended',
          capacity: this.snapshot(),
        },
      };
    }
    const cKey = cycleMapKey(key);
    if (this.activeCycles.has(cKey) || this.closedCycles.has(cKey)) {
      return { ok: true, counted: false, capacity: this.snapshot() };
    }
    this.activeCycles.set(cKey, { ...key });
    this.revisionValue += 1;
    const capacity = this.snapshot();
    this.emitChange(capacity);
    return { ok: true, counted: true, capacity };
  }

  /**
   * Restores a slot held by unresolved (`unknown`) work during boot recovery,
   * regardless of current `limit`. Idempotent per `CycleKey`.
   */
  restoreHeldSlot(key: CycleKey): boolean {
    if (!isValidCycle(key.cycle)) return false;
    if (this.tombstonedRefs.has(workRefKey(key))) return false;
    const cKey = cycleMapKey(key);
    if (this.activeCycles.has(cKey) || this.closedCycles.has(cKey)) {
      return false;
    }
    this.activeCycles.set(cKey, { ...key });
    return true;
  }

  /**
   * Releases a single cycle slot once. Subsequent releases for the same cycle
   * are no-ops.
   */
  releaseCycle(key: CycleKey): CapacityReleaseResult {
    const cKey = cycleMapKey(key);
    if (!this.activeCycles.delete(cKey)) {
      if (isValidCycle(key.cycle)) {
        this.closedCycles.add(cKey);
      }
      return { released: false, capacity: this.snapshot() };
    }
    this.closedCycles.add(cKey);
    this.revisionValue += 1;
    const capacity = this.snapshot();
    this.emitChange(capacity);
    return { released: true, capacity };
  }

  /**
   * Releases every still-active cycle slot for `ref` once and optionally
   * tombstones `ref` (default true) so late wakes or duplicate stops never
   * double-release or reopen it.
   */
  releaseAllForRef(
    ref: Ref,
    options: { tombstone?: boolean } = {},
  ): CapacityReleaseAllResult {
    const target = workRefKey(ref);
    let releasedCount = 0;
    for (const [cKey, active] of [...this.activeCycles.entries()]) {
      if (workRefKey(active) !== target) continue;
      this.activeCycles.delete(cKey);
      this.closedCycles.add(cKey);
      releasedCount += 1;
    }
    if (options.tombstone !== false) {
      this.tombstonedRefs.add(target);
    }
    if (releasedCount > 0) {
      this.revisionValue += 1;
      const capacity = this.snapshot();
      this.emitChange(capacity);
      return { releasedCount, capacity };
    }
    return { releasedCount: 0, capacity: this.snapshot() };
  }

  /** Marks `ref` as permanently ended during recovery without touching active slots. */
  tombstoneRef(ref: Ref): void {
    this.tombstonedRefs.add(workRefKey(ref));
  }

  /**
   * Atomically persists a new capacity limit (whole integer 1–1024).
   * Lowering below current `used` stops nothing. Sync failure fails closed.
   */
  async setLimit(limit: unknown): Promise<Capacity> {
    const valid = parseCapacityLimit(limit);
    return this.runExclusive(async () => {
      await ensureWorkerDirectory(this.paths);
      const nextRevision = this.revisionValue + 1;
      const payload: SavedCapacityFile = {
        v: 1,
        limit: valid,
        revision: nextRevision,
        updatedAt: this.now(),
      };
      await writeDurableSnapshot(
        this.filePath,
        payload,
        this.syncFile,
        this.syncDirectory,
      );
      this.limitValue = valid;
      // Turns may change during the write; the persisted revision is only a floor.
      this.revisionValue += 1;
      this.savedOverride = true;
      const capacity = this.snapshot();
      this.emitChange(capacity);
      return capacity;
    });
  }

  private emitChange(capacity: Capacity): void {
    for (const listener of this.listeners) {
      try {
        listener(capacity);
      } catch (error) {
        this.onError(error);
      }
    }
  }

  private async runExclusive<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.writeTail;
    let release!: () => void;
    this.writeTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}
