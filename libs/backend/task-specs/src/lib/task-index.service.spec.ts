/**
 * TaskIndexService — unit specs.
 *
 * Uses a purpose-built in-memory `IFileSystemProvider` fake with a FIREABLE
 * watcher (the shared platform-core mock exposes no fire handle) plus the real
 * `InMemoryTaskIndexStore` and `TaskScannerService`. Covers: lazy start,
 * debounce coalescing (N events → 1 flush + 1 event, NFR-2), write-order
 * (`applyFolderChange` → 'write' event), rebuild equivalence, and detail read.
 */
import 'reflect-metadata';
import * as path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { container } from 'tsyringe';
import {
  FileType,
  PLATFORM_TOKENS,
  createEvent,
  type IFileSystemProvider,
  type IFileWatcher,
  type IDisposable,
  type IWorkspaceProvider,
  type IWorkspaceWatcher,
  type DirectoryEntry,
  type WorkspaceChangeBatch,
  type WorkspaceChangeListener,
  type WorkspaceWatchOptions,
} from '@ptah-extension/platform-core';
import { TOKENS, type Logger } from '@ptah-extension/vscode-core';
import { createMockFileSystemProvider } from '@ptah-extension/platform-core/testing';
import {
  SPECS_README_FILE,
  EMPTY_TASK_FILTER,
  renderSpecsReadme,
  roundJudgeFile,
} from '@ptah-extension/shared';
import { normalizeWorkspaceRoot } from './normalize-workspace-root';
import { TaskScannerService } from './task-scanner.service';
import { TASK_SPECS_TOKENS } from './di/tokens';
import type { GitTaskEvidence } from './git-evidence/git-evidence-classifier';
import {
  InMemoryTaskIndexStore,
  SqliteTaskIndexStore,
  type ITaskIndexStore,
} from './task-index.store';
import {
  MIGRATIONS,
  type SqliteConnectionService,
} from '@ptah-extension/persistence-sqlite';
import {
  TaskIndexService,
  type TaskIndexChangeEvent,
} from './task-index.service';

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

const ROOT = 'd:/tmp/ws-index-svc';

function norm(p: string): string {
  return p.replace(/\\/g, '/').replace(/\/+$/, '');
}

/** Minimal fireable in-memory file system. */
class FakeFs implements Partial<IFileSystemProvider> {
  private readonly files = new Map<string, string>();
  /** Every path passed to `writeFile`, in order — lets specs assert on writes. */
  readonly writes: string[] = [];
  fireChange!: (p: string) => void;
  fireCreate!: (p: string) => void;
  fireDelete!: (p: string) => void;
  /** Whether the most recently created file watcher was disposed. */
  lastWatcherDisposed = false;

  setFile(p: string, content: string): void {
    this.files.set(norm(p), content);
  }

  deleteFile(p: string): void {
    this.files.delete(norm(p));
  }

  async writeFile(p: string, content: string): Promise<void> {
    this.writes.push(norm(p));
    this.files.set(norm(p), content);
  }

  async exists(p: string): Promise<boolean> {
    const n = norm(p);
    if (this.files.has(n)) return true;
    for (const key of this.files.keys()) {
      if (key.startsWith(`${n}/`)) return true;
    }
    return false;
  }

  async readFile(p: string): Promise<string> {
    const n = norm(p);
    const content = this.files.get(n);
    if (content === undefined) {
      throw Object.assign(new Error(`ENOENT ${n}`), { code: 'ENOENT' });
    }
    return content;
  }

  async readDirectory(dir: string): Promise<DirectoryEntry[]> {
    const d = norm(dir);
    const children = new Map<string, FileType>();
    for (const key of this.files.keys()) {
      if (!key.startsWith(`${d}/`)) continue;
      const rest = key.slice(d.length + 1);
      const seg = rest.split('/')[0];
      const isFile = rest.indexOf('/') === -1;
      children.set(seg, isFile ? FileType.File : FileType.Directory);
    }
    return [...children.entries()].map(([name, type]) => ({ name, type }));
  }

  async lstat(p: string) {
    const n = norm(p);
    if (this.files.has(n))
      return {
        type: FileType.File,
        size: Buffer.byteLength(this.files.get(n)!),
        ctime: 0,
        mtime: 0,
      };
    if (await this.exists(p))
      return { type: FileType.Directory, size: 0, ctime: 0, mtime: 0 };
    throw Object.assign(new Error('missing'), { code: 'ENOENT' });
  }

  async realpath(p: string): Promise<string> {
    return norm(p);
  }

  async readFileBoundedNoFollow(p: string, maxBytes: number) {
    const bytes = new TextEncoder().encode(await this.readFile(p));
    return {
      bytes: bytes.slice(0, maxBytes),
      truncated: bytes.length > maxBytes,
    };
  }

  createFileWatcher(): IFileWatcher {
    const [onDidChange, fireChange] = createEvent<string>();
    const [onDidCreate, fireCreate] = createEvent<string>();
    const [onDidDelete, fireDelete] = createEvent<string>();
    this.fireChange = fireChange;
    this.fireCreate = fireCreate;
    this.fireDelete = fireDelete;
    this.lastWatcherDisposed = false;
    return {
      onDidChange,
      onDidCreate,
      onDidDelete,
      dispose: () => {
        this.lastWatcherDisposed = true;
      },
    };
  }
}

function specsDir(): string {
  return path.join(normalizeWorkspaceRoot(ROOT), '.ptah', 'specs');
}

function carrier(folder: string): string {
  return path.join(specsDir(), folder, 'task.md');
}

function validTask(id: string): string {
  return `---\nstatus: backlog\ntype: FEATURE\ntitle: ${id}\ncreated: 2026-07-14T10:00:00.000Z\nupdated: 2026-07-14T10:00:00.000Z\n---\nbody of ${id}`;
}

function buildServiceWithParts(fs: FakeFs): {
  service: TaskIndexService;
  scanner: TaskScannerService;
  logger: Logger;
  store: InMemoryTaskIndexStore;
} {
  const logger = makeLogger();
  const scanner = new TaskScannerService(
    fs as unknown as IFileSystemProvider,
    logger,
  );
  const store = new InMemoryTaskIndexStore(logger);
  const service = new TaskIndexService(
    logger,
    fs as unknown as IFileSystemProvider,
    scanner,
    store,
  );
  return { service, scanner, logger, store };
}

function buildService(fs: FakeFs): TaskIndexService {
  return buildServiceWithParts(fs).service;
}

/** Same wiring, but with a caller-owned logger + store so both can be asserted on. */
function buildServiceWith(
  fs: FakeFs,
  logger: Logger,
  store: ITaskIndexStore,
  now?: () => number,
): TaskIndexService {
  const scanner = new TaskScannerService(
    fs as unknown as IFileSystemProvider,
    logger,
  );
  return new TaskIndexService(
    logger,
    fs as unknown as IFileSystemProvider,
    scanner,
    store,
    now,
  );
}

function seedTwoValidOneExcluded(fs: FakeFs): void {
  fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
  fs.setFile(carrier('TASK_2026_002'), validTask('TASK_2026_002'));
  // Folder present but no task.md carrier → excluded (no_carrier).
  fs.setFile(path.join(specsDir(), 'TASK_2026_003', 'context.md'), 'notes');
}

const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

describe('TaskIndexService.ensureStarted', () => {
  it('bounds concurrent fingerprint reads and publishes baselines in enumeration order', async () => {
    const fs = new FakeFs();
    const names = ['006', '001', '005', '002', '004', '003'].map(
      (suffix) => `TASK_2026_${suffix}`,
    );
    for (const name of names) fs.setFile(carrier(name), validTask(name));
    const paths = names.map(carrier);
    const pending = new Map<string, () => void>();
    const completionOrder: string[] = [];
    let blockReads = true;
    const read = fs.readFileBoundedNoFollow.bind(fs);
    const readSpy = jest
      .spyOn(fs, 'readFileBoundedNoFollow')
      .mockImplementation(async (file, maxBytes) => {
        if (blockReads)
          await new Promise<void>((release) => pending.set(file, release));
        const result = await read(file, maxBytes);
        completionOrder.push(file);
        return result;
      });
    const service = buildService(fs);
    const started = service.ensureStarted(ROOT);
    try {
      await flush();
      expect([...pending.keys()]).toEqual(paths.slice(0, 4));
      expect(readSpy).toHaveBeenCalledTimes(4);

      // Free two slots in reverse order and let the later folders finish first.
      const completionPaths = [
        paths[3],
        paths[2],
        paths[5],
        paths[4],
        paths[1],
        paths[0],
      ];
      for (const [index, file] of completionPaths.entries()) {
        const release = pending.get(file);
        expect(release).toBeDefined();
        pending.delete(file);
        release?.();
        await flush();
        expect(readSpy).toHaveBeenCalledTimes(
          Math.min(5 + index, paths.length),
        );
      }
      await started;

      expect(completionOrder).toEqual(completionPaths);
      const state = service['states'].get(normalizeWorkspaceRoot(ROOT));
      expect(state && [...state.fingerprints.keys()]).toEqual(names);
    } finally {
      blockReads = false;
      for (const release of pending.values()) release();
      await started;
      service.dispose();
    }
  });

  it('leaves only a failed fingerprint uncached and rebuilds it on its first echo', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    const fs = new FakeFs();
    const names = ['TASK_2026_001', 'TASK_2026_002', 'TASK_2026_003'];
    for (const name of names) fs.setFile(carrier(name), validTask(name));
    const read = fs.readFileBoundedNoFollow.bind(fs);
    const readSpy = jest
      .spyOn(fs, 'readFileBoundedNoFollow')
      .mockImplementation((file, maxBytes) => {
        if (file === carrier(names[1]))
          return Promise.reject(new Error('Injected bounded-read failure'));
        return read(file, maxBytes);
      });
    const { service, scanner } = buildServiceWithParts(fs);
    try {
      await service.ensureStarted(ROOT);
      readSpy.mockRestore();

      const state = service['states'].get(normalizeWorkspaceRoot(ROOT));
      expect(state && [...state.fingerprints.keys()]).toEqual([
        names[0],
        names[2],
      ]);

      const scan = jest.spyOn(scanner, 'scanFolders');
      for (const name of names) fs.fireChange(carrier(name));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      expect(scan).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT), [
        names[1],
      ]);
    } finally {
      service.dispose();
      jest.useRealTimers();
    }
  });

  it('lazily indexes the workspace and exposes it via list()', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    await service.ensureStarted(ROOT);
    const result = await service.list(ROOT);

    expect(result.specsDirExists).toBe(true);
    expect(result.tasks.map((t) => t.id).sort()).toEqual([
      'TASK_2026_001',
      'TASK_2026_002',
    ]);
    expect(result.excludedCount).toBe(1);
    service.dispose();
  });

  it('collapses two CONCURRENT calls into one rebuild and one README write', async () => {
    // Since step 11 the host warms the index at activation while `tasks:*`
    // RPCs still call `ensureStarted` themselves — the two now race on the
    // very first call (R4).
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    const scanSpy = jest.spyOn(scanner, 'scan');

    await Promise.all([
      service.ensureStarted(ROOT),
      service.ensureStarted(ROOT),
    ]);

    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(fs.writes).toEqual([norm(path.join(specsDir(), SPECS_README_FILE))]);
    service.dispose();
  });

  it('the joining caller sees a WARMED index, not an empty one', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    const first = service.ensureStarted(ROOT);
    // Second caller starts while the first is still warming.
    await service.ensureStarted(ROOT);
    const result = await service.list(ROOT);
    await first;

    expect(result.tasks).toHaveLength(2);
    service.dispose();
  });

  it('does not latch `started` when the index write fails, so a later call retries', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const scanner = new TaskScannerService(
      fs as unknown as IFileSystemProvider,
      logger,
    );
    const store = new InMemoryTaskIndexStore(logger);
    // Mirrors an Electron/CLI boot where the SQLite connection is not open yet.
    const replace = jest
      .spyOn(store, 'replaceWorkspace')
      .mockImplementationOnce(() => {
        throw new Error('PERSISTENCE_UNAVAILABLE');
      });
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      scanner,
      store,
    );

    await service.ensureStarted(ROOT);
    expect(replace).toHaveBeenCalledTimes(1);

    // The store is healthy now — the next call must actually warm up.
    await service.ensureStarted(ROOT);
    expect(replace).toHaveBeenCalledTimes(2);
    expect((await service.list(ROOT)).tasks).toHaveLength(2);

    service.dispose();
  });

  it('does not emit an event for the silent warm-up', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    await service.ensureStarted(ROOT);

    expect(events).toHaveLength(0);
    service.dispose();
  });
});

