import 'reflect-metadata';
import type {
  SqliteDatabase,
  SqliteStatement,
} from '@ptah-extension/persistence-sqlite';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import type { Logger } from '@ptah-extension/vscode-core';
import { SearchWorkerRuntime } from './search-worker-runtime';
import { CodeSymbolStore } from './code-symbol.store';
import { MemorySearchService } from './memory-search.service';
import { MemoryStore } from './memory.store';
import { VectorIndexSchemaService } from '@ptah-extension/persistence-sqlite';
import { localSpace } from './scoped-vector-search';
import {
  createSearchWorkerResultSchemas,
  searchWorkerOutboundSchema,
  type SearchWorkerInit,
  type SearchWorkerOutbound,
} from './search-worker.protocol';
import {
  createMemoryOwnershipFixture,
  FIXTURE_BOT_A,
  FIXTURE_ROOT_W1,
  FIXTURE_SHARED_TERM,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

/** better-sqlite3 with sqlite-vec; the Electron ABI may differ from Jest's Node ABI. */
let vecPath: string | undefined;
try {
  const Database = require('better-sqlite3');
  const sqliteVec = require('sqlite-vec');
  const probe = new Database(':memory:');
  sqliteVec.load(probe);
  probe.close();
  vecPath = sqliteVec.getLoadablePath();
} catch {
  // degradation-audit: optional-capability - the native vector cases skip.
  vecPath = undefined;
}

const droppedRows = jest.fn();
const searchWorkerResultSchemas = createSearchWorkerResultSchemas(droppedRows);

interface FakeDbState {
  dataVersion: number;
  chunkTexts: string[];
  readonly pragmas: string[];
  readonly writes: string[];
}

function memoryRow(id: string): Record<string, unknown> {
  return {
    id,
    session_id: null,
    workspace_root: '/work',
    tier: 'recall',
    kind: 'fact',
    subject: `subject ${id}`,
    content: `content ${id}`,
    source_message_ids: '[]',
    salience: 0.5,
    decay_rate: 0.01,
    hits: 0,
    pinned: 0,
    created_at: 1,
    updated_at: 1,
    last_used_at: 1,
    expires_at: null,
    request: null,
    investigated: null,
    learned: null,
    completed: null,
    next_steps: null,
    type: 'discovery',
    concepts_json: '[]',
    files_json: '[]',
  };
}

/** Routes the few statements the worker issues; anything that writes is recorded. */
function fakeDb(state: FakeDbState): SqliteDatabase {
  const statement = (sql: string): SqliteStatement => ({
    all: () => {
      if (sql.includes('memory_chunks_fts MATCH')) {
        return state.chunkTexts.map((text, i) => ({
          rowid: i + 1,
          chunk_id: `c${i + 1}`,
          memory_id: `m${i + 1}`,
          ord: 0,
          text,
          token_count: 2,
          created_at: 1,
        }));
      }
      // Chunk reads join `memories` so the partition predicate applies.
      if (sql.includes('WHERE c.memory_id = ?')) {
        return [
          {
            id: 'c1',
            memory_id: 'm1',
            ord: 0,
            text: 'chunk one',
            token_count: 2,
            created_at: 1,
          },
        ];
      }
      return [];
    },
    get: (id: unknown) =>
      sql.includes('COUNT(*) AS total FROM memories')
        ? { total: 0 }
        : sql.includes('FROM memories WHERE id = ?')
          ? memoryRow(String(id))
          : undefined,
    run: () => {
      state.writes.push(sql);
      return { changes: 0, lastInsertRowid: 0 };
    },
    iterate: () => [][Symbol.iterator](),
  });
  return {
    exec: (sql: string) => state.writes.push(sql),
    prepare: statement,
    pragma: (text: string) => {
      state.pragmas.push(text);
      return text === 'data_version' ? state.dataVersion : undefined;
    },
    close: () => undefined,
    open: true,
    inTransaction: false,
    transaction: (fn) => fn,
  };
}

function setup(open?: (dbPath: string) => SqliteDatabase): {
  runtime: SearchWorkerRuntime;
  posted: SearchWorkerOutbound[];
  state: FakeDbState;
} {
  const posted: SearchWorkerOutbound[] = [];
  const state: FakeDbState = {
    dataVersion: 1,
    chunkTexts: ['alpha one'],
    pragmas: [],
    writes: [],
  };
  const runtime = new SearchWorkerRuntime({
    post: (message) => posted.push(message),
    openReadOnly: open ?? (() => fakeDb(state)),
  });
  return { runtime, posted, state };
}

const init = {
  kind: 'init',
  dbPath: '/db/ptah.sqlite',
  embedderDim: 3,
  embedderModelId: 'test-model',
  rerankAvailable: false,
};

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

function resultFor(posted: SearchWorkerOutbound[], id: number): unknown {
  const reply = posted.find((m) => m.kind === 'result' && m.id === id);
  if (!reply || reply.kind !== 'result')
    throw new Error(`no result for request ${id}`);
  return reply.result;
}

describe('SearchWorkerRuntime', () => {
  it('runs a graph query and validates its strict result', async () => {
    const { runtime, posted } = setup();
    runtime.handle(init);
    runtime.handle({
      kind: 'graph',
      id: 91,
      params: {
        workspaceRoot: undefined,
        tiers: null,
        kinds: null,
        pinnedOnly: false,
        sessionId: null,
        createdFrom: null,
        createdTo: null,
        maxNodes: 2,
        edgeKinds: ['subject'],
        k: 1,
        minSimilarity: 0.75,
      },
    });
    await flush();
    expect(
      searchWorkerResultSchemas.graph.parse(resultFor(posted, 91)),
    ).toEqual({
      nodes: [],
      edges: [],
      totalMatching: 0,
      capped: false,
      semanticAvailable: false,
      edgeCap: 12,
    });
    expect(
      searchWorkerResultSchemas.graph.safeParse({
        nodes: [{}],
        edges: [],
        totalMatching: 0,
        capped: false,
        semanticAvailable: false,
        edgeCap: 12,
      }).success,
    ).toBe(false);
  });

  afterEach(() => expect(droppedRows).not.toHaveBeenCalled());

  it('forwards a logged Error as a bounded serialized error, not a plain record', () => {
    const { runtime, posted } = setup();
    runtime.logger.error(
      'query blew up',
      new Error('outer', { cause: new Error('inner') }),
    );
    const [message] = posted;
    expect(searchWorkerOutboundSchema.safeParse(message).success).toBe(true);
    expect(message).toEqual({
      kind: 'log',
      level: 'error',
      message: 'query blew up',
      error: {
        name: 'Error',
        message: 'outer',
        stack: expect.stringContaining('outer'),
        cause: {
          name: 'Error',
          message: 'inner',
          stack: expect.stringContaining('inner'),
        },
      },
    });
  });

  it('rejects invalid host messages with a forwarded warning', () => {
    const { runtime, posted } = setup();
    runtime.handle({ kind: 'memory', id: -1, query: 'x', topK: 3 });
    expect(posted).toEqual([
      expect.objectContaining({
        kind: 'log',
        level: 'warn',
        message: expect.stringContaining('invalid host message'),
      }),
    ]);
  });

  it('answers a query sent before init with an error reply', async () => {
    const { runtime, posted } = setup();
    runtime.handle({ kind: 'chunks', id: 4, memoryId: 'm1' });
    await flush();
    expect(posted).toContainEqual({
      kind: 'error',
      id: 4,
      message: 'search worker not initialized',
    });
  });

  it('reports init-failed when the database cannot be opened', () => {
    const { runtime, posted } = setup(() => {
      throw new Error('SQLITE_CANTOPEN');
    });
    runtime.handle(init);
    expect(posted).toEqual([
      { kind: 'init-failed', message: 'SQLITE_CANTOPEN' },
    ]);
  });

  it('opens the connection query-only and reports lexical-only search without a vec path', () => {
    const { runtime, posted, state } = setup();
    runtime.handle(init);
    expect(state.pragmas).toContain('query_only = ON');
    expect(posted).toContainEqual({ kind: 'ready', vecLoaded: false });
  });

  it('logs how long each boot stage took before reporting ready', () => {
    const { runtime, posted } = setup();
    runtime.handle(init);
    const stages = posted.find(
      (m) => m.kind === 'log' && m.message.includes('init stages'),
    );
    expect(stages).toEqual(
      expect.objectContaining({
        level: 'info',
        context: expect.objectContaining({
          uptimeBeforeInitMs: expect.any(Number),
          openMs: expect.any(Number),
          vecLoadMs: expect.any(Number),
          setupMs: expect.any(Number),
          initMs: expect.any(Number),
        }),
      }),
    );
    expect(posted.indexOf(stages ?? posted[0])).toBeLessThan(
      posted.findIndex((m) => m.kind === 'ready'),
    );
  });

  it('does not start a request whose deadline passed while it waited', async () => {
    const { runtime, posted } = setup();
    runtime.handle(init);
    runtime.handle({ kind: 'chunks', id: 9, memoryId: 'm1', budgetMs: 0 });
    await flush();
    expect(posted).toContainEqual({
      kind: 'error',
      id: 9,
      message: 'request deadline passed before it started',
    });
    expect(posted.some((m) => m.kind === 'result')).toBe(false);
  });

  it('deducts transit, rejects expired transit before SQL, and tolerates clock steps and legacy messages', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(10_000);
    const searchSymbols = jest
      .spyOn(CodeSymbolStore.prototype, 'searchSymbols')
      .mockResolvedValue({ hits: [], bm25Only: true });
    try {
      const { runtime, posted, state } = setup();
      runtime.handle(init);
      const before = performance.now();
      runtime.handle({
        kind: 'symbols',
        id: 1,
        query: 'a',
        topK: 1,
        budgetMs: 100,
        sentAtMs: 9_960,
      });
      expect(searchSymbols.mock.calls[0][3]).toBeGreaterThanOrEqual(
        before + 60,
      );
      expect(searchSymbols.mock.calls[0][3]).toBeLessThanOrEqual(
        performance.now() + 60,
      );
      const pragmaCount = state.pragmas.length;
      runtime.handle({
        kind: 'chunks',
        id: 2,
        memoryId: 'm1',
        budgetMs: 100,
        sentAtMs: 9_800,
      });
      expect(posted).toContainEqual({
        kind: 'error',
        id: 2,
        message: 'request deadline passed before it started',
      });
      expect(state.pragmas).toHaveLength(pragmaCount);
      runtime.handle({
        kind: 'symbols',
        id: 3,
        query: 'b',
        topK: 1,
        budgetMs: 100,
        sentAtMs: 10_050,
      });
      runtime.handle({
        kind: 'symbols',
        id: 4,
        query: 'c',
        topK: 1,
        budgetMs: 100,
      });
      expect(searchSymbols.mock.calls[1][3]).toBeGreaterThanOrEqual(
        before + 100,
      );
      expect(searchSymbols.mock.calls[2][3]).toBeGreaterThanOrEqual(
        before + 100,
      );
    } finally {
      now.mockRestore();
      searchSymbols.mockRestore();
    }
  });

  it('passes the request deadline to the symbol search', async () => {
    const searchSymbols = jest
      .spyOn(CodeSymbolStore.prototype, 'searchSymbols')
      .mockResolvedValue({ hits: [], bm25Only: true });
    try {
      const { runtime, posted } = setup();
      runtime.handle(init);
      const before = performance.now();
      runtime.handle({
        kind: 'symbols',
        id: 3,
        query: 'Foo',
        topK: 5,
        workspaceRoot: '/work',
        budgetMs: 4_500,
      });
      await flush();
      expect(searchSymbols).toHaveBeenCalledWith(
        'Foo',
        5,
        '/work',
        expect.any(Number),
      );
      const deadlineMs = searchSymbols.mock.calls[0][3];
      expect(deadlineMs).toBeGreaterThanOrEqual(before + 4_500);
      expect(deadlineMs).toBeLessThanOrEqual(performance.now() + 4_500);
      expect(resultFor(posted, 3)).toEqual({ hits: [], bm25Only: true });
    } finally {
      searchSymbols.mockRestore();
    }
  });

  it('answers chunk lookups with rows the host schema accepts', async () => {
    const { runtime, posted } = setup();
    runtime.handle(init);
    runtime.handle({ kind: 'chunks', id: 1, memoryId: 'm1' });
    await flush();
    const parsed = searchWorkerResultSchemas.chunks.parse(resultFor(posted, 1));
    expect(parsed).toEqual([
      {
        id: 'c1',
        memoryId: 'm1',
        ord: 0,
        text: 'chunk one',
        tokenCount: 2,
        createdAt: 1,
      },
    ]);
  });

  it('serves fresh memory results after another connection commits (data_version)', async () => {
    const { runtime, posted, state } = setup();
    runtime.handle(init);
    runtime.handle({
      kind: 'memory',
      id: 1,
      query: 'alpha',
      topK: 3,
      workspaceRoot: '/work',
    });
    await flush();
    const first = searchWorkerResultSchemas.memory.parse(resultFor(posted, 1));
    expect(first.hits.map((hit) => hit.chunk.text)).toEqual(['alpha one']);

    // Same query, no commit elsewhere: the LRU answers.
    state.chunkTexts = ['alpha two'];
    runtime.handle({
      kind: 'memory',
      id: 2,
      query: 'alpha',
      topK: 3,
      workspaceRoot: '/work',
    });
    await flush();
    const cached = searchWorkerResultSchemas.memory.parse(resultFor(posted, 2));
    expect(cached.hits.map((hit) => hit.chunk.text)).toEqual(['alpha one']);

    // The main process committed: the cache is dropped.
    state.dataVersion = 2;
    runtime.handle({
      kind: 'memory',
      id: 3,
      query: 'alpha',
      topK: 3,
      workspaceRoot: '/work',
    });
    await flush();
    const fresh = searchWorkerResultSchemas.memory.parse(resultFor(posted, 3));
    expect(fresh.hits.map((hit) => hit.chunk.text)).toEqual(['alpha two']);
    expect(state.writes).toEqual([]);
  });
});

