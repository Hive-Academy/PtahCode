import 'reflect-metadata';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { providerRouteFingerprint, type CodexImportRoot } from '@ptah-extension/auth-providers-tokens';
import { ZodError } from 'zod';
import type { UsageImportStatus, UsageImportStatusPatch } from '@ptah-extension/persistence-sqlite';
import {
  UsageReconciliationService,
  type CollectResult,
  type ImportCollector,
  type ReconciliationCollector,
  type ReconciliationCursor,
  type ReconciliationCursorStore,
  type ReconciliationSources,
} from './usage-reconciliation.service';

const cursor: ReconciliationCursor = {
  sourceId: 'claude-jsonl', sourcePath: '/synthetic/usage.jsonl', fingerprint: 'abc',
  mtimeMs: 1, byteOffset: 8, lastEventKey: null,
};

function fixture() {
  const collector: ReconciliationCollector = {
    sourceId: 'claude-jsonl', collect: jest.fn().mockResolvedValue({ events: [], next: cursor, more: false }),
  };
  const codex: ReconciliationCollector = {
    sourceId: 'codex-rollout', collect: jest.fn().mockResolvedValue({ events: [], next: { ...cursor, sourceId: 'codex-rollout' }, more: false }),
  };
  const sources: ReconciliationSources = {
    listClaudeRoots: jest.fn().mockResolvedValue(['/synthetic']),
    listCodexRoots: jest.fn().mockResolvedValue({ roots: [], coverage: 'complete' }),
    async *listClaudeFiles() { yield '/synthetic/usage.jsonl'; },
    async *listCodexFiles() { /* no synthetic rollout */ },
    realpath: jest.fn().mockImplementation(async (path: string) => path),
  };
  const store: ReconciliationCursorStore = {
    load: jest.fn().mockResolvedValue(null),
    commit: jest.fn().mockResolvedValue(undefined),
  };
  const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new UsageReconciliationService(collector, codex, sources, store, logger);
  return { service, collector, codex, sources, store, logger };
}

const { setImmediate: realImmediate } = jest.requireActual<typeof import('node:timers')>('node:timers');

/** The service yields with real immediates, so drain a few event-loop turns too. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await jest.advanceTimersByTimeAsync(0);
    await new Promise<void>((resolve) => realImmediate(resolve));
  }
}

/** A saved discovery key at `position`, with whatever cycle start the service recorded. */
function savedKey(position: object) {
  const fields = JSON.stringify(position).slice(0, -1).replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  return expect.stringMatching(new RegExp(`^${fields},"cycleStartedAtMs":\\d+\\}$`));
}

const rolloutName = 'rollout-2026-10-20T00-00-00-00000000-0000-0000-0000-000000000001.jsonl';
const namedRoot = { root: '/codex/named', accountRef: 'profile-1', routeFingerprint: 'a0' };
const secondRoot = { root: '/codex/second', accountRef: 'ambient:b1', routeFingerprint: 'b1' };

function rolloutPath(root: string): string {
  return `${root}/sessions/2026/10/20/${rolloutName}`;
}

function codexFixture(roots: (string | CodexImportRoot)[]) {
  const ctx = fixture();
  jest.mocked(ctx.sources.listClaudeRoots).mockResolvedValue([]);
  // Exercise legacy wire strings before normalization as well as the current listing.
  ctx.sources.listCodexRoots = jest.fn().mockResolvedValue({ roots, coverage: 'complete' });
  const listCodexFiles = jest.fn(async function* (root: string, _startAfter?: string) {
    yield rolloutPath(root);
  });
  ctx.sources.listCodexFiles = listCodexFiles;
  return { ...ctx, listCodexFiles };
}

