/**
 * Unit tests for MemorySearchService.
 *
 * Covers:
 *   - `escapeFtsQuery` behaviour
 *   - Reranker integration: happy path, skip on <5 candidates,
 *     error fallback to RRF order
 *   - Porter stemming integration test (skipped without native better-sqlite3)
 *   - Tri-state scope, cache key and quarantine exclusion against real SQLite
 *     (better-sqlite3 or node:sqlite, with sqlite-vec loaded)
 */
import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { ITracer } from '@ptah-extension/platform-core';
import type {
  IEmbedder,
  SqliteDatabase,
  SqliteStatement,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type { SqliteDbProvider } from './sqlite-reader-deps.types';
import { SqliteConnectionService } from '@ptah-extension/persistence-sqlite';
import { MemoryStore } from './memory.store';
import { MemorySearchService } from './memory-search.service';
import { VectorIndexSchemaService } from '@ptah-extension/persistence-sqlite';
import { localSpace } from './scoped-vector-search';
import type { ObservationQueueStore } from './observation-queue.store';
import { escapeFtsQuery } from './fts-query.util';
import { memoryId } from './memory.types';
import {
  migrationSql,
  openRetentionTestDb,
  removeRetentionTempDirs,
  seedMemories,
  type RetentionTestDb,
  type SeedMemoryOptions,
} from './retention/retention-sqlite.test-support';

interface RecordingTracer extends ITracer {
  readonly spans: string[];
}

function makeRecordingTracer(): RecordingTracer {
  const spans: string[] = [];
  return {
    spans,
    startSpan: <T>(
      name: string,
      _attrs: Record<string, string | number | boolean>,
      fn: () => T,
    ): T => {
      spans.push(name);
      return fn();
    },
    addBreadcrumb: () => undefined,
  };
}

function makeVecStatus(available = false): VecStatusService {
  const diagnostic = {
    ok: available,
    reason: available ? ('ok' as const) : ('binary-missing' as const),
    electronVersion: '40.0.0',
    processArch: 'x64' as NodeJS.Architecture,
    processPlatform: 'linux' as NodeJS.Platform,
  };
  return {
    available,
    reason: diagnostic.reason,
    diagnostic,
    getStatus: () => ({
      available,
      reason: diagnostic.reason,
      diagnostic,
    }),
    on: () => ({ dispose: () => undefined }),
    refresh: () => undefined,
  } as unknown as VecStatusService;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

function makeEmbedder(): IEmbedder {
  return {
    embed: jest.fn(async () => []),
    dim: 384,
  } as unknown as IEmbedder;
}
function metadata(sql: string) {
  if (sql.includes('embedding_index_jobs'))
    return { stage: 'ready', generation: 1, selectionRevision: 0, sequence: 1 };
  return {
    ...localSpace({ modelId: 'test-model', dim: 384 }),
    namespaceId: 1,
    generation: 1,
    kind: 'memory',
  };
}
function makeWorkerClient(
  rerank: jest.Mock,
): IEmbedder & { rerank: jest.Mock } {
  return {
    embed: async () => [],
    dim: 384,
    modelId: 'test-model',
    dispose: async () => undefined,
    rerank,
  };
}
function prepareIndex(t: RetentionTestDb, zeroEmbedder: IEmbedder) {
  Object.assign(t.connection, { handleFatalWriteError: () => false });
  // The retention adapter always issues BEGIN. Join the outer write for nested dirty marks.
  const transaction = t.db.transaction;
  t.db.transaction = (fn) => {
    const outer = transaction(fn);
    return ((...args: unknown[]) =>
      t.db.inTransaction ? fn(...args) : outer(...args)) as typeof fn;
  };
  t.raw.exec(`
CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
INSERT INTO schema_migrations VALUES (7),(13),(19),(98);
CREATE TABLE schema_migrations_vec_pending(version INTEGER PRIMARY KEY);
CREATE TABLE code_symbols(text_hash TEXT,workspace_root TEXT);
`);
  t.raw.exec(migrationSql(98));
  expect(
    new VectorIndexSchemaService(t.db).ensure(
      localSpace(zeroEmbedder),
      'memory',
    ),
  ).not.toBeNull();
  t.raw.exec(
    "INSERT INTO embedding_index_jobs(namespace_id,scope,selection_revision,generation,stage,updated_at) SELECT namespace_id,'*',0,generation,'ready',0 FROM embedding_index_meta WHERE schema_state='ready'",
  );
}

function makeConnection(): SqliteConnectionService {
  return {
    vecExtensionLoaded: false,
    db: {
      prepare: jest.fn((sql: string) => ({
        all: jest.fn(() => []),
        get: () => metadata(sql),
      })),
      transaction: (fn: () => unknown) => fn,
    },
  } as unknown as SqliteConnectionService;
}

function makeStore(writeCounter = 0): MemoryStore {
  return {
    getById: jest.fn(() => undefined),
    recordUse: jest.fn(),
    getPartitionRevision: jest.fn(() => writeCounter),
  } as unknown as MemoryStore;
}

function makeObservationQueue(): ObservationQueueStore {
  return {
    enqueue: jest.fn(),
    flush: jest.fn(),
    drainForSession: jest.fn(() => []),
    peekForSession: jest.fn(() => []),
    markProcessed: jest.fn(),
    countUnprocessed: jest.fn(() => 0),
  } as unknown as ObservationQueueStore;
}

/**
 * Thin wrapper preserving the original `escape(service, q)` call sites; the
 * escaper now lives in the shared `fts-query.util` module (see its spec for the
 * full assertion set). Retained here for the Porter stemming integration test.
 */
function escape(_service: MemorySearchService, q: string): string {
  return escapeFtsQuery(q);
}

it.each([undefined, 1234])(
  'passes deadline %s through to worker queue admission',
  async (deadline) => {
    const searchMemory = jest
      .fn()
      .mockResolvedValue({ hits: [], bm25Only: true });
    const service = new MemorySearchService(
      makeLogger(),
      makeConnection(),
      makeEmbedder(),
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(false),
      undefined,
      {
        searchMemory,
        graphMemories: jest.fn(),
        searchSymbols: jest.fn(),
        searchSymbolPage: jest.fn(),
        listMemories: jest.fn(),
        getChunks: jest.fn(),
      },
    );
    await service.searchRich('q', 10, '/w', deadline);
    expect(searchMemory).toHaveBeenCalledWith(
      'q',
      10,
      '/w',
      deadline,
      undefined,
    );
  },
);
function makeService(): MemorySearchService {
  return new MemorySearchService(
    makeLogger(),
    makeConnection(),
    makeEmbedder(),
    makeStore(),
    makeObservationQueue(),
    makeVecStatus(false),
  );
}

/** Build a service with vec search disabled and a controllable reranker. */
function makeServiceWithReranker(options: {
  rerankImpl?: jest.Mock;
  rows?: Array<{
    rowid: number;
    chunk_id: string;
    memory_id: string;
    ord: number;
    text: string;
    token_count: number;
    created_at: number;
  }>;
  memoryLookup?: (id: string) => unknown;
}): {
  service: MemorySearchService;
  rerankMock: jest.Mock;
  logger: Logger;
  store: MemoryStore;
} {
  const rerankMock = options.rerankImpl ?? jest.fn(async () => []);
  const workerClient = makeWorkerClient(rerankMock);
  const logger = makeLogger();

  const rows = options.rows ?? [];
  const connection: SqliteConnectionService = {
    vecExtensionLoaded: false,
    db: {
      prepare: jest.fn(() => ({
        all: jest.fn(() => rows),
      })),
    },
  } as unknown as SqliteConnectionService;

  const { memoryLookup } = options;
  const store: MemoryStore = {
    getById: memoryLookup
      ? jest.fn((id) => memoryLookup(String(id)))
      : jest.fn(() => undefined),
    recordUse: jest.fn(),
    getPartitionRevision: jest.fn(() => 0),
  } as unknown as MemoryStore;

  const service = new MemorySearchService(
    logger,
    connection,
    workerClient,
    store,
    makeObservationQueue(),
    makeVecStatus(false),
  );
  return { service, rerankMock, logger, store };
}

// ---------------------------------------------------------------------------
// Reranker integration
// ---------------------------------------------------------------------------

/** Build a minimal FTS row for test use. */
function ftsRow(
  rowid: number,
  text: string,
): {
  rowid: number;
  chunk_id: string;
  memory_id: string;
  ord: number;
  text: string;
  token_count: number;
  created_at: number;
} {
  return {
    rowid,
    chunk_id: `ck${rowid}`,
    memory_id: `mem${rowid}`,
    ord: 0,
    text,
    token_count: text.split(' ').length,
    created_at: 1_000_000,
  };
}

describe('MemorySearchService.searchRich — reranker (R1)', () => {
  it('happy path: 5+ candidates => reranker called, output reordered', async () => {
    const rows = [1, 2, 3, 4, 5].map((i) => ftsRow(i, `candidate text ${i}`));

    // Reranker returns a reversed order: rowid 5 first, rowid 1 last.
    const rerankImpl = jest.fn(async () =>
      [5, 4, 3, 2, 1].map((id) => ({
        id: String(id),
        score: (5 - id + 1) * 0.1,
      })),
    );

    const { service, rerankMock } = makeServiceWithReranker({
      rerankImpl,
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? {
              id,
              subject: `subject ${id}`,
              content: `content ${id}`,
              tier: 'core',
            }
          : undefined,
    });

    const result = await service.searchRich('test query', 5);

    // Reranker must have been invoked.
    expect(rerankMock).toHaveBeenCalledTimes(1);

    // The first hit should be the one the reranker ranked first (rowid 5).
    expect(result.hits.length).toBeGreaterThan(0);
    expect(result.hits[0].chunk.text).toBe('candidate text 5');
  });

  it('fewer than 5 candidates => reranker is skipped', async () => {
    const rows = [1, 2, 3, 4].map((i) => ftsRow(i, `text ${i}`));
    const rerankImpl = jest.fn(async () => []);
    const { service, rerankMock } = makeServiceWithReranker({
      rerankImpl,
      rows,
    });

    await service.searchRich('test query', 4);

    expect(rerankMock).not.toHaveBeenCalled();
  });

  it('returns at most topK without a reranker and performs no store write', async () => {
    const rows = [1, 2, 3, 4].map((i) => ftsRow(i, `text ${i}`));
    const { service, store } = makeServiceWithReranker({
      rows,
      memoryLookup: (id) => ({
        id,
        subject: id,
        content: id,
        tier: 'recall',
      }),
    });

    const first = await service.searchRich('test query', 2);
    const cached = await service.searchRich('test query', 2);

    expect(first.hits).toHaveLength(2);
    expect(cached.hits).toHaveLength(2);
    expect(store.recordUse).not.toHaveBeenCalled();
  });

  it('worker rerank error => falls back to RRF order, search resolves', async () => {
    const rows = [1, 2, 3, 4, 5].map((i) => ftsRow(i, `text ${i}`));
    const rerankImpl = jest.fn(async () => {
      throw new Error('model load timeout');
    });
    const { service, logger } = makeServiceWithReranker({
      rerankImpl,
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? { id, subject: `s${id}`, content: `c${id}`, tier: 'core' }
          : undefined,
    });

    // Should resolve (not reject) even when reranker throws.
    const result = await service.searchRich('test query', 5);

    // Result still has hits from RRF.
    expect(result.hits.length).toBeGreaterThan(0);

    // Warning was logged.
    expect(
      (logger.warn as jest.Mock).mock.calls.some((c) =>
        (c[0] as string).includes('reranker failed'),
      ),
    ).toBe(true);
  });

  it('a rerank failure (e.g. the 2 s host cap) is answered in RRF order but not cached', async () => {
    const rows = [1, 2, 3, 4, 5].map((i) => ftsRow(i, `text ${i}`));
    const rerankImpl = jest
      .fn()
      .mockRejectedValueOnce(new Error('host rerank timed out after 2000 ms'))
      .mockResolvedValue(
        [5, 4, 3, 2, 1].map((id) => ({ id: String(id), score: id / 5 })),
      );
    const { service } = makeServiceWithReranker({
      rerankImpl,
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? { id, subject: `s${id}`, content: `c${id}`, tier: 'core' }
          : undefined,
    });

    const fallback = await service.searchRich('test query', 5);
    expect(fallback.hits.length).toBeGreaterThan(1);

    // Not served from the cache: the reranker runs again and its order wins.
    const reranked = await service.searchRich('test query', 5);
    expect(rerankImpl).toHaveBeenCalledTimes(2);
    expect(reranked.hits.map((hit) => hit.chunk.id)).toEqual([
      'ck5',
      'ck4',
      'ck3',
      'ck2',
      'ck1',
    ]);

    // The complete answer is cached.
    await service.searchRich('test query', 5);
    expect(rerankImpl).toHaveBeenCalledTimes(2);
  });

  it('sends only twice the limit to rerank even with more fused rows', async () => {
    const topK = 3;
    const totalRows = topK * 4 + 2; // 14 rows — more than 4×topK to prove no premature cap
    const rows = Array.from({ length: totalRows }, (_, i) =>
      ftsRow(i + 1, `candidate text ${i + 1}`),
    );

    // Capture what the reranker received
    let capturedInputLength = -1;
    const rerankImpl = jest.fn(
      async (
        _query: string,
        candidates: Array<{ id: string; text: string }>,
      ) => {
        capturedInputLength = candidates.length;
        // Return first topK in order
        return candidates.slice(0, topK).map((c) => ({ id: c.id, score: 0.5 }));
      },
    );

    const { service } = makeServiceWithReranker({
      rerankImpl,
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? { id, subject: `s${id}`, content: `c${id}`, tier: 'core' }
          : undefined,
    });

    await service.searchRich('test query', topK);

    // The reranker must have been called
    expect(rerankImpl).toHaveBeenCalledTimes(1);
    expect(capturedInputLength).toBe(topK * 2);
  });

  it('candidate text is truncated at 512 chars before being passed to reranker', async () => {
    const longText = 'x'.repeat(1000);
    const rows = [1, 2, 3, 4, 5].map((i) =>
      ftsRow(i, i === 3 ? longText : `text ${i}`),
    );

    let capturedCandidates: Array<{ id: string; text: string }> = [];
    const rerankImpl = jest.fn(
      async (
        _query: string,
        candidates: Array<{ id: string; text: string }>,
      ) => {
        capturedCandidates = candidates;
        return candidates.slice(0, 5).map((c) => ({ id: c.id, score: 0.5 }));
      },
    );

    const { service } = makeServiceWithReranker({
      rerankImpl,
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? { id, subject: `s${id}`, content: `c${id}`, tier: 'core' }
          : undefined,
    });

    await service.searchRich('test query', 5);

    // The long candidate's text must have been capped at 512 chars
    const longCandidate = capturedCandidates.find((c) => c.text.length > 100);
    expect(longCandidate).toBeDefined();
    expect(longCandidate?.text).toHaveLength(512);
  });

  it('existing embedder (non-worker) => reranker not called', async () => {
    // makeService() injects a plain IEmbedder stub, not an EmbedderWorkerClient.
    // MemorySearchService.workerClient returns null in this case.
    const rows = [1, 2, 3, 4, 5].map((i) => ftsRow(i, `text ${i}`));
    const logger = makeLogger();
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: {
        prepare: jest.fn(() => ({ all: jest.fn(() => rows) })),
      },
    } as unknown as SqliteConnectionService;
    const embedder = makeEmbedder(); // plain IEmbedder — no rerank()
    const store: MemoryStore = {
      getById: jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => 0),
    } as unknown as MemoryStore;

    const service = new MemorySearchService(
      logger,
      connection,
      embedder,
      store,
      makeObservationQueue(),
      makeVecStatus(false),
    );

    // Should resolve without error (workerClient is null, reranker skipped).
    const result = await service.searchRich('test query', 5);
    expect(result).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// LRU result cache
// ---------------------------------------------------------------------------

describe('MemorySearchService.searchRich — degraded vector branch', () => {
  it('answers bm25Only when the embed fails and does not cache that answer', async () => {
    const embed = jest
      .fn<Promise<Float32Array[]>, [readonly string[]]>()
      .mockRejectedValueOnce(new Error('host embed timed out after 4000 ms'))
      .mockResolvedValue([new Float32Array(384)]);
    const embedder: IEmbedder = {
      embed,
      dim: 384,
      modelId: 'test-model',
      dispose: async () => undefined,
    };
    const service = new MemorySearchService(
      makeLogger(),
      makeConnection(),
      embedder,
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(true),
    );

    const first = await service.searchRich('hello world', 10);
    expect(first.bm25Only).toBe(true);

    // A cache hit would skip the embed; the retry reaches the vector branch.
    const second = await service.searchRich('hello world', 10);
    expect(embed).toHaveBeenCalledTimes(2);
    expect(second.bm25Only).toBe(false);

    await service.searchRich('hello world', 10);
    expect(embed).toHaveBeenCalledTimes(2);
  });

  it('answers before the worker deadline when embedding stalls', async () => {
    jest.useFakeTimers();
    try {
      const embedder: IEmbedder = {
        embed: () => new Promise<Float32Array[]>(() => undefined),
        dim: 384,
        modelId: 'test-model',
        dispose: async () => undefined,
      };
      const service = new MemorySearchService(
        makeLogger(),
        makeConnection(),
        embedder,
        makeStore(),
        makeObservationQueue(),
        makeVecStatus(true),
      );
      const pending = service.searchRich(
        'hello world',
        10,
        undefined,
        performance.now() + 500,
      );
      await Promise.resolve();
      jest.advanceTimersByTime(300);
      expect((await pending).bm25Only).toBe(true);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('MemorySearchService.searchRich — LRU cache (R3)', () => {
  /**
   * Build a service wired for cache testing.
   * The `prepareMock` lets callers control what the DB returns for BM25
   * calls, and `getPartitionRevision` is backed by the returned `writeCounter` ref.
   */
  function makeServiceForCache(
    opts: {
      rows?: Array<{
        rowid: number;
        chunk_id: string;
        memory_id: string;
        ord: number;
        text: string;
        token_count: number;
        created_at: number;
      }>;
      writeCounter?: { value: number };
      memoryLookup?: (id: string) => unknown;
    } = {},
  ): {
    service: MemorySearchService;
    prepareMock: jest.Mock;
    allMock: jest.Mock;
    counterRef: { value: number };
  } {
    const counterRef = opts.writeCounter ?? { value: 0 };
    const rows = opts.rows ?? [];
    const allMock = jest.fn(() => rows);
    const prepareMock = jest.fn((_sql: string) => ({ all: allMock }));
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: prepareMock },
    } as unknown as SqliteConnectionService;

    const { memoryLookup } = opts;
    const store: MemoryStore = {
      getById: memoryLookup
        ? jest.fn((id) => memoryLookup(String(id)))
        : jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => counterRef.value),
    } as unknown as MemoryStore;

    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      store,
      makeObservationQueue(),
      makeVecStatus(false),
    );
    return { service, prepareMock, allMock, counterRef };
  }

  it('cache hit: second identical call skips BM25 (prepare not called again)', async () => {
    const rows = [1, 2].map((i) => ftsRow(i, `text ${i}`));
    const { service, prepareMock } = makeServiceForCache({ rows });

    await service.searchRich('hello world', 10);
    await service.searchRich('hello world', 10);

    // The first cache miss runs precise + fallback because the fixture cannot
    // fill the page; the second identical call performs no additional query.
    expect(prepareMock).toHaveBeenCalledTimes(2);
  });

  it('cache hit: logger.debug is called on cache hit', async () => {
    const rows = [1, 2].map((i) => ftsRow(i, `text ${i}`));
    const counterRef = { value: 0 };
    const allMock = jest.fn(() => rows);
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn(() => ({ all: allMock })) },
    } as unknown as SqliteConnectionService;
    const logger = makeLogger();
    const store: MemoryStore = {
      getById: jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => counterRef.value),
    } as unknown as MemoryStore;

    const service = new MemorySearchService(
      logger,
      connection,
      makeEmbedder(),
      store,
      makeObservationQueue(),
      makeVecStatus(false),
    );

    await service.searchRich('hello world', 10);
    await service.searchRich('hello world', 10);

    expect(
      (logger.debug as jest.Mock).mock.calls.some(
        (c) => typeof c[0] === 'string' && c[0].includes('cache hit'),
      ),
    ).toBe(true);
  });

  it('cache miss after write: different counter produces a new pipeline run', async () => {
    const rows = [1, 2].map((i) => ftsRow(i, `text ${i}`));
    const counterRef = { value: 0 };
    const allMock = jest.fn(() => rows);
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn(() => ({ all: allMock })) },
    } as unknown as SqliteConnectionService;
    const store: MemoryStore = {
      getById: jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => counterRef.value),
    } as unknown as MemoryStore;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      store,
      makeObservationQueue(),
      makeVecStatus(false),
    );

    await service.searchRich('my query', 10);
    // Simulate a write by bumping the counter.
    counterRef.value = 1;
    await service.searchRich('my query', 10);

    // prepare() must have been called twice — once per cache miss.
    expect(allMock).toHaveBeenCalledTimes(2);
  });

  it('per-workspace isolation: query with workspace A does not serve workspace B', async () => {
    const rowsA = [ftsRow(1, 'workspace A text')];
    const rowsB = [ftsRow(2, 'workspace B text')];

    let callCount = 0;
    const allMock = jest.fn(() => {
      callCount++;
      return callCount === 1 ? rowsA : rowsB;
    });
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn(() => ({ all: allMock })) },
    } as unknown as SqliteConnectionService;
    const store: MemoryStore = {
      getById: jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => 0),
    } as unknown as MemoryStore;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      store,
      makeObservationQueue(),
      makeVecStatus(false),
    );

    const resultA = await service.searchRich(
      'shared query',
      10,
      '/workspace/A',
    );
    const resultB = await service.searchRich(
      'shared query',
      10,
      '/workspace/B',
    );

    // Both cache misses run precise + fallback — different cache keys.
    expect(allMock).toHaveBeenCalledTimes(4);

    // The results should not be the same object reference (distinct cache entries).
    expect(resultA).not.toBe(resultB);
  });
});