const graphParams = (workspaceRoot: string | undefined) => ({
  workspaceRoot,
  tiers: null,
  kinds: null,
  pinnedOnly: false,
  sessionId: null,
  createdFrom: null,
  createdTo: null,
  maxNodes: 50,
  edgeKinds: ['subject' as const],
  k: 1,
  minSimilarity: 0.75,
});

describe('SearchWorkerRuntime memory partition forwarding', () => {
  afterEach(() => jest.restoreAllMocks());

  const partitions: ReadonlyArray<[string, MemoryPartition]> = [
    ['unowned with a root', { kind: 'unowned', root: '/work' }],
    [
      'unowned with an old worktree root',
      { kind: 'unowned', root: '/work', legacyRoot: '/wt' },
    ],
    ['unowned null root', { kind: 'unowned', root: null }],
    [
      'owned',
      { kind: 'owned', ownerBotId: FIXTURE_BOT_A, root: FIXTURE_ROOT_W1 },
    ],
    ['workspace', { kind: 'workspace', root: FIXTURE_ROOT_W1 }],
  ];

  it.each(partitions)(
    'forwards a %s partition to search, list and chunks',
    async (_name, partition) => {
      const search = jest.spyOn(MemorySearchService.prototype, 'searchRich');
      const list = jest.spyOn(MemoryStore.prototype, 'listAll');
      const chunks = jest.spyOn(MemoryStore.prototype, 'getChunks');
      const { runtime, posted } = setup();
      runtime.handle(init);
      runtime.handle({
        kind: 'memory',
        id: 1,
        query: 'alpha',
        topK: 3,
        workspaceRoot: '/work',
        partition,
      });
      runtime.handle({
        kind: 'list',
        id: 2,
        workspaceRoot: '/work',
        limit: 5,
        partition,
      });
      runtime.handle({ kind: 'chunks', id: 3, memoryId: 'm1', partition });
      await flush();
      expect(search).toHaveBeenCalledWith(
        'alpha',
        3,
        '/work',
        undefined,
        partition,
      );
      expect(list).toHaveBeenCalledWith('/work', undefined, 5, 0, partition);
      expect(chunks).toHaveBeenCalledWith('m1', partition);
      for (const id of [1, 2, 3])
        expect(() => resultFor(posted, id)).not.toThrow();
    },
  );

  it('rebuilds an unowned partition without a root as a MemoryPartition', async () => {
    const chunks = jest.spyOn(MemoryStore.prototype, 'getChunks');
    const { runtime } = setup();
    runtime.handle(init);
    runtime.handle({
      kind: 'chunks',
      id: 1,
      memoryId: 'm1',
      partition: { kind: 'unowned' },
    });
    await flush();
    const forwarded = chunks.mock.calls[0][1];
    expect(forwarded).toEqual({ kind: 'unowned', root: undefined });
    expect(forwarded !== undefined && 'root' in forwarded).toBe(true);
  });

  it('passes no partition when the query carries none', async () => {
    const search = jest.spyOn(MemorySearchService.prototype, 'searchRich');
    const list = jest.spyOn(MemoryStore.prototype, 'listAll');
    const chunks = jest.spyOn(MemoryStore.prototype, 'getChunks');
    const { runtime } = setup();
    runtime.handle(init);
    runtime.handle({
      kind: 'memory',
      id: 1,
      query: 'alpha',
      topK: 3,
      workspaceRoot: null,
    });
    runtime.handle({ kind: 'list', id: 2, workspaceRoot: '', limit: 5 });
    runtime.handle({ kind: 'chunks', id: 3, memoryId: 'm1' });
    await flush();
    expect(search).toHaveBeenCalledWith('alpha', 3, null, undefined, undefined);
    expect(list).toHaveBeenCalledWith('', undefined, 5, 0, undefined);
    expect(chunks).toHaveBeenCalledWith('m1', undefined);
  });
});

