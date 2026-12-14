import 'reflect-metadata';
import { resolve } from 'node:path';
import type { SessionUsageContribution } from '@ptah-extension/platform-core';
import { UsageReconciliationService } from '../usage-reconciliation.service';
import type {
  ReconciliationCollector,
  ReconciliationCursor,
  ReconciliationCursorStore,
  ReconciliationSources,
} from '../usage-reconciliation.types';
import type { UsageImportWorkerOutbound } from './usage-import-worker-protocol';
import {
  claudeRootCoverage,
  codexRootListing,
  codexRootsEpoch,
  UsageImportWorkerRuntime,
  type UsageImportCompose,
  type UsageImportComposeHooks,
  type UsageImportRootsHolder,
  type UsageImportService,
  SHUTDOWN_DRAIN_MS,
} from './usage-import-worker-runtime';
import { USAGE_IMPORT_WORKER_EXIT_WAIT_MS } from './usage-import-worker-client';

const { setImmediate: realImmediate } = jest.requireActual<typeof import('node:timers')>('node:timers');

/** The service yields with real immediates, so drain a few event-loop turns too. */
async function flush(): Promise<void> {
  for (let turn = 0; turn < 5; turn++) {
    await jest.advanceTimersByTimeAsync(0);
    await new Promise<void>((resolve) => realImmediate(resolve));
  }
}

const cursor: ReconciliationCursor = {
  sourceId: 'claude-jsonl', sourcePath: '/synthetic/usage.jsonl', fingerprint: 'abc',
  mtimeMs: 1, byteOffset: 8, lastEventKey: null,
};
const event = { eventKey: 'synthetic-turn' } as unknown as SessionUsageContribution;
const complete = { claude: 'complete', codex: 'complete' } as const;
const init = { type: 'init', dbPath: '/synthetic/ptah.sqlite', claudeRoots: ['/synthetic/claude'], codexRoots: [] };

/** A real `UsageReconciliationService` over in-memory fakes; `steps` records commit/checkpoint order. */
function realServiceFixture(options: { commitMs?: number; codexFile?: string } = {}) {
  const steps: string[] = [];
  let clock = 1_000;
  const collector: ReconciliationCollector = {
    sourceId: 'claude-jsonl',
    collect: jest.fn()
      .mockResolvedValueOnce({ events: [event], next: cursor, more: false })
      .mockResolvedValue({ events: [], next: cursor, more: false }),
  };
  const codexCollect = jest.fn<ReturnType<ReconciliationCollector['collect']>, Parameters<ReconciliationCollector['collect']>>()
    .mockImplementation(async (sourcePath) => ({
      events: [],
      next: { ...cursor, sourceId: 'codex-rollout', sourcePath },
      more: false,
    }));
  const codex: ReconciliationCollector = { sourceId: 'codex-rollout', collect: codexCollect };
  const store: ReconciliationCursorStore = {
    load: jest.fn().mockResolvedValue(null),
    commit: jest.fn().mockImplementation(async () => {
      steps.push('commit:start');
      clock += options.commitMs ?? 1;
      steps.push('commit:end');
    }),
  };
  const pragma = jest.fn((source: string) => {
    steps.push(`pragma:${source}`);
    return [{ busy: 0, log: 0, checkpointed: 0 }];
  });
  const close = jest.fn();
  const compose: UsageImportCompose = jest.fn(async (_dbPath, roots, logger, hooks: UsageImportComposeHooks) => {
    const sources: ReconciliationSources = {
      listClaudeRoots: async () => roots.current().claudeRoots,
      listCodexRoots: async () => codexRootListing(roots.current()),
      async *listClaudeFiles() { yield '/synthetic/claude/usage.jsonl'; },
      async *listCodexFiles() {
        if (options.codexFile) yield options.codexFile;
      },
      realpath: async (path: string) => path,
    };
    const service = new UsageReconciliationService(collector, codex, sources, hooks.instrumentCursorStore(store), logger);
    return { service, database: { pragma }, close };
  });
  const posted: UsageImportWorkerOutbound[] = [];
  const runtime = new UsageImportWorkerRuntime({
    post: (message) => {
      posted.push(message);
      if (message.type === 'pass') steps.push('post:pass');
    },
    compose,
    now: () => clock,
  });
  return { runtime, posted, steps, compose, store, pragma, codexCollect };
}