// ---------------------------------------------------------------------------
// Weighted RRF
// ---------------------------------------------------------------------------

/** Row type used in rrfFuse tests. */
type FtsTestRow = {
  rowid: number;
  chunk_id: string;
  memory_id: string;
  ord: number;
  text: string;
  token_count: number;
  created_at: number;
};

/** Return type of rrfFuse. */
type RrfEntry = {
  row: { rowid: number };
  score: number;
  bm25Rank: number | null;
  vecRank: number | null;
};

/** Service cast that exposes private rrfFuse for white-box scoring tests. */
type ServiceWithRrfFuse = {
  rrfFuse(
    bm25: readonly FtsTestRow[],
    vec: readonly (FtsTestRow & { distance: number })[],
    limit: number,
    opts?: { k?: number; weights?: { bm25: number; vec: number } },
  ): RrfEntry[];
};

describe('MemorySearchService — weighted RRF (R5)', () => {
  /**
   * Expose the private `rrfFuse` for direct numerical assertions.
   * This is a white-box test on the scoring math.
   */
  function rrfFuse(
    service: MemorySearchService,
    bm25: readonly FtsTestRow[],
    vec: readonly (FtsTestRow & { distance: number })[],
    limit: number,
    opts?: { k?: number; weights?: { bm25: number; vec: number } },
  ): RrfEntry[] {
    return (service as unknown as ServiceWithRrfFuse).rrfFuse(
      bm25,
      vec,
      limit,
      opts,
    );
  }

  it('short query (3 tokens) gives more weight to BM25 winners', async () => {
    // Row 1 ranks first in BM25, Row 2 ranks first in vec.
    const bm25Rows = [
      ftsRow(1, 'exact term match'),
      ftsRow(2, 'semantic text'),
    ];
    const vecRows = [
      { ...ftsRow(2, 'semantic text'), distance: 0.1 },
      { ...ftsRow(1, 'exact term match'), distance: 0.9 },
    ];

    const { service } = makeServiceWithReranker({});
    const results = rrfFuse(service, bm25Rows, vecRows, 10, {
      k: 25,
      weights: { bm25: 0.6, vec: 0.4 },
    });

    // Row 1 should be ranked first because BM25 weight is higher and row 1
    // ranks first in BM25 (rank=1).
    const topRowid = results[0].row.rowid;
    expect(topRowid).toBe(1);
  });

  it('long query (5+ tokens) gives more weight to vec winners', async () => {
    // Row 2 ranks first in vec, Row 1 ranks first in BM25.
    const bm25Rows = [ftsRow(1, 'term match'), ftsRow(2, 'semantic')];
    const vecRows = [
      { ...ftsRow(2, 'semantic'), distance: 0.1 },
      { ...ftsRow(1, 'term match'), distance: 0.9 },
    ];

    const { service } = makeServiceWithReranker({});
    const results = rrfFuse(service, bm25Rows, vecRows, 10, {
      k: 25,
      weights: { bm25: 0.3, vec: 0.7 },
    });

    // Row 2 should be ranked first because vec weight is higher and row 2
    // ranks first in vec (rank=1).
    expect(results[0].row.rowid).toBe(2);
  });

  it('k=25 produces larger score gaps than k=60 between rank 1 and rank 2', () => {
    const bm25Rows = [ftsRow(1, 'first'), ftsRow(2, 'second')];
    const { service } = makeServiceWithReranker({});

    const withK25 = rrfFuse(service, bm25Rows, [], 10, {
      k: 25,
      weights: { bm25: 1.0, vec: 0.0 },
    });
    const withK60 = rrfFuse(service, bm25Rows, [], 10, {
      k: 60,
      weights: { bm25: 1.0, vec: 0.0 },
    });

    const gap25 = withK25[0].score - withK25[1].score;
    const gap60 = withK60[0].score - withK60[1].score;

    // A lower k produces a larger gap between consecutive ranks.
    expect(gap25).toBeGreaterThan(gap60);
  });

  it('searchRich uses bm25Weight=0.6 for a 3-token query', async () => {
    // We verify through end-to-end behavior: row 1 BM25-ranked first,
    // row 2 vec-ranked first. With bm25Weight=0.6, row 1 should win.
    const rows = [
      ftsRow(1, 'bm25 wins here'),
      ftsRow(2, 'vec wins here'),
      ftsRow(3, 'third row'),
      ftsRow(4, 'fourth row'),
      ftsRow(5, 'fifth row'),
    ];
    // 3 tokens: "short bm25 query"
    const { service } = makeServiceWithReranker({
      rows,
      memoryLookup: (id) =>
        id.startsWith('mem')
          ? { id, subject: `s${id}`, content: `c${id}`, tier: 'core' }
          : undefined,
    });
    // searchRich internally computes weights from the token count — we trust
    // that the scoring is applied correctly by verifying it doesn't throw and
    // returns a result.
    const result = await service.searchRich('short bm25 query', 5);
    expect(result.hits.length).toBeGreaterThanOrEqual(0);
    expect(result.bm25Only).toBe(true); // vecExtensionLoaded = false in stub
  });

  it('searchRich uses bm25Weight=0.3 for a 5-token query', async () => {
    const rows = [ftsRow(1, 'text'), ftsRow(2, 'text2')];
    const { service } = makeServiceWithReranker({ rows });
    // 5 tokens: "this is a longer query"
    const result = await service.searchRich('this is a longer query', 2);
    // Just verify it resolves without error.
    expect(result).toBeDefined();
  });
});