const fixtureLogger = {
  debug: jest.fn(),
  info: jest.fn(),
  warn: jest.fn(),
  error: jest.fn(),
} as unknown as Logger;

type DatabaseCtor = new (
  file: string,
  options: { readonly: boolean; fileMustExist: boolean },
) => SqliteDatabase;

/** A runtime on a real read-only connection; host embeds are answered with `queryVector`. */
function realRuntime(queryVector?: readonly number[]): {
  runtime: SearchWorkerRuntime;
  posted: SearchWorkerOutbound[];
} {
  const Database = require('better-sqlite3') as DatabaseCtor;
  const posted: SearchWorkerOutbound[] = [];
  const runtime: SearchWorkerRuntime = new SearchWorkerRuntime({
    post: (message) => {
      posted.push(message);
      if (message.kind === 'embed') {
        const vectors = message.texts.map(() => [...(queryVector ?? [])]);
        queueMicrotask(() =>
          runtime.handle({
            kind: 'embed-result',
            id: message.id,
            vectors,
            binding: message.binding,
          }),
        );
      }
    },
    openReadOnly: (dbPath) =>
      new Database(dbPath, { readonly: true, fileMustExist: true }),
  });
  return { runtime, posted };
}

async function resultOf(
  posted: SearchWorkerOutbound[],
  id: number,
): Promise<unknown> {
  for (let i = 0; i < 500; i++) {
    const reply = posted.find(
      (m) => (m.kind === 'result' || m.kind === 'error') && m.id === id,
    );
    if (reply?.kind === 'result') return reply.result;
    if (reply?.kind === 'error') throw new Error(reply.message);
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error(`no reply for request ${id}`);
}

describe('SearchWorkerRuntime bot partition isolation (real database)', () => {
  let fixture: MemoryOwnershipFixture;
  let corpus: OwnershipCorpus;
  let runtime: SearchWorkerRuntime;
  let posted: SearchWorkerOutbound[];
  let nextId = 1;

  beforeAll(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: fixtureLogger,
      prefix: 'ptah-worker-partition-',
    });
    corpus = fixture.seedOwnershipCorpus();
    ({ runtime, posted } = realRuntime());
    const lexicalInit: SearchWorkerInit = {
      ...init,
      kind: 'init',
      dbPath: fixture.dbPath,
    };
    runtime.handle(lexicalInit);
  });

  afterAll(async () => {
    await runtime.dispose();
    fixture.close();
  });

  const ask = async (query: Record<string, unknown>): Promise<unknown> => {
    const id = nextId++;
    runtime.handle({ ...query, id });
    return resultOf(posted, id);
  };

  const searchIds = async (
    workspaceRoot: string | null | undefined,
    partition?: MemoryPartition,
  ): Promise<string[]> => {
    const result = searchWorkerResultSchemas.memory.parse(
      await ask({
        kind: 'memory',
        query: FIXTURE_SHARED_TERM,
        topK: 20,
        ...(workspaceRoot === undefined ? {} : { workspaceRoot }),
        ...(partition ? { partition } : {}),
      }),
    );
    return [...new Set(result.hits.map((hit) => String(hit.memory.id)))].sort();
  };

  const listIds = async (
    workspaceRoot: string,
    partition?: MemoryPartition,
  ): Promise<string[]> =>
    searchWorkerResultSchemas.list
      .parse(
        await ask({
          kind: 'list',
          workspaceRoot,
          limit: 50,
          ...(partition ? { partition } : {}),
        }),
      )
      .memories.map((m) => m.id)
      .sort();

  const graphIds = async (
    workspaceRoot: string | undefined,
    partition?: MemoryPartition,
  ): Promise<string[]> =>
    searchWorkerResultSchemas.graph
      .parse(
        await ask({
          kind: 'graph',
          params: graphParams(workspaceRoot),
          ...(partition ? { partition } : {}),
        }),
      )
      .nodes.map((n) => n.id)
      .sort();

  const chunkIds = async (
    memory: string,
    partition?: MemoryPartition,
  ): Promise<string[]> =>
    searchWorkerResultSchemas.chunks
      .parse(
        await ask({
          kind: 'chunks',
          memoryId: memory,
          ...(partition ? { partition } : {}),
        }),
      )
      .map((c) => c.id);

  it('returns only the bot partition rows for search, list, graph and chunks', async () => {
    const { memories, chunks, partitions } = corpus;
    expect(await searchIds(FIXTURE_ROOT_W1, partitions.aW1)).toEqual([
      memories.aW1,
    ]);
    expect(await listIds(FIXTURE_ROOT_W1, partitions.aW1)).toEqual([
      memories.aW1,
    ]);
    expect(await graphIds(FIXTURE_ROOT_W1, partitions.aW1)).toEqual([
      memories.aW1,
    ]);
    expect(await chunkIds(memories.aW1, partitions.aW1)).toEqual([chunks.aW1]);

    expect(await searchIds(FIXTURE_ROOT_W1, partitions.aW2)).toEqual([
      memories.aW2,
    ]);
    expect(await listIds(FIXTURE_ROOT_W1, partitions.aW2)).toEqual([
      memories.aW2,
    ]);
    expect(await graphIds(FIXTURE_ROOT_W1, partitions.aW2)).toEqual([
      memories.aW2,
    ]);
    // Another partition's id reads as missing.
    expect(await chunkIds(memories.aW1, partitions.aW2)).toEqual([]);
    expect(await chunkIds(memories.cW1, partitions.aW1)).toEqual([]);
  });

  it('keeps the ordinary behaviour without a partition: no owned rows', async () => {
    const { memories, chunks } = corpus;
    expect(await searchIds(FIXTURE_ROOT_W1)).toEqual([memories.cW1]);
    expect(await listIds(FIXTURE_ROOT_W1)).toEqual([memories.cW1]);
    expect(await graphIds(FIXTURE_ROOT_W1)).toEqual([memories.cW1]);
    expect(await chunkIds(memories.cW1)).toEqual([chunks.cW1]);
    expect(await chunkIds(memories.aW1)).toEqual([]);
    const all = await searchIds(undefined);
    expect(all).toEqual(
      [
        memories.cW1,
        memories.ordinaryW2,
        memories.ordinaryNullRoot,
        memories.ordinaryEmptyRoot,
      ].sort(),
    );
    expect(all).not.toContain(memories.aW1);
    expect(all).not.toContain(memories.aW2);
  });
});

