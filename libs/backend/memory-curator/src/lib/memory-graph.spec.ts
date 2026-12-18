import 'reflect-metadata';
import {
  VectorIndexReader,
  VectorIndexSchemaService,
} from '@ptah-extension/persistence-sqlite';
import { localSpace } from './scoped-vector-search';
import {
  adaptSqliteDatabase,
  requireSqliteOpener,
} from './retention/retention-sqlite.test-support';
import type { Logger } from '@ptah-extension/vscode-core';
import type { MemoryPartition } from '@ptah-extension/memory-contracts';
import type {
  SqliteDatabase,
  SqliteStatement,
} from '@ptah-extension/persistence-sqlite';
import { buildMemoryGraph, resolveMemoryGraphParams } from './memory-graph';
import {
  FIXTURE_BOT_A,
  FIXTURE_ROOT_W1,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
  type OwnershipCorpus,
} from './testing/memory-ownership.fixture';

const db = adaptSqliteDatabase(requireSqliteOpener().open(':memory:'));
db.exec(`CREATE TABLE memories (id TEXT, workspace_root TEXT, tier TEXT, kind TEXT, subject TEXT, content TEXT, salience REAL, hits INTEGER, pinned INTEGER, session_id TEXT, created_at INTEGER, last_used_at INTEGER, quarantined_at INTEGER, owner_bot_id TEXT);
CREATE TABLE memory_chunks (rowid INTEGER PRIMARY KEY, memory_id TEXT);
CREATE TABLE memory_chunks_vec (rowid INTEGER PRIMARY KEY, embedding BLOB);`);
function add(
  id: string,
  root: string | null,
  subject: string | null,
  session: string | null,
  created: number,
  pinned = 0,
): void {
  db.prepare(
    `INSERT INTO memories (id, workspace_root, tier, kind, subject, content,
       salience, hits, pinned, session_id, created_at, last_used_at,
       quarantined_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)`,
  ).run(
    id,
    root,
    'recall',
    'fact',
    subject,
    `content ${id}`,
    0.5,
    0,
    pinned,
    session,
    created,
    created,
  );
}
add('a', null, 'Topic', 's', 1);
db.prepare('UPDATE memories SET content = ? WHERE id = ?').run(
  'x'.repeat(200),
  'a',
);
add('b', '/work', ' topic ', 's', 2, 1);
add('c', '/work', 'TOPIC', 's', 3);
add('q', '/work', null, null, 4);
db.prepare('UPDATE memories SET quarantined_at = 1 WHERE id = ?').run('q');
const graph = (
  params: Parameters<typeof resolveMemoryGraphParams>[0] = {},
  semantic = false,
  deadlineMs?: number,
) =>
  buildMemoryGraph(db, {
    params: resolveMemoryGraphParams(params),
    semantic,
    deadlineMs,
  });