describe('Codex reconciliation roots', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it.each([
    { entry: '/codex/legacy', root: '/codex/legacy', accountRef: 'ambient' },
    { entry: namedRoot, root: namedRoot.root, accountRef: namedRoot.accountRef },
  ])('passes $accountRef to the collector for $root', async ({ entry, root, accountRef }) => {
    const { service, codex, listCodexFiles } = codexFixture([entry]);
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles).toHaveBeenCalledWith(root, undefined);
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(codex.collect).toHaveBeenCalledWith(rolloutPath(root), null, 262_144, { accountRef });
  });

  it('discards a legacy root chunk when the host replaced the roots before the commit', async () => {
    // A legacy descriptor carries no home to re-read, so the epoch of its listing is the only
    // check that can see the replacement. Without it the chunk commits under a retired owner.
    const { service, codex, sources, store } = codexFixture(['/codex/legacy']);
    let epoch = 1;
    sources.codexRootsEpoch = () => epoch;
    jest.mocked(codex.collect).mockImplementationOnce(async () => {
      epoch += 1;
      return { next: cursor, events: [], more: false };
    });
    service.start();
    await flush();
    service.stop();
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(store.commit).not.toHaveBeenCalled();
  });

  describe('cached descriptors', () => {
    let temp: string;
    beforeEach(async () => { temp = await fs.mkdtemp(path.join(os.tmpdir(), 'usage-scan-')); });
    afterEach(async () => { await fs.rm(temp, { recursive: true, force: true }); });

    async function cachedRoot() {
      const homePath = path.join(temp, 'fixture');
      const root = path.join(homePath, 'sessions');
      const file = path.join(root, rolloutName);
      const create = async () => {
        await fs.mkdir(root, { recursive: true });
        await fs.writeFile(file, '');
      };
      await create();
      const identity = await fs.stat(homePath, { bigint: true });
      const routeFingerprint = providerRouteFingerprint({
        volumeId: String(identity.dev), fileId: String(identity.ino), birthtimeNs: String(identity.birthtimeNs),
      });
      const entry = { homePath, root, routeFingerprint, accountRef: 'fixture' };
      const ctx = codexFixture([entry]);
      const memory = memoryStore();
      Object.assign(ctx.store, memory.store);
      ctx.sources.realpath = (name) => fs.realpath(name);
      ctx.listCodexFiles.mockImplementation(async function* () { yield file; });
      const replace = async () => {
        await fs.rename(homePath, path.join(temp, 'original'));
        await create();
        expect((await fs.stat(homePath, { bigint: true })).ino).not.toBe(identity.ino);
      };
      return { ...ctx, ...memory, entry, replace };
    }

    it.each([false, true])('drops a replacement home between scans (pending=%s)', async (pending) => {
      const { service, codex, store, listCodexFiles, replace, discovery, statuses } = await cachedRoot();
      if (pending) jest.mocked(codex.collect).mockResolvedValueOnce({
        next: cursor, events: [], consumedBytes: 4 * MIB, more: true,
      });
      service.start();
      await flush();
      await service.whenIdle();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).toHaveBeenCalledTimes(1);
      expect(discovery()?.includes('"pending":true') ?? false).toBe(pending);
      const previous = statuses.get('codex-rollout')?.lastPassAtMs;
      await replace();
      await jest.advanceTimersByTimeAsync(pending ? 2_001 : 15 * 60_000);
      await service.whenIdle();
      expect(listCodexFiles).toHaveBeenCalledTimes(1);
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).toHaveBeenCalledTimes(1);
      if (pending) {
        expect(discovery()).toContain('"incomplete":[1]');
        await jest.advanceTimersByTimeAsync(2_001);
        await service.whenIdle();
      }
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: previous ?? null });
      service.stop();
    });

    it.each([false, true])('rechecks the home after loading the cursor (pending=%s)', async (pending) => {
      const { service, codex, store, replace, statuses, entry, discovery } = await cachedRoot();
      if (pending) store.loadDiscoveryKey.mockResolvedValueOnce(JSON.stringify({
        source: 1, root: entry.root, file: path.join(entry.root, rolloutName), pending, cycleStartedAtMs: T0,
      }));
      store.load.mockImplementationOnce(async () => {
        await replace();
        return null;
      });
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(store.load).toHaveBeenCalledTimes(1);
      expect(codex.collect).not.toHaveBeenCalled();
      expect(store.commit).not.toHaveBeenCalled();
      if (pending) expect(discovery()).toContain('"incomplete":[1]');
      else expect(statuses.get('codex-rollout')?.state).toBe('importing');
    });

    it('discards a collected chunk if the home changes before commit', async () => {
      const { service, codex, store, replace, statuses } = await cachedRoot();
      jest.mocked(codex.collect).mockImplementationOnce(async () => {
        await replace();
        return { next: cursor, events: [], more: false };
      });
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).not.toHaveBeenCalled();
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: null });
    });

    it('discards a collected chunk when the host replaced the roots before the commit', async () => {
      // An account removal leaves the home and its sessions path untouched, so only the epoch of
      // the listing tells the pass that the reference it would commit under is no longer the owner.
      const { service, codex, store, sources, statuses } = await cachedRoot();
      let epoch = 1;
      sources.codexRootsEpoch = () => epoch;
      jest.mocked(codex.collect).mockImplementationOnce(async () => {
        epoch += 1;
        return { next: cursor, events: [], more: false };
      });
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).not.toHaveBeenCalled();
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: null });
    });

    it('discards the chunk when the roots change while the home check awaits I/O', async () => {
      const { service, codex, store, sources, statuses } = await cachedRoot();
      // The validation after the chunk reads the epoch twice: once before it reads the home, once
      // after. Only the second read sees the replacement, which is the window this covers.
      let collected = false;
      let readsAfterChunk = 0;
      sources.codexRootsEpoch = () => {
        if (!collected) return 1;
        readsAfterChunk += 1;
        return readsAfterChunk <= 1 ? 1 : 2;
      };
      jest.mocked(codex.collect).mockImplementationOnce(async () => {
        collected = true;
        return { next: cursor, events: [], more: false };
      });
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).not.toHaveBeenCalled();
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: null });
    });

    it('commits the chunk while the roots epoch stays the same', async () => {
      const { service, codex, store, sources } = await cachedRoot();
      sources.codexRootsEpoch = () => 7;
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(store.commit).toHaveBeenCalledTimes(1);
    });

    it('refuses a home with an empty fingerprint before importing', async () => {
      const { service, entry, codex, listCodexFiles, statuses, store } = await cachedRoot();
      entry.routeFingerprint = '';
      await expect(service['currentSessions'](entry, entry.homePath)).rejects.toThrow('Codex home identity changed');
      service.start();
      await flush();
      await service.whenIdle();
      service.stop();
      expect(listCodexFiles).not.toHaveBeenCalled();
      expect(codex.collect).not.toHaveBeenCalled();
      expect(store.commit).not.toHaveBeenCalled();
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: null });
    });

    it('rechecks sessions containment between scans', async () => {
      const { service, entry, codex, listCodexFiles, statuses } = await cachedRoot();
      service.start();
      await flush();
      await service.whenIdle();
      expect(codex.collect).toHaveBeenCalledTimes(1);
      const previous = statuses.get('codex-rollout')?.lastPassAtMs;
      await fs.rename(entry.root, path.join(temp, 'fixture-extra'));
      await fs.symlink(path.join(temp, 'fixture-extra'), entry.root, 'junction');
      await jest.advanceTimersByTimeAsync(15 * 60_000);
      await service.whenIdle();
      service.stop();
      expect(listCodexFiles).toHaveBeenCalledTimes(1);
      expect(codex.collect).toHaveBeenCalledTimes(1);
      expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', lastPassAtMs: previous });
    });
  });

  it('passes both homes to the collector when their rollout thread ids match', async () => {
    const { service, codex } = codexFixture([namedRoot, secondRoot]);
    service.start();
    await flush();
    service.stop();
    expect(codex.collect).toHaveBeenCalledTimes(2);
    for (const { root, accountRef } of [namedRoot, secondRoot]) {
      expect(codex.collect).toHaveBeenCalledWith(rolloutPath(root), null, 262_144, { accountRef });
    }
  });

  it('imports a cross-home rollout alias only through its owning root', async () => {
    const { service, codex, sources, listCodexFiles, logger } = codexFixture([namedRoot, secondRoot]);
    const ownedFile = rolloutPath(namedRoot.root);
    jest.mocked(sources.realpath).mockImplementation(async (path) =>
      path === rolloutPath(secondRoot.root) ? ownedFile : path);
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles).toHaveBeenNthCalledWith(1, secondRoot.root, undefined);
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(codex.collect).toHaveBeenCalledWith(ownedFile, null, 262_144, { accountRef: namedRoot.accountRef });
    expect(logger.warn.mock.calls).toEqual([['Usage reconciliation skipped a Codex rollout outside its import root']]);
  });

  it('lists a duplicate root once', async () => {
    const { service, codex, listCodexFiles, logger } = codexFixture([namedRoot, { ...namedRoot }]);
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles).toHaveBeenCalledTimes(1);
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('keeps the first account for aliases of the same physical root and warns once', async () => {
    const { service, codex, sources, listCodexFiles, logger } = codexFixture([
      namedRoot, secondRoot, { ...secondRoot, accountRef: 'profile-3' },
    ]);
    jest.mocked(sources.realpath).mockImplementation(async (path) => path === secondRoot.root ? namedRoot.root : path);
    service.start();
    await flush();
    expect(listCodexFiles).toHaveBeenCalledTimes(1);
    expect(listCodexFiles).toHaveBeenCalledWith(namedRoot.root, undefined);
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(codex.collect).toHaveBeenCalledWith(rolloutPath(namedRoot.root), null, 262_144, { accountRef: namedRoot.accountRef });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    service.stop();
    expect(listCodexFiles).toHaveBeenCalledTimes(2);
    expect(logger.warn.mock.calls).toEqual([
      ['Usage reconciliation found a Codex import root assigned to multiple accounts; keeping the first'],
    ]);
  });

  it('skips an invalid record and logs a path-free diagnostic', async () => {
    const { service, codex, listCodexFiles, logger } = codexFixture([{ ...namedRoot, root: 'relative-path' }, secondRoot]);
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles.mock.calls).toEqual([[secondRoot.root, undefined]]);
    expect(codex.collect).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls).toEqual([['Usage reconciliation skipped an invalid Codex import root']]);
  });

  it('lists a missing root at its configured path and skips an unresolvable root', async () => {
    const missingRoot = { ...namedRoot, root: '/codex/missing/../missing' };
    const { service, codex, sources, listCodexFiles, logger } = codexFixture([missingRoot, secondRoot]);
    jest.mocked(sources.realpath).mockImplementation(async (path) => {
      if (path === missingRoot.root) throw Object.assign(new Error(path), { code: 'ENOENT' });
      if (path === secondRoot.root) throw Object.assign(new Error(path), { code: 'EACCES' });
      return path;
    });
    listCodexFiles.mockImplementation(async function* () { yield* []; });
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles.mock.calls).toEqual([[missingRoot.root, undefined]]);
    expect(codex.collect).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([['Usage reconciliation could not resolve a Codex import root']]);
  });

  it('keeps file order and the saved discovery key format for a single legacy string root', async () => {
    const root = '/codex/legacy';
    const newest = `${root}/c.jsonl`;
    const next = `${root}/b.jsonl`;
    const oldest = `${root}/a.jsonl`;
    const { service, codex, store, listCodexFiles } = codexFixture([root]);
    const position = { source: 1, root, file: newest, cycleStartedAtMs: 1_000 };
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify(position));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    listCodexFiles.mockImplementation(async function* (_root, startAfter) {
      for (const file of [newest, next, oldest]) {
        if (startAfter === undefined || file < startAfter) yield file;
      }
    });
    jest.mocked(store.commit).mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }));
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles.mock.calls).toEqual([[root, newest]]);
    expect(jest.mocked(codex.collect).mock.calls.map(([file]) => file)).toEqual([next, oldest]);
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(JSON.stringify({
      source: 1, root, file: oldest, pending: true, pendingPasses: 0, cycleStartedAtMs: 1_000,
    }));
  });

  it('recovers the account reference when resuming a pending Codex file', async () => {
    const { service, codex, store, listCodexFiles } = codexFixture([namedRoot]);
    const file = rolloutPath(namedRoot.root);
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      source: 1, root: namedRoot.root, file, pending: true, cycleStartedAtMs: 1_000,
    }));
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles).not.toHaveBeenCalled();
    expect(codex.collect).toHaveBeenCalledWith(file, null, 262_144, { accountRef: namedRoot.accountRef });
  });

  it('clears pending from the saved position for a removed Codex root', async () => {
    const { service, codex, store, listCodexFiles } = codexFixture([secondRoot]);
    const position = { source: 1, root: namedRoot.root, file: rolloutPath(namedRoot.root) };
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      ...position, pending: true, cycleStartedAtMs: 1_000,
    }));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    service.start();
    await flush();
    service.stop();
    expect(listCodexFiles).not.toHaveBeenCalled();
    expect(codex.collect).not.toHaveBeenCalled();
    expect(store.saveDiscoveryKey).toHaveBeenCalledTimes(1);
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(JSON.stringify({ ...position, cycleStartedAtMs: 1_000 }));
  });

  it('skips a pending Codex file that now resolves outside its root', async () => {
    const { service, codex, sources, store, logger } = codexFixture([namedRoot, secondRoot]);
    const file = rolloutPath(secondRoot.root);
    jest.mocked(sources.realpath).mockImplementation(async (path) => path === file ? rolloutPath(namedRoot.root) : path);
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      source: 1, root: secondRoot.root, file, pending: true, cycleStartedAtMs: 1_000,
    }));
    service.start();
    await flush();
    service.stop();
    expect(codex.collect).not.toHaveBeenCalled();
    expect(logger.warn.mock.calls).toEqual([['Usage reconciliation skipped a Codex rollout outside its import root']]);
  });
});