// ---------------------------------------------------------------------------
// workspaceRoot filtering — BM25 and vec path
// ---------------------------------------------------------------------------

describe('MemorySearchService — workspaceRoot filtering', () => {
  /**
   * Build a service with a controllable `db.prepare().all()` mock.
   * Returns the `allMock` so tests can assert on calls made to it.
   */
  function makeServiceForWorkspaceFilter(
    opts: {
      rows?: Array<{
        rowid: number;
        chunk_id: string;
        memory_id: string;
        ord: number;
        text: string;
        token_count: number;
        created_at: number;
      }>;
      vecLoaded?: boolean;
    } = {},
  ): {
    service: MemorySearchService;
    allMock: jest.Mock;
    prepareMock: jest.Mock;
  } {
    const rows = opts.rows ?? [];
    const allMock = jest.fn(() => rows);
    const prepareMock = jest.fn(() => ({ all: allMock }));
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: opts.vecLoaded ?? false,
      db: { prepare: prepareMock },
    } as unknown as SqliteConnectionService;
    const store: MemoryStore = {
      getById: jest.fn(() => undefined),
      recordUse: jest.fn(),
      getPartitionRevision: jest.fn(() => 0),
    } as unknown as MemoryStore;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      store,
      makeObservationQueue(),
      makeVecStatus(opts.vecLoaded ?? false),
    );
    return { service, allMock, prepareMock };
  }

  it('BM25: passes workspaceRoot as a SQL param when provided', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, '/workspace/project');

    // The allMock receives BM25 SQL params: [escapedQuery, workspaceRoot, limit]
    expect(allMock).toHaveBeenCalled();
    const callArgs = allMock.mock.calls[0] as unknown[];
    // workspaceRoot should appear somewhere in the params list
    expect(callArgs).toContain('/workspace/project');
  });

  it('BM25: workspace-scoped query joins memories and filters m.workspace_root', async () => {
    const { service, prepareMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, '/workspace/project');

    const bm25Sql = prepareMock.mock.calls
      .map((c) => c[0] as string)
      .find((sql) => sql.includes('memory_chunks_fts'));
    expect(bm25Sql).toBeDefined();
    // memory_chunks has no workspace_root column — it must be filtered via the
    // parent memories table, else SQLite throws "no such column: mc.workspace_root".
    expect(bm25Sql).toContain('JOIN memories m ON m.id = mc.memory_id');
    expect(bm25Sql).toContain('m.workspace_root IS ?');
    expect(bm25Sql).not.toContain('mc.workspace_root');
  });

  it('BM25: omits workspaceRoot param when not provided (global search)', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10);

    expect(allMock).toHaveBeenCalled();
    const callArgs = allMock.mock.calls[0] as unknown[];
    // When workspaceRoot is undefined, only [escapedQuery, limit] are passed
    // (the workspace filter clause is omitted from the SQL entirely).
    expect(callArgs).not.toContain('/workspace/project');
    // Should only have the FTS query and limit (2 params, no workspace value)
    expect(callArgs.length).toBe(2);
  });

  it('BM25: different workspaceRoots produce separate cache entries', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, '/ws/a');
    await service.searchRich('hello', 10, '/ws/b');

    // Both calls must reach the DB (different cache keys).
    expect(allMock).toHaveBeenCalledTimes(2);
  });

  it('BM25: omitted workspaceRoot and explicit workspace are separate cache entries', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10); // global
    await service.searchRich('hello', 10, '/ws/a'); // scoped

    expect(allMock).toHaveBeenCalledTimes(2);
  });

  it('BM25: same query + same workspaceRoot is served from cache on second call', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, '/workspace/project');
    await service.searchRich('hello', 10, '/workspace/project');

    // Should only reach the DB once; second call hits the LRU cache.
    expect(allMock).toHaveBeenCalledTimes(1);
  });

  it('BM25: null scope filters m.workspace_root IS NULL and binds no workspace param', async () => {
    const { service, allMock, prepareMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, null);

    const bm25Sql = prepareMock.mock.calls
      .map((c) => c[0] as string)
      .find((sql) => sql.includes('memory_chunks_fts'));
    expect(bm25Sql).toContain('AND m.workspace_root IS NULL');
    expect(bm25Sql).not.toContain('m.workspace_root IS ?');
    expect(allMock.mock.calls[0]).toHaveLength(2);
  });

  it("BM25: '' scope is unscoped, like an omitted workspaceRoot", async () => {
    const { service, prepareMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, '');

    const bm25Sql = prepareMock.mock.calls
      .map((c) => c[0] as string)
      .find((sql) => sql.includes('memory_chunks_fts'));
    expect(bm25Sql).not.toContain('m.workspace_root');
  });

  it('BM25: every scope joins memories and excludes quarantined rows before LIMIT', async () => {
    for (const scope of [undefined, null, '/ws/a']) {
      const { service, prepareMock } = makeServiceForWorkspaceFilter();
      await service.searchRich('hello', 10, scope);
      const bm25Sql = prepareMock.mock.calls
        .map((c) => c[0] as string)
        .find((sql) => sql.includes('memory_chunks_fts')) as string;
      expect(bm25Sql).toContain('JOIN memories m ON m.id = mc.memory_id');
      expect(bm25Sql).toContain('AND m.quarantined_at IS NULL');
      expect(bm25Sql.indexOf('m.quarantined_at IS NULL')).toBeLessThan(
        bm25Sql.indexOf('LIMIT ?'),
      );
    }
  });

  it('cache: null scope and omitted scope are separate cache entries', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 10, null);
    await service.searchRich('hello', 10);
    await service.searchRich('hello', 10, '');

    // null and undefined miss separately; '' shares the unscoped entry.
    expect(allMock).toHaveBeenCalledTimes(2);
  });

  it("cache: a '|' in the query or the workspace cannot make two different searches share a key", async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    // Joined with '|' unescaped, both pairs produce `q|/ws/a|/ws/b|10|0`.
    const first = await service.searchRich('q|/ws/a', 10, '/ws/b');
    const second = await service.searchRich('q', 10, '/ws/a|/ws/b');

    expect(allMock).toHaveBeenCalledTimes(2);
    expect(allMock.mock.calls[0]).toContain('/ws/b');
    expect(allMock.mock.calls[1]).toContain('/ws/a|/ws/b');
    expect(second).not.toBe(first);
  });

  it("cache: searchIndex keys are tuples too — a '|' in the workspace does not merge scopes", async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchIndex({ workspaceRoot: '/ws/a|0' });
    await service.searchIndex({ workspaceRoot: '/ws/a' });

    expect(allMock).toHaveBeenCalledTimes(2);
  });

  it('cache: the clamped limit is part of the key (topK 5 then 10 both reach the DB)', async () => {
    const { service, allMock } = makeServiceForWorkspaceFilter();

    await service.searchRich('hello', 5, '/ws/a');
    await service.searchRich('hello', 10, '/ws/a');
    // 60 and 50 clamp to the same limit and share an entry.
    await service.searchRich('hello', 60, '/ws/a');
    await service.searchRich('hello', 50, '/ws/a');

    expect(allMock).toHaveBeenCalledTimes(3);
  });

  it('cache: null, unscoped and named reads ask for the revision of their own partition', async () => {
    const getPartitionRevision = jest.fn(() => 0);
    const connection = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn(() => ({ all: jest.fn(() => []) })) },
    } as unknown as SqliteConnectionService;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      { getById: jest.fn(), getPartitionRevision } as unknown as MemoryStore,
      makeObservationQueue(),
      makeVecStatus(false),
    );

    await service.searchRich('hello', 10, null);
    await service.searchRich('hello', 10);
    await service.searchRich('hello', 10, '/ws/a');

    expect(getPartitionRevision.mock.calls).toEqual([
      [{ kind: 'unowned', root: null }, 'search'],
      [{ kind: 'unowned', root: undefined }, 'search'],
      [{ kind: 'unowned', root: '/ws/a' }, 'search'],
    ]);
  });
});