/**
 * TASK_2026_2412 D18/N1 — the overlay notify is a no-op for a root this index
 * never started, so a read of a sibling worktree cannot start a watcher or
 * write a README through a subscriber that lists the notified root.
 */
describe('TaskIndexService.notifyStatusOverlayChanged start gate', () => {
  it('fires nothing and starts nothing for a root that was never started', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);
    const ensureStarted = jest.spyOn(service, 'ensureStarted');
    const watcher = jest.spyOn(fs, 'createFileWatcher');
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    service.notifyStatusOverlayChanged(ROOT, ['TASK_2026_001']);
    await flush();

    expect(service.isStarted(ROOT)).toBe(false);
    expect(events).toHaveLength(0);
    expect(ensureStarted).not.toHaveBeenCalled();
    expect(watcher).not.toHaveBeenCalled();
    expect(fs.writes).toEqual([]);
    service.dispose();
  });

  it('fires exactly once for a started root', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);
    await service.ensureStarted(ROOT);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    service.notifyStatusOverlayChanged(ROOT, ['TASK_2026_001']);

    expect(service.isStarted(ROOT)).toBe(true);
    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({
        workspaceRoot: normalizeWorkspaceRoot(ROOT),
        folderNames: ['TASK_2026_001'],
      }),
    );
    service.dispose();
  });

  // PR #1703 review: git evidence notifies upper-cased IDs; the chat inspector
  // matches `folderNames` against the folder name exactly.
  it('maps upper-cased overlay IDs to listed folder names and passes unknown IDs through', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001_9efb'), validTask('TASK_2026_001_9efb'));
    const service = buildService(fs);
    await service.ensureStarted(ROOT);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    service.notifyStatusOverlayChanged(ROOT, [
      'TASK_2026_001_9EFB',
      'TASK_2026_404',
    ]);

    expect(events).toEqual([
      expect.objectContaining({
        folderNames: ['TASK_2026_001_9efb', 'TASK_2026_404'],
        reason: 'overlay',
      }),
    ]);
    service.dispose();
  });

  it('widens to the whole root when the folder lookup fails', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, store } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    jest.spyOn(store, 'listByWorkspace').mockImplementation(() => {
      throw new Error('store closed');
    });
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    service.notifyStatusOverlayChanged(ROOT, ['TASK_2026_001']);

    expect(events).toEqual([
      expect.objectContaining({ folderNames: [], reason: 'overlay' }),
    ]);
    service.dispose();
  });

  // PR #1697 review: a failed warm-up un-latches `started`, but a view that
  // listed the root in that window must still hear that the overlay moved.
  it('still fires for a root whose warm-up failed to write the index', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, store } = buildServiceWithParts(fs);
    jest.spyOn(store, 'isReady').mockReturnValue(false);
    await service.ensureStarted(ROOT);
    expect(service.isStarted(ROOT)).toBe(false);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    service.notifyStatusOverlayChanged(ROOT, ['TASK_2026_001']);

    expect(events).toHaveLength(1);
    expect(events[0]).toEqual(
      expect.objectContaining({
        workspaceRoot: normalizeWorkspaceRoot(ROOT),
        folderNames: ['TASK_2026_001'],
        reason: 'overlay',
      }),
    );
    service.dispose();
  });
});

/**
 * TASK_2026_306 task 4.4 — the offline-store guard.
 *
 * Electron and the CLI both register the store in the same DI pass as the
 * activation warm-up and open the SQLite connection hundreds of log lines later,
 * so the first warm-up is GUARANTEED to be running against a store that cannot
 * accept a write. Asking `isReady()` first turns that from a caught failure
 * (WARN on every clean boot) into a skipped write (DEBUG), without touching the
 * scan, the README, or the recovery latch — and without covering for a store
 * that claimed readiness and failed anyway.
 */
describe('TaskIndexService rebuild — offline-store guard', () => {
  function offlineStore(logger: Logger): {
    store: InMemoryTaskIndexStore;
    isReady: jest.SpyInstance<boolean, []>;
    replace: jest.SpyInstance;
  } {
    const store = new InMemoryTaskIndexStore(logger);
    return {
      store,
      isReady: jest.spyOn(store, 'isReady').mockReturnValue(false),
      replace: jest.spyOn(store, 'replaceWorkspace'),
    };
  }

  it('skips the write ENTIRELY when the store is not ready', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store, replace } = offlineStore(logger);
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect(replace).not.toHaveBeenCalled();
    service.dispose();
  });

  it('uses a full scan for a watcher folder after activation skipped its write', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner, store } = buildServiceWithParts(fs);
      const isReady = jest.spyOn(store, 'isReady').mockReturnValue(false);
      await service.ensureStarted(ROOT);
      isReady.mockReturnValue(true);
      const full = jest.spyOn(scanner, 'scan');
      const folders = jest.spyOn(scanner, 'scanFolders');
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      expect(folders).not.toHaveBeenCalled();
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  /**
   * The whole point of 4.4: `Persistence is offline` was a PREDICTED failure
   * being reported in the channel reserved for unpredicted ones. Nothing on a
   * clean boot may reach `logger.warn` any more.
   */
  it('emits no WARN at all on the too-early first warm-up', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store } = offlineStore(logger);
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect(logger.warn).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('index rebuild write skipped'),
    );
    service.dispose();
  });

  it('does not read meta or warn when the store is not ready', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store } = offlineStore(logger);
    const getMeta = jest.spyOn(store, 'getMeta').mockImplementation(() => {
      throw new Error('offline');
    });
    const service = buildServiceWith(fs, logger, store);
    await service.ensureStarted(ROOT);
    expect(getMeta).not.toHaveBeenCalled();
    expect(logger.warn).not.toHaveBeenCalledWith(
      '[task-specs] index getMeta failed',
      expect.anything(),
    );
    service.dispose();
  });

  /**
   * The reason this fix was chosen over deferring the whole warm-up: on a host
   * where the connection NEVER opens (ABI mismatch, missing native binary) the
   * contract doc must still land. Skipping only the write keeps that free.
   */
  it('still writes the specs README when the store is not ready', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store } = offlineStore(logger);
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect(fs.writes).toEqual([norm(path.join(specsDir(), SPECS_README_FILE))]);
    expect(await fs.readFile(path.join(specsDir(), SPECS_README_FILE))).toBe(
      renderSpecsReadme(),
    );
    service.dispose();
  });

  /**
   * `specsDirExists` is written by `rebuild` from the scan, and
   * `ensureSpecsReadme` early-returns on it. A guard that skipped the scan too
   * would silently take the README with it — this is the assertion that proves
   * it did not.
   */
  it('still records specsDirExists from the scan when the store is not ready', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store } = offlineStore(logger);
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect((await service.list(ROOT)).specsDirExists).toBe(true);
    service.dispose();
  });

  it('performs the real rebuild once the store reports ready', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const { store, isReady, replace } = offlineStore(logger);
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);
    expect(replace).not.toHaveBeenCalled();

    // What `startTaskSpecsIndex`'s `onDidOpen` subscription triggers.
    isReady.mockReturnValue(true);
    await service.ensureStarted(ROOT);

    expect(replace).toHaveBeenCalledTimes(1);
    expect((await service.list(ROOT)).tasks).toHaveLength(2);
    expect(logger.warn).not.toHaveBeenCalled();
    service.dispose();
  });

  it('writes without a skip log when the store is ready from the start', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const store = new InMemoryTaskIndexStore(logger);
    const replace = jest.spyOn(store, 'replaceWorkspace');
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect(replace).toHaveBeenCalledTimes(1);
    expect([
      ...jest.mocked(logger.debug).mock.calls,
      ...jest.mocked(logger.info).mock.calls,
    ]).toContainEqual([
      '[task-specs] index rebuild timing',
      expect.objectContaining({ trigger: 'activation', rows: 2 }),
    ]);
    expect(logger.warn).not.toHaveBeenCalled();
    expect((await service.list(ROOT)).tasks).toHaveLength(2);
    service.dispose();
  });

  /**
   * The guard removes ONE predicted failure from the warn channel. A store that
   * reported readiness and then failed — closed connection, full disk, corrupt
   * page — is unpredicted and must still be loud.
   */
  it('still WARNs when a store that reported READY fails the write anyway', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const store = new InMemoryTaskIndexStore(logger);
    jest.spyOn(store, 'replaceWorkspace').mockImplementation(() => {
      throw new Error('SQLITE_FULL: database or disk is full');
    });
    const service = buildServiceWith(fs, logger, store);

    await service.ensureStarted(ROOT);

    expect(logger.warn).toHaveBeenCalledWith(
      '[task-specs] index rebuild write failed',
      { error: 'SQLITE_FULL: database or disk is full' },
    );
    service.dispose();
  });
});

describe('TaskIndexService specs README (self-write suppression)', () => {
  function readmePath(): string {
    return path.join(specsDir(), SPECS_README_FILE);
  }

  it('writes the README with EXACTLY ONE rebuild (no self-triggered loop)', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    const scanSpy = jest.spyOn(scanner, 'scan');

    await service.ensureStarted(ROOT);

    // The README lands in the very directory this service watches. If the
    // write re-entered the watcher we would see a second scan here.
    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(fs.writes).toEqual([norm(readmePath())]);
    expect(await fs.readFile(readmePath())).toBe(renderSpecsReadme());
    service.dispose();
  });

  it('performs ZERO writes on a later start when the content already matches', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const first = buildService(fs);
    await first.ensureStarted(ROOT);
    first.dispose();
    expect(fs.writes).toHaveLength(1);

    fs.writes.length = 0;
    const second = buildService(fs);
    await second.ensureStarted(ROOT);

    expect(fs.writes).toEqual([]);
    second.dispose();
  });

  it('ignores watcher events for the generated README', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const service = buildService(fs);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((e) => events.push(e));

      await service.ensureStarted(ROOT);
      fs.fireChange(readmePath());
      fs.fireCreate(readmePath());

      jest.advanceTimersByTime(300);
      await flush();

      expect(events).toHaveLength(0);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not materialize .ptah/specs when the workspace has no specs dir', async () => {
    const fs = new FakeFs();
    const service = buildService(fs);

    await service.ensureStarted(ROOT);

    expect(fs.writes).toEqual([]);
    expect(await fs.exists(readmePath())).toBe(false);
    service.dispose();
  });
});