/** A fake service, for message sequencing without a real scan. */
function fakeServiceFixture() {
  const service: jest.Mocked<UsageImportService> = {
    start: jest.fn(), stop: jest.fn(), whenIdle: jest.fn().mockResolvedValue(undefined),
    requestRefresh: jest.fn(), setPassObserver: jest.fn(),
  };
  const close = jest.fn();
  const database = { pragma: jest.fn() };
  let roots: UsageImportRootsHolder | null = null;
  let hooks: UsageImportComposeHooks | null = null;
  let resolveCompose: (() => void) | null = null;
  const compose = jest.fn(async (_dbPath: string, holder: UsageImportRootsHolder, _logger: unknown, given: UsageImportComposeHooks) => {
    roots = holder;
    hooks = given;
    return { service, database, close };
  });
  const posted: UsageImportWorkerOutbound[] = [];
  const runtime = new UsageImportWorkerRuntime({ post: (message) => posted.push(message), compose });
  return {
    runtime, service, close, database, compose, posted,
    roots: () => roots,
    hooks: () => hooks,
    holdCompose: () => {
      compose.mockImplementationOnce(async () => {
        await new Promise<void>((resolve) => { resolveCompose = resolve; });
        return { service, database, close };
      });
      return () => resolveCompose?.();
    },
  };
}