(vecPath ? describe : describe.skip)(
  'SearchWorkerRuntime vector page fill (sqlite-vec)',
  () => {
    const DIMENSIONS = 768;
    const FOREIGN = 2_100;
    const ELIGIBLE = 10;
    const vectorAt = (x: number): Buffer => {
      const buffer = Buffer.alloc(DIMENSIONS * 4);
      buffer.writeFloatLE(x, 0);
      return buffer;
    };
    let fixture: MemoryOwnershipFixture;
    let eligibleIds: string[];

    beforeAll(async () => {
      fixture = await createMemoryOwnershipFixture({
        logger: fixtureLogger,
        prefix: 'ptah-worker-vector-fill-',
      });
      expect(fixture.connection.vecExtensionLoaded).toBe(true);
      expect(
        new VectorIndexSchemaService(fixture.db).ensure(
          localSpace({ dim: DIMENSIONS, modelId: init.embedderModelId }),
          'memory',
        ),
      ).not.toBeNull();
      fixture.seedBot(FIXTURE_BOT_A);
      const insertVector = fixture.db.prepare(
        'INSERT INTO memory_chunks_vec_1(rowid, embedding) VALUES (CAST(? AS INTEGER), ?)',
      );
      const rowidOf = fixture.db.prepare(
        'SELECT rowid FROM memory_chunks WHERE id = ?',
      );
      const seed = (memory: string, chunk: string, ord: number, x: number) => {
        fixture.seedChunk({
          id: chunk,
          memoryId: memory,
          text: `vector body ${chunk}`,
          ord,
        });
        const row = rowidOf.get(chunk) as { rowid: number | bigint };
        insertVector.run(BigInt(row.rowid), vectorAt(x));
      };
      fixture.db.transaction(() => {
        // Ordinary W1 rows, all closer to the query than any of bot A's rows.
        fixture.seedMemory({
          id: 'mem-foreign',
          workspaceRoot: FIXTURE_ROOT_W1,
        });
        for (let i = 0; i < FOREIGN; i++)
          seed('mem-foreign', `chunk-foreign-${i}`, i, 0.0001 * (i + 1));
        eligibleIds = [];
        for (let i = 0; i < ELIGIBLE; i++) {
          const id = `mem-a-${String(i).padStart(2, '0')}`;
          fixture.seedMemory({
            id,
            ownerBotId: FIXTURE_BOT_A,
            workspaceRoot: FIXTURE_ROOT_W1,
          });
          seed(id, `chunk-a-${i}`, 0, 5 + i);
          eligibleIds.push(id);
        }
      })();
    });

    afterAll(() => fixture.close());

    it('skips host inference while the registered namespace is pending', async () => {
      const { runtime, posted } = realRuntime(new Array(DIMENSIONS).fill(0));
      const update = fixture.db.prepare(
        "UPDATE embedding_index_meta SET schema_state=? WHERE kind='memory'",
      );
      update.run('pending');
      try {
        runtime.handle({
          ...init,
          dbPath: fixture.dbPath,
          embedderDim: DIMENSIONS,
          vecPath,
        });
        runtime.handle({
          kind: 'memory',
          id: 1,
          query: 'vector',
          topK: 1,
          workspaceRoot: FIXTURE_ROOT_W1,
        });
        const result = searchWorkerResultSchemas.memory.parse(
          await resultOf(posted, 1),
        );
        expect(posted).toContainEqual({ kind: 'ready', vecLoaded: true });
        expect(result.bm25Only).toBe(true);
        expect(posted.some((message) => message.kind === 'embed')).toBe(false);
      } finally {
        update.run('ready');
        await runtime.dispose();
      }
    });

    it('fills the page with the partition rows in distance order', async () => {
      const { runtime, posted } = realRuntime(new Array(DIMENSIONS).fill(0));
      runtime.handle({
        ...init,
        dbPath: fixture.dbPath,
        embedderDim: DIMENSIONS,
        vecPath,
      });
      runtime.handle({
        kind: 'memory',
        id: 1,
        query: 'nolexicalmatch',
        topK: ELIGIBLE,
        workspaceRoot: FIXTURE_ROOT_W1,
        partition: {
          kind: 'owned',
          ownerBotId: FIXTURE_BOT_A,
          root: FIXTURE_ROOT_W1,
        },
      });
      try {
        const result = searchWorkerResultSchemas.memory.parse(
          await resultOf(posted, 1),
        );
        expect(posted).toContainEqual({ kind: 'ready', vecLoaded: true });
        expect(posted).toContainEqual(
          expect.objectContaining({
            kind: 'embed',
            binding: expect.objectContaining({
              requestId: 1,
              inputType: 'query',
              route: expect.objectContaining({ dim: DIMENSIONS }),
            }),
            budgetMs: expect.any(Number),
          }),
        );
        expect(result.bm25Only).toBe(false);
        expect(result.hits.map((hit) => String(hit.memory.id))).toEqual(
          eligibleIds,
        );
      } finally {
        await runtime.dispose();
      }
    });
  },
);