describe('TaskIndexService watcher debounce', () => {
  it('retries a ready-store watcher write after folder and full writes fail', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, store, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const folderWrite = jest
        .spyOn(store, 'applyFolderChanges')
        .mockImplementationOnce(() => {
          throw new Error('folder write failed');
        });
      const fullWrite = jest
        .spyOn(store, 'replaceWorkspace')
        .mockImplementationOnce(() => {
          throw new Error('full write failed');
        });
      const scan = jest.spyOn(scanner, 'scanFolders');
      const name = 'TASK_2026_004';
      fs.setFile(carrier(name), validTask(name));
      fs.fireCreate(carrier(name));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(folderWrite).toHaveBeenCalledTimes(1);
      expect(fullWrite).toHaveBeenCalledTimes(1);
      expect(
        (await service.list(ROOT)).tasks.map((task) => task.id),
      ).not.toContain(name);
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(2);
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        name,
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not suppress an unscanned watcher folder after a folder write', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      const { service } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const a = 'TASK_2026_001';
      const b = 'TASK_2026_002';
      fs.setFile(carrier(a), validTask(a));
      fs.setFile(carrier(b), validTask(b));
      fs.fireCreate(carrier(a));
      fs.fireCreate(carrier(b));
      const write = service.applyFolderChange(ROOT, a);
      await flush();
      jest.advanceTimersByTime(300);
      await write;
      await flush();
      await flush();
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toEqual([
        a,
        b,
      ]);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('uses folder mode for a watcher status change with graph links', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      const { service, scanner, logger, store } = buildServiceWithParts(fs);
      fs.setFile(
        carrier('TASK_2026_001'),
        validTask('TASK_2026_001').replace(
          'status: backlog',
          'status: backlog\nparent: TASK_2026_002\nrelates_to: [TASK_2026_002]',
        ),
      );
      fs.setFile(carrier('TASK_2026_002'), validTask('TASK_2026_002'));
      await service.ensureStarted(ROOT);
      const full = jest.spyOn(scanner, 'scan');
      fs.setFile(
        carrier('TASK_2026_001'),
        (await fs.readFile(carrier('TASK_2026_001'))).replace(
          'status: backlog',
          'status: in_review',
        ),
      );
      fs.fireChange(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).not.toHaveBeenCalled();
      expect(
        store.listByWorkspace(normalizeWorkspaceRoot(ROOT))[0].status,
      ).toBe('in_review');
      expect(logger.debug).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ mode: 'folders' }),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('preserves parent cycle issues during a folder rebuild', async () => {
    const fs = new FakeFs();
    fs.setFile(
      carrier('TASK_2026_001'),
      validTask('TASK_2026_001').replace(
        'status: backlog',
        'status: backlog\nparent: TASK_2026_002',
      ),
    );
    fs.setFile(
      carrier('TASK_2026_002'),
      validTask('TASK_2026_002').replace(
        'status: backlog',
        'status: backlog\nparent: TASK_2026_001',
      ),
    );
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const full = jest.spyOn(scanner, 'scan');
    fs.setFile(
      carrier('TASK_2026_001'),
      (await fs.readFile(carrier('TASK_2026_001'))).replace(
        'status: backlog',
        'status: in_review',
      ),
    );
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    expect(full).not.toHaveBeenCalled();
    expect(
      (await service.list(ROOT)).tasks.find(
        (task) => task.id === 'TASK_2026_001',
      )?.validationIssues,
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ code: 'parent_cycle' }),
      ]),
    );
    service.dispose();
  });

  it('uses a full scan when an existing task changes parent', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const full = jest.spyOn(scanner, 'scan');
    fs.setFile(
      carrier('TASK_2026_001'),
      validTask('TASK_2026_001').replace(
        'status: backlog',
        'status: backlog\nparent: TASK_2026_002',
      ),
    );
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    expect(full).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('uses a full scan when a deleted folder is referenced', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.setFile(
      carrier('TASK_2026_002'),
      validTask('TASK_2026_002').replace(
        'status: backlog',
        'status: backlog\nrelates_to: [TASK_2026_001]',
      ),
    );
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const full = jest.spyOn(scanner, 'scan');
    fs.deleteFile(carrier('TASK_2026_001'));
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    expect(full).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('uses a full scan when a created folder resolves a dangling parent', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      fs.setFile(
        carrier('TASK_2026_002'),
        validTask('TASK_2026_002').replace(
          'status: backlog',
          'status: backlog\nparent: TASK_2026_001',
        ),
      );
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const full = jest.spyOn(scanner, 'scan');
      const folders = jest.spyOn(scanner, 'scanFolders');
      fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
      fs.fireCreate(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      expect(folders).toHaveBeenCalledTimes(1);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('falls back to a full scan when a watcher folder store read fails', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      fs.setFile(
        carrier('TASK_2026_001'),
        validTask('TASK_2026_001').replace(
          'status: backlog',
          'status: backlog\nparent: TASK_2026_002',
        ),
      );
      fs.setFile(
        carrier('TASK_2026_002'),
        validTask('TASK_2026_002').replace(
          'status: backlog',
          'status: backlog\nparent: TASK_2026_001',
        ),
      );
      const { service, scanner, store } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = store.listByWorkspace.bind(store);
      jest
        .spyOn(store, 'listByWorkspace')
        .mockImplementationOnce(() => {
          throw new Error('read failed');
        })
        .mockImplementation(original);
      const full = jest.spyOn(scanner, 'scan');
      const replace = jest.spyOn(store, 'replaceWorkspace');
      const apply = jest.spyOn(store, 'applyFolderChanges');
      fs.setFile(
        carrier('TASK_2026_001'),
        validTask('TASK_2026_001').replace(
          'status: backlog',
          'status: in_review\nparent: TASK_2026_002',
        ),
      );
      fs.fireChange(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      expect(replace).toHaveBeenCalledTimes(1);
      expect(apply).not.toHaveBeenCalled();
      expect(replace.mock.calls[0][1][0].validationIssues).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ code: 'parent_cycle' }),
        ]),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('updates, deletes, and adds only touched folders without a full scan', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const full = jest.spyOn(scanner, 'scan');
    const folders = jest.spyOn(scanner, 'scanFolders');
    const before = (await service.list(ROOT)).tasks.find(
      (task) => task.id === 'TASK_2026_002',
    );
    fs.setFile(
      carrier('TASK_2026_001'),
      validTask('TASK_2026_001').replace('backlog', 'in_review'),
    );
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    expect(
      (await service.list(ROOT)).tasks.find(
        (task) => task.id === 'TASK_2026_001',
      )?.status,
    ).toBe('in_review');
    expect(
      (await service.list(ROOT)).tasks.find(
        (task) => task.id === 'TASK_2026_002',
      ),
    ).toEqual(before);
    fs.deleteFile(carrier('TASK_2026_001'));
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    expect(
      (await service.list(ROOT)).tasks.map((task) => task.id),
    ).not.toContain('TASK_2026_001');
    fs.setFile(carrier('TASK_2026_004'), validTask('TASK_2026_004'));
    await service.applyFolderChange(ROOT, 'TASK_2026_004');
    expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
      'TASK_2026_004',
    );
    expect(folders).toHaveBeenCalledTimes(3);
    expect(full).not.toHaveBeenCalled();
    service.dispose();
  });

  it('uses a full scan when the persisted excluded count has no loaded rows', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner, store } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    expect((await service.list(ROOT)).excludedCount).toBe(1);
    // A new process: the SQLite store has the persisted count but no rows.
    const original = store.getMeta.bind(store);
    const meta = jest.spyOn(store, 'getMeta').mockImplementation((root) => {
      const persisted = original(root);
      return persisted ? { ...persisted, excluded: [] } : null;
    });
    const full = jest.spyOn(scanner, 'scan');
    const folders = jest.spyOn(scanner, 'scanFolders');
    fs.setFile(
      carrier('TASK_2026_001'),
      validTask('TASK_2026_001').replace('backlog', 'in_review'),
    );
    await service.applyFolderChange(ROOT, 'TASK_2026_001');
    meta.mockRestore();
    expect(folders).not.toHaveBeenCalled();
    expect(full).toHaveBeenCalledTimes(1);
    const result = await service.list(ROOT);
    expect(result.excludedCount).toBe(1);
    expect(result.excluded.map((row) => row.folderName)).toEqual([
      'TASK_2026_003',
    ]);
    expect(
      result.tasks.find((task) => task.id === 'TASK_2026_001')?.status,
    ).toBe('in_review');
    service.dispose();
  });

  it('returns folder counts without reading the store after the write', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, store } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const original = store.listByWorkspace.bind(store);
    const read = jest
      .spyOn(store, 'listByWorkspace')
      .mockImplementationOnce(original)
      .mockImplementation(() => {
        throw new Error('unexpected second read');
      });
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    await expect(
      service.applyFolderChange(ROOT, 'TASK_2026_007'),
    ).resolves.toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('falls back to a full scan for an unknown watcher event and an oversized batch', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const full = jest.spyOn(scanner, 'scan');
      fs.fireChange(specsDir());
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 65; i++) {
        const name = `TASK_2026_${String(i + 100).padStart(3, '0')}`;
        fs.setFile(carrier(name), validTask(name));
        fs.fireCreate(carrier(name));
      }
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(2);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries an unknown-only watcher event after its full scan rejects', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = scanner.scan.bind(scanner);
      const full = jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('transient scan failure'))
        .mockImplementation(original);
      fs.fireChange(specsDir());
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(2);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('backs off consecutive unknown-only watcher flush failures', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = scanner.scan.bind(scanner);
      const full = jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('first'))
        .mockRejectedValueOnce(new Error('second'))
        .mockImplementation(original);
      fs.fireChange(specsDir());
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(2);
      jest.advanceTimersByTime(4000);
      await flush();
      await flush();
      expect(full).toHaveBeenCalledTimes(3);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('coalesces distinct changed folders into one scoped scan', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const folders = jest.spyOn(scanner, 'scanFolders');
      for (const name of ['TASK_2026_004', 'TASK_2026_005', 'TASK_2026_006']) {
        fs.setFile(carrier(name), validTask(name));
        fs.fireCreate(carrier(name));
      }
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(folders).toHaveBeenCalledTimes(1);
      expect(folders).toHaveBeenCalledWith(normalizeWorkspaceRoot(ROOT), [
        'TASK_2026_004',
        'TASK_2026_005',
        'TASK_2026_006',
      ]);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
  it('rebuilds a folder changed after the scan read it', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      const name = 'TASK_2026_001';
      fs.setFile(carrier(name), validTask(name));
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = scanner.scan.bind(scanner);
      const scan = jest
        .spyOn(scanner, 'scan')
        .mockImplementationOnce(async (root) => {
          const snapshot = await original(root);
          fs.setFile(
            carrier(name),
            validTask(name).replace('backlog', 'in_review'),
          );
          fs.fireChange(carrier(name));
          return snapshot;
        })
        .mockImplementation(original);
      await service.reindex(ROOT);
      expect((await service.list(ROOT)).tasks[0].status).toBe('backlog');
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      expect((await service.list(ROOT)).tasks[0].status).toBe('in_review');
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
  it('skips an unchanged child and rebuilds after a same-size edit or deletion', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
      const logger = makeLogger();
      const store = new InMemoryTaskIndexStore(logger);
      const service = buildServiceWith(fs, logger, store);
      const replace = jest.spyOn(store, 'applyFolderChanges');
      await service.ensureStarted(ROOT);
      expect(replace).toHaveBeenCalledTimes(0);
      fs.fireChange(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(0);
      fs.setFile(
        carrier('TASK_2026_001'),
        validTask('TASK_2026_001').replace('backlog', 'active '),
      );
      fs.fireChange(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(1);
      fs.deleteFile(carrier('TASK_2026_001'));
      fs.fireDelete(carrier('TASK_2026_001'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(2);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('coalesces a burst of N events into ONE flush + ONE event', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const service = buildService(fs);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((e) => events.push(e));

      await service.ensureStarted(ROOT);
      fs.setFile(carrier('TASK_2026_004'), validTask('TASK_2026_004'));

      fs.fireChange(carrier('TASK_2026_004'));
      fs.fireChange(carrier('TASK_2026_004'));
      fs.fireCreate(carrier('TASK_2026_004'));
      expect(events).toHaveLength(0); // still debouncing

      jest.advanceTimersByTime(300);
      await flush();
      await flush();

      expect(events).toHaveLength(1);
      expect(events[0].reason).toBe('watcher');
      expect(events[0].folderNames).toEqual(['TASK_2026_004']);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('ignores registry.md and .archive/ watcher events', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const service = buildService(fs);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((e) => events.push(e));

      await service.ensureStarted(ROOT);
      fs.fireChange(path.join(specsDir(), 'registry.md'));
      fs.fireChange(path.join(specsDir(), '.archive', 'TASK_OLD', 'task.md'));

      jest.advanceTimersByTime(300);
      await flush();

      expect(events).toHaveLength(0);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('TaskIndexService write-order (applyFolderChange)', () => {
  it('coalesces five writers and settles them after one rebuild', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const scan = jest.spyOn(scanner, 'scanFolders');
      const settled: string[] = [];
      const names = [7, 8, 9, 10, 11].map((n) => `TASK_2026_0${n}`);
      const writes = names.map((name) => {
        fs.setFile(carrier(name), validTask(name));
        return service.applyFolderChange(ROOT, name).then(() => {
          settled.push(name);
        });
      });
      await flush();
      expect(scan).not.toHaveBeenCalled();
      expect(settled).toHaveLength(0);
      jest.advanceTimersByTime(300);
      await Promise.all(writes);
      expect(scan).toHaveBeenCalledTimes(1);
      expect(settled).toHaveLength(5);
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toEqual(
        expect.arrayContaining(names),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rebuilds a writer folder even when its fingerprint is unchanged', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const scan = jest.spyOn(scanner, 'scanFolders');
      const write = service.applyFolderChange(ROOT, 'TASK_2026_001');
      await flush();
      jest.advanceTimersByTime(300);
      await write;
      expect(scan).toHaveBeenCalledTimes(1);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a writer promise when its rebuild fails', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('scan failed'));
      jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValueOnce(new Error('folder scan failed'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await expect(write).rejects.toThrow('scan failed');
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a writer when the ready store does not persist the rebuild', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, store } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest.spyOn(store, 'applyFolderChanges').mockImplementationOnce(() => {
        throw new Error('folder write failed');
      });
      jest.spyOn(store, 'replaceWorkspace').mockImplementationOnce(() => {
        throw new Error('full write failed');
      });
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await expect(write).rejects.toThrow('task index write not persisted');
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('retries a failed writer batch with write reason and indexes the folder', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((event) => events.push(event));
      await service.ensureStarted(ROOT);
      jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('scan failed'));
      jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValueOnce(new Error('folder scan failed'));
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await expect(write).rejects.toThrow('scan failed');
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        'TASK_2026_007',
      );
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: 'write',
            folderNames: ['TASK_2026_007'],
          }),
        ]),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('emits watcher reason for a watcher-only batch', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const service = buildService(fs);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((event) => events.push(event));
      await service.ensureStarted(ROOT);
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            reason: 'watcher',
            folderNames: ['TASK_2026_007'],
          }),
        ]),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('settles a pending writer when the watcher state is disposed', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const scan = jest.spyOn(scanner, 'scanFolders');
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      service.dispose();
      await write;
      expect(scan).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a trailing dispose drain silent while an earlier writer rebuild finishes', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((event) => events.push(event));
      const original = scanner.scanFolders.bind(scanner);
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const scan = jest
        .spyOn(scanner, 'scanFolders')
        .mockImplementationOnce(async (root, names) => {
          await gate;
          return original(root, names);
        });
      for (const name of ['TASK_2026_007', 'TASK_2026_008']) {
        fs.setFile(carrier(name), validTask(name));
      }
      const first = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      const second = service.applyFolderChange(ROOT, 'TASK_2026_008');
      await flush();
      service.dispose();
      release?.();
      await Promise.all([first, second]);
      expect(scan).toHaveBeenCalledTimes(2);
      expect(events.map((event) => event.folderNames)).toEqual([
        ['TASK_2026_007'],
      ]);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a dispose-drained writer when a ready store does not persist it', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, store } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest.spyOn(store, 'applyFolderChanges').mockImplementationOnce(() => {
        throw new Error('folder write failed');
      });
      jest.spyOn(store, 'replaceWorkspace').mockImplementationOnce(() => {
        throw new Error('full write failed');
      });
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      const rejected = expect(write).rejects.toThrow(
        'task index write not persisted',
      );
      await flush();
      service.dispose();
      await rejected;

      const offline = buildServiceWithParts(fs);
      jest.spyOn(offline.store, 'isReady').mockReturnValue(false);
      await offline.service.ensureStarted(ROOT);
      const offlineWrite = offline.service.applyFolderChange(
        ROOT,
        'TASK_2026_007',
      );
      await flush();
      offline.service.dispose();
      await expect(offlineWrite).resolves.toBe(false);
    } finally {
      jest.useRealTimers();
    }
  });

  it('rejects a pending writer when its dispose drain rebuild fails', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('drain failed'));
      jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValueOnce(new Error('folder drain failed'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      const rejected = expect(write).rejects.toThrow('drain failed');
      service.dispose();
      await rejected;
    } finally {
      jest.useRealTimers();
    }
  });

  it('finishes an active writer flush before disposing the rebuild queue', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const queue: { dispose: () => void } = Reflect.get(
        service,
        'rebuildQueue',
      );
      const disposeQueue = jest.spyOn(queue, 'dispose');
      const scan = jest.spyOn(scanner, 'scanFolders');
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered: (() => void) | undefined;
      const fingerprintEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const readDirectory = fs.readDirectory.bind(fs);
      jest.spyOn(fs, 'readDirectory').mockImplementationOnce(async (folder) => {
        entered?.();
        await gate;
        return readDirectory(folder);
      });
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await fingerprintEntered;
      service.dispose();
      expect(disposeQueue).not.toHaveBeenCalled();
      release?.();
      await write;
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      expect(disposeQueue).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not arm a retry when an active flush fails after disposal', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      let entered: (() => void) | undefined;
      const fingerprintEntered = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const readDirectory = fs.readDirectory.bind(fs);
      jest.spyOn(fs, 'readDirectory').mockImplementationOnce(async (folder) => {
        entered?.();
        await gate;
        return readDirectory(folder);
      });
      const scan = jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('scan failed'));
      jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValueOnce(new Error('folder scan failed'));
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      const rejected = expect(write).rejects.toThrow('scan failed');
      await flush();
      jest.advanceTimersByTime(300);
      await fingerprintEntered;
      service.dispose();
      release?.();
      await rejected;
      await flush();
      expect(jest.getTimerCount()).toBe(0);
      jest.advanceTimersByTime(1000);
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('runs a direct write rebuild when no watcher state exists', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    // Remove the state and stub startup to exercise the no-watcher fallback.
    const states: Map<string, object> = Reflect.get(service, 'states');
    states.delete(normalizeWorkspaceRoot(ROOT));
    jest.spyOn(service, 'ensureStarted').mockResolvedValue(null);
    const scan = jest.spyOn(scanner, 'scanFolders');
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    await service.applyFolderChange(ROOT, 'TASK_2026_007');
    expect(scan).toHaveBeenCalledTimes(1);
    service.dispose();
  });

  it('commits and pushes once for a writer notification plus its watcher echo', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const logger = makeLogger();
      const store = new InMemoryTaskIndexStore(logger);
      const replace = jest.spyOn(store, 'applyFolderChanges');
      const service = buildServiceWith(fs, logger, store);
      const events: TaskIndexChangeEvent[] = [];
      service.onDidChangeIndex((event) => events.push(event));
      await service.ensureStarted(ROOT);
      replace.mockClear();
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      fs.fireCreate(carrier('TASK_2026_007'));
      await flush();
      jest.advanceTimersByTime(300);
      await write;
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(1);
      expect(events).toHaveLength(1);
      expect(events[0].reason).toBe('write');
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        'TASK_2026_007',
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('runs one trailing rebuild when another request arrives during a scan', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const original = scanner.scanFolders.bind(scanner);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scan = jest
      .spyOn(scanner, 'scanFolders')
      .mockImplementationOnce(async (root, names) => {
        await gate;
        return original(root, names);
      });
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    const first = service.applyFolderChange(ROOT, 'TASK_2026_007');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    const second = service.applyFolderChange(ROOT, 'TASK_2026_007');
    const third = service.applyFolderChange(ROOT, 'TASK_2026_007');
    await flush();
    release?.();
    await Promise.all([first, second, third]);
    expect(scan).toHaveBeenCalledTimes(2);
    service.dispose();
  });

  it('merges every overlapping folder and settles callers after their run', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((event) => events.push(event));
    const original = scanner.scanFolders.bind(scanner);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scan = jest
      .spyOn(scanner, 'scanFolders')
      .mockImplementationOnce(async (root, names) => {
        await gate;
        return original(root, names);
      });
    for (const name of ['TASK_2026_007', 'TASK_2026_008', 'TASK_2026_009']) {
      fs.setFile(carrier(name), validTask(name));
    }
    const settled: string[] = [];
    const first = service.applyFolderChange(ROOT, 'TASK_2026_007').then(() => {
      settled.push('first');
    });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    const second = service.applyFolderChange(ROOT, 'TASK_2026_008').then(() => {
      settled.push('second');
    });
    const third = service.applyFolderChange(ROOT, 'TASK_2026_009').then(() => {
      settled.push('third');
    });
    await flush();
    release?.();
    await Promise.all([first, second, third]);
    expect(scan).toHaveBeenCalledTimes(2);
    expect(events[1].folderNames).toEqual(['TASK_2026_008', 'TASK_2026_009']);
    expect(settled).toEqual(
      expect.arrayContaining(['first', 'second', 'third']),
    );
    service.dispose();
  });

  it('runs a full scan when an unknown event follows a trailing writer folder rebuild', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = scanner.scanFolders.bind(scanner);
      let release: (() => void) | undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      jest
        .spyOn(scanner, 'scanFolders')
        .mockImplementationOnce(async (root, names) => {
          await gate;
          return original(root, names);
        });
      const full = jest.spyOn(scanner, 'scan');
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const first = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await flush();
      fs.setFile(carrier('TASK_2026_008'), validTask('TASK_2026_008'));
      const writer = service.applyFolderChange(ROOT, 'TASK_2026_008');
      fs.fireChange(specsDir());
      await flush();
      jest.advanceTimersByTime(300);
      await flush();
      release?.();
      await Promise.all([first, writer]);
      await flush();
      await flush();
      expect(full).toHaveBeenCalled();
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        'TASK_2026_008',
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('runs the trailing rebuild after a rejected first run and accepts later requests', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    jest.spyOn(scanner, 'scan').mockRejectedValueOnce(new Error('scan failed'));
    let rejectScan: ((error: Error) => void) | undefined;
    const gate = new Promise<never>((_resolve, reject) => {
      rejectScan = reject;
    });
    const scan = jest
      .spyOn(scanner, 'scanFolders')
      .mockImplementationOnce(() => gate);
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    const first = service.applyFolderChange(ROOT, 'TASK_2026_007');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    fs.setFile(carrier('TASK_2026_008'), validTask('TASK_2026_008'));
    const second = service.applyFolderChange(ROOT, 'TASK_2026_008');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    rejectScan?.(new Error('scan failed'));
    await expect(first).rejects.toThrow('scan failed');
    await second;
    fs.setFile(carrier('TASK_2026_009'), validTask('TASK_2026_009'));
    await service.applyFolderChange(ROOT, 'TASK_2026_009');
    expect(scan).toHaveBeenCalledTimes(3);
    expect((await scanner.scan(ROOT)).tasks).toHaveLength(5);
    service.dispose();
  });

  it('runs one later trailing rebuild when two callers overlap after a rejected run', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    jest
      .spyOn(scanner, 'scan')
      .mockRejectedValueOnce(new Error('first run failed'));
    const original = scanner.scanFolders.bind(scanner);
    let rejectFirst: ((error: Error) => void) | undefined;
    let releaseSecond: (() => void) | undefined;
    const firstGate = new Promise<never>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const secondGate = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    const scan = jest
      .spyOn(scanner, 'scanFolders')
      .mockImplementationOnce(() => firstGate)
      .mockImplementationOnce(async (root, names) => {
        await secondGate;
        return original(root, names);
      });
    for (const name of [
      'TASK_2026_007',
      'TASK_2026_008',
      'TASK_2026_009',
      'TASK_2026_010',
    ]) {
      fs.setFile(carrier(name), validTask(name));
    }
    const first = service.applyFolderChange(ROOT, 'TASK_2026_007');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    const second = service.applyFolderChange(ROOT, 'TASK_2026_008');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    rejectFirst?.(new Error('first run failed'));
    await expect(first).rejects.toThrow('first run failed');
    await flush();
    expect(scan).toHaveBeenCalledTimes(2);
    const third = service.applyFolderChange(ROOT, 'TASK_2026_009');
    const fourth = service.applyFolderChange(ROOT, 'TASK_2026_010');
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 320));
    releaseSecond?.();
    await Promise.all([second, third, fourth]);
    expect(scan).toHaveBeenCalledTimes(3);
    service.dispose();
  });

  it('rebuilds for a real edit and a delete after writer notifications', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const scan = jest.spyOn(scanner, 'scanFolders');
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const firstWrite = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await firstWrite;
      fs.setFile(
        carrier('TASK_2026_007'),
        validTask('TASK_2026_007').replace('backlog', 'active'),
      );
      fs.fireChange(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(2);
      fs.deleteFile(carrier('TASK_2026_007'));
      fs.fireDelete(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(3);
      expect(
        (await service.list(ROOT)).tasks.map((task) => task.id),
      ).not.toContain('TASK_2026_007');
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('requeues a watcher change when its rebuild fails', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest
        .spyOn(scanner, 'scan')
        .mockRejectedValueOnce(new Error('transient scan failure'));
      const original = scanner.scanFolders.bind(scanner);
      const scan = jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValueOnce(new Error('transient scan failure'))
        .mockImplementation(original);
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(1000);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(2);
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        'TASK_2026_007',
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the debounce timer of a newer event when a failed flush arms its retry', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const original = scanner.scanFolders.bind(scanner);
      let failFirstScan: (error: Error) => void = () => undefined;
      const scan = jest
        .spyOn(scanner, 'scanFolders')
        .mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              failFirstScan = reject;
            }),
        )
        .mockImplementation(original);
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(1);
      // A newer event arrives while the first flush is in progress.
      fs.setFile(carrier('TASK_2026_008'), validTask('TASK_2026_008'));
      fs.fireCreate(carrier('TASK_2026_008'));
      failFirstScan(new Error('transient scan failure'));
      await flush();
      await flush();
      // The 300 ms debounce of the newer event is not replaced by the 1 s retry.
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(2);
      const ids = (await service.list(ROOT)).tasks.map((task) => task.id);
      expect(ids).toEqual(
        expect.arrayContaining(['TASK_2026_007', 'TASK_2026_008']),
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps a watcher change pending after capped backoff', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      jest
        .spyOn(scanner, 'scan')
        .mockRejectedValue(new Error('permanent failure'));
      const scan = jest
        .spyOn(scanner, 'scanFolders')
        .mockRejectedValue(new Error('permanent failure'));
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      for (const [index, delay] of [300, 1000, 5000, 30000].entries()) {
        jest.advanceTimersByTime(delay);
        await flush();
        await flush();
        expect(scan).toHaveBeenCalledTimes(index + 1);
      }
      jest.advanceTimersByTime(30000);
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(5);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not retry a watcher rebuild when a change listener throws', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const logger = makeLogger();
      const store = new InMemoryTaskIndexStore(logger);
      const replace = jest.spyOn(store, 'applyFolderChanges');
      const service = buildServiceWith(fs, logger, store);
      await service.ensureStarted(ROOT);
      replace.mockClear();
      service.onDidChangeIndex(() => {
        throw new Error('listener failure');
      });
      const later = jest.fn();
      service.onDidChangeIndex(later);
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(1);
      expect(logger.warn).toHaveBeenCalledWith(
        '[task-specs] index change listener failed',
        {
          error: expect.any(Error),
          errorClass: 'Error',
        },
      );
      // A listener that throws does not stop the listeners after it.
      expect(later).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60000);
      await flush();
      expect(replace).toHaveBeenCalledTimes(1);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('does not suppress the watcher echo after a writer rebuild skips its write', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const logger = makeLogger();
      const store = new InMemoryTaskIndexStore(logger);
      const service = buildServiceWith(fs, logger, store);
      await service.ensureStarted(ROOT);
      const original = store.applyFolderChanges.bind(store);
      const replace = jest
        .spyOn(store, 'applyFolderChanges')
        .mockImplementationOnce(() => {
          throw new Error('transient SQLite failure');
        })
        .mockImplementation(original);
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await write;
      expect(replace).toHaveBeenCalledTimes(1);
      fs.fireCreate(carrier('TASK_2026_007'));
      jest.advanceTimersByTime(300);
      await flush();
      await flush();
      expect(replace).toHaveBeenCalledTimes(1);
      expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
        'TASK_2026_007',
      );
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('suppresses one watcher flush after two writer updates to the same carrier', async () => {
    jest.useFakeTimers({ doNotFake: ['setImmediate'] });
    try {
      const fs = new FakeFs();
      seedTwoValidOneExcluded(fs);
      const { service, scanner } = buildServiceWithParts(fs);
      await service.ensureStarted(ROOT);
      const scan = jest.spyOn(scanner, 'scanFolders');
      fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
      const firstWrite = service.applyFolderChange(ROOT, 'TASK_2026_007');
      await flush();
      jest.advanceTimersByTime(300);
      await firstWrite;
      fs.fireCreate(carrier('TASK_2026_007'));
      fs.setFile(
        carrier('TASK_2026_007'),
        validTask('TASK_2026_007').replace('backlog', 'active'),
      );
      const secondWrite = service.applyFolderChange(ROOT, 'TASK_2026_007');
      fs.fireChange(carrier('TASK_2026_007'));
      await flush();
      jest.advanceTimersByTime(300);
      await secondWrite;
      await flush();
      await flush();
      expect(scan).toHaveBeenCalledTimes(2);
      service.dispose();
    } finally {
      jest.useRealTimers();
    }
  });

  it('logs separate private phase durations without carrier content or paths', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    let now = 0;
    const read = fs.readFileBoundedNoFollow.bind(fs);
    jest
      .spyOn(fs, 'readFileBoundedNoFollow')
      .mockImplementationOnce(async (file, maxBytes) => {
        const result = await read(file, maxBytes);
        now += 17;
        return result;
      });
    const logger = makeLogger();
    const service = buildServiceWith(
      fs,
      logger,
      new InMemoryTaskIndexStore(logger),
      () => now,
    );
    await service.ensureStarted(ROOT);
    const calls = [
      ...jest.mocked(logger.debug).mock.calls,
      ...jest.mocked(logger.info).mock.calls,
    ];
    const timing = calls.find(
      ([message]) => message === '[task-specs] index rebuild timing',
    );
    expect(timing?.[1]).toEqual(
      expect.objectContaining({
        trigger: 'activation',
        carriers: 3,
        rows: 2,
        rootId: expect.stringMatching(/^[a-f0-9]{8}$/),
        activeRoots: 1,
        fingerprintMs: 17,
        scanMs: 0,
        rootRebuilds: 1,
        triggerRebuilds: 1,
        enumerateMs: expect.any(Number),
        readMs: expect.any(Number),
        parseValidateMs: expect.any(Number),
        sqliteReplaceMs: expect.any(Number),
        listenerMs: expect.any(Number),
        waitedMs: expect.any(Number),
        totalMs: expect.any(Number),
      }),
    );
    expect(JSON.stringify(timing)).not.toContain(ROOT);
    expect(JSON.stringify(timing)).not.toContain('body of');
    await service.reindex(ROOT);
    const rebuildLogs = [
      ...jest.mocked(logger.debug).mock.calls,
      ...jest.mocked(logger.info).mock.calls,
    ].filter(([message]) => message === '[task-specs] index rebuild timing');
    expect(rebuildLogs.map(([, metrics]) => metrics)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ rootRebuilds: 1, triggerRebuilds: 1 }),
        expect.objectContaining({ rootRebuilds: 2, triggerRebuilds: 1 }),
      ]),
    );
    service.dispose();
  });

  it('reparses the changed folder and emits a write event', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((e) => events.push(e));

    await service.ensureStarted(ROOT);
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    await service.applyFolderChange(ROOT, 'TASK_2026_007');

    const list = await service.list(ROOT);
    expect(list.tasks.map((t) => t.id)).toContain('TASK_2026_007');
    const writeEvents = events.filter((e) => e.reason === 'write');
    expect(writeEvents).toHaveLength(1);
    expect(writeEvents[0].folderNames).toEqual(['TASK_2026_007']);
    service.dispose();
  });
});