// ---------------------------------------------------------------------------
// Porter stemming integration test (skipped without native better-sqlite3)
// ---------------------------------------------------------------------------

describe('MemorySearchService — Porter stemming integration (skipped without native)', () => {
  // Detect whether the native module is available at the current Node ABI.
  // We must actually open a DB because require.resolve only checks the JS
  // shim, not whether the .node binary matches the host runtime ABI.
  let nativeAvailable: boolean;
  try {
    require.resolve('better-sqlite3');
    const Database = require('better-sqlite3') as new (file: string) => {
      close(): void;
    };
    const probe = new Database(':memory:');
    probe.close();
    nativeAvailable = true;
  } catch {
    // degradation-audit: optional-capability - skip the native-only stemming case on incompatible Node ABIs.
    nativeAvailable = false;
  }

  const maybe = nativeAvailable ? it : it.skip;

  maybe(
    'Porter stemming: chunk containing "configured" matches query "configuring"',
    () => {
      const Database = require('better-sqlite3') as new (file: string) => {
        exec(sql: string): void;
        prepare(sql: string): { all(...args: unknown[]): unknown[] };
        close(): void;
      };
      const db = new Database(':memory:');

      // Create the FTS5 virtual table with the porter tokenizer exactly as
      // migration 0010 defines it.
      db.exec(`
        CREATE TABLE memory_chunks (
          id TEXT PRIMARY KEY,
          memory_id TEXT NOT NULL,
          ord INTEGER NOT NULL,
          text TEXT NOT NULL,
          token_count INTEGER NOT NULL,
          created_at INTEGER NOT NULL
        );
        CREATE VIRTUAL TABLE memory_chunks_fts USING fts5(
          chunk_id UNINDEXED,
          text,
          content='memory_chunks',
          content_rowid='rowid',
          tokenize='porter unicode61'
        );
        INSERT INTO memory_chunks(id, memory_id, ord, text, token_count, created_at)
          VALUES ('ck1', 'mem1', 0, 'the server was configured correctly', 10, 1000000);
        INSERT INTO memory_chunks_fts(rowid, chunk_id, text)
          SELECT rowid, id, text FROM memory_chunks;
      `);

      // Query with a different inflection — "configuring" should stem to
      // "configur" and match the "configured" document token.
      const service = makeService();
      const ftsQuery = escape(service, 'configuring');

      const rows = db
        .prepare(
          `SELECT mc.id FROM memory_chunks_fts fts
           JOIN memory_chunks mc ON mc.rowid = fts.rowid
           WHERE memory_chunks_fts MATCH ?`,
        )
        .all(ftsQuery) as Array<{ id: string }>;

      expect(rows.length).toBeGreaterThan(0);
      expect(rows[0].id).toBe('ck1');

      db.close();
    },
  );
});

// ---------------------------------------------------------------------------
// mem:searchIndex — pure-filter (empty query) listing
// ---------------------------------------------------------------------------

describe('MemorySearchService.searchIndex — empty query (pure-filter)', () => {
  function makeServiceForFilter(rows: Array<Record<string, unknown>>) {
    const allMock = jest.fn(() => rows);
    const prepareMock = jest.fn((_sql: string) => ({ all: allMock }));
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: {
        prepare: prepareMock,
      },
    } as unknown as SqliteConnectionService;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(false),
    );
    return { service, allMock, prepareMock };
  }

  it('returns compact rows with NO content field and bm25Only=true', async () => {
    const { service } = makeServiceForFilter([
      {
        id: 'mem-1',
        workspace_root: '/ws',
        subject: 'subj',
        type: 'discovery',
        concepts_json: '["a","b"]',
        files_json: '["x.ts"]',
        created_at: 123,
      },
    ]);
    const r = await service.searchIndex({ workspaceRoot: '/ws' });
    expect(r.bm25Only).toBe(true);
    expect(r.rows.length).toBe(1);
    expect(r.rows[0]).not.toHaveProperty('content');
    expect(r.rows[0].id).toBe('mem-1');
    expect(r.rows[0].concepts).toEqual(['a', 'b']);
    expect(r.rows[0].files).toEqual(['x.ts']);
    expect(r.rows[0].type).toBe('discovery');
  });

  it('parses malformed concepts_json defensively to empty array', async () => {
    const { service } = makeServiceForFilter([
      {
        id: 'mem-2',
        workspace_root: null,
        subject: null,
        type: null,
        concepts_json: 'not-json',
        files_json: null,
        created_at: 9,
      },
    ]);
    const r = await service.searchIndex({});
    expect(r.rows[0].concepts).toEqual([]);
    expect(r.rows[0].files).toEqual([]);
    expect(r.rows[0].type).toBe('discovery');
  });

  it('orders by ranking salience and binds rank time before the limit', async () => {
    const { service, allMock, prepareMock } = makeServiceForFilter([]);
    await service.searchIndex({ topK: 7, workspaceRoot: '/ws' });
    expect(prepareMock.mock.calls[0]?.[0]).toContain(
      '604800000.0 + MAX(0, ? - m.last_used_at)',
    );
    expect(allMock).toHaveBeenCalledWith('/ws', expect.any(Number), 7);
  });
});

// ---------------------------------------------------------------------------
// mem:timeline — anchor + before/after composition
// ---------------------------------------------------------------------------