describe('usage reconciliation', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('skips the after-pass hook on an unchanged follow-up scan', async () => {
    const { service, collector } = fixture();
    const hook = jest.fn().mockResolvedValue(undefined);
    service.setAfterPass(hook);
    service.start();
    await flush();
    expect(hook).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(2);
    expect(hook).toHaveBeenCalledTimes(1);
    service.stop();
  });

  it('reports every pass to the pass observer and survives an observer failure', async () => {
    const { service, collector, logger } = fixture();
    const event = { eventKey: 'changed' } as never;
    jest.mocked(collector.collect).mockResolvedValueOnce({ events: [event], next: cursor, more: false });
    const observer = jest.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error('observer down'))
      .mockResolvedValue(undefined);
    service.setPassObserver(observer);
    service.start();
    await flush();
    expect(observer).toHaveBeenNthCalledWith(1, { changed: true, durationMs: expect.any(Number) });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(observer).toHaveBeenNthCalledWith(2, { changed: false, durationMs: expect.any(Number) });
    expect(logger.error).toHaveBeenCalledWith('Usage reconciliation pass observer failed', expect.any(Error));
    // The failed observer does not stop the schedule: the next idle pass still runs and reports.
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    await flush();
    expect(observer).toHaveBeenCalledTimes(3);
    expect(collector.collect).toHaveBeenCalledTimes(3);
    service.stop();
  });

  it('revisits live ledger rows on a quiet hourly pass', async () => {
    const { service } = fixture();
    const hook = jest.fn().mockResolvedValue(undefined);
    service.setAfterPass(hook);
    service.start();
    await flush();
    expect(hook).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(hook).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    await flush();
    expect(hook).toHaveBeenCalledTimes(2);
    service.stop();
  });

  it('ignores live enqueue notifications without starting a scan or scheduling timers', async () => {
    const { service, collector, sources, store } = fixture();
    service.enqueue({ kind: 'turn-settled', sessionId: 'synthetic', providerId: 'claude', occurredAtMs: 1 });
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(jest.getTimerCount()).toBe(0);
    expect(sources.listClaudeRoots).not.toHaveBeenCalled();
    expect(collector.collect).not.toHaveBeenCalled();
    expect(store.commit).not.toHaveBeenCalled();
  });

  it('ignores enqueue even when an explicit scan was started', async () => {
    const { service, collector, store } = fixture();
    service.start();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(1);
    const timers = jest.getTimerCount();
    service.enqueue({ kind: 'lane-completed', sessionId: 'synthetic', providerId: 'codex', occurredAtMs: 1 });
    expect(jest.getTimerCount()).toBe(timers);
    await jest.advanceTimersByTimeAsync(2_000);
    expect(collector.collect).toHaveBeenCalledTimes(1);
    expect(store.commit).toHaveBeenCalledTimes(1);
    service.stop();
  });

  it('backs off quiet scans and releases timers on stop', async () => {
    const { service, collector } = fixture();
    service.start();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    expect(collector.collect).toHaveBeenCalledTimes(2);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(collector.collect).toHaveBeenCalledTimes(3);
    service.stop();
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    expect(collector.collect).toHaveBeenCalledTimes(3);
  });

  it('keeps the cursor before a rejected event and logs its path and offset', async () => {
    const { service, collector, store, logger } = fixture();
    const valid = { eventKey: 'valid' } as never;
    const invalid = { eventKey: 'invalid' } as never;
    jest.mocked(collector.collect).mockResolvedValue({ events: [valid, invalid], next: cursor, more: false });
    const error = new ZodError([{
      code: 'custom', path: [], message: 'invalid synthetic contribution',
    }]);
    jest.mocked(store.commit).mockImplementation(async (_next, events) => {
      if (events.includes(invalid)) throw error;
    });
    service.start();
    await flush();
    expect(store.commit).toHaveBeenCalledTimes(1);
    expect(logger.warn).toHaveBeenCalledWith(
      'Usage reconciliation file scan failed at /synthetic/usage.jsonl:0', error);
    service.stop();
  });

  it('stops after the file budget and resumes from the next file on a later pass', async () => {
    const { service, collector, sources, store } = fixture();
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(null);
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    sources.listClaudeFiles = async function* (_root, startAfter) {
      for (let index = 19; index >= 0; index--) {
        const file = `/synthetic/${String(index).padStart(2, '0')}.jsonl`;
        if (!startAfter || file < startAfter) yield file;
      }
    };
    service.start();
    await flush();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(16);
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(savedKey({ source: 0, root: '/synthetic', file: '/synthetic/04.jsonl' }));
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(20);
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(null);
    service.stop();
  });

  it('continues a budget-limited scan without waiting for the idle interval', async () => {
    const { service, collector, sources } = fixture();
    sources.listClaudeFiles = async function* (_root, startAfter) {
      for (let index = 19; index >= 0; index--) {
        const file = `/synthetic/${String(index).padStart(2, '0')}.jsonl`;
        if (!startAfter || file < startAfter) yield file;
      }
    };
    service.start();
    await flush();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(16);
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(20);
    service.stop();
  });

  it('resumes a file past the 4 MiB cap on the next pass', async () => {
    const { service, collector, store } = fixture();
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    store.load = jest.fn().mockImplementation(async () => {
      const calls = jest.mocked(collector.collect).mock.calls.length;
      return calls ? { ...cursor, byteOffset: calls * 1_048_576 } : null;
    });
    jest.mocked(collector.collect).mockImplementation(async (_file, previous) => ({
      events: [], next: { ...cursor, byteOffset: (previous?.byteOffset ?? 0) + 1_048_576 },
      more: (previous?.byteOffset ?? 0) < 4 * 1_048_576,
    }));
    service.start();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(4);
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(savedKey({ source: 0, root: '/synthetic', file: cursor.sourcePath, pending: true, pendingPasses: 1 }));
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(5);
    expect(jest.mocked(collector.collect).mock.calls[4][0]).toBe(cursor.sourcePath);
    service.stop();
  });

  it('charges a reset re-read from offset 0 against the pass budget', async () => {
    const { service, collector, store } = fixture();
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    // The stored cursor is 8 MiB into the old file; the rewritten file restarts at 0.
    store.load = jest.fn().mockResolvedValue({ ...cursor, fingerprint: 'old', byteOffset: 8 * 1_048_576 });
    jest.mocked(collector.collect).mockImplementation(async (_file, previous) => ({
      events: [],
      next: { ...cursor, fingerprint: 'new', byteOffset: previous?.fingerprint === 'old' ? 1_048_576 : (previous?.byteOffset ?? 0) + 1_048_576 },
      more: true,
    }));
    service.start();
    await flush();
    // 4 MiB per pass: the first (reset) chunk costs 1 MiB like the others.
    expect(collector.collect).toHaveBeenCalledTimes(4);
    service.stop();
  });

  it('rotates a continuously growing file and revisits it after scanning the next file', async () => {
    const { service, collector, sources, store } = fixture();
    const growing = '/synthetic/usage.jsonl';
    const other = '/synthetic/other.jsonl';
    const offsets = new Map<string, number>();
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(null);
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    store.load = jest.fn().mockImplementation(async (_sourceId: string, file: string) => {
      const byteOffset = offsets.get(file);
      return byteOffset === undefined ? null : { ...cursor, sourcePath: file, byteOffset };
    });
    store.commit = jest.fn().mockImplementation(async (next: ReconciliationCursor) => {
      offsets.set(next.sourcePath, next.byteOffset);
    });
    sources.listClaudeFiles = async function* (_root, startAfter) {
      for (const file of [growing, other]) if (!startAfter || file < startAfter) yield file;
    };
    jest.mocked(collector.collect).mockImplementation(async (file, previous) => ({
      events: [],
      next: { ...cursor, sourcePath: file, byteOffset: (previous?.byteOffset ?? 0) + (file === growing ? 1_048_576 : 8) },
      more: file === growing,
    }));
    const nextPass = async () => {
      await jest.advanceTimersByTimeAsync(2_001);
      await flush();
    };
    service.start();
    await flush();
    for (let pass = 1; pass <= 4; pass++) await nextPass();
    expect(jest.mocked(collector.collect).mock.calls.map(([file]) => file)).toContain(other);
    expect(offsets.get(growing)).toBe(16 * 1_048_576);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    await flush();
    expect(offsets.get(growing)).toBe(20 * 1_048_576);
    service.stop();
  });

  it('loads a pending key without a pass counter', async () => {
    const { service, collector, store } = fixture();
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      source: 0, root: '/synthetic', file: cursor.sourcePath, pending: true, cycleStartedAtMs: 1_000,
    }));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    service.start();
    await flush();
    expect(collector.collect).toHaveBeenCalledWith(cursor.sourcePath, null, 262_144);
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(JSON.stringify({
      source: 0, root: '/synthetic', file: cursor.sourcePath, cycleStartedAtMs: 1_000,
    }));
    service.stop();
  });

  it('continues discovery soon after a pending file completes', async () => {
    const { service, collector, sources, store } = fixture();
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      source: 0, root: '/synthetic', file: cursor.sourcePath, pending: true, pendingPasses: 1, cycleStartedAtMs: 1_000,
    }));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    sources.listClaudeFiles = async function* (_root, startAfter) {
      expect(startAfter).toBe(cursor.sourcePath);
      yield '/synthetic/next.jsonl';
    };
    service.start();
    await flush();
    expect(collector.collect).not.toHaveBeenCalledWith('/synthetic/next.jsonl', null, 262_144);
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(collector.collect).toHaveBeenCalledWith('/synthetic/next.jsonl', null, 262_144);
    service.stop();
  });

  it('clears a deleted pending file and continues after its path', async () => {
    const { service, collector, sources, store } = fixture();
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify({
      source: 0, root: '/synthetic', file: '/synthetic/missing.jsonl', pending: true, pendingPasses: 2, cycleStartedAtMs: 1_000,
    }));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    sources.realpath = jest.fn().mockImplementation(async (file: string) => {
      if (file.endsWith('missing.jsonl')) throw Object.assign(new Error('missing'), { code: 'ENOENT' });
      return file;
    });
    sources.listClaudeFiles = async function* (_root, startAfter) {
      expect(startAfter).toBe('/synthetic/missing.jsonl');
      yield '/synthetic/other.jsonl';
    };
    service.start();
    await flush();
    expect(store.saveDiscoveryKey).toHaveBeenCalledWith(JSON.stringify({
      source: 0, root: '/synthetic', file: '/synthetic/missing.jsonl', cycleStartedAtMs: 1_000,
    }));
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(collector.collect).toHaveBeenCalledWith('/synthetic/other.jsonl', null, 262_144);
    service.stop();
  });

  it('continues by path through insertion and deletion at the boundary', async () => {
    const { service, collector, sources, store } = fixture();
    let files = Array.from({ length: 20 }, (_, index) => `/synthetic/${String(index).padStart(2, '0')}.jsonl`);
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(null);
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    sources.listClaudeFiles = async function* (_root, startAfter) {
      for (const file of [...files].sort().reverse()) if (!startAfter || file < startAfter) yield file;
    };
    service.start();
    await flush();
    await flush();
    files = files.filter((file) => file !== '/synthetic/04.jsonl');
    files.push('/synthetic/20.jsonl', '/synthetic/02a.jsonl');
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(jest.mocked(collector.collect).mock.calls.slice(16).map(([file]) => file))
      .toEqual(['/synthetic/03.jsonl', '/synthetic/02a.jsonl', '/synthetic/02.jsonl', '/synthetic/01.jsonl', '/synthetic/00.jsonl']);
    await jest.advanceTimersByTimeAsync(60 * 60_000);
    await flush();
    expect(jest.mocked(collector.collect).mock.calls.map(([file]) => file)).toContain('/synthetic/20.jsonl');
    service.stop();
  });

  it('passes the continuation into discovery and limits yielded entries', async () => {
    const { service, sources, store } = fixture();
    const key = { source: 0, root: '/synthetic', file: '/synthetic/0500.jsonl', cycleStartedAtMs: 1_000 };
    store.loadDiscoveryKey = jest.fn().mockResolvedValue(JSON.stringify(key));
    store.saveDiscoveryKey = jest.fn().mockResolvedValue(undefined);
    let yielded = 0;
    sources.listClaudeFiles = async function* (_root, startAfter) {
      expect(startAfter).toBe(key.file);
      for (let index = 499; index >= 0; index--) {
        yielded++;
        yield `/synthetic/${String(index).padStart(4, '0')}.jsonl`;
      }
    };
    service.start();
    await flush();
    await flush();
    expect(yielded).toBeLessThanOrEqual(17);
    service.stop();
  });

  it('retries a changed file on a later pass and runs the after-pass hook', async () => {
    const { service, collector, logger } = fixture();
    jest.mocked(collector.collect).mockRejectedValueOnce(new Error('File changed'));
    const hook = jest.fn().mockResolvedValue(undefined);
    service.setAfterPass(hook);
    service.start();
    await flush();
    expect(logger.debug).toHaveBeenCalled();
    expect(hook).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    expect(collector.collect).toHaveBeenCalledTimes(2);
    service.stop();
  });
});