describe('TaskIndexService.reindex', () => {
  it('serializes reindex behind a scheduled write and keeps the latest rows', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    await service.ensureStarted(ROOT);
    const original = scanner.scan.bind(scanner);
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scan = jest
      .spyOn(scanner, 'scan')
      .mockImplementationOnce(async (root) => {
        await gate;
        return original(root);
      });
    fs.setFile(carrier('TASK_2026_007'), validTask('TASK_2026_007'));
    const write = service.applyFolderChange(ROOT, 'TASK_2026_007');
    await flush();
    fs.setFile(carrier('TASK_2026_008'), validTask('TASK_2026_008'));
    const reindex = service.reindex(ROOT);
    await flush();
    expect(scan).toHaveBeenCalledTimes(1);
    release?.();
    await Promise.all([write, reindex]);
    expect(scan).toHaveBeenCalledTimes(1);
    expect((await service.list(ROOT)).tasks.map((task) => task.id)).toEqual(
      expect.arrayContaining(['TASK_2026_007', 'TASK_2026_008']),
    );
    service.dispose();
  });
  it('reuses a successful first-start rebuild and still emits reindex', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, scanner } = buildServiceWithParts(fs);
    const scanSpy = jest.spyOn(scanner, 'scan');
    const events: TaskIndexChangeEvent[] = [];
    service.onDidChangeIndex((event) => events.push(event));

    const result = await service.reindex(ROOT);

    expect(scanSpy).toHaveBeenCalledTimes(1);
    expect(result.indexedCount).toBe(2);
    expect(result.excludedCount).toBe(1);
    expect(events).toEqual([
      {
        workspaceRoot: normalizeWorkspaceRoot(ROOT),
        folderNames: [],
        reason: 'reindex',
      },
    ]);
    service.dispose();
  });

  it('is equivalent to the watch-updated index (rebuild equivalence)', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    await service.ensureStarted(ROOT);
    fs.setFile(carrier('TASK_2026_008'), validTask('TASK_2026_008'));
    await service.applyFolderChange(ROOT, 'TASK_2026_008');
    const afterWatch = (await service.list(ROOT)).tasks;

    const res = await service.reindex(ROOT);
    const afterReindex = (await service.list(ROOT)).tasks;

    expect(res.indexedCount).toBe(3);
    expect(res.excludedCount).toBe(1);
    expect(afterReindex).toEqual(afterWatch);
    service.dispose();
  });
});