describe('UsageImportWorkerRuntime', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it('composes on init, starts the service and posts ready, then reports one pass', async () => {
    const fixture = realServiceFixture();
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.compose).toHaveBeenCalledWith('/synthetic/ptah.sqlite', expect.anything(), fixture.runtime.logger, expect.anything());
    expect(fixture.posted[0]).toEqual({ type: 'ready' });
    expect(fixture.store.commit).toHaveBeenCalledWith(cursor, [event]);
    expect(fixture.posted).toContainEqual({ type: 'pass', changed: true, durationMs: expect.any(Number) });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('runs the passive checkpoint after each pass, never inside a commit', async () => {
    const fixture = realServiceFixture();
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.steps).toEqual(['commit:start', 'commit:end', 'pragma:wal_checkpoint(PASSIVE)', 'post:pass']);
    // The service's own idle timer runs the next pass; it is reported and checkpointed too.
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();
    expect(fixture.posted.filter((message) => message.type === 'pass')).toEqual([
      { type: 'pass', changed: true, durationMs: expect.any(Number) },
      { type: 'pass', changed: false, durationMs: expect.any(Number) },
    ]);
    const steps = fixture.steps.join(',');
    expect(steps).not.toMatch(/commit:start,pragma/);
    expect(fixture.pragma).toHaveBeenCalledTimes(2);
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('warns about a ledger commit slower than 100 ms', async () => {
    const fixture = realServiceFixture({ commitMs: 150 });
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.posted).toContainEqual({
      type: 'log', level: 'warn', message: '[usage-import-worker] slow ledger commit',
      context: { durationMs: 150, sourceId: 'claude-jsonl', events: 1 },
    });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('still reports the pass when the passive checkpoint fails', async () => {
    const fixture = realServiceFixture();
    fixture.pragma.mockImplementation(() => { throw new Error('database is locked'); });
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.posted).toContainEqual(expect.objectContaining({
      type: 'log', level: 'warn', message: '[usage-import-worker] passive WAL checkpoint failed',
    }));
    expect(fixture.posted).toContainEqual({ type: 'pass', changed: true, durationMs: expect.any(Number) });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('forwards refresh to the service and swaps the roots holder', async () => {
    const fixture = fakeServiceFixture();
    const claudeRoots = [resolve('synthetic/claude')];
    const record = { root: resolve('synthetic/work-codex'), accountRef: 'work', routeFingerprint: 'abcd' };
    const legacyRoot = resolve('synthetic/codex');
    const ambient = { root: legacyRoot, accountRef: 'ambient', routeFingerprint: '' };
    fixture.runtime.handle({ type: 'refresh' });
    expect(fixture.service.requestRefresh).not.toHaveBeenCalled();
    fixture.runtime.handle({ ...init, claudeRoots, codexRoots: [legacyRoot, record] });
    await flush();
    fixture.runtime.handle({ type: 'refresh' });
    expect(fixture.service.requestRefresh).toHaveBeenCalledTimes(1);
    expect(fixture.roots()?.current()).toEqual({ claudeRoots, codexRoots: [ambient, record], coverage: complete, epoch: 1 });
    const reassigned = { ...record, accountRef: 'personal' };
    fixture.runtime.handle({ type: 'roots', claudeRoots: [], codexRoots: [reassigned, legacyRoot] });
    // Each swap raises the epoch, so a pass cannot commit a chunk it listed under the old roots.
    expect(fixture.roots()?.current()).toEqual({ claudeRoots: [], codexRoots: [reassigned, ambient], coverage: complete, epoch: 2 });
    const swapped = fixture.roots();
    expect(swapped && codexRootsEpoch(swapped.current())).toBe(2);
  });

  it('preserves coverage through init and roots updates and exposes it to the pass', async () => {
    const fixture = fakeServiceFixture();
    const record = { root: '/tmp/codex-home-a/sessions', accountRef: 'work', routeFingerprint: 'ab', homePath: '/tmp/codex-home-a' };
    fixture.runtime.handle({ ...init, codexRoots: [record], coverage: { claude: 'complete', codex: 'partial' } });
    await flush();
    const holder = fixture.roots();
    expect(holder?.current()).toEqual({ claudeRoots: init.claudeRoots, codexRoots: [record], coverage: { claude: 'complete', codex: 'partial' }, epoch: 1 });
    expect(holder && codexRootListing(holder.current())).toEqual({ roots: [record], coverage: 'partial' });
    expect(holder && claudeRootCoverage(holder.current())).toBe('complete');

    fixture.runtime.handle({ type: 'roots', claudeRoots: [], codexRoots: [record], coverage: { claude: 'partial', codex: 'complete' } });
    expect(holder && codexRootListing(holder.current())).toEqual({ roots: [record], coverage: 'complete' });
    expect(holder && claudeRootCoverage(holder.current())).toBe('partial');

    // An older host sends no coverage: that means complete.
    fixture.runtime.handle({ type: 'roots', claudeRoots: [], codexRoots: ['/tmp/codex-home-b/sessions'] });
    expect(holder?.current()).toEqual({
      claudeRoots: [],
      codexRoots: [{ root: '/tmp/codex-home-b/sessions', accountRef: 'ambient', routeFingerprint: '' }],
      coverage: complete,
      epoch: 3,
    });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('keeps the previous roots and coverage when a roots message is invalid', async () => {
    const fixture = fakeServiceFixture();
    fixture.runtime.handle({ ...init, coverage: { claude: 'partial' } });
    await flush();
    fixture.runtime.handle({ type: 'roots', claudeRoots: [], codexRoots: [], coverage: { claude: 'unknown' } });
    // The invalid message changes nothing, including the epoch, so a pass in flight keeps running.
    expect(fixture.roots()?.current()).toEqual({ claudeRoots: init.claudeRoots, codexRoots: [], coverage: { claude: 'partial', codex: 'complete' }, epoch: 1 });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('passes the account reference from an init message to the Codex collector', async () => {
    const root = resolve('synthetic/work-codex');
    const codexFile = resolve(root, 'rollout.jsonl');
    const fixture = realServiceFixture({ codexFile });

    fixture.runtime.handle({
      ...init,
      codexRoots: [{ root, accountRef: 'work', routeFingerprint: 'abcd' }],
    });
    await flush();

    expect(fixture.codexCollect).toHaveBeenCalledWith(codexFile, null, expect.any(Number), { accountRef: 'work' });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('passes the account reference from a roots message to the Codex collector', async () => {
    const root = resolve('synthetic/work-codex');
    const codexFile = resolve(root, 'rollout.jsonl');
    const fixture = realServiceFixture({ codexFile });
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.codexCollect).not.toHaveBeenCalled();

    fixture.runtime.handle({
      type: 'roots',
      claudeRoots: [],
      codexRoots: [{ root, accountRef: 'work', routeFingerprint: 'abcd' }],
    });
    await jest.advanceTimersByTimeAsync(15 * 60_000);
    await flush();

    expect(fixture.codexCollect).toHaveBeenCalledWith(codexFile, null, expect.any(Number), { accountRef: 'work' });
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('answers a malformed message with a log and never throws', () => {
    const fixture = fakeServiceFixture();
    expect(() => fixture.runtime.handle({ type: 'init', dbPath: '' })).not.toThrow();
    expect(() => fixture.runtime.handle({ type: 'roots', claudeRoots: ['relative/path'], codexRoots: [] })).not.toThrow();
    expect(() => fixture.runtime.handle('nonsense')).not.toThrow();
    expect(fixture.posted).toHaveLength(3);
    expect(fixture.posted.every((message) => message.type === 'log' && message.level === 'warn')).toBe(true);
    expect(fixture.compose).not.toHaveBeenCalled();
  });

  it('posts init-failed when compose throws', async () => {
    const fixture = fakeServiceFixture();
    fixture.compose.mockRejectedValueOnce(new Error('schema version 99 is newer than this build'));
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.posted).toEqual([{ type: 'init-failed', message: 'schema version 99 is newer than this build' }]);
  });

  it('closes the database and posts init-failed when the service cannot start', async () => {
    const fixture = fakeServiceFixture();
    fixture.service.start.mockImplementation(() => { throw new Error('start failed'); });
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(fixture.posted).toEqual([{ type: 'init-failed', message: 'start failed' }]);
  });

  it('ignores a second init', async () => {
    const fixture = fakeServiceFixture();
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle(init);
    await flush();
    expect(fixture.compose).toHaveBeenCalledTimes(1);
    expect(fixture.posted[1]).toMatchObject({ type: 'log', level: 'warn', message: '[usage-import-worker] ignoring a second init' });
  });

  it('stops the service, closes the database and posts stopped, in that order', async () => {
    const fixture = fakeServiceFixture();
    const order: string[] = [];
    fixture.service.stop.mockImplementation(() => order.push('stop'));
    fixture.close.mockImplementation(() => order.push('close'));
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle({ type: 'shutdown' });
    await flush();
    expect(order).toEqual(['stop', 'close']);
    expect(fixture.posted.at(-1)).toEqual({ type: 'stopped' });
    // A late pass after shutdown neither checkpoints nor posts.
    const observer = fixture.service.setPassObserver.mock.calls[0][0];
    await observer({ changed: true, durationMs: 1 });
    expect(fixture.database.pragma).not.toHaveBeenCalled();
    expect(fixture.posted.at(-1)).toEqual({ type: 'stopped' });
  });

  it('waits for the pass in flight before it closes the database and posts stopped', async () => {
    const fixture = fakeServiceFixture();
    let finishPass: () => void = () => undefined;
    fixture.service.whenIdle.mockReturnValue(new Promise<void>((resolve) => { finishPass = resolve; }));
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle({ type: 'shutdown' });
    fixture.runtime.handle({ type: 'shutdown' });
    await flush();
    expect(fixture.service.stop).toHaveBeenCalledTimes(1);
    expect(fixture.close).not.toHaveBeenCalled();
    expect(fixture.posted.at(-1)).toEqual({ type: 'ready' });
    finishPass();
    await flush();
    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(fixture.posted.at(-1)).toEqual({ type: 'stopped' });
  });

  it('keeps the drain limit a full second inside the host exit wait, for the close and the stopped post', () => {
    expect(USAGE_IMPORT_WORKER_EXIT_WAIT_MS - SHUTDOWN_DRAIN_MS).toBeGreaterThanOrEqual(1_000);
  });

  it('closes after the drain limit when the pass in flight does not finish', async () => {
    const fixture = fakeServiceFixture();
    fixture.service.whenIdle.mockReturnValue(new Promise<void>(() => undefined));
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle({ type: 'shutdown' });
    await jest.advanceTimersByTimeAsync(SHUTDOWN_DRAIN_MS - 1);
    expect(fixture.close).not.toHaveBeenCalled();
    await jest.advanceTimersByTimeAsync(1);
    await flush();
    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(fixture.posted).toContainEqual(expect.objectContaining({ type: 'log', level: 'warn', message: expect.stringContaining('pass still running') }));
    expect(fixture.posted.at(-1)).toEqual({ type: 'stopped' });
  });

  it('times commits and keeps every other member of a class-based cursor store', async () => {
    const fixture = fakeServiceFixture();
    fixture.runtime.handle(init);
    await flush();
    class ClassStore implements ReconciliationCursorStore {
      readonly saved: (string | null)[] = [];
      async load() { return null; }
      async commit() { /* committed */ }
      async loadDiscoveryKey() { return this.saved.at(-1) ?? null; }
      async saveDiscoveryKey(key: string | null) { this.saved.push(key); }
    }
    const store = new ClassStore();
    const wrapped = fixture.hooks()?.instrumentCursorStore(store);
    if (!wrapped) throw new Error('compose hooks were not passed');
    expect(wrapped.commit).not.toBe(store.commit);
    await wrapped.saveDiscoveryKey?.('key');
    await expect(wrapped.loadDiscoveryKey?.()).resolves.toBe('key');
    expect(store.saved).toEqual(['key']);
    expect(wrapped.loadImportStatus).toBeUndefined();
    fixture.runtime.handle({ type: 'shutdown' });
  });

  it('still posts stopped when stop and close fail', async () => {
    const fixture = fakeServiceFixture();
    fixture.service.stop.mockImplementation(() => { throw new Error('stop failed'); });
    fixture.close.mockImplementation(() => { throw new Error('close failed'); });
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle({ type: 'shutdown' });
    await flush();
    expect(fixture.posted.filter((message) => message.type === 'log' && message.level === 'error')).toHaveLength(2);
    expect(fixture.posted.at(-1)).toEqual({ type: 'stopped' });
  });

  it('never starts the service when shutdown arrives while composing', async () => {
    const fixture = fakeServiceFixture();
    const release = fixture.holdCompose();
    fixture.runtime.handle(init);
    await flush();
    fixture.runtime.handle({ type: 'shutdown' });
    release();
    await flush();
    expect(fixture.service.start).not.toHaveBeenCalled();
    expect(fixture.close).toHaveBeenCalledTimes(1);
    expect(fixture.posted).toEqual([{ type: 'stopped' }]);
  });

  it('posts stopped for a shutdown before init', () => {
    const fixture = fakeServiceFixture();
    fixture.runtime.handle({ type: 'shutdown' });
    expect(fixture.posted).toEqual([{ type: 'stopped' }]);
  });

  it('posts a logged Error with its name and message', () => {
    const fixture = fakeServiceFixture();
    const error = new TypeError('bad row');
    fixture.runtime.logger.error('scan failed', error);
    expect(fixture.posted[0]).toMatchObject({
      type: 'log', level: 'error', message: 'scan failed', error: { name: 'TypeError', message: 'bad row' },
    });
  });
});