describe('memory graph', () => {
  function mockRegisteredSpaces(): void {
    jest
      .spyOn(VectorIndexReader.prototype, 'lookup')
      .mockImplementation((space, kind) => ({
        dim: space.dim,
        namespaceId: kind === 'code' ? 2 : 1,
        generation: 1,
        selectionRevision: 0,
      }));
    jest
      .spyOn(VectorIndexReader.prototype, 'withResolved')
      .mockImplementation((route, read) =>
        read({
          ...route,
          kind: route.namespaceId === 2 ? 'code' : 'memory',
          space: localSpace(),
          table:
            route.namespaceId === 2 ? 'code_symbols_vec' : 'memory_chunks_vec',
        }),
      );
  }
  beforeEach(mockRegisteredSpaces);
  afterEach(() => jest.restoreAllMocks());
  it('reports unavailable semantics for an empty replacement index', () => {
    expect(graph({}, true).semanticAvailable).toBe(false);
  });
  it('omits semantic edges when the pinned generation expires', () => {
    jest
      .spyOn(VectorIndexReader.prototype, 'withResolved')
      .mockReturnValueOnce(null);
    expect(graph({}, true).semanticAvailable).toBe(false);
  });
  afterAll(() => db.close());
  it('handles tri-state workspace scope, ordering, quarantine, and caps', () => {
    expect(graph().nodes.map((n) => n.id)).toEqual(['b', 'c', 'a']);
    expect(graph().nodes[2].preview).toHaveLength(160);
    expect(graph({ workspaceRoot: null }).nodes.map((n) => n.id)).toEqual([
      'a',
    ]);
    expect(graph({ workspaceRoot: '/work' }).nodes.map((n) => n.id)).toEqual([
      'b',
      'c',
    ]);
    expect(graph({ maxNodes: 1 }).totalMatching).toBe(3);
    expect(graph({ maxNodes: 1 }).capped).toBe(true);
    expect(graph({ maxNodes: 0.4 }).edgeCap).toBe(6);
    expect(
      resolveMemoryGraphParams({ maxNodes: 1500.9, k: 0.4 }).maxNodes,
    ).toBe(1500);
    expect(resolveMemoryGraphParams({ k: 0.4 }).k).toBe(1);
  });
  it('filters, chains, and keeps undirected edges unique per kind', () => {
    expect(graph({ tiers: [], kinds: [], edgeKinds: [] }).nodes).toHaveLength(
      3,
    );
    expect(graph({ pinnedOnly: true }).nodes.map((n) => n.id)).toEqual(['b']);
    expect(
      graph({ sessionId: 's', createdFrom: 2, createdTo: 2 }).nodes.map(
        (n) => n.id,
      ),
    ).toEqual(['b']);
    expect(graph({ tiers: ['core'] }).nodes).toHaveLength(0);
    expect(graph({ kinds: ['event'] }).nodes).toHaveLength(0);
    const result = graph({ edgeKinds: ['subject', 'session'] });
    expect(result.edges.filter((e) => e.kind === 'subject')).toHaveLength(2);
    expect(result.edges.filter((e) => e.kind === 'session')).toHaveLength(2);
    expect(result.edges.every((e) => e.source < e.target)).toBe(true);
    expect(
      new Set(result.edges.map((e) => `${e.kind}:${e.source}:${e.target}`))
        .size,
    ).toBe(result.edges.length);
    expect(result.semanticAvailable).toBe(false);
  });
  it('computes cosine from 768-dimensional BLOBs and ranks semantic edges first', () => {
    const embedding = (x: number, y: number): Buffer => {
      const buffer = Buffer.alloc(768 * 4);
      buffer.writeFloatLE(x, 0);
      buffer.writeFloatLE(y, 4);
      return buffer;
    };
    for (const [rowid, id, vector] of [
      [1, 'a', embedding(1, 0)],
      [2, 'b', embedding(1, 0)],
      [3, 'c', embedding(0, 1)],
    ] as const) {
      db.prepare('INSERT INTO memory_chunks VALUES (?, ?)').run(rowid, id);
      db.prepare('INSERT INTO memory_chunks_vec VALUES (?, ?)').run(
        rowid,
        vector,
      );
    }
    const result = graph({ minSimilarity: 0.75, k: 1 }, true);
    expect(result.semanticAvailable).toBe(true);
    expect(result.edges[0]).toEqual({
      source: 'a',
      target: 'b',
      kind: 'semantic',
      weight: 1,
    });
    expect(result.edges.filter((e) => e.kind === 'semantic')).toHaveLength(1);
  });
  it('keeps the chain edges when semantic edges fill the cap', () => {
    const embedding = Buffer.alloc(768 * 4);
    embedding.writeFloatLE(1, 0);
    for (let i = 0; i < 13; i++) {
      const id = `extra-${i}`;
      add(id, '/work', 'Topic', 's', i + 10);
      db.prepare('INSERT INTO memory_chunks VALUES (?, ?)').run(i + 4, id);
      db.prepare('INSERT INTO memory_chunks_vec VALUES (?, ?)').run(
        i + 4,
        embedding,
      );
    }
    const result = graph({ maxNodes: 16, k: 32 }, true);
    const count = (kind: string) =>
      result.edges.filter((e) => e.kind === kind).length;
    expect(result.edgeCap).toBe(96);
    expect(result.edges).toHaveLength(96);
    expect(count('subject')).toBe(15);
    expect(count('session')).toBe(15);
    expect(count('semantic')).toBe(66);
    const weights = result.edges
      .filter((e) => e.kind === 'semantic')
      .map((e) => e.weight);
    expect([...weights].sort((a, b) => b - a)).toEqual(weights);
    expect(result.edges[0].kind).toBe('semantic');
  });
  it('averages the chunk vectors of one memory and skips a malformed blob', () => {
    const local = adaptSqliteDatabase(requireSqliteOpener().open(':memory:'));
    local.exec(`CREATE TABLE memories (id TEXT, workspace_root TEXT, tier TEXT, kind TEXT, subject TEXT, content TEXT, salience REAL, hits INTEGER, pinned INTEGER, session_id TEXT, created_at INTEGER, last_used_at INTEGER, quarantined_at INTEGER, owner_bot_id TEXT);
CREATE TABLE memory_chunks (rowid INTEGER PRIMARY KEY, memory_id TEXT);
CREATE TABLE memory_chunks_vec (rowid INTEGER PRIMARY KEY, embedding BLOB);`);
    const vec = (x: number, y: number): Buffer => {
      const buffer = Buffer.alloc(768 * 4);
      buffer.writeFloatLE(x, 0);
      buffer.writeFloatLE(y, 4);
      return buffer;
    };
    const rows: [string, Buffer[]][] = [
      ['m1', [vec(1, 0), vec(0, 1)]],
      ['m2', [vec(Math.SQRT1_2, Math.SQRT1_2)]],
      ['m3', [vec(1, 0), Buffer.alloc(8)]],
      ['m4', []],
    ];
    let rowid = 1;
    for (const [id, vectors] of rows) {
      local
        .prepare(
          `INSERT INTO memories (id, workspace_root, tier, kind, subject, content,
             salience, hits, pinned, session_id, created_at, last_used_at,
             quarantined_at)
           VALUES (?, NULL, ?, ?, NULL, ?, 0.5, 0, 0, NULL, 1, 1, NULL)`,
        )
        .run(id, 'recall', 'fact', id);
      for (const vector of vectors) {
        local.prepare('INSERT INTO memory_chunks VALUES (?, ?)').run(rowid, id);
        local
          .prepare('INSERT INTO memory_chunks_vec VALUES (?, ?)')
          .run(rowid, vector);
        rowid++;
      }
    }
    const reasons: string[] = [];
    const result = buildMemoryGraph(local, {
      params: resolveMemoryGraphParams({ minSimilarity: 0.5, k: 8 }),
      semantic: true,
      onSemanticUnavailable: (reason) => reasons.push(reason),
    });
    local.close();
    const weightOf = (a: string, b: string) =>
      result.edges.find((e) => e.source === a && e.target === b)?.weight;
    expect(weightOf('m1', 'm2')).toBeCloseTo(1, 5);
    expect(weightOf('m1', 'm3')).toBeCloseTo(Math.SQRT1_2, 5);
    expect(weightOf('m2', 'm3')).toBeCloseTo(Math.SQRT1_2, 5);
    expect(
      result.edges.some((e) => e.source === 'm4' || e.target === 'm4'),
    ).toBe(false);
    expect(result.semanticAvailable).toBe(true);
    expect(reasons).toEqual([]);
  });
  it('reports vec as available when semantic edges are not requested', () => {
    expect(graph({ edgeKinds: ['subject'] }, true).semanticAvailable).toBe(
      true,
    );
    expect(
      graph({ edgeKinds: ['subject'] }, true).edges.every(
        (e) => e.kind === 'subject',
      ),
    ).toBe(true);
  });
  it('reports the reason when the semantic step does not finish', () => {
    const reasons: string[] = [];
    const result = buildMemoryGraph(db, {
      params: resolveMemoryGraphParams({}),
      semantic: true,
      deadlineMs: -1,
      onSemanticUnavailable: (reason) => reasons.push(reason),
    });
    expect(result.semanticAvailable).toBe(false);
    expect(result.edges.some((e) => e.kind === 'semantic')).toBe(false);
    expect(result.edges.some((e) => e.kind === 'subject')).toBe(true);
    expect(reasons).toHaveLength(1);
  });
  it('degrades semantic when vec table is unavailable or deadline passes', () => {
    expect(graph({}, true, -1).semanticAvailable).toBe(false);
    db.exec('DROP TABLE memory_chunks_vec');
    expect(graph({}, true).semanticAvailable).toBe(false);
  });
});