describe('TaskIndexService DI', () => {
  it('resolves without a clock registration', () => {
    const child = container.createChildContainer();
    const logger = makeLogger();
    const fs = createMockFileSystemProvider();
    const scanner = new TaskScannerService(fs, logger);
    const store = new InMemoryTaskIndexStore(logger);
    child.registerInstance(TOKENS.LOGGER, logger);
    child.registerInstance(PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER, fs);
    child.registerInstance(TASK_SPECS_TOKENS.TASK_SCANNER, scanner);
    child.registerInstance(TASK_SPECS_TOKENS.TASK_INDEX_STORE, store);
    const service = child.resolve(TaskIndexService);
    expect(service).toBeInstanceOf(TaskIndexService);
    service.dispose();
    child.clearInstances();
  });
});

describe('TaskIndexService.getDetail', () => {
  it('projects merged status in list, detail, and effective status filters', async () => {
    const fs = new FakeFs();
    const id = 'TASK_2026_001';
    fs.setFile(
      carrier(id),
      validTask(id).replace('status: backlog', 'status: in_review'),
    );
    const logger = makeLogger();
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      new TaskScannerService(fs as unknown as IFileSystemProvider, logger),
      new InMemoryTaskIndexStore(logger),
      undefined,
      { mergedTaskIds: () => new Set([id]) },
    );
    expect((await service.list(ROOT)).tasks[0]).toMatchObject({
      status: 'done',
      carrierStatus: 'in_review',
    });
    expect((await service.list(ROOT, { status: ['done'] })).tasks).toHaveLength(
      1,
    );
    expect(
      (await service.list(ROOT, { status: ['in_review'] })).tasks,
    ).toHaveLength(0);
    expect(
      (
        await service.list(ROOT, {
          filter: { ...EMPTY_TASK_FILTER, statuses: ['done'] },
        })
      ).tasks,
    ).toHaveLength(1);
    expect(await service.getDetail(ROOT, id)).toMatchObject({
      status: 'done',
      carrierStatus: 'in_review',
    });
    service.dispose();
  });

  // TASK_2026_2412 0d.1, 0d.3, 0d.4: git-only evidence, carrier untouched.
  it('projects strong git evidence as done with mergedEvidence; weak and indeterminate stay', async () => {
    const fs = new FakeFs();
    const ids = ['TASK_2026_001', 'TASK_2026_002', 'TASK_2026_003_ab'];
    for (const id of ids) {
      fs.setFile(
        carrier(id),
        validTask(id).replace('status: backlog', 'status: in_review'),
      );
    }
    const commit = {
      shortSha: 'abc1234',
      date: '2026-12-01',
      subject: 'feat: x',
      prNumber: 12,
      kind: 'implementation' as const,
    };
    const git = new Map<string, GitTaskEvidence>([
      [
        'TASK_2026_001',
        {
          taskId: 'TASK_2026_001',
          verdict: 'merged',
          strength: 'weak',
          commits: [commit],
          mergedBy: commit,
        },
      ],
      [
        'TASK_2026_002',
        {
          taskId: 'TASK_2026_002',
          verdict: 'indeterminate',
          strength: null,
          commits: [commit],
          mergedBy: null,
        },
      ],
      [
        'TASK_2026_003_AB',
        {
          taskId: 'TASK_2026_003_AB',
          verdict: 'merged',
          strength: 'strong',
          commits: [commit],
          mergedBy: commit,
        },
      ],
    ]);
    const logger = makeLogger();
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      new TaskScannerService(fs as unknown as IFileSystemProvider, logger),
      new InMemoryTaskIndexStore(logger),
      undefined,
      { mergedTaskIds: () => new Set<string>(), gitEvidence: () => git },
    );
    const byId = new Map(
      (await service.list(ROOT)).tasks.map((t) => [t.id, t]),
    );
    expect(byId.get('TASK_2026_001')).toMatchObject({ status: 'in_review' });
    expect(byId.get('TASK_2026_001')?.mergedEvidence).toBeUndefined();
    expect(byId.get('TASK_2026_002')).toMatchObject({ status: 'in_review' });
    expect(byId.get('TASK_2026_003_ab')).toMatchObject({
      status: 'done',
      carrierStatus: 'in_review',
      mergedEvidence: {
        sha: 'abc1234',
        date: '2026-12-01',
        subject: 'feat: x',
        prNumber: 12,
      },
    });
    expect(service.mergeKnowledge(ROOT, 'TASK_2026_003_ab')).toBe('git');
    expect(await service.getDetail(ROOT, 'TASK_2026_003_ab')).toMatchObject({
      status: 'done',
      mergedEvidence: { sha: 'abc1234' },
    });
    // Carrier bytes unchanged (0d.3): nothing wrote a task.md.
    expect(fs.writes.filter((p) => p.endsWith('task.md'))).toEqual([]);
    service.dispose();
  });

  it('falls back to the close-out set when the git evidence provider throws (0d.8)', async () => {
    const fs = new FakeFs();
    const id = 'TASK_2026_001';
    fs.setFile(
      carrier(id),
      validTask(id).replace('status: backlog', 'status: in_review'),
    );
    const logger = makeLogger();
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      new TaskScannerService(fs as unknown as IFileSystemProvider, logger),
      new InMemoryTaskIndexStore(logger),
      undefined,
      {
        mergedTaskIds: () => new Set([id]),
        gitEvidence: () => {
          throw new Error('boom');
        },
      },
    );
    expect((await service.list(ROOT)).tasks[0]).toMatchObject({
      status: 'done',
    });
    service.dispose();
  });
  it.each(['TASK_2026_123_ABC', 'TASK_2026_123_ab_cd'])(
    'reads every board-listed folder %s',
    async (folder) => {
      const fs = new FakeFs();
      fs.setFile(carrier(folder), validTask(folder));
      const service = buildService(fs);

      const board = await service.list(ROOT);
      expect(board.tasks.map((task) => task.id)).toContain(folder);
      expect(
        await service.readFolderMarkdown(ROOT, folder, 'task.md'),
      ).toMatchObject({
        state: 'ready',
        content: validTask(folder),
      });
      expect(await service.listFolderEntries(ROOT, folder, '')).toMatchObject({
        state: 'ready',
        entries: [{ name: 'task.md', kind: 'file' }],
      });
      expect(await service.getDetail(ROOT, folder)).toMatchObject({
        id: folder,
        body: `body of ${folder}`,
      });
      service.dispose();
    },
  );

  it.each(['', '..', 'a/b', 'a\\b', 'C:work'])(
    'rejects unsafe task folder %j in contained reads',
    async (folder) => {
      const fs = new FakeFs();
      const service = buildService(fs);
      expect(
        (await service.readFolderMarkdown(ROOT, folder, 'task.md')).state,
      ).toBe('rejected');
      expect((await service.listFolderEntries(ROOT, folder, '')).state).toBe(
        'rejected',
      );
      await expect(service.getDetail(ROOT, folder)).rejects.toThrow('rejected');
      service.dispose();
    },
  );

  it('reports a scanned but unreadable folder name as excluded', async () => {
    const fs = new FakeFs();
    fs.setFile(
      carrier('TASK_2026_123:stream'),
      validTask('TASK_2026_123:stream'),
    );
    const service = buildService(fs);

    const board = await service.list(ROOT);
    expect(board.tasks).toEqual([]);
    expect(board.excluded).toContainEqual({
      folderName: 'TASK_2026_123:stream',
      reason: 'unreadable',
    });
    expect(board.excludedCount).toBe(1);
    service.dispose();
  });

  it('returns body + folder artifacts for a valid task', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    const detail = await service.getDetail(ROOT, 'TASK_2026_001');

    expect(detail).not.toBeNull();
    expect(detail?.body).toContain('body of TASK_2026_001');
    expect(detail?.artifacts).toContain('task.md');
    service.dispose();
  });

  it('returns null for a missing task', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    expect(await service.getDetail(ROOT, 'TASK_2026_999')).toBeNull();
    service.dispose();
  });
});

