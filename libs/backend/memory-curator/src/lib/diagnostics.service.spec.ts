import 'reflect-metadata';
import {
  VectorIndexReader,
  VectorIndexSchemaService,
} from '@ptah-extension/persistence-sqlite';
import { localSpace } from './scoped-vector-search';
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
    .spyOn(VectorIndexReader.prototype, 'resolve')
    .mockImplementation((route) => ({
      ...route,
      kind: route.namespaceId === 2 ? 'code' : 'memory',
      space: localSpace(),
      table: route.namespaceId === 2 ? 'code_symbols_vec' : 'memory_chunks_vec',
    }));
}
afterEach(() => jest.restoreAllMocks());
import type { Logger } from '@ptah-extension/vscode-core';
import type { IWorkspaceProvider } from '@ptah-extension/platform-core';
import type {
  SqliteConnectionService,
  SqliteDatabase,
  VecStatusService,
} from '@ptah-extension/persistence-sqlite';
import type { MemoryStorageHealthDto } from '@ptah-extension/shared';
import { MemoryDiagnosticsService } from './diagnostics.service';
import type { MemoryCuratorService } from './memory-curator.service';
import type { MemoryRetentionService } from './retention/memory-retention.service';
import {
  FIXTURE_BOT_A,
  createMemoryOwnershipFixture,
  type MemoryOwnershipFixture,
} from './testing/memory-ownership.fixture';

const STORAGE_HEALTH: MemoryStorageHealthDto = {
  dbBytes: 4096,
  reclaimableBytes: 1024,
  autoVacuumIncremental: true,
  observations: {
    pendingRows: 2,
    pendingBytes: 256,
    oldestPendingAt: 1700000000000,
    pendingSessions: 1,
    stuckEligibleRows: 1,
    processedRows: 10,
    processedBytesEstimate: 1280,
    measuredAt: 1700000001000,
    quarantineLedgerRows: 3,
    bootScanFailuresPending: 0,
    bootScanFailuresGivenUp: 0,
  },
  retention: {
    healthVerdict: 'healthy',
    enabled: true,
    processedDays: 30,
    stuckDays: 7,
    lastRun: null,
    lastCompletedAt: null,
    nextDueAt: null,
    lastSkippedAt: null,
    lastSkipReason: null,
  },
  memoryLifecycle: {
    enabled: true,
    archiveAfterDays: 30,
    deleteAfterDays: 60,
    maxPerWorkspace: 25_000,
    lastNote: null,
    preview: null,
  },
};

function makeRetention(
  storage: MemoryStorageHealthDto = STORAGE_HEALTH,
): MemoryRetentionService {
  return {
    storageHealth: jest.fn(() => storage),
  } as unknown as MemoryRetentionService;
}