const MIB = 1_048_576;
const DAY_MS = 24 * 60 * 60_000;
const T0 = Date.UTC(2026, 10, 1);

/** In-memory cursor store with the repository's import status patch semantics. */
function memoryStore(initial: { discoveryKey?: string | null; statuses?: UsageImportStatus[] } = {}) {
  const cursors = new Map<string, ReconciliationCursor>();
  const statuses = new Map((initial.statuses ?? []).map((status) => [status.sourceId, status]));
  let discovery = initial.discoveryKey ?? null;
  const keep = <T>(value: T | undefined, previous: T | undefined, fallback: T): T =>
    value !== undefined ? value : previous ?? fallback;
  const store = {
    load: jest.fn(async (sourceId: string, sourcePath: string) => cursors.get(`${sourceId}|${sourcePath}`) ?? null),
    commit: jest.fn(async (next: ReconciliationCursor) => {
      cursors.set(`${next.sourceId}|${next.sourcePath}`, next);
    }),
    loadDiscoveryKey: jest.fn(async () => discovery),
    saveDiscoveryKey: jest.fn(async (key: string | null) => {
      discovery = key;
    }),
    loadImportStatus: jest.fn(async (sourceId: string) => statuses.get(sourceId) ?? null),
    saveImportStatus: jest.fn(async (sourceId: string, patch: UsageImportStatusPatch) => {
      const previous = statuses.get(sourceId);
      statuses.set(sourceId, {
        sourceId,
        state: patch.state,
        cycleIncomplete: keep(patch.cycleIncomplete, previous?.cycleIncomplete, false),
        windowStartMs: previous?.windowStartMs ?? patch.windowStartMs ?? null,
        firstPassStartedAtMs: keep(patch.firstPassStartedAtMs, previous?.firstPassStartedAtMs, null),
        caughtUpAtMs: keep(patch.caughtUpAtMs, previous?.caughtUpAtMs, null),
        lastPassAtMs: keep(patch.lastPassAtMs, previous?.lastPassAtMs, null),
        lastError: keep(patch.lastError, previous?.lastError, null),
        malformedRecords: keep(patch.malformedRecords, previous?.malformedRecords, 0),
        skippedRecords: keep(patch.skippedRecords, previous?.skippedRecords, 0),
        updatedAtMs: Date.now(),
      });
    }),
  } satisfies Required<ReconciliationCursorStore>;
  return { store, statuses, cursors, discovery: () => discovery };
}