describe('TaskIndexService.readRoundJudge', () => {
  function seedJudge(fs: FakeFs, folder: string, round: number): void {
    fs.setFile(carrier(folder), validTask(folder));
    fs.setFile(
      path.join(specsDir(), folder, roundJudgeFile(round)),
      `## VERDICT\n\nREVISE (round ${round})`,
    );
  }

  it('reads the report for the requested round', async () => {
    const fs = new FakeFs();
    seedJudge(fs, 'TASK_2026_001', 1);
    const service = buildService(fs);

    await expect(
      service.readRoundJudge(ROOT, 'TASK_2026_001', 1),
    ).resolves.toBe('## VERDICT\n\nREVISE (round 1)');
    service.dispose();
  });

  /**
   * The path must be COMPOSED from the shared contract, never hand-written —
   * Duty 1 of the contract guard permits the literal only in
   * `task-spec.contract.ts`. Asserting against `roundJudgeFile()` rather than
   * against a string here is what makes a drift in the contract fail this test
   * instead of silently reading a file that no longer exists.
   */
  it('composes the filename via roundJudgeFile(), not a literal', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.setFile(
      path.join(specsDir(), 'TASK_2026_001', roundJudgeFile(2)),
      'round two',
    );
    const service = buildService(fs);

    await expect(
      service.readRoundJudge(ROOT, 'TASK_2026_001', 2),
    ).resolves.toBe('round two');
    // Round 1 shares the folder but not the name — proves `round` selects.
    await expect(
      service.readRoundJudge(ROOT, 'TASK_2026_001', 1),
    ).resolves.toBeNull();
    service.dispose();
  });

  /**
   * An unjudged round is the ORDINARY state of a run in progress, not a fault.
   * Round 2 has no report while round 1 is still being revised.
   */
  it('returns null for an unjudged round rather than throwing', async () => {
    const fs = new FakeFs();
    seedJudge(fs, 'TASK_2026_001', 1);
    const service = buildService(fs);

    await expect(
      service.readRoundJudge(ROOT, 'TASK_2026_001', 3),
    ).resolves.toBeNull();
    service.dispose();
  });

  it('returns null for a folder that does not exist', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const service = buildService(fs);

    await expect(
      service.readRoundJudge(ROOT, 'TASK_2026_999', 1),
    ).resolves.toBeNull();
    service.dispose();
  });
});