function makeVecStatus(available: boolean): VecStatusService {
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

function makeLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

interface TableCounts {
  memories: number;
  memory_chunks: number;
  memory_chunks_vec: number;
  memory_chunks_fts: number;
  code_symbols: number;
  code_symbols_vec: number;
  memory_chunks_owned: number;
  memory_chunks_owned_fts: number;
}

function resolveTableCount(table: string, sql: string, c: TableCounts): number {
  if (table === 'memory_chunks' && sql.includes('IS NOT NULL')) {
    return c.memory_chunks_owned;
  }
  switch (table) {
    case 'memory_chunks_owned_fts_docsize':
      return c.memory_chunks_owned_fts;
    case 'memory_chunks_fts':
    case 'memory_chunks_fts_docsize':
      return c.memory_chunks_fts ?? 0;
    case 'memory_chunks_vec':
    case 'memory_chunks_vec_rowids':
      return c.memory_chunks_vec ?? 0;
    case 'code_symbols_vec':
    case 'code_symbols_vec_rowids':
      return c.code_symbols_vec ?? 0;
    default:
      return c[table as keyof TableCounts] ?? 0;
  }
}

function makeSqlite(
  counts: Partial<TableCounts>,
  vecLoaded = true,
  throwOn: readonly string[] = [],
): SqliteConnectionService {
  mockRegisteredSpaces();
  const c: TableCounts = {
    memories: 0,
    memory_chunks: 0,
    memory_chunks_vec: 0,
    memory_chunks_fts: 0,
    code_symbols: 0,
    code_symbols_vec: 0,
    memory_chunks_owned: 0,
    memory_chunks_owned_fts: 0,
    ...counts,
  };
  const throwSet = new Set(throwOn);
  const db = {
    transaction: (fn: () => unknown) => fn,
    prepare: jest.fn((sql: string) => ({
      get: jest.fn(() => {
        const match = /FROM (\w+)/.exec(sql);
        if (!match) return { n: 0 };
        if (match[1] === 'code_vector_keys') return { n: c.code_symbols_vec };
        if (match[1] === 'embedding_index_jobs') return { stage: 'ready' };
        const t = match[1];
        if (throwSet.has(t)) {
          throw new Error(`no such column: T.chunk_id (${t})`);
        }
        return { n: resolveTableCount(t, sql, c) };
      }),
    })),
  } as unknown as SqliteDatabase;
  return {
    db,
    vecExtensionLoaded: vecLoaded,
  } as unknown as SqliteConnectionService;
}

function makeWorkspace(): IWorkspaceProvider {
  const cfg: Record<string, unknown> = {
    'memory.triggers.idleMs': 600000,
    'memory.triggers.turnThreshold': 20,
    'memory.triggers.bootScan': true,
  };
  return {
    getConfiguration: jest.fn(
      (_section: string, key: string, def: unknown) => cfg[key] ?? def,
    ),
    setConfiguration: jest.fn().mockResolvedValue(undefined),
    getWorkspaceRoot: jest.fn(() => '/ws'),
    getWorkspaceFolders: jest.fn(() => ['/ws']),
    onDidChangeConfiguration: jest.fn(),
    onDidChangeWorkspaceFolders: jest.fn(),
  } as unknown as IWorkspaceProvider;
}

function makeCurator(
  lastAt: number | null = null,
  events: unknown[] = [],
): MemoryCuratorService {
  return {
    lastRunInfo: jest.fn(() => ({
      at: lastAt,
      stats: lastAt
        ? { extracted: 3, merged: 1, created: 2, skipped: 0 }
        : null,
    })),
    recentEvents: jest.fn(() => events),
    pushEvent: jest.fn(),
    curate: jest.fn(),
  } as unknown as MemoryCuratorService;
}

describe('MemoryDiagnosticsService', () => {
  it('returns last-run details from the curator', async () => {
    const t = 1700000000000;
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite({}),
      makeCurator(t, [{ kind: 'curator-run', timestamp: t }]),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');
    expect(snap.lastRunAt).toBe(t);
    expect(snap.lastRunStats).toEqual({
      extracted: 3,
      merged: 1,
      created: 2,
      skipped: 0,
    });
    expect(snap.recentEvents).toHaveLength(1);
    expect(snap.triggers.idleMs).toBe(600000);
  });

  it('returns the storage health object from the retention service unchanged', async () => {
    const storage = { ...STORAGE_HEALTH, dbBytes: 8192 };
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite({}),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(storage),
    );

    const snap = await service.getSnapshot('/ws');

    expect(snap.storage).toBe(storage);
  });

  it('reports coherent when all paired counts match', async () => {
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite({
        memories: 5,
        memory_chunks: 12,
        memory_chunks_vec: 12,
        memory_chunks_fts: 12,
        code_symbols: 50,
        code_symbols_vec: 50,
      }),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');
    expect(snap.dbHealth.coherent).toBe(true);
    expect(snap.dbHealth.mismatches).toEqual([]);
  });

  it('detects code_symbols/code_symbols_vec MISMATCH (TASK_2026_125 regression)', async () => {
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite({
        memories: 5,
        memory_chunks: 12,
        memory_chunks_vec: 12,
        memory_chunks_fts: 12,
        code_symbols: 50,
        code_symbols_vec: 49,
      }),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');
    expect(snap.dbHealth.coherent).toBe(false);
    expect(snap.dbHealth.mismatches).toContain('code_symbols/code_symbols_vec');
  });

  it('survives a throwing fts count without zeroing other counts or reporting a false mismatch', async () => {
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite(
        {
          memories: 5,
          memory_chunks: 4231,
          memory_chunks_vec: 4231,
          memory_chunks_fts: 4231,
          code_symbols: 50,
          code_symbols_vec: 50,
        },
        true,
        ['memory_chunks_fts_docsize'],
      ),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');

    expect(snap.dbHealth.memories).toBe(5);
    expect(snap.dbHealth.memory_chunks).toBe(4231);
    expect(snap.dbHealth.memory_chunks_vec).toBe(4231);
    expect(snap.dbHealth.code_symbols).toBe(50);
    expect(snap.dbHealth.code_symbols_vec).toBe(50);
    expect(snap.dbHealth.memory_chunks_fts).toBe(0);
    expect(snap.dbHealth.mismatches).not.toContain(
      'memory_chunks/memory_chunks_fts',
    );
    expect(snap.dbHealth.coherent).toBe(true);
    expect(snap.dbHealth.countErrors).toBeDefined();
    expect(snap.dbHealth.countErrors?.[0]).toContain(
      'memory_chunks_fts_docsize',
    );
  });

  it('falls back to vec rowid shadow tables when the vec count throws', async () => {
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite(
        {
          memories: 5,
          memory_chunks: 12,
          memory_chunks_vec: 12,
          memory_chunks_fts: 12,
          code_symbols: 50,
          code_symbols_vec: 50,
        },
        true,
        ['memory_chunks_vec', 'code_symbols_vec'],
      ),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');

    expect(snap.dbHealth.memory_chunks_vec).toBe(12);
    expect(snap.dbHealth.code_symbols_vec).toBe(50);
    expect(snap.dbHealth.coherent).toBe(true);
    expect(snap.dbHealth.countErrors).toBeUndefined();
  });

  it('skips vec mismatch checks when sqlite-vec is not loaded', async () => {
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite(
        {
          memories: 5,
          memory_chunks: 12,
          memory_chunks_fts: 12,
          code_symbols: 50,
        },
        false,
      ),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(false),
      makeRetention(),
    );
    const snap = await service.getSnapshot('/ws');
    expect(snap.dbHealth.coherent).toBe(true);
    expect(snap.dbHealth.memory_chunks_vec).toBe(0);
    expect(snap.dbHealth.code_symbols_vec).toBe(0);
  });
});