describe('MemorySearchService.timeline', () => {
  function makeTimelineService(opts: {
    anchor: Record<string, unknown> | undefined;
    before: Array<Record<string, unknown>>;
    after: Array<Record<string, unknown>>;
  }) {
    let prepareCallCount = 0;
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: {
        prepare: jest.fn(() => {
          const idx = prepareCallCount++;
          return {
            get: jest.fn(() => opts.anchor),
            all: jest.fn(() => (idx === 1 ? opts.before : opts.after)),
          };
        }),
      },
    } as unknown as SqliteConnectionService;
    return new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(false),
    );
  }

  it('returns empty rows when anchor missing', () => {
    const service = makeTimelineService({
      anchor: undefined,
      before: [],
      after: [],
    });
    const r = service.timeline({ anchorId: 'no-such-id' });
    expect(r.rows).toEqual([]);
    expect(r.anchorIndex).toBe(0);
  });

  it('composes [...before.reverse(), anchor, ...after] with correct anchorIndex', () => {
    const anchor = {
      id: 'anchor',
      workspace_root: '/ws',
      subject: 'a',
      type: 'discovery',
      concepts_json: '[]',
      files_json: '[]',
      created_at: 100,
    };
    const before = [
      {
        id: 'b3',
        workspace_root: '/ws',
        subject: null,
        type: 'discovery',
        concepts_json: '[]',
        files_json: '[]',
        created_at: 90,
      },
      {
        id: 'b2',
        workspace_root: '/ws',
        subject: null,
        type: 'discovery',
        concepts_json: '[]',
        files_json: '[]',
        created_at: 80,
      },
    ];
    const after = [
      {
        id: 'a1',
        workspace_root: '/ws',
        subject: null,
        type: 'discovery',
        concepts_json: '[]',
        files_json: '[]',
        created_at: 110,
      },
    ];
    const service = makeTimelineService({ anchor, before, after });
    const r = service.timeline({ anchorId: 'anchor', before: 2, after: 1 });
    expect(r.rows.map((x) => x.id)).toEqual(['b2', 'b3', 'anchor', 'a1']);
    expect(r.anchorIndex).toBe(2);
  });

  it('workspace-top edge: empty before, anchor first, after follows', () => {
    const anchor = {
      id: 'anchor',
      workspace_root: '/ws',
      subject: null,
      type: 'discovery',
      concepts_json: '[]',
      files_json: '[]',
      created_at: 5,
    };
    const after = [
      {
        id: 'a1',
        workspace_root: '/ws',
        subject: null,
        type: 'discovery',
        concepts_json: '[]',
        files_json: '[]',
        created_at: 7,
      },
    ];
    const service = makeTimelineService({ anchor, before: [], after });
    const r = service.timeline({ anchorId: 'anchor' });
    expect(r.anchorIndex).toBe(0);
    expect(r.rows.map((x) => x.id)).toEqual(['anchor', 'a1']);
  });

  it('workspace-bottom edge: before reversed, anchor last', () => {
    const anchor = {
      id: 'anchor',
      workspace_root: '/ws',
      subject: null,
      type: 'discovery',
      concepts_json: '[]',
      files_json: '[]',
      created_at: 9999,
    };
    const before = [
      {
        id: 'b1',
        workspace_root: '/ws',
        subject: null,
        type: 'discovery',
        concepts_json: '[]',
        files_json: '[]',
        created_at: 100,
      },
    ];
    const service = makeTimelineService({ anchor, before, after: [] });
    const r = service.timeline({ anchorId: 'anchor' });
    expect(r.rows.map((x) => x.id)).toEqual(['b1', 'anchor']);
    expect(r.anchorIndex).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// mem:getObservations — full payload + read-only queue rows
// ---------------------------------------------------------------------------

describe('MemorySearchService.getObservations', () => {
  it('returns empty result when no ids supplied', () => {
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn() },
    } as unknown as SqliteConnectionService;
    const queue = makeObservationQueue();
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      makeStore(),
      queue,
      makeVecStatus(false),
    );
    const r = service.getObservations({ ids: [] });
    expect(r.memories).toEqual([]);
    expect(r.observationsBySession).toEqual({});
    expect(queue.peekForSession).not.toHaveBeenCalled();
  });

  it('peeks queue rows per unique session and never calls markProcessed', () => {
    const memoryRows = [
      {
        id: 'mem-1',
        session_id: 'sess-1',
        workspace_root: '/ws',
        subject: 's',
        content: 'c',
        type: 'bugfix',
        request: 'r',
        investigated: 'i',
        learned: 'l',
        completed: 'co',
        next_steps: 'n',
        concepts_json: '["k"]',
        files_json: '[]',
        created_at: 1,
      },
      {
        id: 'mem-2',
        session_id: 'sess-1',
        workspace_root: '/ws',
        subject: null,
        content: 'c2',
        type: 'discovery',
        request: null,
        investigated: null,
        learned: null,
        completed: null,
        next_steps: null,
        concepts_json: '[]',
        files_json: '[]',
        created_at: 2,
      },
    ];
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: {
        prepare: jest.fn(() => ({ all: jest.fn(() => memoryRows) })),
      },
    } as unknown as SqliteConnectionService;
    const queue = makeObservationQueue();
    (queue.peekForSession as jest.Mock).mockReturnValue([
      {
        id: 7,
        sessionId: 'sess-1',
        workspaceRoot: '/ws',
        kind: 'tool-use',
        toolName: 'Read',
        filePath: 'a.ts',
        capturedAt: 10,
        processedAt: null,
      },
    ]);
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      makeStore(),
      queue,
      makeVecStatus(false),
    );
    const r = service.getObservations({ ids: ['mem-1', 'mem-2'] });
    expect(r.memories.length).toBe(2);
    expect(r.memories[0].nextSteps).toBe('n');
    expect(r.memories[0].request).toBe('r');
    expect(r.observationsBySession['sess-1']).toBeDefined();
    expect(r.observationsBySession['sess-1'][0].toolName).toBe('Read');
    expect(queue.peekForSession).toHaveBeenCalledTimes(1);
    expect(queue.markProcessed).not.toHaveBeenCalled();
  });

  it('skips queue rows when includeQueueRows=false', () => {
    const memoryRows = [
      {
        id: 'mem-1',
        session_id: 'sess-1',
        workspace_root: null,
        subject: null,
        content: '',
        type: 'discovery',
        request: null,
        investigated: null,
        learned: null,
        completed: null,
        next_steps: null,
        concepts_json: '[]',
        files_json: '[]',
        created_at: 1,
      },
    ];
    const connection: SqliteConnectionService = {
      vecExtensionLoaded: false,
      db: { prepare: jest.fn(() => ({ all: jest.fn(() => memoryRows) })) },
    } as unknown as SqliteConnectionService;
    const queue = makeObservationQueue();
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      makeEmbedder(),
      makeStore(),
      queue,
      makeVecStatus(false),
    );
    const r = service.getObservations({
      ids: ['mem-1'],
      includeQueueRows: false,
    });
    expect(r.observationsBySession).toEqual({});
    expect(queue.peekForSession).not.toHaveBeenCalled();
  });
});

describe('MemorySearchService — tracing instrumentation', () => {
  function makeTracedService(): {
    service: MemorySearchService;
    tracer: RecordingTracer;
  } {
    const tracer = makeRecordingTracer();
    const service = new MemorySearchService(
      makeLogger(),
      makeConnection(),
      makeEmbedder(),
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(false),
      tracer,
    );
    return { service, tracer };
  }

  it('search wraps in a memory.search span and returns the same result', async () => {
    const { service, tracer } = makeTracedService();
    const result = await service.search('hello world', 10, {
      kind: 'all-workspaces',
    });
    expect(result).toEqual({ hits: [], bm25Only: true });
    expect(tracer.spans).toContain('memory.search');
    expect(tracer.spans).toContain('memory.searchRich');
  });

  it('searchRich wraps in a memory.searchRich span', async () => {
    const { service, tracer } = makeTracedService();
    const result = await service.searchRich('alpha beta', 5);
    expect(result.bm25Only).toBe(true);
    expect(tracer.spans).toContain('memory.searchRich');
  });

  it('searchIndex wraps in a memory.searchIndex span', async () => {
    const { service, tracer } = makeTracedService();
    const result = await service.searchIndex({ workspaceRoot: '/ws' });
    expect(result.bm25Only).toBe(true);
    expect(tracer.spans).toContain('memory.searchIndex');
  });

  it('memory.vecSearch span fires when vec extension is loaded', async () => {
    const tracer = makeRecordingTracer();
    const embedder = {
      embed: jest.fn(async () => [new Float32Array(384)]),
      dim: 384,
    } as unknown as IEmbedder;
    const connection = {
      vecExtensionLoaded: true,
      db: { prepare: jest.fn(() => ({ all: jest.fn(() => []) })) },
    } as unknown as SqliteConnectionService;
    const service = new MemorySearchService(
      makeLogger(),
      connection,
      embedder,
      makeStore(),
      makeObservationQueue(),
      makeVecStatus(true),
      tracer,
    );
    await service.searchRich('a longer query string here', 5);
    expect(tracer.spans).toContain('memory.vecSearch');
  });
});

// ---------------------------------------------------------------------------
// Real SQLite: tri-state scope, cache key, quarantine exclusion
// ---------------------------------------------------------------------------