describe('task folder read and listing', () => {
  it('rejects a linked recognized document and a linked carrier', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const document = path.join(specsDir(), 'TASK_2026_001', 'context.md');
    fs.setFile(document, 'outside');
    const original = fs.lstat.bind(fs);
    fs.lstat = jest.fn(async (p) =>
      norm(p) === norm(document)
        ? { type: FileType.SymbolicLink, size: 0, ctime: 0, mtime: 0 }
        : original(p),
    );
    const service = buildService(fs);
    await expect(
      service.readArtifact(ROOT, 'TASK_2026_001', 'context.md'),
    ).rejects.toThrow('rejected');
    fs.lstat = jest.fn(async (p) =>
      norm(p) === norm(carrier('TASK_2026_001'))
        ? { type: FileType.SymbolicLink, size: 0, ctime: 0, mtime: 0 }
        : original(p),
    );
    await expect(service.getDetail(ROOT, 'TASK_2026_001')).rejects.toThrow(
      'rejected',
    );
    service.dispose();
  });

  it('rejects an oversized recognized document before reading it', async () => {
    const fs = new FakeFs();
    const document = path.join(specsDir(), 'TASK_2026_001', 'context.md');
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.setFile(document, 'x'.repeat(1048577));
    const read = jest.spyOn(fs, 'readFileBoundedNoFollow');
    const service = buildService(fs);
    await expect(
      service.readArtifact(ROOT, 'TASK_2026_001', 'context.md'),
    ).rejects.toThrow('too_large');
    expect(read).not.toHaveBeenCalled();
    service.dispose();
  });

  it('rejects a directory swapped during enumeration', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const directory = norm(path.join(specsDir(), 'TASK_2026_001'));
    const original = fs.realpath.bind(fs);
    let swapped = false;
    const read = fs.readDirectory.bind(fs);
    fs.readDirectory = jest.fn(async (p) => {
      const entries = await read(p);
      swapped = true;
      return entries;
    });
    fs.realpath = jest.fn(async (p) =>
      swapped && norm(p) === directory ? '/outside' : original(p),
    );
    const service = buildService(fs);
    expect(
      (await service.listFolderEntries(ROOT, 'TASK_2026_001', '')).state,
    ).toBe('rejected');
    service.dispose();
  });

  it('accepts a child write during listing even when directory timestamps change', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const directory = norm(path.join(specsDir(), 'TASK_2026_001'));
    const originalStat = fs.lstat.bind(fs);
    const originalRead = fs.readDirectory.bind(fs);
    let wrote = false;
    fs.readDirectory = jest.fn(async (p) => {
      const entries = await originalRead(p);
      wrote = true;
      return entries;
    });
    fs.lstat = jest.fn(async (p) => {
      const stat = await originalStat(p);
      return norm(p) === directory && wrote
        ? { ...stat, mtime: 10, ctime: 10 }
        : stat;
    });
    const service = buildService(fs);
    expect(
      (await service.listFolderEntries(ROOT, 'TASK_2026_001', '')).state,
    ).toBe('ready');
    service.dispose();
  });

  it('rejects a swapped directory before classifying more than 200 names', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const directory = norm(path.join(specsDir(), 'TASK_2026_001'));
    const originalRealpath = fs.realpath.bind(fs);
    let swapped = false;
    fs.readDirectory = jest.fn(async () => {
      swapped = true;
      return Array.from({ length: 201 }, (_, i) => ({
        name: `item-${i}`,
        type: FileType.File,
      }));
    });
    fs.realpath = jest.fn(async (p) => {
      if (swapped && norm(p) === directory) return '/outside';
      return originalRealpath(p);
    });
    const service = buildService(fs);
    expect(
      (await service.listFolderEntries(ROOT, 'TASK_2026_001', '')).state,
    ).toBe('rejected');
    service.dispose();
  });

  it('fails detail when folder enumeration exceeds the 200-name cap', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.readDirectory = jest.fn(async () =>
      Array.from({ length: 201 }, (_, i) => ({
        name: `item-${i}`,
        type: FileType.File,
      })),
    );
    const service = buildService(fs);
    expect(
      (await service.listFolderEntries(ROOT, 'TASK_2026_001', '')).state,
    ).toBe('too_many');
    await expect(service.getDetail(ROOT, 'TASK_2026_001')).rejects.toThrow(
      'too_many',
    );
    service.dispose();
  });

  it('fails detail if folder enumeration fails or the folder changes', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const service = buildService(fs);
    fs.readDirectory = jest.fn(async () => {
      throw new Error('access denied');
    });
    await expect(service.getDetail(ROOT, 'TASK_2026_001')).rejects.toThrow(
      'unreadable',
    );
    const directory = norm(path.join(specsDir(), 'TASK_2026_001'));
    const originalRealpath = fs.realpath.bind(fs);
    let swapped = false;
    fs.readDirectory = jest.fn(async () => {
      swapped = true;
      return [{ name: 'foreign.md', type: FileType.File }];
    });
    fs.realpath = jest.fn(async (p) =>
      swapped && norm(p) === directory ? '/outside' : originalRealpath(p),
    );
    await expect(service.getDetail(ROOT, 'TASK_2026_001')).rejects.toThrow(
      'rejected',
    );
    service.dispose();
  });

  it('discards document bytes if the parent or file canonical path changes during read', async () => {
    for (const changed of ['parent', 'file'] as const) {
      const fs = new FakeFs();
      const document = path.join(specsDir(), 'TASK_2026_001', 'context.md');
      const directory = norm(path.dirname(document));
      fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
      fs.setFile(document, 'safe');
      const originalRead = fs.readFileBoundedNoFollow.bind(fs);
      const originalRealpath = fs.realpath.bind(fs);
      let swapped = false;
      fs.readFileBoundedNoFollow = jest.fn(async (p, max) => {
        const result = await originalRead(p, max);
        swapped = true;
        return result;
      });
      fs.realpath = jest.fn(async (p) =>
        swapped &&
        norm(p) === (changed === 'parent' ? directory : norm(document))
          ? '/outside'
          : originalRealpath(p),
      );
      const service = buildService(fs);
      expect(
        (await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'context.md'))
          .state,
      ).toBe('rejected');
      service.dispose();
    }
  });

  it('reads a direct markdown child and rejects traversal as a result', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.setFile(
      path.join(specsDir(), 'TASK_2026_001', 'decisions.md'),
      '# Decisions',
    );
    const service = buildService(fs);
    expect(
      await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'decisions.md'),
    ).toMatchObject({ state: 'ready', content: '# Decisions' });
    expect(
      await service.readFolderMarkdown(ROOT, 'TASK_2026_001', '../secret.md'),
    ).toMatchObject({ state: 'rejected', content: null });
    expect(
      await service.listFolderEntries(ROOT, 'TASK_2026_001', ''),
    ).toMatchObject({ state: 'ready' });
    service.dispose();
  });

  it('rejects a linked task folder and a canonical escape', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    const originalLstat = fs.lstat.bind(fs);
    fs.lstat = jest.fn(async (p) =>
      norm(p).endsWith('TASK_2026_001')
        ? { type: FileType.SymbolicLink, size: 0, ctime: 0, mtime: 0 }
        : originalLstat(p),
    );
    const service = buildService(fs);
    expect(
      (await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'task.md'))
        .state,
    ).toBe('rejected');
    expect(
      (await service.listFolderEntries(ROOT, 'TASK_2026_001', '')).state,
    ).toBe('rejected');
    service.dispose();

    fs.lstat = originalLstat;
    const originalRealpath = fs.realpath.bind(fs);
    fs.realpath = jest.fn(async (p) =>
      norm(p).endsWith('TASK_2026_001')
        ? path.resolve(ROOT, '..', 'outside')
        : originalRealpath(p),
    );
    const escaped = buildService(fs);
    expect(
      (await escaped.readFolderMarkdown(ROOT, 'TASK_2026_001', 'task.md'))
        .state,
    ).toBe('rejected');
    escaped.dispose();
  });

  it('returns unreadable if the file changes during a bounded read', async () => {
    const fs = new FakeFs();
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.readFileBoundedNoFollow = jest.fn(async () => {
      throw Object.assign(new Error('changed'), { code: 'ELOOP' });
    });
    const service = buildService(fs);
    expect(
      (await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'task.md'))
        .state,
    ).toBe('unreadable');
    service.dispose();
  });

  it('refuses a multi-link document when singleLink is enabled while keeping default reads unchanged', async () => {
    const fs = new FakeFs();
    const docPath = path.join(specsDir(), 'TASK_2026_001', 'context.md');
    fs.setFile(carrier('TASK_2026_001'), validTask('TASK_2026_001'));
    fs.setFile(docPath, 'example-context');
    const originalLstat = fs.lstat.bind(fs);
    fs.lstat = jest.fn(async (p) => {
      const stat = await originalLstat(p);
      return norm(p) === norm(docPath) ||
        norm(p) === norm(carrier('TASK_2026_001'))
        ? { ...stat, nlink: 2 }
        : stat;
    });
    const service = buildService(fs);

    expect(
      await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'context.md'),
    ).toMatchObject({
      state: 'ready',
      content: 'example-context',
    });
    expect(
      await service.readArtifact(ROOT, 'TASK_2026_001', 'context.md'),
    ).toBe('example-context');
    expect(await service.getDetail(ROOT, 'TASK_2026_001')).not.toBeNull();

    expect(
      await service.readFolderMarkdown(ROOT, 'TASK_2026_001', 'context.md', {
        singleLink: true,
      }),
    ).toMatchObject({
      state: 'rejected',
      content: null,
    });
    await expect(
      service.readArtifact(ROOT, 'TASK_2026_001', 'context.md', {
        singleLink: true,
      }),
    ).rejects.toThrow('rejected');
    await expect(
      service.getDetail(ROOT, 'TASK_2026_001', { singleLink: true }),
    ).rejects.toThrow('rejected');
    service.dispose();
  });
});

describe('TaskIndexService restart without a full scan (TASK_2026_2416, 0a.6)', () => {
  /** better-sqlite3-shaped connection over node:sqlite, open from the start. */
  function connectionOver(db: DatabaseSync): SqliteConnectionService {
    return {
      isOpen: true,
      db: {
        prepare: (sql: string) => db.prepare(sql),
        transaction: (fn: () => unknown) => () => {
          db.exec('BEGIN');
          try {
            const result = fn();
            db.exec('COMMIT');
            return result;
          } catch (error) {
            db.exec('ROLLBACK');
            throw error;
          }
        },
      },
    } as unknown as SqliteConnectionService;
  }

  it('lists the excluded folders the previous session wrote', async () => {
    const db = new DatabaseSync(':memory:');
    // 93 adds task_specs.superseded_by, which the store now writes (TASK_2026_2412 P4).
    for (const version of [29, 31, 91, 93]) {
      db.exec(MIGRATIONS.find((m) => m.version === version)?.sql ?? '');
    }
    const root = normalizeWorkspaceRoot(ROOT);
    const excluded = [
      { folderName: 'TASK_2026_003', reason: 'no_carrier' as const },
      { folderName: 'TASK_2026_004', reason: 'yaml_unparseable' as const },
    ];
    // Previous session: a full scan wrote rows and excluded folders.
    new SqliteTaskIndexStore(makeLogger(), connectionOver(db)).replaceWorkspace(
      root,
      [],
      excluded,
    );

    // This session: a fresh store over the same database whose first full
    // scan cannot write (store not ready), so the board reads persisted meta.
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const store = new SqliteTaskIndexStore(logger, connectionOver(db));
    jest.spyOn(store, 'isReady').mockReturnValue(false);
    const replace = jest.spyOn(store, 'replaceWorkspace');
    const service = buildServiceWith(fs, logger, store);

    const result = await service.list(ROOT);
    expect(replace).not.toHaveBeenCalled();
    expect(result.excluded).toEqual(excluded);
    expect(result.excludedCount).toBe(2);
    service.dispose();
    db.close();
  });
});

/**
 * TASK_2026_2502 F1/F2 — the watcher is the workspace watch host, and roots are
 * released.
 *
 * These specs own the COST of watching, which the rest of this file does not
 * see: which mechanism is armed, on which directory, and how many roots keep
 * one. The event semantics they assert are the batched ones — a rename is a
 * delete plus a create, and `overflow` means "rescan once".
 */