describe('MemoryDiagnosticsService with bot-owned memory (0088)', () => {
  let fixture: MemoryOwnershipFixture;
  const OWNED_TEXT = 'privatebotsecret owned chunk text';

  beforeEach(async () => {
    fixture = await createMemoryOwnershipFixture({
      logger: makeLogger(),
      prefix: 'ptah-memory-diagnostics-',
    });
    fixture.seedMemory({ id: 'mem-ordinary', workspaceRoot: '/ws' });
    fixture.seedChunk({
      id: 'chunk-o1',
      memoryId: 'mem-ordinary',
      text: 'one',
    });
    fixture.seedChunk({
      id: 'chunk-o2',
      memoryId: 'mem-ordinary',
      text: 'two',
      ord: 1,
    });
  });

  afterEach(() => {
    fixture.close();
  });

  function makeService(): MemoryDiagnosticsService {
    return new MemoryDiagnosticsService(
      makeLogger(),
      fixture.connection,
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(false),
      makeRetention(),
    );
  }

  function seedOwned(): void {
    fixture.seedBot(FIXTURE_BOT_A);
    fixture.seedMemory({
      id: 'mem-owned',
      ownerBotId: FIXTURE_BOT_A,
      workspaceRoot: '/ws',
      subject: 'privatebotsubject',
      content: OWNED_TEXT,
    });
    fixture.seedChunk({
      id: 'chunk-b1',
      memoryId: 'mem-owned',
      text: OWNED_TEXT,
    });
    fixture.seedChunk({
      id: 'chunk-b2',
      memoryId: 'mem-owned',
      text: OWNED_TEXT,
      ord: 1,
    });
  }

  function ownedFtsRows(): number {
    const row = fixture.db
      .prepare('SELECT COUNT(*) AS n FROM memory_chunks_owned_fts_docsize')
      .get() as { n: number };
    return row.n;
  }

  it('counts shared keys once and detects orphan and missing vectors even at equal counts', async () => {
    const db = fixture.db;
    const handle = new VectorIndexSchemaService(db).ensure(
      localSpace(),
      'code',
    );
    if (!handle) throw new Error('Missing handle');
    const service = new MemoryDiagnosticsService(
      makeLogger(),
      fixture.connection,
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    );
    expect((await service.getSnapshot()).dbHealth.rebuilding).toContain('code');
    db.prepare(
      "INSERT INTO embedding_index_jobs(namespace_id,scope,selection_revision,generation,stage,updated_at) VALUES(?,'*',0,1,'ready',1)",
    ).run(handle.namespaceId);
    for (const root of ['a', 'b'])
      db.prepare(
        `INSERT INTO code_symbols(id,workspace_root,file_path,kind,symbol_name,subject,text,text_hash,token_count,created_at,updated_at) VALUES (?,?,'x','function','f','f','same','hash',1,1,1)`,
      ).run(root, root);
    db.prepare(
      "INSERT INTO code_vector_keys(vector_id,namespace_id,text_hash) VALUES (1,?,'hash')",
    ).run(handle.namespaceId);
    const insert = db.prepare(
      `INSERT INTO ${handle.table}(rowid,embedding) VALUES (?,?)`,
    );
    insert.run(BigInt(1), Buffer.alloc(handle.dim * 4));
    const healthy = (await service.getSnapshot()).dbHealth;
    expect(healthy).toMatchObject({
      coherent: true,
      code_symbols: 2,
      code_symbols_vec: 1,
      codeDistinctHashes: 1,
      codeCoveredHashes: 1,
    });
    db.exec(`DELETE FROM ${handle.table} WHERE rowid=1`);
    expect((await service.getSnapshot()).dbHealth.coherent).toBe(false);
    insert.run(BigInt(2), Buffer.alloc(handle.dim * 4));
    expect((await service.getSnapshot()).dbHealth.mismatches).toContain(
      'code_symbols/code_symbols_vec',
    );
  });
  it('keeps every public count and coherent unchanged when owned rows are added', async () => {
    const before = (await makeService().getSnapshot('/ws')).dbHealth;
    expect(before).toEqual(
      expect.objectContaining({
        memories: 1,
        memory_chunks: 2,
        memory_chunks_fts: 2,
        coherent: true,
        mismatches: [],
      }),
    );

    seedOwned();
    expect(ownedFtsRows()).toBe(2);
    const after = (await makeService().getSnapshot('/ws')).dbHealth;

    expect(after).toEqual(before);
  });

  it('exposes no owned content or owner in the snapshot', async () => {
    seedOwned();
    const snapshot = await makeService().getSnapshot('/ws');
    const json = JSON.stringify(snapshot);

    expect(json).not.toContain('privatebot');
    expect(json).not.toContain(FIXTURE_BOT_A);
    expect(json).not.toContain('mem-owned');
    expect(json).not.toContain('chunk-b1');
  });

  it('reports the existing FTS mismatch name when an owned FTS row is missing', async () => {
    seedOwned();
    fixture.db
      .prepare(
        'DELETE FROM memory_chunks_owned_fts WHERE rowid = (SELECT rowid FROM memory_chunks WHERE id = ?)',
      )
      .run('chunk-b1');
    expect(ownedFtsRows()).toBe(1);

    const health = (await makeService().getSnapshot('/ws')).dbHealth;

    expect(health.coherent).toBe(false);
    expect(health.mismatches).toEqual(['memory_chunks/memory_chunks_fts']);
    expect(health.memory_chunks).toBe(2);
    expect(health.memory_chunks_fts).toBe(2);
    expect(health.countErrors).toBeUndefined();
  });

  it('still reports a missing unowned FTS row with owned rows present', async () => {
    seedOwned();
    fixture.db
      .prepare(
        `INSERT INTO memory_chunks_fts(memory_chunks_fts, rowid, text)
         SELECT 'delete', rowid, text FROM memory_chunks WHERE id = ?`,
      )
      .run('chunk-o1');

    const health = (await makeService().getSnapshot('/ws')).dbHealth;

    expect(health.coherent).toBe(false);
    expect(health.mismatches).toEqual(['memory_chunks/memory_chunks_fts']);
    expect(health.memory_chunks).toBe(2);
    expect(health.memory_chunks_fts).toBe(1);
  });
});

describe('MemoryDiagnosticsService vec coherence with owned chunks', () => {
  it('counts vec coherence over every chunk while memory_chunks_vec stays unowned-only', async () => {
    const counts = {
      memories: 1,
      memory_chunks: 2,
      memory_chunks_vec: 2,
      memory_chunks_fts: 2,
      memory_chunks_owned: 3,
      memory_chunks_owned_fts: 3,
    };
    const snap = await new MemoryDiagnosticsService(
      makeLogger(),
      makeSqlite(counts),
      makeCurator(),
      makeWorkspace(),
      makeVecStatus(true),
      makeRetention(),
    ).getSnapshot('/ws');

    // The fake answers both vec statements with 2, so the raw total (2)
    // falls short of the 5 chunks and the vec pair reports a mismatch.
    expect(snap.dbHealth.memory_chunks_vec).toBe(2);
    expect(snap.dbHealth.mismatches).toEqual([
      'memory_chunks/memory_chunks_vec',
    ]);
  });
});