type CollectFn = (path: string, previous: ReconciliationCursor | null) => Promise<CollectResult>;

function importCollector(sourceId: string, roots: Record<string, string[]>, collect?: CollectFn) {
  const collector = {
    sourceId,
    listRoots: jest.fn(async () => Object.keys(roots)),
    listFiles: jest.fn(async function* (root: string, startAfter?: string) {
      for (const file of [...roots[root]].sort().reverse()) if (!startAfter || file < startAfter) yield file;
    }),
    collect: jest.fn<Promise<CollectResult>, Parameters<CollectFn>>(collect ?? (async (path) => ({
      events: [], next: { ...cursor, sourceId, sourcePath: path, byteOffset: 8 }, more: false,
    }))),
  } satisfies ImportCollector;
  return collector;
}

function importFixture(imports: readonly ImportCollector[], store: ReconciliationCursorStore, files: { claude?: string[]; codex?: string[] } = {}) {
  const order: string[] = [];
  const record = (sourceId: string) => jest.fn(async (path: string) => {
    order.push(`${sourceId}:${path}`);
    return { events: [], next: { ...cursor, sourceId, sourcePath: path }, more: false };
  });
  const claude: ReconciliationCollector = { sourceId: 'claude-jsonl', collect: record('claude-jsonl') };
  const codex: ReconciliationCollector = { sourceId: 'codex-rollout', collect: record('codex-rollout') };
  const list = (all: string[]) => async function* (_root: string, startAfter?: string) {
    for (const file of [...all].sort().reverse()) if (!startAfter || file < startAfter) yield file;
  };
  const sources: ReconciliationSources = {
    listClaudeRoots: jest.fn().mockResolvedValue(files.claude ? ['/claude'] : []),
    listCodexRoots: jest.fn().mockResolvedValue({ roots: files.codex ? ['/codex'] : [], coverage: 'complete' }),
    listClaudeFiles: list(files.claude ?? []),
    listCodexFiles: list(files.codex ?? []),
    realpath: jest.fn().mockImplementation(async (path: string) => path),
  };
  for (const collector of imports) {
    const inner = jest.mocked(collector.collect).getMockImplementation();
    if (!inner) throw new Error('import collector fixture needs a collect implementation');
    jest.mocked(collector.collect).mockImplementation(async (path, previous, budget) => {
      order.push(`${collector.sourceId}:${path}`);
      return inner(path, previous, budget);
    });
  }
  const logger = { debug: jest.fn(), warn: jest.fn(), error: jest.fn() };
  const service = new UsageReconciliationService(claude, codex, sources, store, logger, imports);
  return { service, claude, codex, sources, logger, order };
}