function makeLogger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

/** Wraps a database and records the parameters of every `iterate` call. */
function recordIterate(
  inner: SqliteDatabase,
  calls: unknown[][],
): SqliteDatabase {
  return {
    exec: (sql) => inner.exec(sql),
    prepare: (sql): SqliteStatement => {
      const statement = inner.prepare(sql);
      return {
        run: (...params: unknown[]) => statement.run(...params),
        get: (...params: unknown[]) => statement.get(...params),
        all: (...params: unknown[]) => statement.all(...params),
        iterate: (...params: unknown[]) => {
          calls.push(params);
          return statement.iterate(...params);
        },
      };
    },
    pragma: (pragma, options) => inner.pragma(pragma, options),
    close: () => undefined,
    open: inner.open,
    inTransaction: inner.inTransaction,
    transaction: (fn) => inner.transaction(fn),
  };
}

describe('memory graph partitions on the ownership fixture', () => {
  let fixture: MemoryOwnershipFixture;
  let corpus: OwnershipCorpus;

  beforeAll(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-graph-',
    });
    corpus = fixture.seedOwnershipCorpus();
  });

  afterAll(() => fixture.close());

  const run = (
    partition: MemoryPartition | undefined,
    params: Parameters<typeof resolveMemoryGraphParams>[0] = {},
    database: SqliteDatabase = fixture.db,
    semantic = false,
  ) =>
    buildMemoryGraph(database, {
      params: resolveMemoryGraphParams(params),
      semantic,
      partition,
    });
  const nodeIds = (result: ReturnType<typeof run>): string[] =>
    result.nodes.map((n) => n.id).sort();
  const ids = (...keys: Array<keyof OwnershipCorpus['memories']>): string[] =>
    keys.map((k) => corpus.memories[k]).sort();

  it('gives each partition only its own non-quarantined rows', () => {
    const cases: Array<[MemoryPartition, string[]]> = [
      [corpus.partitions.aW1, ids('aW1')],
      [corpus.partitions.aW2, ids('aW2')],
      [corpus.partitions.cW1, ids('cW1')],
      [
        { kind: 'unowned', root: undefined },
        ids('cW1', 'ordinaryW2', 'ordinaryNullRoot', 'ordinaryEmptyRoot'),
      ],
      [{ kind: 'unowned', root: FIXTURE_ROOT_W1 }, ids('cW1')],
      [{ kind: 'unowned', root: '' }, ids('ordinaryEmptyRoot')],
      [{ kind: 'unowned', root: null }, ids('ordinaryNullRoot')],
    ];
    for (const [partition, expected] of cases) {
      const result = run(partition);
      expect(nodeIds(result)).toEqual(expected);
      expect(result.totalMatching).toBe(expected.length);
    }
  });

  it('uses the unowned partition of params.workspaceRoot when none is given', () => {
    expect(nodeIds(run(undefined))).toEqual(
      ids('cW1', 'ordinaryW2', 'ordinaryNullRoot', 'ordinaryEmptyRoot'),
    );
    expect(nodeIds(run(undefined, { workspaceRoot: FIXTURE_ROOT_W1 }))).toEqual(
      ids('cW1'),
    );
    expect(nodeIds(run(undefined, { workspaceRoot: null }))).toEqual(
      ids('ordinaryNullRoot'),
    );
  });

  it('ignores params.workspaceRoot when a partition is given', () => {
    expect(
      nodeIds(
        run(corpus.partitions.aW1, { workspaceRoot: '/fixture/elsewhere' }),
      ),
    ).toEqual(ids('aW1'));
  });

  it('filters both COUNT and LIMIT by the partition', () => {
    const ordinary = run({ kind: 'unowned', root: undefined }, { maxNodes: 1 });
    expect(ordinary.totalMatching).toBe(4);
    expect(ordinary.capped).toBe(true);
    expect(ordinary.nodes).toHaveLength(1);
    expect(
      ids('cW1', 'ordinaryW2', 'ordinaryNullRoot', 'ordinaryEmptyRoot'),
    ).toContain(ordinary.nodes[0].id);
    const owned = run(corpus.partitions.aW1, { maxNodes: 1 });
    expect(owned.totalMatching).toBe(1);
    expect(owned.capped).toBe(false);
    expect(owned.nodes.map((n) => n.id)).toEqual(ids('aW1'));
  });

  it('builds subject and session chains inside the partition only', () => {
    const shared = { subject: 'Shared topic', sessionId: 'graph-shared' };
    fixture.seedMemory({
      id: 'graph-owned',
      ownerBotId: FIXTURE_BOT_A,
      workspaceRoot: FIXTURE_ROOT_W1,
      ...shared,
    });
    fixture.seedMemory({
      id: 'graph-unowned-1',
      workspaceRoot: FIXTURE_ROOT_W1,
      ...shared,
    });
    fixture.seedMemory({
      id: 'graph-unowned-2',
      workspaceRoot: FIXTURE_ROOT_W1,
      ...shared,
    });
    const params = { sessionId: 'graph-shared' };
    const owned = run(corpus.partitions.aW1, params);
    expect(nodeIds(owned)).toEqual(['graph-owned']);
    expect(owned.edges).toEqual([]);
    const ordinary = run({ kind: 'unowned', root: FIXTURE_ROOT_W1 }, params);
    expect(nodeIds(ordinary)).toEqual(['graph-unowned-1', 'graph-unowned-2']);
    expect(ordinary.edges.map((e) => [e.kind, e.source, e.target])).toEqual(
      expect.arrayContaining([
        ['subject', 'graph-unowned-1', 'graph-unowned-2'],
        ['session', 'graph-unowned-1', 'graph-unowned-2'],
      ]),
    );
    expect(
      ordinary.edges.some(
        (e) => e.source === 'graph-owned' || e.target === 'graph-owned',
      ),
    ).toBe(false);
  });

  it('reads chunk vectors for the partition node ids only', () => {
    if (!fixture.connection.vecExtensionLoaded) {
      // The fixture store has no sqlite-vec under this Node ABI: the vector
      // read cannot run, so there is nothing to observe.
      return;
    }
    new VectorIndexSchemaService(fixture.db).ensure(localSpace(), 'memory');
    const vector = Buffer.alloc(768 * 4);
    vector.writeFloatLE(1, 0);
    for (const chunkId of Object.values(corpus.chunks)) {
      const row = fixture.db
        .prepare('SELECT rowid FROM memory_chunks WHERE id = ?')
        .get(chunkId) as { rowid: number | bigint };
      fixture.db
        .prepare(
          'INSERT INTO memory_chunks_vec_1(rowid, embedding) VALUES (CAST(? AS INTEGER), ?)',
        )
        .run(BigInt(row.rowid), vector);
    }
    const calls: unknown[][] = [];
    const result = run(
      corpus.partitions.aW1,
      { edgeKinds: ['semantic'] },
      recordIterate(fixture.db, calls),
      true,
    );
    expect(result.semanticAvailable).toBe(true);
    expect(calls.length).toBeGreaterThan(0);
    // The earlier chain test added 'graph-owned' to this partition.
    expect(nodeIds(result)).toEqual(
      [corpus.memories.aW1, 'graph-owned'].sort(),
    );
    expect([...calls.flat()].sort()).toEqual(nodeIds(result));
  });
});