describe('TaskIndexService watch host', () => {
  interface FakeHostWatch {
    readonly root: string;
    readonly options: WorkspaceWatchOptions;
    readonly listener: WorkspaceChangeListener;
    disposed: boolean;
  }

  /** An `IWorkspaceWatcher` that records its subscriptions and can fire them. */
  class FakeWorkspaceWatcher implements IWorkspaceWatcher {
    readonly watches: FakeHostWatch[] = [];
    /** Set to make `watch` throw, as a refused or unavailable host does. */
    throwOnWatch: Error | null = null;

    watch(
      root: string,
      options: WorkspaceWatchOptions,
      listener: WorkspaceChangeListener,
    ): IDisposable {
      if (this.throwOnWatch) throw this.throwOnWatch;
      const entry: FakeHostWatch = {
        root,
        options,
        listener,
        disposed: false,
      };
      this.watches.push(entry);
      return {
        dispose: () => {
          entry.disposed = true;
        },
      };
    }

    get live(): FakeHostWatch[] {
      return this.watches.filter((entry) => !entry.disposed);
    }

    fire(batch: Partial<WorkspaceChangeBatch> & { root?: string }): void {
      const target = this.live[this.live.length - 1];
      if (!target) throw new Error('no live subscription to fire');
      target.listener({
        root: batch.root ?? target.root,
        changes: batch.changes ?? [],
        truncated: batch.truncated ?? false,
        overflow: batch.overflow ?? false,
        droppedCount: batch.droppedCount ?? 0,
      });
    }
  }

  function buildWithHost(
    fs: FakeFs,
    options: {
      watcher?: FakeWorkspaceWatcher;
      openFolders?: string[] | (() => string[]);
    } = {},
  ): {
    service: TaskIndexService;
    watcher: FakeWorkspaceWatcher;
    logger: Logger;
    fileWatcher: jest.SpyInstance;
  } {
    const logger = makeLogger();
    const scanner = new TaskScannerService(
      fs as unknown as IFileSystemProvider,
      logger,
    );
    const store = new InMemoryTaskIndexStore(logger);
    const watcher = options.watcher ?? new FakeWorkspaceWatcher();
    const folders = options.openFolders;
    const provider = {
      getWorkspaceFolders: () =>
        typeof folders === 'function' ? folders() : (folders ?? []),
    } as unknown as IWorkspaceProvider;
    const fileWatcher = jest.spyOn(fs, 'createFileWatcher');
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      scanner,
      store,
      undefined,
      undefined,
      watcher,
      provider,
    );
    return { service, watcher, logger, fileWatcher };
  }

  it('subscribes the specs DIRECTORY through the host instead of a per-file glob watcher', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher, fileWatcher } = buildWithHost(fs);

    await service.ensureStarted(ROOT);

    expect(watcher.live).toHaveLength(1);
    expect(norm(watcher.live[0].root)).toBe(norm(specsDir()));
    // The whole point of F1: no chokidar watcher, so no watch per file.
    expect(fileWatcher).not.toHaveBeenCalled();
    service.dispose();
  });

  it('subscribes with NO exclusions, so no segment name or .git marker can hide a task folder', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);

    await service.ensureStarted(ROOT);

    const { options } = watcher.live[0];
    // `excludeDirNames` matches every segment, so the shared policy would hide
    // a task folder named `dist` or `tmp`; nested-repo detection would hide one
    // that ever contained a `.git` entry, permanently. This index filters in
    // `extractFolder` instead.
    expect(options.excludeDirNames).toEqual([]);
    expect(options.excludeGlobs).toEqual([]);
    expect(options.excludeSegmentRules).toEqual([]);
    expect(options.nestedRepoDetection).toBe(false);
    service.dispose();
  });

  it('keeps indexing a task folder whose name matches a default workspace exclusion', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);

    // The scanner accepts any non-dot folder name, so the watcher must not
    // apply the workspace's directory-name exclusions.
    fs.setFile(path.join(specsDir(), 'dist', 'task.md'), validTask('dist'));
    watcher.fire({
      changes: [
        { path: path.join(specsDir(), 'dist', 'task.md'), kind: 'create' },
      ],
    });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();

    expect(
      (await service.list(ROOT)).tasks.map((task) => task.title),
    ).toContain('dist');
    service.dispose();
  });

  it('indexes an added task folder reported in a batch', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);

    const added = 'TASK_2026_004';
    fs.setFile(carrier(added), validTask(added));
    watcher.fire({ changes: [{ path: carrier(added), kind: 'create' }] });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();

    expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
      added,
    );
    service.dispose();
  });

  it('drops a deleted task folder reported in a batch', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);

    const removed = 'TASK_2026_001';
    fs.deleteFile(carrier(removed));
    watcher.fire({ changes: [{ path: carrier(removed), kind: 'delete' }] });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();

    expect(
      (await service.list(ROOT)).tasks.map((task) => task.id),
    ).not.toContain(removed);
    service.dispose();
  });

  it('applies a rename as the delete and the create it arrives as', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);

    const from = 'TASK_2026_001';
    const to = 'TASK_2026_009';
    fs.deleteFile(carrier(from));
    fs.setFile(carrier(to), validTask(to));
    watcher.fire({
      changes: [
        { path: carrier(from), kind: 'delete' },
        { path: carrier(to), kind: 'create' },
      ],
    });
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();

    const ids = (await service.list(ROOT)).tasks.map((task) => task.id);
    expect(ids).toContain(to);
    expect(ids).not.toContain(from);
    service.dispose();
  });

  it.each([
    ['overflow', { overflow: true, droppedCount: 12 }],
    ['truncated', { truncated: true, droppedCount: 7 }],
  ])('rescans the whole root once after a %s batch', async (_label, batch) => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);

    // A folder the batch cannot name, because its paths were lost.
    const unseen = 'TASK_2026_005';
    fs.setFile(carrier(unseen), validTask(unseen));
    watcher.fire(batch);
    await flush();
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();

    expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
      unseen,
    );
    service.dispose();
  });

  it('falls back to the file watcher when no watch host is wired', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const logger = makeLogger();
    const scanner = new TaskScannerService(
      fs as unknown as IFileSystemProvider,
      logger,
    );
    const fileWatcher = jest.spyOn(fs, 'createFileWatcher');
    const service = new TaskIndexService(
      logger,
      fs as unknown as IFileSystemProvider,
      scanner,
      new InMemoryTaskIndexStore(logger),
    );

    await service.ensureStarted(ROOT);

    expect(fileWatcher).toHaveBeenCalledWith('.ptah/specs/**', {
      cwd: normalizeWorkspaceRoot(ROOT),
    });
    service.dispose();
  });

  it('falls back to the file watcher when the host refuses the subscription', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const watcher = new FakeWorkspaceWatcher();
    watcher.throwOnWatch = new Error('host is degraded');
    const { service, fileWatcher, logger } = buildWithHost(fs, { watcher });

    await service.ensureStarted(ROOT);

    expect(watcher.live).toHaveLength(0);
    expect(fileWatcher).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('falling back to the file watcher'),
      expect.objectContaining({ error: 'host is degraded' }),
    );
    service.dispose();
  });

  it('watches with the fallback until the specs directory exists, then swaps to the host', async () => {
    const fs = new FakeFs();
    const { service, watcher, fileWatcher } = buildWithHost(fs);

    // Nothing on disk: the directory cannot be subscribed, so the fallback —
    // which walks up and prunes every branch away from `.ptah/specs` — keeps a
    // created directory visible.
    await service.ensureStarted(ROOT);
    expect(fileWatcher).toHaveBeenCalledTimes(1);
    expect(watcher.live).toHaveLength(0);

    const added = 'TASK_2026_006';
    fs.setFile(carrier(added), validTask(added));
    await service.ensureStarted(ROOT);

    expect(watcher.live).toHaveLength(1);
    expect(norm(watcher.live[0].root)).toBe(norm(specsDir()));
    // Still one call, and the first watcher is gone: the fallback was
    // replaced, not doubled.
    expect(fileWatcher).toHaveBeenCalledTimes(1);
    expect(fs.lastWatcherDisposed).toBe(true);

    // The handoff must also rescan. A watch host takes its first snapshot
    // silently, and this root was scanned while the tree was still empty, so
    // without the rescan the task created in between stays invisible.
    await new Promise((resolve) => setTimeout(resolve, 350));
    await flush();
    expect((await service.list(ROOT)).tasks.map((task) => task.id)).toContain(
      added,
    );
    service.dispose();
  });

  it('never arms a watcher for a root released while its directory probe ran', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher, fileWatcher } = buildWithHost(fs);
    let releaseProbe: (() => void) | undefined;
    jest.spyOn(fs, 'exists').mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          releaseProbe = () => resolve(true);
        }),
    );

    const starting = service.ensureStarted(ROOT);
    await flush();
    // The folder closes while the probe is still pending.
    service.stop(ROOT);
    releaseProbe?.();
    await starting;
    await flush();

    // A watcher armed now would hang off a state nobody can reach.
    expect(watcher.live).toHaveLength(0);
    expect(fileWatcher).not.toHaveBeenCalled();
    service.dispose();
  });

  it('arms exactly one watcher when two callers start the same root at once', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher, fileWatcher } = buildWithHost(fs);

    await Promise.all([
      service.ensureStarted(ROOT),
      service.ensureStarted(ROOT),
      service.ensureStarted(ROOT),
    ]);

    expect(watcher.watches).toHaveLength(1);
    expect(fileWatcher).not.toHaveBeenCalled();
    service.dispose();
  });

  it('skips the cap entirely when the workspace provider cannot be read', async () => {
    const fs = new FakeFs();
    const roots = Array.from(
      { length: 9 },
      (_, index) => `${ROOT}-throw-${index}`,
    );
    for (const root of roots) {
      fs.setFile(
        path.join(
          normalizeWorkspaceRoot(root),
          '.ptah',
          'specs',
          'TASK_2026_001',
          'task.md',
        ),
        validTask('TASK_2026_001'),
      );
    }
    const { service, logger } = buildWithHost(fs, {
      openFolders: () => {
        throw new Error('provider is gone');
      },
    });

    for (const root of roots) {
      await service.ensureStarted(root);
      await flush();
    }

    // Without the open list, releasing anything could take a root the user has
    // open: every root is kept instead.
    expect(roots.every((root) => service.isStarted(root))).toBe(true);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('could not read the open workspace folders'),
      expect.objectContaining({ error: 'provider is gone' }),
    );
    service.dispose();
  });

  it('stop() releases one root, and a later ensureStarted arms it again', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    await service.ensureStarted(ROOT);
    expect(service.isStarted(ROOT)).toBe(true);

    service.stop(ROOT);

    expect(service.isStarted(ROOT)).toBe(false);
    expect(watcher.watches[0].disposed).toBe(true);
    expect(watcher.live).toHaveLength(0);

    await service.ensureStarted(ROOT);
    expect(watcher.live).toHaveLength(1);
    service.dispose();
  });

  it('stop() on an unknown root is a no-op', () => {
    const fs = new FakeFs();
    const { service } = buildWithHost(fs);
    expect(() => service.stop('d:/tmp/never-started')).not.toThrow();
    service.dispose();
  });

  it('releases the least recently used idle root beyond the cap', async () => {
    const fs = new FakeFs();
    seedTwoValidOneExcluded(fs);
    const { service, watcher } = buildWithHost(fs);
    const roots = Array.from({ length: 9 }, (_, index) => `${ROOT}-${index}`);

    for (const root of roots) {
      fs.setFile(
        path.join(
          normalizeWorkspaceRoot(root),
          '.ptah',
          'specs',
          'TASK_2026_001',
          'task.md',
        ),
        validTask('TASK_2026_001'),
      );
    }
    for (const root of roots) {
      await service.ensureStarted(root);
      await flush();
    }

    // Nine roots warmed, cap of eight: the first one is the least recently
    // used, is idle, and is not open, so it is the one released.
    expect(service.isStarted(roots[0])).toBe(false);
    expect(service.isStarted(roots[8])).toBe(true);
    expect(watcher.live).toHaveLength(8);
    service.dispose();
  });

  it('keeps a root the workspace provider still lists as open', async () => {
    const fs = new FakeFs();
    const roots = Array.from(
      { length: 9 },
      (_, index) => `${ROOT}-open-${index}`,
    );
    for (const root of roots) {
      fs.setFile(
        path.join(
          normalizeWorkspaceRoot(root),
          '.ptah',
          'specs',
          'TASK_2026_001',
          'task.md',
        ),
        validTask('TASK_2026_001'),
      );
    }
    const { service, watcher, logger } = buildWithHost(fs, {
      openFolders: [roots[0]],
    });

    for (const root of roots) {
      await service.ensureStarted(root);
      await flush();
    }

    // The least recently used root is open, so the cap keeps it and the second
    // one goes instead.
    expect(service.isStarted(roots[0])).toBe(true);
    expect(service.isStarted(roots[1])).toBe(false);
    expect(watcher.live).toHaveLength(8);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('released an idle workspace root'),
      expect.objectContaining({ root: normalizeWorkspaceRoot(roots[1]) }),
    );
    service.dispose();
  });

  it('keeps every root when they are all open, rather than re-scanning one in use', async () => {
    const fs = new FakeFs();
    const roots = Array.from(
      { length: 9 },
      (_, index) => `${ROOT}-all-${index}`,
    );
    for (const root of roots) {
      fs.setFile(
        path.join(
          normalizeWorkspaceRoot(root),
          '.ptah',
          'specs',
          'TASK_2026_001',
          'task.md',
        ),
        validTask('TASK_2026_001'),
      );
    }
    const { service, logger } = buildWithHost(fs, { openFolders: roots });

    for (const root of roots) {
      await service.ensureStarted(root);
      await flush();
    }

    expect(roots.every((root) => service.isStarted(root))).toBe(true);
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('more roots are in use than the watcher cap'),
      expect.objectContaining({ cap: 8, watchedRoots: 9 }),
    );
    service.dispose();
  });
});