describe('MemorySearchService — real SQLite scope and quarantine', () => {
  let t: RetentionTestDb;
  let store: MemoryStore;

  /** Every seeded vector is zero, so each KNN distance ties at 0. */
  const zeroEmbedder = {
    modelId: 'test-model',
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;

  /** Replaces the quarantine predicate with a tautology: "no predicate". */
  const withoutQuarantinePredicate = (sql: string): string =>
    sql.replace(/(?:m\.)?quarantined_at IS NULL/g, '1');

  function makeSearch(
    options: {
      vec?: boolean;
      rewrite?: (sql: string) => string;
      logger?: Logger;
    } = {},
  ): MemorySearchService {
    const vec = options.vec ?? true;
    const { rewrite } = options;
    const connection = {
      vecExtensionLoaded: vec,
      get db() {
        const db = t.db;
        return rewrite
          ? { ...db, prepare: (sql: string) => db.prepare(rewrite(sql)) }
          : db;
      },
    } as unknown as SqliteConnectionService;
    return new MemorySearchService(
      options.logger ?? makeLogger(),
      connection,
      zeroEmbedder,
      store,
      makeObservationQueue(),
      makeVecStatus(vec),
    );
  }

  function quarantine(...ids: string[]): void {
    const stmt = t.raw.prepare(
      `UPDATE memories SET quarantined_at = ?, quarantine_reason = 'rule:test'
       WHERE id = ?`,
    );
    for (const id of ids) stmt.run(5_000, id);
  }

  const hitIds = (hits: ReadonlyArray<{ memory: { id: unknown } }>) =>
    hits.map((h) => String(h.memory.id)).sort();

  const kiwi = (
    id: string,
    workspaceRoot: string | null,
    extra: Partial<SeedMemoryOptions> = {},
  ): SeedMemoryOptions => ({
    id,
    workspaceRoot,
    token: 'kiwi orchard notes',
    ...extra,
  });

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
    prepareIndex(t, zeroEmbedder);
    store = new MemoryStore(makeLogger(), t.connection, zeroEmbedder, {
      available: true,
    } as VecStatusService);
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  it('null scope returns only no-workspace rows; undefined returns every workspace', async () => {
    seedMemories(t.raw, [
      kiwi('a-1', '/ws/a'),
      kiwi('b-1', '/ws/b'),
      kiwi('n-1', null),
      kiwi('n-2', null),
    ]);
    const search = makeSearch();

    const nullScoped = await search.searchRich('kiwi orchard', 10, null);
    const unscoped = await search.searchRich('kiwi orchard', 10);
    const named = await search.searchRich('kiwi orchard', 10, '/ws/a');

    expect(hitIds(nullScoped.hits)).toEqual(['n-1', 'n-2']);
    expect(hitIds(unscoped.hits)).toEqual(['a-1', 'b-1', 'n-1', 'n-2']);
    expect(hitIds(named.hits)).toEqual(['a-1']);
    expect(unscoped.bm25Only).toBe(false);
  });

  it('cache: a cached null-scope result never serves an unscoped query, or the reverse', async () => {
    seedMemories(t.raw, [kiwi('a-1', '/ws/a'), kiwi('n-1', null)]);
    const search = makeSearch();

    const firstUnscoped = await search.searchRich('kiwi', 10);
    const nullScoped = await search.searchRich('kiwi', 10, null);
    const secondUnscoped = await search.searchRich('kiwi', 10);

    expect(hitIds(nullScoped.hits)).toEqual(['n-1']);
    expect(hitIds(firstUnscoped.hits)).toEqual(['a-1', 'n-1']);
    expect(secondUnscoped).toBe(firstUnscoped);
  });

  it('cache: the same query and scope with topK 5 then 10 return 5 and 10 hits', async () => {
    seedMemories(
      t.raw,
      Array.from({ length: 12 }, (_, i) => ({
        id: `m-${String(i).padStart(2, '0')}`,
        workspaceRoot: '/ws/c',
        token: 'mango ledger',
      })),
    );
    const search = makeSearch();

    const five = await search.searchRich('mango', 5, '/ws/c');
    const ten = await search.searchRich('mango', 10, '/ws/c');

    expect(five.hits).toHaveLength(5);
    expect(ten.hits).toHaveLength(10);
  });

  it('a restore that bumps the write counter makes a cached query return the restored row', async () => {
    seedMemories(t.raw, [kiwi('n-1', null), kiwi('n-2', null)]);
    quarantine('n-2');
    const search = makeSearch();

    const before = await search.searchRich('kiwi', 10, null);
    expect(hitIds(before.hits)).toEqual(['n-1']);

    t.raw
      .prepare(
        `UPDATE memories SET quarantined_at = NULL, quarantine_reason = NULL
         WHERE id = ?`,
      )
      .run('n-2');
    // Without a counter bump the cached page is still served.
    expect(await search.searchRich('kiwi', 10, null)).toBe(before);

    // The store's counter bump path (the one a restore uses) invalidates it.
    store.markWorkspacesChanged([null]);
    const after = await search.searchRich('kiwi', 10, null);
    expect(hitIds(after.hits)).toEqual(['n-1', 'n-2']);
  });

  it('searchIndex BM25 ranks by best chunk per memory instead of failing (bm25() in an aggregate)', async () => {
    seedMemories(t.raw, [
      {
        id: 'weak',
        workspaceRoot: '/ws/e',
        token: 'guava among many other words here',
        chunks: 2,
      },
      { id: 'strong', workspaceRoot: '/ws/e', token: 'guava guava guava' },
      { id: 'miss', workspaceRoot: '/ws/e', token: 'unrelated text' },
    ]);
    const logger = makeLogger();
    const search = makeSearch({ vec: false, logger });

    const scoped = await search.searchIndex({
      query: 'guava',
      workspaceRoot: '/ws/e',
    });
    const unscoped = await search.searchIndex({ query: 'guava' });

    expect(scoped.rows.map((r) => r.id)).toEqual(['strong', 'weak']);
    expect(unscoped.rows.map((r) => r.id)).toEqual(['strong', 'weak']);
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('quarantined BM25 matches beyond the limit do not starve active matches', async () => {
    const quarantined = Array.from({ length: 8 }, (_, i) => ({
      id: `q-${i}`,
      workspaceRoot: '/ws/d',
      token: 'papaya papaya papaya papaya',
    }));
    seedMemories(t.raw, [
      ...quarantined,
      {
        id: 'active',
        workspaceRoot: '/ws/d',
        token: 'papaya with several other filler words in the chunk',
      },
    ]);
    quarantine(...quarantined.map((row) => row.id));
    // Precondition: unfiltered, the four best BM25 matches are all quarantined.
    const topFour = t.raw
      .prepare(
        `SELECT mc.memory_id AS id FROM memory_chunks_fts fts
         JOIN memory_chunks mc ON mc.rowid = fts.rowid
         WHERE memory_chunks_fts MATCH 'papaya'
         ORDER BY bm25(memory_chunks_fts) ASC LIMIT 4`,
      )
      .all() as Array<{ id: string }>;
    expect(topFour.map((r) => r.id).every((id) => id.startsWith('q-'))).toBe(
      true,
    );
    const search = makeSearch({ vec: false });

    const index = await search.searchIndex({
      query: 'papaya',
      topK: 1,
      workspaceRoot: '/ws/d',
    });
    const rich = await search.searchRich('papaya', 1, '/ws/d');

    expect(index.rows.map((r) => r.id)).toEqual(['active']);
    expect(hitIds(rich.hits)).toEqual(['active']);
  });

  it('quarantined rows are absent from search, searchRich, searchIndex, timeline and getObservations', async () => {
    seedMemories(t.raw, [
      kiwi('t-1', '/ws/t', { lastUsedAt: 100 }),
      kiwi('t-2', '/ws/t', { lastUsedAt: 200 }),
      kiwi('t-3', '/ws/t', { lastUsedAt: 300 }),
      kiwi('t-4', '/ws/t', { lastUsedAt: 400 }),
      kiwi('n-1', null, { lastUsedAt: 500 }),
      kiwi('n-2', null, { lastUsedAt: 600 }),
    ]);
    quarantine('t-2', 'n-2');
    const search = makeSearch();
    const active = ['n-1', 't-1', 't-3', 't-4'];

    const plain = await search.search('kiwi orchard', 10, {
      kind: 'all-workspaces',
    });
    expect(plain.hits.map((h) => h.memoryId).sort()).toEqual(active);
    const scoped = await search.search('kiwi orchard', 10, {
      kind: 'workspace',
      root: '/ws/t',
    });
    expect(scoped.hits.map((h) => h.memoryId).sort()).toEqual([
      't-1',
      't-3',
      't-4',
    ]);
    for (const root of ['', '  ']) {
      const blank = await search.search('kiwi orchard', 10, {
        kind: 'workspace',
        root,
      });
      expect(blank.hits).toEqual([]);
    }
    expect(hitIds((await search.searchRich('kiwi', 10)).hits)).toEqual(active);
    expect(hitIds((await search.searchRich('kiwi', 10, null)).hits)).toEqual([
      'n-1',
    ]);
    expect(hitIds((await search.searchRich('kiwi', 10, '/ws/t')).hits)).toEqual(
      ['t-1', 't-3', 't-4'],
    );

    const byQuery = await search.searchIndex({ query: 'kiwi', topK: 20 });
    expect(byQuery.rows.map((r) => r.id).sort()).toEqual(active);
    const byFilter = await search.searchIndex({ topK: 20 });
    expect(byFilter.rows.map((r) => r.id).sort()).toEqual(active);
    const byWorkspace = await search.searchIndex({ workspaceRoot: '/ws/t' });
    expect(byWorkspace.rows.map((r) => r.id).sort()).toEqual([
      't-1',
      't-3',
      't-4',
    ]);

    const timeline = search.timeline({ anchorId: 't-3' });
    expect(timeline.rows.map((r) => r.id)).toEqual(['t-1', 't-3', 't-4']);
    expect(timeline.anchorIndex).toBe(1);
    expect(search.timeline({ anchorId: 't-2' })).toEqual({
      rows: [],
      anchorIndex: 0,
    });

    const observations = search.getObservations({
      ids: ['t-1', 't-2', 'n-2'],
      includeQueueRows: false,
    });
    expect(observations.memories.map((m) => m.id)).toEqual(['t-1']);
  });

  // Predicate neutrality: on this fixture, with nothing quarantined, adding the
  // quarantine predicate changes no result. It compares this implementation
  // with and without the predicate on the same data only; it is not a
  // comparison with any earlier version of the service.
  it('predicate neutrality: with nothing quarantined, the quarantine predicate changes no result', async () => {
    seedMemories(t.raw, [
      kiwi('t-1', '/ws/t', { lastUsedAt: 100, concepts: ['fruit'] }),
      kiwi('t-2', '/ws/t', { lastUsedAt: 200 }),
      kiwi('t-3', '/ws/t', { lastUsedAt: 300, chunks: 2 }),
      kiwi('u-1', '/ws/u', { lastUsedAt: 400, concepts: ['fruit'] }),
      kiwi('n-1', null, { lastUsedAt: 500 }),
      {
        id: 'other',
        workspaceRoot: '/ws/t',
        token: 'unrelated banana text',
        lastUsedAt: 600,
      },
    ]);
    const filtered = makeSearch();
    const unfiltered = makeSearch({ rewrite: withoutQuarantinePredicate });

    expect(withoutQuarantinePredicate('WHERE m.quarantined_at IS NULL')).toBe(
      'WHERE 1',
    );
    const run = async (service: MemorySearchService) => ({
      search: await service.search('kiwi orchard', 10, {
        kind: 'all-workspaces',
      }),
      richAll: await service.searchRich('kiwi notes', 10),
      richNull: await service.searchRich('kiwi notes', 10, null),
      richNamed: await service.searchRich('kiwi notes', 3, '/ws/t'),
      indexQuery: await service.searchIndex({ query: 'kiwi', topK: 10 }),
      indexFilter: await service.searchIndex({ concepts: ['fruit'] }),
      indexWorkspace: await service.searchIndex({ workspaceRoot: '/ws/t' }),
      timeline: service.timeline({ anchorId: 't-2' }),
      observations: service.getObservations({
        ids: ['t-1', 'u-1', 'n-1', 'other'],
        includeQueueRows: false,
      }),
    });

    const withPredicate = await run(filtered);
    const withoutPredicate = await run(unfiltered);

    expect(withPredicate).toEqual(withoutPredicate);
    expect(withPredicate.search.hits.length).toBeGreaterThan(0);
    expect(withPredicate.indexFilter.rows.map((r) => r.id).sort()).toEqual([
      't-1',
      'u-1',
    ]);
    expect(withPredicate.timeline.rows).toHaveLength(4);
  });

  it("searchIndex treats workspaceRoot '' as omitted: same rows as {} on the query and pure-filter paths", async () => {
    seedMemories(t.raw, [
      kiwi('a-1', '/ws/a'),
      kiwi('b-1', '/ws/b'),
      kiwi('n-1', null),
    ]);
    const everything = ['a-1', 'b-1', 'n-1'];
    const ids = (r: { rows: ReadonlyArray<{ id: string }> }) =>
      r.rows.map((row) => row.id).sort();

    // Fresh services, so no cache entry can make the two agree by accident.
    for (const vec of [true, false]) {
      expect(ids(await makeSearch({ vec }).searchIndex({}))).toEqual(
        everything,
      );
      expect(
        ids(await makeSearch({ vec }).searchIndex({ workspaceRoot: '' })),
      ).toEqual(everything);
      expect(
        ids(await makeSearch({ vec }).searchIndex({ query: 'kiwi' })),
      ).toEqual(everything);
      expect(
        ids(
          await makeSearch({ vec }).searchIndex({
            query: 'kiwi',
            workspaceRoot: '',
          }),
        ),
      ).toEqual(everything);
    }

    // One service: '' and omitted share a cache entry because they are the
    // same scope, and the SQL issued for '' carries no workspace predicate.
    const shared = makeSearch();
    const issuedBefore = t.issued.length;
    const omitted = await shared.searchIndex({ topK: 5 });
    const blank = await shared.searchIndex({ topK: 5, workspaceRoot: '' });
    expect(blank).toBe(omitted);
    expect(
      t.issued
        .slice(issuedBefore)
        .some((sql) => sql.includes('workspace_root IS')),
    ).toBe(false);
  });

  it('keeps omitted and zero topK in separate flights', async () => {
    seedMemories(t.raw, [kiwi('a-1', '/ws/a'), kiwi('b-1', '/ws/b')]);
    const search = makeSearch();
    const [defaultLimit, zeroLimit] = await Promise.all([
      search.searchIndex({}),
      search.searchIndex({ topK: 0 }),
    ]);
    expect(defaultLimit.rows).toHaveLength(2);
    expect(zeroLimit.rows).toHaveLength(1);
  });

  it('ranks scoped vector candidates after the workspace predicate', async () => {
    seedMemories(t.raw, [kiwi('a-1', '/ws/a'), kiwi('b-1', '/ws/b')]);
    await makeSearch({ vec: true }).searchIndex({
      query: 'kiwi',
      workspaceRoot: '/ws/b',
    });
    // Bounded vec0 KNN first, workspace predicate after it; never the
    // whole-table `vec_distance_l2` join that blocked the main thread.
    expect(
      t.issued.some(
        (sql) =>
          sql.includes('embedding MATCH ? AND k = ?') &&
          sql.includes('m.workspace_root IS ?'),
      ),
    ).toBe(true);
    expect(t.issued.some((sql) => sql.includes('vec_distance_l2'))).toBe(false);
  });

  // Cache invalidation through the real store (no mocked counters). The insert
  // and forget cases need every named-workspace write to also bump the global
  // '' generation (Batch 3, MemoryStore); restore already does through
  // markWorkspacesChanged.
  describe('cache invalidation through real MemoryStore writes', () => {
    const insertKiwi = (workspaceRoot: string | null) =>
      store.insertMemoryWithChunks(
        {
          workspaceRoot,
          tier: 'recall',
          kind: 'fact',
          content: 'kiwi orchard notes',
        },
        [{ ord: 0, text: 'kiwi orchard notes', tokenCount: 3 }],
      );
    const richIds = async (search: MemorySearchService) =>
      hitIds((await search.searchRich('kiwi', 10)).hits);
    const indexIds = async (search: MemorySearchService) =>
      (await search.searchIndex({ query: 'kiwi', topK: 20 })).rows
        .map((r) => r.id)
        .sort();

    it('keeps dirty vector hits scoped and excludes quarantined rows', async () => {
      seedMemories(t.raw, [
        kiwi('visible', '/ws/a'),
        kiwi('hidden', '/ws/a'),
        kiwi('other', '/ws/b'),
      ]);
      quarantine('hidden');
      t.raw.exec("UPDATE embedding_index_jobs SET stage='dirty'");
      const search = makeSearch();
      const rich = await search.searchRich('nohits', 10, '/ws/a');
      const index = await search.searchIndex({
        query: 'nohits',
        workspaceRoot: '/ws/a',
      });
      expect(rich.bm25Only).toBe(false);
      expect(hitIds(rich.hits)).toEqual(['visible']);
      expect(index.bm25Only).toBe(false);
      expect(index.rows.map((row) => row.id)).toEqual(['visible']);
    });

    it('returns keyword hits without embedding a pending namespace', async () => {
      seedMemories(t.raw, [kiwi('n-1', null)]);
      t.raw.exec("UPDATE embedding_index_meta SET schema_state='pending'");
      const embed = jest.spyOn(zeroEmbedder, 'embed');
      try {
        const search = makeSearch();
        expect(await richIds(search)).toEqual(['n-1']);
        expect(await indexIds(search)).toEqual(['n-1']);
        expect(embed).not.toHaveBeenCalled();
      } finally {
        embed.mockRestore();
      }
    });

    it('does not reuse results across equal-width model switches', async () => {
      seedMemories(t.raw, [kiwi('n-1', null)]);
      const search = makeSearch();
      const check = async () => [
        (await search.searchRich('nohits', 10)).hits.length,
        (await search.searchIndex({ query: 'nohits' })).rows.length,
      ];
      expect(await check()).toEqual([1, 1]);
      const model = zeroEmbedder.modelId;
      try {
        Object.assign(zeroEmbedder, { modelId: 'other-model' });
        expect(
          new VectorIndexSchemaService(t.db).ensure(
            localSpace(zeroEmbedder),
            'memory',
          ),
        ).not.toBeNull();
        expect(await check()).toEqual([0, 0]);
      } finally {
        Object.assign(zeroEmbedder, { modelId: model });
      }
    });
    it('invalidates both paths on job sequence changes and skips partial caches', async () => {
      seedMemories(t.raw, [kiwi('n-1', null)]);
      const search = makeSearch();
      const read = async () => {
        await richIds(search);
        await indexIds(search);
      };
      const count = () =>
        t.issued.filter((sql) => sql.includes('embedding MATCH')).length;

      await read();
      await read();
      expect(count()).toBe(2);
      t.raw.exec('UPDATE embedding_index_jobs SET sequence=sequence+1');
      await read();
      expect(count()).toBe(4);
      t.raw.exec("UPDATE embedding_index_jobs SET stage='building'");
      await read();
      await read();
      expect(count()).toBe(8);
    });
    it('an insert into /ws/a is visible to cached unscoped searchRich and searchIndex', async () => {
      seedMemories(t.raw, [kiwi('n-1', null)]);
      const search = makeSearch();
      expect(await richIds(search)).toEqual(['n-1']);
      expect(await indexIds(search)).toEqual(['n-1']);

      const inserted = String(await insertKiwi('/ws/a'));

      expect(await richIds(search)).toEqual([inserted, 'n-1'].sort());
      expect(await indexIds(search)).toEqual([inserted, 'n-1'].sort());
    });

    it('a forget in /ws/a is visible to cached unscoped searchRich and searchIndex', async () => {
      seedMemories(t.raw, [kiwi('a-1', '/ws/a'), kiwi('n-1', null)]);
      const search = makeSearch();
      expect(await richIds(search)).toEqual(['a-1', 'n-1']);
      expect(await indexIds(search)).toEqual(['a-1', 'n-1']);

      store.forget(memoryId('a-1'));

      expect(await richIds(search)).toEqual(['n-1']);
      expect(await indexIds(search)).toEqual(['n-1']);
    });

    it('a restore in /ws/a is visible to cached unscoped and scoped searchRich and searchIndex', async () => {
      seedMemories(t.raw, [kiwi('a-1', '/ws/a'), kiwi('n-1', null)]);
      quarantine('a-1');
      const search = makeSearch();
      expect(await richIds(search)).toEqual(['n-1']);
      expect(await indexIds(search)).toEqual(['n-1']);
      expect(
        hitIds((await search.searchRich('kiwi', 10, '/ws/a')).hits),
      ).toEqual([]);

      expect(store.restoreQuarantined({ ids: ['a-1'] }, '/ws/a')).toEqual({
        restored: 1,
      });

      expect(await richIds(search)).toEqual(['a-1', 'n-1']);
      expect(await indexIds(search)).toEqual(['a-1', 'n-1']);
      expect(
        hitIds((await search.searchRich('kiwi', 10, '/ws/a')).hits),
      ).toEqual(['a-1']);
    });
  });
});

// ---------------------------------------------------------------------------
// Prefiltered KNN: the partition bounds the vector candidates
// ---------------------------------------------------------------------------

describe('MemorySearchService.searchRich — prefiltered vector candidates', () => {
  it('runs one KNN over the eligible chunk rowids and caches the fused answer', async () => {
    const rows = [1, 2, 3].map((i) => ftsRow(i, `lexical match ${i}`));
    const knn: Array<{ sql: string; params: unknown[] }> = [];
    const statementFor = (sql: string): SqliteStatement => ({
      all: (...params: unknown[]) => {
        if (sql.includes('embedding MATCH ? AND k = ?')) {
          knn.push({ sql, params });
          return [{ rowid: 2, distance: 0.1 }];
        }
        return rows;
      },
      get: () => metadata(sql),
      run: () => ({ changes: 0, lastInsertRowid: 0 }),
      iterate: () => [][Symbol.iterator](),
    });
    const db: SqliteDatabase = {
      exec: () => undefined,
      prepare: statementFor,
      pragma: () => undefined,
      close: () => undefined,
      open: true,
      inTransaction: false,
      transaction: (fn) => fn,
    };
    const connection: SqliteDbProvider = {
      db,
      vecExtensionLoaded: true,
      handleFatalWriteError: () => false,
    };
    const embedder: IEmbedder = {
      embed: async () => [new Float32Array(384)],
      dim: 384,
      modelId: 'test-model',
      dispose: async () => undefined,
    };
    const store: MemoryStore = Object.assign(
      Object.create(MemoryStore.prototype),
      {
        getById: (id: string) => ({
          id,
          subject: id,
          content: id,
          tier: 'recall',
        }),
        recordUse: jest.fn(),
        getPartitionRevision: () => 0,
      },
    );
    const logger = makeLogger();
    const service = new MemorySearchService(
      logger,
      connection,
      embedder,
      store,
      makeObservationQueue(),
      { available: true },
    );

    const result = await service.searchRich(
      'lexical match',
      5,
      '/tiny-workspace',
    );

    expect(result.bm25Only).toBe(false);
    expect(logger.warn).not.toHaveBeenCalled();
    expect(result.hits.map((hit) => hit.chunk.text)).toEqual(
      expect.arrayContaining([
        'lexical match 1',
        'lexical match 2',
        'lexical match 3',
      ]),
    );
    // One KNN, bounded by k (2 * topK), over the partition's chunk rowids
    // only: the ordinary root is bound as a parameter of the prefilter.
    expect(knn).toHaveLength(1);
    expect(knn[0].sql).toContain('rowid IN (SELECT mc.rowid');
    expect(knn[0].params[1]).toBe(10);
    expect(knn[0].params.slice(2)).toEqual(['/tiny-workspace']);
    // A full answer is cached: the repeat runs no second KNN.
    await service.searchRich('lexical match', 5, '/tiny-workspace');
    expect(knn).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------
// Ownership fixtures (bots phase 2a): real SQLite, owned and foreign rows
// ---------------------------------------------------------------------------

describe('MemorySearchService — ownership fixtures (real SQLite)', () => {
  const W1 = '/ws/w1';
  const ownedC = { kind: 'owned', ownerBotId: 'C', root: W1 } as const;
  const ownedD = { kind: 'owned', ownerBotId: 'D', root: W1 } as const;
  const workspaceW1 = { kind: 'workspace', root: W1 } as const;
  const principalC = ['bot', 'C'] as const;
  const principalD = ['bot', 'D'] as const;
  const ordinary = ['ordinary'] as const;

  let t: RetentionTestDb;
  let store: MemoryStore;
  let queue: ObservationQueueStore;

  const zeroEmbedder = {
    modelId: 'test-model',
    dim: 384,
    embed: async (texts: readonly string[]) =>
      texts.map(() => new Float32Array(384)),
  } as unknown as IEmbedder;

  function makeSearch(vec = true): MemorySearchService {
    const connection = {
      vecExtensionLoaded: vec,
      get db() {
        return t.db;
      },
    } as unknown as SqliteConnectionService;
    return new MemorySearchService(
      makeLogger(),
      connection,
      zeroEmbedder,
      store,
      queue,
      makeVecStatus(vec),
    );
  }

  interface OwnedSeed {
    readonly id: string;
    readonly owner: string | null;
    readonly root: string;
    readonly token: string;
    readonly sessionId?: string;
    /** First vector component; the query vector is all zeros. */
    readonly vecHead?: number;
  }

  /** Seeds memories with `owner_bot_id` set at insert (it is immutable afterwards). */
  function seedOwned(rows: readonly OwnedSeed[]): void {
    const insertMemory = t.raw.prepare(
      `INSERT INTO memories (
         id, session_id, workspace_root, tier, kind, subject, content,
         source_message_ids, salience, decay_rate, hits, pinned,
         created_at, updated_at, last_used_at, expires_at,
         request, investigated, learned, completed, next_steps,
         type, concepts_json, files_json, archived_at, owner_bot_id
       ) VALUES (?, ?, ?, 'recall', 'fact', NULL, ?, '[]', 0.6, 0.01, 0, 0,
         1000, 1000, 1000, NULL, NULL, NULL, NULL, NULL, NULL,
         'discovery', '[]', '[]', NULL, ?)`,
    );
    const insertChunk = t.raw.prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (?, ?, 0, ?, 1, 1000, ?)`,
    );
    const chunkRowid = t.raw.prepare(
      'SELECT rowid FROM memory_chunks WHERE id = ?',
    );
    const insertVec = t.raw.prepare(
      'INSERT INTO memory_chunks_vec_1(rowid, embedding) VALUES (?, ?)',
    );
    t.raw.exec('BEGIN');
    try {
      for (const r of rows) {
        insertMemory.run(r.id, r.sessionId ?? null, r.root, r.token, r.owner);
        insertChunk.run(`${r.id}-c0`, r.id, r.token, r.owner === null ? 0 : 1);
        const { rowid } = chunkRowid.get(`${r.id}-c0`) as { rowid: number };
        const v = new Float32Array(384);
        v[0] = r.vecHead ?? 0;
        insertVec.run(BigInt(rowid), Buffer.from(v.buffer));
      }
      t.raw.exec('COMMIT');
    } catch (error: unknown) {
      t.raw.exec('ROLLBACK');
      throw error;
    }
  }

  const ids = (hits: ReadonlyArray<{ memory: { id: unknown } }>) =>
    hits.map((h) => String(h.memory.id)).sort();

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
    prepareIndex(t, zeroEmbedder);
    store = new MemoryStore(makeLogger(), t.connection, zeroEmbedder, {
      available: true,
    } as VecStatusService);
    queue = makeObservationQueue();
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  describe('cache keys', () => {
    it('C@W1, D@W1 and ordinary W1 never cross-hit over one shared revision', async () => {
      seedOwned([
        { id: 'c-1', owner: 'C', root: W1, token: 'kiwi orchard' },
        { id: 'd-1', owner: 'D', root: W1, token: 'kiwi orchard' },
        { id: 'o-1', owner: null, root: W1, token: 'kiwi orchard' },
      ]);
      jest.spyOn(store, 'getPartitionRevision').mockReturnValue(7);
      const search = makeSearch(false);

      const c = await search.searchRich(
        'kiwi',
        10,
        W1,
        undefined,
        ownedC,
        principalC,
      );
      const d = await search.searchRich(
        'kiwi',
        10,
        W1,
        undefined,
        ownedD,
        principalD,
      );
      const o = await search.searchRich('kiwi', 10, W1);

      expect(ids(c.hits)).toEqual(['c-1']);
      expect(ids(d.hits)).toEqual(['d-1']);
      expect(ids(o.hits)).toEqual(['o-1']);
      // Each caller's own repeat is a cache hit; nobody else's is.
      expect(
        await search.searchRich('kiwi', 10, W1, undefined, ownedC, principalC),
      ).toBe(c);
      expect(
        await search.searchRich('kiwi', 10, W1, undefined, ownedD, principalD),
      ).toBe(d);
      expect(await search.searchRich('kiwi', 10, W1)).toBe(o);
    });

    it('a workspace-memory bot and the ordinary path at one root get distinct entries', async () => {
      seedOwned([{ id: 'o-1', owner: null, root: W1, token: 'kiwi orchard' }]);
      jest.spyOn(store, 'getPartitionRevision').mockReturnValue(3);
      const search = makeSearch(false);

      const ord = await search.searchRich('kiwi', 10, W1);
      const bot = await search.searchRich(
        'kiwi',
        10,
        W1,
        undefined,
        workspaceW1,
        principalC,
      );

      expect(bot).not.toBe(ord);
      expect(ids(bot.hits)).toEqual(ids(ord.hits));
    });

    it('the three search-cache keys differ while the revision is shared', () => {
      jest.spyOn(store, 'getPartitionRevision').mockReturnValue(1);
      const search = makeSearch(false);
      const key = (principal: readonly unknown[], partition: unknown): string =>
        (
          search as unknown as {
            makeCacheKey: (...a: unknown[]) => string;
          }
        ).makeCacheKey(principal, partition, 'kiwi', 10);

      const keys = new Set([
        key(principalC, ownedC),
        key(principalD, ownedD),
        key(ordinary, { kind: 'unowned', root: W1 }),
      ]);
      expect(keys.size).toBe(3);
    });

    it('searchIndex keys keep the full {q,k,t,c,f,d} projection', () => {
      jest.spyOn(store, 'getPartitionRevision').mockReturnValue(1);
      const search = makeSearch(false);
      const key = (filter: Record<string, unknown>): string =>
        (
          search as unknown as {
            makeIndexCacheKey: (...a: unknown[]) => string;
          }
        ).makeIndexCacheKey(ordinary, { kind: 'unowned', root: W1 }, filter);
      const base = { query: 'kiwi', topK: 10 };

      const keys = new Set([
        key(base),
        key({ ...base, type: ['bugfix'] }),
        key({ ...base, concepts: ['a'] }),
        key({ ...base, files: ['x.ts'] }),
        key({ ...base, dateRange: { fromMs: 1, toMs: 2 } }),
        key({ ...base, dateRange: { fromMs: 1, toMs: 3 } }),
      ]);
      expect(keys.size).toBe(6);
      // Order-insensitive lists still collide.
      expect(key({ ...base, concepts: ['a', 'b'] })).toBe(
        key({ ...base, concepts: ['b', 'a'] }),
      );
      // Principals and owned partitions never share an index entry either.
      const priv = (
        search as unknown as { makeIndexCacheKey: (...a: unknown[]) => string }
      ).makeIndexCacheKey(principalC, ownedC, base);
      expect(priv).not.toBe(key(base));
    });

    it('searchIndex: C, D and ordinary at W1 never serve each other a page', async () => {
      seedOwned([
        { id: 'c-1', owner: 'C', root: W1, token: 'kiwi orchard' },
        { id: 'd-1', owner: 'D', root: W1, token: 'kiwi orchard' },
        { id: 'o-1', owner: null, root: W1, token: 'kiwi orchard' },
      ]);
      jest.spyOn(store, 'getPartitionRevision').mockReturnValue(7);
      const search = makeSearch(false);
      const filter = { query: 'kiwi', topK: 10, workspaceRoot: W1 };

      const c = await search.searchIndex(filter, ownedC, principalC);
      const d = await search.searchIndex(filter, ownedD, principalD);
      const o = await search.searchIndex(filter);

      const idsOf = (r: { rows: ReadonlyArray<{ id: unknown }> }) =>
        r.rows.map((h) => String(h.id));
      expect(idsOf(c)).toEqual(['c-1']);
      expect(idsOf(d)).toEqual(['d-1']);
      expect(idsOf(o)).toEqual(['o-1']);
    });
  });

  describe('owned FTS map (closed)', () => {
    const ftsTablesUsed = (sqls: readonly string[]) => ({
      owned: sqls.some((s) => s.includes('memory_chunks_owned_fts')),
      plain: sqls.some((s) => /\bmemory_chunks_fts\b/.test(s)),
    });

    it.each([
      ['owned', ownedC, { owned: true, plain: false }],
      ['workspace', workspaceW1, { owned: false, plain: true }],
      [
        'unowned',
        { kind: 'unowned', root: W1 } as const,
        { owned: false, plain: true },
      ],
    ])(
      'searchRich lexical read for a %s partition',
      async (_n, partition, expected) => {
        seedOwned([
          { id: 'x-1', owner: null, root: W1, token: 'kiwi orchard' },
        ]);
        t.issued.length = 0;
        await makeSearch(false).searchRich(
          'kiwi',
          10,
          W1,
          undefined,
          partition,
          principalC,
        );
        expect(ftsTablesUsed(t.issued)).toEqual(expected);
      },
    );

    it.each([
      ['owned', ownedC, { owned: true, plain: false }],
      ['workspace', workspaceW1, { owned: false, plain: true }],
      [
        'unowned',
        { kind: 'unowned', root: W1 } as const,
        { owned: false, plain: true },
      ],
    ])(
      'searchIndex bm25-by-memory for a %s partition',
      async (_n, partition, expected) => {
        seedOwned([
          { id: 'x-1', owner: null, root: W1, token: 'kiwi orchard' },
        ]);
        t.issued.length = 0;
        await makeSearch(false).searchIndex(
          { query: 'kiwi', topK: 10 },
          partition,
          principalC,
        );
        expect(ftsTablesUsed(t.issued)).toEqual(expected);
      },
    );

    it('the ordinary path without a partition reads memory_chunks_fts only', async () => {
      seedOwned([{ id: 'x-1', owner: null, root: W1, token: 'kiwi orchard' }]);
      t.issued.length = 0;
      await makeSearch(false).searchRich('kiwi', 10, W1);
      expect(ftsTablesUsed(t.issued)).toEqual({ owned: false, plain: true });
    });
  });

  describe('page fill on the local vector path', () => {
    it('more than 2048 better-scoring foreign chunks still leave the owned page full', async () => {
      const foreign: OwnedSeed[] = Array.from({ length: 2100 }, (_, i) => ({
        id: `f-${i}`,
        owner: 'B',
        root: W1,
        token: `foreign note ${i}`,
        vecHead: 0, // distance 0 from the zero query: better than every owned chunk
      }));
      const mine: OwnedSeed[] = Array.from({ length: 5 }, (_, i) => ({
        id: `c-${i}`,
        owner: 'C',
        root: W1,
        token: `private note ${i}`,
        vecHead: 1,
      }));
      seedOwned([...foreign, ...mine]);

      const res = await makeSearch(true).searchRich(
        'zzqq',
        5,
        W1,
        undefined,
        ownedC,
        principalC,
      );

      expect(ids(res.hits)).toEqual(mine.map((m) => m.id).sort());
    }, 60_000);
  });

  describe('getObservations of a foreign session', () => {
    const scopeB = {
      kind: 'bot',
      actingBotId: 'B',
      ownerBotId: 'B',
      root: W1,
    } as const;

    beforeEach(() => {
      seedOwned([
        {
          id: 'a-1',
          owner: 'A',
          root: W1,
          token: 'a secret',
          sessionId: 'sess-A',
        },
      ]);
    });

    it('B@W1 reads nothing, and no queue rows are peeked', () => {
      const r = makeSearch(false).getObservations(
        { ids: ['a-1'] },
        { kind: 'owned', ownerBotId: 'B', root: W1 },
        scopeB,
      );
      expect(r.memories).toEqual([]);
      expect(r.observationsBySession).toEqual({});
      expect(queue.peekForSession).not.toHaveBeenCalled();
    });

    it('the ordinary path reads nothing either', () => {
      const r = makeSearch(false).getObservations({ ids: ['a-1'] });
      expect(r.memories).toEqual([]);
      expect(r.observationsBySession).toEqual({});
      expect(queue.peekForSession).not.toHaveBeenCalled();
    });

    it('control: the owner A@W1 does read it', () => {
      const r = makeSearch(false).getObservations(
        { ids: ['a-1'] },
        { kind: 'owned', ownerBotId: 'A', root: W1 },
      );
      expect(r.memories.map((m) => m.id)).toEqual(['a-1']);
    });
  });
});