describe('usage reconciliation import collectors', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    jest.setSystemTime(T0);
  });
  afterEach(() => jest.useRealTimers());

  it('keeps independent provider watermarks across incomplete listings', async () => {
    const { store, statuses } = memoryStore();
    const { service, sources } = importFixture([], store, { claude: ['/claude/a'], codex: ['/codex/a'] });
    service.start();
    await flush();
    expect(statuses.get('claude-jsonl')).toMatchObject({ state: 'caught-up', lastError: null });
    expect(statuses.get('codex-rollout')).toMatchObject({ state: 'caught-up', lastError: null });
    expect(statuses.get('codex-rollout')?.lastPassAtMs).toBe(T0);
    jest.mocked(sources.listCodexRoots).mockResolvedValueOnce({ roots: [], coverage: 'partial' });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(store.saveImportStatus).toHaveBeenCalledWith('codex-rollout', { state: 'importing', cycleIncomplete: true });
    expect(statuses.get('codex-rollout')).toMatchObject({
      state: 'importing', cycleIncomplete: true, lastPassAtMs: T0, caughtUpAtMs: T0,
    });
    const claudeTime = T0 + 15 * 60_000;
    expect(statuses.get('claude-jsonl')).toMatchObject({ cycleIncomplete: false, lastPassAtMs: claudeTime });
    sources.claudeRootCoverage = async () => 'partial';
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    service.stop();
    expect(store.saveImportStatus).toHaveBeenCalledWith('claude-jsonl', { state: 'importing', cycleIncomplete: true });
    expect(statuses.get('claude-jsonl')).toMatchObject({
      state: 'importing', cycleIncomplete: true, lastPassAtMs: claudeTime, caughtUpAtMs: claudeTime,
    });
    expect(statuses.get('codex-rollout')).toMatchObject({
      state: 'caught-up', cycleIncomplete: false, lastPassAtMs: T0 + 30 * 60_000,
    });
  });

  it('clears incomplete coverage when a full listing confirms no roots', async () => {
    const { store, statuses } = memoryStore();
    const { service, sources } = importFixture([], store);
    jest.mocked(sources.listCodexRoots).mockResolvedValueOnce({ roots: [], coverage: 'partial' });
    service.start();
    await flush();
    expect(statuses.get('codex-rollout')).toMatchObject({ state: 'importing', cycleIncomplete: true });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    service.stop();
    expect(statuses.get('codex-rollout')).toMatchObject({ state: 'missing', cycleIncomplete: false });
  });

  it('keeps partial coverage through a bounded restart until a fully covered cycle', async () => {
    const { store, statuses, discovery } = memoryStore();
    const files = { codex: ['/codex/a'], claude: ['/claude/a'] };
    const first = importFixture([], store, files);
    first.sources.claudeRootCoverage = async () => 'partial';
    jest.mocked(first.sources.listCodexRoots).mockResolvedValue({
      roots: [{ ...namedRoot, root: '/codex' }], coverage: 'partial',
    });
    store.commit.mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'SQLITE_BUSY' }));
    first.service.start();
    await flush();
    first.service.stop();
    expect(discovery()).toContain('"incomplete":[0,1]');
    const { service } = importFixture([], store, files);
    service.start();
    await flush();
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(discovery()).toBeNull();
    for (const id of ['claude-jsonl', 'codex-rollout']) {
      expect(statuses.get(id)).toMatchObject({ state: 'importing', cycleIncomplete: true, lastPassAtMs: null, caughtUpAtMs: null });
    }
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    service.stop();
    expect(statuses.get('claude-jsonl')).toMatchObject({ state: 'caught-up', lastError: null });
    expect(statuses.get('codex-rollout')).toMatchObject({ state: 'caught-up', lastError: null });
  });

  it('loads a persisted Codex discovery key and runs appended collectors after Codex', async () => {
    const { store } = memoryStore({ discoveryKey: JSON.stringify({ source: 1, root: '/codex', file: '/codex/b.jsonl', cycleStartedAtMs: T0 - 60_000 }) });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    const { service, order } = importFixture([grok], store, { claude: ['/claude/a.jsonl'], codex: ['/codex/a.jsonl', '/codex/b.jsonl'] });
    service.start();
    await flush();
    expect(order).toEqual(['codex-rollout:/codex/a.jsonl', 'grok-updates:/grok/s1.jsonl']);
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(null);
    service.stop();
  });

  it('charges consumedBytes to the pass budget and leaves the database pending', async () => {
    const { store, statuses } = memoryStore();
    const db = importCollector('opencode-db', { '/opencode': ['/opencode/opencode.db'] }, async (path, previous) => ({
      events: [], more: true, consumedBytes: MIB,
      next: { ...cursor, sourceId: 'opencode-db', sourcePath: path, byteOffset: (previous?.byteOffset ?? 0) + 10 },
    }));
    const { service } = importFixture([db], store);
    service.start();
    await flush();
    expect(db.collect).toHaveBeenCalledTimes(4);
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(JSON.stringify({
      source: 2, root: '/opencode', file: '/opencode/opencode.db', pending: true, pendingPasses: 1, cycleStartedAtMs: T0,
    }));
    expect(statuses.get('opencode-db')?.state).toBe('importing');
    service.stop();
  });

  it('moves a new collector from importing to caught-up and keeps its window on later cycles', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    const { service } = importFixture([grok], store);
    expect(statuses.has('grok-updates')).toBe(false);
    service.start();
    await flush();
    expect(store.saveImportStatus).toHaveBeenNthCalledWith(1, 'grok-updates', { state: 'importing', firstPassStartedAtMs: T0 });
    expect(statuses.get('grok-updates')).toMatchObject({
      state: 'caught-up', firstPassStartedAtMs: T0, windowStartMs: T0 - 90 * DAY_MS, caughtUpAtMs: T0, lastPassAtMs: T0, lastError: null,
    });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(grok.collect).toHaveBeenCalledTimes(2);
    expect(statuses.get('grok-updates')).toMatchObject({
      state: 'caught-up', windowStartMs: T0 - 90 * DAY_MS, caughtUpAtMs: T0 + 15 * 60_000,
      // A healthy one-pass cycle leaves the live tail about TAIL_OVERLAP_MS (10 min) wide.
      lastPassAtMs: T0 + 15 * 60_000,
    });
    service.stop();
  });

  it('keeps a collector importing while its file is still pending', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/big.jsonl'] }, async (path, previous) => ({
      events: [], more: (previous?.byteOffset ?? 0) + MIB < 6 * MIB,
      next: { ...cursor, sourceId: 'grok-updates', sourcePath: path, byteOffset: (previous?.byteOffset ?? 0) + MIB },
    }));
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    expect(statuses.get('grok-updates')?.state).toBe('importing');
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', windowStartMs: T0 - 90 * DAY_MS });
    service.stop();
  });

  it('resumes an import from its committed cursor after a restart', async () => {
    const memory = memoryStore();
    const collect: CollectFn = async (path, previous) => ({
      events: [], more: (previous?.byteOffset ?? 0) + MIB < 6 * MIB,
      next: { ...cursor, sourceId: 'kimi-wire', sourcePath: path, byteOffset: (previous?.byteOffset ?? 0) + MIB },
    });
    const first = importCollector('kimi-wire', { '/kimi': ['/kimi/wire.jsonl'] }, collect);
    const before = importFixture([first], memory.store);
    before.service.start();
    await flush();
    before.service.stop();
    expect(memory.cursors.get('kimi-wire|/kimi/wire.jsonl')?.byteOffset).toBe(4 * MIB);
    const second = importCollector('kimi-wire', { '/kimi': ['/kimi/wire.jsonl'] }, collect);
    const after = importFixture([second], memory.store);
    after.service.start();
    await flush();
    expect(second.collect.mock.calls[0][1]?.byteOffset).toBe(4 * MIB);
    expect(memory.cursors.get('kimi-wire|/kimi/wire.jsonl')?.byteOffset).toBe(6 * MIB);
    after.service.stop();
  });

  it('records a path-free provider error and recovers on a clean cycle', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    grok.listFiles.mockImplementationOnce(async function* () {
      yield* [];
      throw Object.assign(new Error('open /home/user/.grok/sessions/secret failed'), { code: 'EACCES' });
    });
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'error', lastError: 'Root scan failed (EACCES)', windowStartMs: null });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null, windowStartMs: T0 - 90 * DAY_MS });
    service.stop();
  });

  it('does not clear an earlier error when a resumed cycle completes', async () => {
    const { store, statuses } = memoryStore({
      discoveryKey: JSON.stringify({ source: 3, root: '/kimi', file: '/kimi/b.jsonl', cycleStartedAtMs: T0 - 5_000 }),
      statuses: [{
        sourceId: 'grok-updates', state: 'error', windowStartMs: null, firstPassStartedAtMs: T0 - 60_000,
        caughtUpAtMs: null, lastPassAtMs: T0 - 1_000, lastError: 'Root scan failed (EACCES)',
        cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: T0 - 1_000,
      }],
    });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    const kimi = importCollector('kimi-wire', { '/kimi': ['/kimi/a.jsonl', '/kimi/b.jsonl'] });
    const { service, order } = importFixture([grok, kimi], store);
    service.start();
    await flush();
    expect(order).toEqual(['kimi-wire:/kimi/a.jsonl']);
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'error', lastError: 'Root scan failed (EACCES)' });
    expect(statuses.get('kimi-wire')?.state).toBe('caught-up');
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null });
    service.stop();
  });

  it('marks a collector without roots or with a vanished root as missing', async () => {
    const { store, statuses } = memoryStore();
    const none = importCollector('antigravity-transcript', {});
    const gone = importCollector('kimi-wire', { '/kimi': [] });
    gone.listFiles.mockImplementation(async function* () {
      yield* [];
      throw Object.assign(new Error('missing'), { code: 'ENOENT' });
    });
    const { service } = importFixture([none, gone], store);
    service.start();
    await flush();
    expect(statuses.get('antigravity-transcript')?.state).toBe('missing');
    expect(statuses.get('kimi-wire')?.state).toBe('missing');
    service.stop();
  });

  it('writes malformed and skipped records per cycle as absolutes, so a re-read does not inflate them', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] }, async (path) => ({
      events: [], more: false, malformed: 2, skipped: 1,
      next: { ...cursor, sourceId: 'grok-updates', sourcePath: path, byteOffset: 8 },
    }));
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', malformedRecords: 2, skippedRecords: 1 });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', malformedRecords: 2, skippedRecords: 1 });
    service.stop();
  });

  it.each([
    ['corrupt', '{not json'],
    ['out-of-range', JSON.stringify({ source: 9, root: '/grok', file: '/grok/s1.jsonl', cycleStartedAtMs: T0 - 60_000 })],
    ['pre-watermark', JSON.stringify({ source: 2, root: '/grok', file: '/grok/s2.jsonl' })],
  ])('drops a %s discovery key and starts a fresh cycle', async (_kind, key) => {
    const { store, statuses } = memoryStore({ discoveryKey: key });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl', '/grok/s2.jsonl'] });
    const { service, order, logger } = importFixture([grok], store, { claude: ['/claude/a.jsonl'] });
    service.start();
    await flush();
    expect(logger.warn).toHaveBeenCalledWith(
      'Usage reconciliation discarded an unreadable discovery key; starting a new cycle', expect.anything());
    expect(store.saveDiscoveryKey).toHaveBeenNthCalledWith(1, null);
    expect(order).toEqual(['claude-jsonl:/claude/a.jsonl', 'grok-updates:/grok/s2.jsonl', 'grok-updates:/grok/s1.jsonl']);
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastPassAtMs: T0 });
    service.stop();
  });

  it('clears an error when a later pass of the same cycle reads the collector cleanly', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    grok.listRoots.mockRejectedValueOnce(Object.assign(new Error('locked'), { code: 'EBUSY' }));
    // 20 Claude files exceed the 16-file pass budget, so the cycle takes two passes.
    const claude = Array.from({ length: 20 }, (_, index) => `/claude/${String(index).padStart(2, '0')}.jsonl`);
    const { service } = importFixture([grok], store, { claude });
    service.start();
    await flush();
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'error', lastError: 'Root listing failed (EBUSY)' });
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(expect.stringContaining('"source":0'));
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    await flush();
    expect(store.saveImportStatus).toHaveBeenCalledWith('grok-updates', { state: 'importing', lastError: null });
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null, lastPassAtMs: T0 });
    service.stop();
  });

  it('clears a stored error on the first clean read of a resumed cycle', async () => {
    const { store, statuses } = memoryStore({
      discoveryKey: JSON.stringify({ source: 0, root: '/claude', file: '/claude/b.jsonl', cycleStartedAtMs: T0 - 60_000 }),
      statuses: [{
        sourceId: 'grok-updates', state: 'error', windowStartMs: T0 - 90 * DAY_MS, firstPassStartedAtMs: T0 - DAY_MS,
        caughtUpAtMs: T0 - DAY_MS, lastPassAtMs: T0 - DAY_MS, lastError: 'File read failed (EBUSY)',
        cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: T0 - DAY_MS,
      }],
    });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    const { service, order } = importFixture([grok], store, { claude: ['/claude/a.jsonl', '/claude/b.jsonl'] });
    service.start();
    await flush();
    expect(order).toEqual(['claude-jsonl:/claude/a.jsonl', 'grok-updates:/grok/s1.jsonl']);
    expect(store.saveImportStatus).toHaveBeenCalledWith('grok-updates', { state: 'importing', lastError: null });
    // The resumed cycle keeps its persisted start as the watermark.
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null, lastPassAtMs: T0 - 60_000, caughtUpAtMs: T0 });
    service.stop();
  });

  it('keeps caughtUpAtMs and lastPassAtMs when a caught-up collector errors', async () => {
    const { store, statuses } = memoryStore({
      statuses: [{
        sourceId: 'grok-updates', state: 'caught-up', windowStartMs: T0 - 90 * DAY_MS, firstPassStartedAtMs: T0 - DAY_MS,
        caughtUpAtMs: T0 - DAY_MS, lastPassAtMs: T0 - 2 * 60_000, lastError: null,
        cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: T0 - 60_000,
      }],
    });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] }, async () => {
      throw Object.assign(new Error('read /home/user/.grok/secret failed'), { code: 'EIO' });
    });
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    expect(store.saveImportStatus).toHaveBeenCalledWith('grok-updates', { state: 'error', lastError: 'File read failed (EIO)' });
    expect(statuses.get('grok-updates')).toMatchObject({
      state: 'error', caughtUpAtMs: T0 - DAY_MS, lastPassAtMs: T0 - 2 * 60_000, lastError: 'File read failed (EIO)',
    });
    service.stop();
  });

  it('counts a turn appended during a multi-pass cycle exactly once, by the tail and then the ledger', async () => {
    const TAIL_OVERLAP_MS = 10 * 60_000;
    const TURN_BYTES = 100;
    const P = T0 - DAY_MS;
    const { store, statuses, cursors } = memoryStore({
      statuses: [{
        sourceId: 'grok-updates', state: 'caught-up', windowStartMs: T0 - 90 * DAY_MS, firstPassStartedAtMs: P,
        caughtUpAtMs: P, lastPassAtMs: P, lastError: null, cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: P,
      }],
    });
    // Each file is a list of turn times; a turn is TURN_BYTES long.
    const files = new Map<string, number[]>([['/grok/a.jsonl', []], ['/grok/b.jsonl', []]]);
    const grok = importCollector('grok-updates', { '/grok': [...files.keys()] }, async (path) => ({
      events: [], more: false,
      next: { ...cursor, sourceId: 'grok-updates', sourcePath: path, byteOffset: (files.get(path) ?? []).length * TURN_BYTES },
    }));
    /** The summary rule: a turn in the ledger counts once; otherwise the live tail counts it if it is in the window. */
    const timesCounted = (path: string, turnIndex: number): number => {
      const inLedger = (cursors.get(`grok-updates|${path}`)?.byteOffset ?? 0) > turnIndex * TURN_BYTES;
      if (inLedger) return 1;
      const lastPassAtMs = statuses.get('grok-updates')?.lastPassAtMs ?? null;
      const at = files.get(path)?.[turnIndex] ?? Number.NaN;
      return lastPassAtMs === null || at >= lastPassAtMs - TAIL_OVERLAP_MS ? 1 : 0;
    };
    // 15 Claude files plus b.jsonl fill the 16-file budget; a.jsonl is read on the next pass.
    const claude = Array.from({ length: 15 }, (_, index) => `/claude/${String(index).padStart(2, '0')}.jsonl`);
    const { service, order } = importFixture([grok], store, { claude });
    service.start();
    await flush();
    await flush();
    expect(order.filter((entry) => entry.startsWith('grok'))).toEqual(['grok-updates:/grok/b.jsonl']);
    // During the cycle: one turn in the not-yet-visited a.jsonl, one in the already-visited b.jsonl.
    jest.setSystemTime(T0 + 60_000);
    files.get('/grok/a.jsonl')?.push(Date.now());
    files.get('/grok/b.jsonl')?.push(Date.now());
    expect(statuses.get('grok-updates')?.lastPassAtMs).toBe(P);
    expect(timesCounted('/grok/a.jsonl', 0)).toBe(1);
    expect(timesCounted('/grok/b.jsonl', 0)).toBe(1);
    // The cycle runs long; it completes on the next pass, more than TAIL_OVERLAP_MS after it began.
    jest.setSystemTime(T0 + 12 * 60_000);
    await jest.advanceTimersByTimeAsync(2_001);
    await flush();
    await flush();
    expect(order.filter((entry) => entry.startsWith('grok'))).toEqual(['grok-updates:/grok/b.jsonl', 'grok-updates:/grok/a.jsonl']);
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(null);
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastPassAtMs: T0 });
    expect(timesCounted('/grok/a.jsonl', 0)).toBe(1);
    expect(timesCounted('/grok/b.jsonl', 0)).toBe(1);
    service.stop();
  });

  it('moves a provider stored as missing to importing as soon as its first cycle finds a file', async () => {
    const { store, statuses } = memoryStore({
      statuses: [{
        sourceId: 'grok-updates', state: 'missing', windowStartMs: null, firstPassStartedAtMs: T0 - DAY_MS,
        caughtUpAtMs: null, lastPassAtMs: T0 - DAY_MS, lastError: null, cycleIncomplete: false, malformedRecords: 0, skippedRecords: 0, updatedAtMs: T0 - DAY_MS,
      }],
    });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/big.jsonl'] }, async (path, previous) => ({
      events: [], more: (previous?.byteOffset ?? 0) + MIB < 6 * MIB,
      next: { ...cursor, sourceId: 'grok-updates', sourcePath: path, byteOffset: (previous?.byteOffset ?? 0) + MIB },
    }));
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    // The big file is still pending, so the cycle has not completed, yet the provider is no longer missing.
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(expect.stringContaining('"pending":true'));
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'importing', caughtUpAtMs: null });
    service.stop();
  });

  it('keeps a file that failed before a restart unresolved when the resumed cycle completes', async () => {
    const memory = memoryStore();
    const files = Array.from({ length: 17 }, (_, index) => `/kimi/${String(index).padStart(2, '0')}.jsonl`);
    const failing = files[16];
    const collect: CollectFn = async (path) => {
      if (path === failing) throw Object.assign(new Error('read failed'), { code: 'EACCES' });
      return { events: [], more: false, next: { ...cursor, sourceId: 'kimi-wire', sourcePath: path } };
    };
    // The failing file is visited first; the 16-file budget ends the pass one file before the end.
    const before = importFixture([importCollector('kimi-wire', { '/kimi': files }, collect)], memory.store);
    before.service.start();
    for (let turn = 0; turn < 10 && memory.store.saveDiscoveryKey.mock.calls.length === 0; turn++) await flush();
    before.service.stop();
    expect(memory.discovery()).toEqual(expect.stringContaining('"incomplete":[2]'));
    expect(memory.statuses.get('kimi-wire')?.state).toBe('error');

    const second = importCollector('kimi-wire', { '/kimi': files }, collect);
    const after = importFixture([second], memory.store);
    after.service.start();
    await flush();
    expect(second.collect.mock.calls.map((call) => call[0])).toEqual([files[0]]);
    expect(memory.store.saveDiscoveryKey).toHaveBeenLastCalledWith(null);
    expect(memory.statuses.get('kimi-wire')).toMatchObject({ caughtUpAtMs: null, lastPassAtMs: null });
    expect(memory.statuses.get('kimi-wire')?.state).not.toBe('caught-up');
    after.service.stop();
  });

  it('keeps a provider unresolved while its collector reports a file it cannot read past yet', async () => {
    const { store, statuses } = memoryStore();
    const db = importCollector('opencode-db', { '/opencode': ['/opencode/opencode.db'] }, async (path) => ({
      events: [], more: false, incomplete: true,
      next: { ...cursor, sourceId: 'opencode-db', sourcePath: path, byteOffset: 50 },
    }));
    const { service } = importFixture([db], store);
    service.start();
    await flush();
    expect(store.saveDiscoveryKey).toHaveBeenLastCalledWith(null);
    expect(statuses.get('opencode-db')).toMatchObject({ state: 'importing', caughtUpAtMs: null });
    service.stop();
  });

  it('retries a chunk whose ledger commit found the database busy without recording an import error', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/s1.jsonl'] });
    store.commit.mockRejectedValueOnce(Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' }));
    const { service, logger } = importFixture([grok], store);
    service.start();
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'importing', lastError: null });
    expect(logger.warn).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null });
    service.stop();
  });

  it('stops a pass at the first locked commit and stores error once the ledger stays locked for three passes', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/a.jsonl', '/grok/b.jsonl'] });
    const locked = () => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    store.commit.mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked());
    const { service, logger } = importFixture([grok], store);
    service.start();
    await flush();
    // The second file is not tried against a locked ledger in the same pass.
    expect(grok.collect.mock.calls.map(([path]) => path)).toEqual(['/grok/b.jsonl']);
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'importing', lastError: null });

    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    // The next pass starts at the locked file again.
    expect(grok.collect.mock.calls.map(([path]) => path)).toEqual(['/grok/b.jsonl', '/grok/b.jsonl']);
    expect(statuses.get('grok-updates')?.state).toBe('importing');
    expect(logger.warn).not.toHaveBeenCalled();

    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'error', lastError: 'Usage ledger is locked by another connection (SQLITE_BUSY)' });
    expect(logger.warn).toHaveBeenCalledTimes(1);

    // The lock is released: the commit succeeds, the error clears and the cycle completes.
    await jest.advanceTimersByTimeAsync(60_000);
    await flush();
    await jest.advanceTimersByTimeAsync(5_000);
    await flush();
    expect(statuses.get('grok-updates')).toMatchObject({ state: 'caught-up', lastError: null });
    service.stop();
  });

  it('restarts the locked-pass count after a successful commit', async () => {
    const { store, statuses } = memoryStore();
    const grok = importCollector('grok-updates', { '/grok': ['/grok/a.jsonl'] });
    const locked = () => Object.assign(new Error('database is locked'), { code: 'SQLITE_BUSY' });
    store.commit.mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked())
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(locked()).mockRejectedValueOnce(locked());
    const { service } = importFixture([grok], store);
    service.start();
    // Locked retries come a minute apart; after the successful commit the next pass waits the idle delay.
    for (let minute = 0; minute < 180 && store.commit.mock.calls.length < 6; minute++) {
      await flush();
      await jest.advanceTimersByTimeAsync(60_000);
    }
    await flush();
    expect(store.commit.mock.calls.length).toBeGreaterThanOrEqual(6);
    expect(store.saveImportStatus.mock.calls.map(([, patch]) => patch.state)).not.toContain('error');
    expect(statuses.get('grok-updates')?.state).toBe('caught-up');
    service.stop();
  });

  it('lets stop() end the pass in flight at its chunk boundary and whenIdle() wait for it', async () => {
    const { store, statuses } = memoryStore();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const grok = importCollector('grok-updates', { '/grok': ['/grok/a.jsonl', '/grok/b.jsonl'] }, async (path, previous) => {
      await held;
      return { events: [], more: true, next: { ...cursor, sourceId: 'grok-updates', sourcePath: path, byteOffset: (previous?.byteOffset ?? 0) + 10 } };
    });
    const { service } = importFixture([grok], store);
    service.start();
    await flush();
    expect(grok.collect).toHaveBeenCalledTimes(1);
    service.stop();
    let idle = false;
    const whenIdle = service.whenIdle().then(() => { idle = true; });
    await flush();
    expect(idle).toBe(false);
    release();
    await flush();
    await whenIdle;
    expect(idle).toBe(true);
    // The in-flight chunk commits; no further chunk, file or status write follows the stop.
    expect(grok.collect).toHaveBeenCalledTimes(1);
    expect(store.commit).toHaveBeenCalledTimes(1);
    expect(statuses.get('grok-updates')?.state).toBe('importing');
    expect(store.saveDiscoveryKey).not.toHaveBeenCalled();
    await expect(service.whenIdle()).resolves.toBeUndefined();
  });
});

describe('usage reconciliation refresh', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('rate-limits refresh requests to one pass per minute', async () => {
    const { service, collector } = fixture();
    service.start();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(1);
    const timers = jest.getTimerCount();
    service.requestRefresh();
    expect(jest.getTimerCount()).toBe(timers);
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(1);
    await jest.advanceTimersByTimeAsync(60_000);
    service.requestRefresh();
    service.requestRefresh();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(2);
    service.requestRefresh();
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(2);
    service.stop();
  });

  it('does nothing before start and cancels a scheduled refresh on stop', async () => {
    const { service, collector } = fixture();
    service.requestRefresh();
    expect(jest.getTimerCount()).toBe(0);
    service.start();
    await flush();
    await jest.advanceTimersByTimeAsync(60_000);
    service.requestRefresh();
    service.stop();
    expect(jest.getTimerCount()).toBe(0);
    await flush();
    expect(collector.collect).toHaveBeenCalledTimes(1);
  });
});
