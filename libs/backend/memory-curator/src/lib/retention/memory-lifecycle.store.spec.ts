import 'reflect-metadata';
import type { Logger } from '@ptah-extension/vscode-core';
import type { VecStatusService } from '@ptah-extension/persistence-sqlite';
import { RetentionStepError } from './observation-retention.store';
import {
  MEMORY_LIFECYCLE_SQL,
  MemoryLifecycleStore,
} from './memory-lifecycle.store';
import {
  openRetentionTestDb,
  removeRetentionTempDirs,
  seedMemory,
  type RetentionTestDb,
} from './retention-sqlite.test-support';

function logger(): Logger {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  } as unknown as Logger;
}

interface OwnedSeed {
  readonly id: string;
  readonly ownerBotId: string;
  readonly workspaceRoot: string | null;
  readonly tier: 'recall' | 'archival';
  readonly lastUsedAt: number;
  readonly archivedAt: number | null;
}

/** Seed one bot-owned memory with an owned chunk (owned FTS) and its vec row. */
function seedOwnedMemory(raw: RetentionTestDb['raw'], seed: OwnedSeed): void {
  raw
    .prepare(
      `INSERT INTO memories (
         id, session_id, workspace_root, tier, kind, subject, content,
         source_message_ids, salience, decay_rate, hits, pinned,
         created_at, updated_at, last_used_at, expires_at,
         type, concepts_json, files_json, archived_at, owner_bot_id
       ) VALUES (?, NULL, ?, ?, 'fact', NULL, ?, '[]', 0.6, 0.01, 0, 0,
         ?, ?, ?, NULL, 'discovery', '[]', '[]', ?, ?)`,
    )
    .run(
      seed.id,
      seed.workspaceRoot,
      seed.tier,
      `owned ${seed.id}`,
      seed.lastUsedAt,
      seed.lastUsedAt,
      seed.lastUsedAt,
      seed.archivedAt,
      seed.ownerBotId,
    );
  const chunkId = `${seed.id}-chunk-0`;
  raw
    .prepare(
      `INSERT INTO memory_chunks (id, memory_id, ord, text, token_count, created_at, owned)
       VALUES (?, ?, 0, ?, 1, ?, 1)`,
    )
    .run(chunkId, seed.id, `owned ${seed.id} 0`, seed.lastUsedAt);
  const row = raw
    .prepare('SELECT rowid FROM memory_chunks WHERE id = ?')
    .get(chunkId) as { rowid: number };
  raw
    .prepare('INSERT INTO memory_chunks_vec(rowid, embedding) VALUES (?, ?)')
    .run(BigInt(row.rowid), Buffer.from(new Float32Array(384).buffer));
}

/** Every stored byte of the owned rows: memories, chunks, owned FTS, vec rowids. */
function ownedSnapshot(raw: RetentionTestDb['raw']): unknown {
  const chunks = raw
    .prepare(
      `SELECT mc.rowid AS rowid, mc.* FROM memory_chunks mc
        JOIN memories m ON m.id = mc.memory_id
       WHERE m.owner_bot_id IS NOT NULL ORDER BY mc.id`,
    )
    .all() as Array<{ rowid: number }>;
  return {
    memories: raw
      .prepare(
        'SELECT * FROM memories WHERE owner_bot_id IS NOT NULL ORDER BY id',
      )
      .all(),
    chunks,
    fts: raw
      .prepare('SELECT rowid, text FROM memory_chunks_owned_fts ORDER BY rowid')
      .all(),
    vec: chunks.map(
      (chunk) =>
        raw
          .prepare('SELECT rowid FROM memory_chunks_vec WHERE rowid = ?')
          .get(BigInt(chunk.rowid)) !== undefined,
    ),
  };
}

describe('MemoryLifecycleStore', () => {
  let t: RetentionTestDb;
  let available: boolean;
  let store: MemoryLifecycleStore;

  beforeEach(() => {
    t = openRetentionTestDb({ memorySchema: true, vec: true });
    available = true;
    const vecStatus = {
      get available() {
        return available;
      },
    } as VecStatusService;
    store = new MemoryLifecycleStore(logger(), t.connection, vecStatus);
  });
  afterEach(() => t.close());
  afterAll(() => removeRetentionTempDirs());

  it('loads sqlite-vec and creates the lifecycle schema without skips', () => {
    expect(
      t.raw.prepare('SELECT vec_version() AS version').get(),
    ).toBeDefined();
    expect(
      t.raw
        .prepare(
          "SELECT name FROM sqlite_master WHERE name = 'idx_memories_tier_archived'",
        )
        .get(),
    ).toBeDefined();
  });

  it('pins every lifecycle SELECT to its intended indexes without sqlite_stat1', () => {
    expect(
      t.raw
        .prepare("SELECT 1 FROM sqlite_master WHERE name = 'sqlite_stat1'")
        .get(),
    ).toBeUndefined();
    const plans: Array<{ sql: string; params: Record<string, unknown> }> = [
      {
        sql: MEMORY_LIFECYCLE_SQL.DELETE_ARCHIVED_SELECT_SQL,
        params: { cutoff: 10, limit: 5 },
      },
      {
        sql: MEMORY_LIFECYCLE_SQL.ARCHIVE_SELECT_SQL,
        params: { cutoff: 10, limit: 5 },
      },
      {
        sql: MEMORY_LIFECYCLE_SQL.EVICT_ARCHIVAL_SELECT_SQL,
        params: { ws: '/a', graceCutoff: 10, limit: 5 },
      },
      {
        sql: MEMORY_LIFECYCLE_SQL.EVICT_RECALL_SELECT_SQL,
        params: { ws: '/a', limit: 5 },
      },
      { sql: MEMORY_LIFECYCLE_SQL.ARCHIVE_COUNT_SQL, params: { cutoff: 10 } },
      { sql: MEMORY_LIFECYCLE_SQL.DELETE_COUNT_SQL, params: { cutoff: 10 } },
    ];
    for (const plan of plans) {
      const details = t.raw
        .prepare(`EXPLAIN QUERY PLAN ${plan.sql}`)
        .all(plan.params)
        .map((row) => String((row as { detail: unknown }).detail));
      expect(
        details.some((detail) =>
          /USING INDEX idx_memories_tier_(last_used|archived)/.test(detail),
        ),
      ).toBe(true);
      expect(
        details.some((detail) => detail.includes('idx_corpus_mem_memory')),
      ).toBe(true);
    }
  });

  it('honours cutoff, pinned and corpus predicates while archiving without updated_at changes', () => {
    seedMemory(t.raw, { id: 'old', workspaceRoot: '/a', lastUsedAt: 9 });
    seedMemory(t.raw, { id: 'edge', workspaceRoot: '/a', lastUsedAt: 10 });
    seedMemory(t.raw, {
      id: 'pinned',
      workspaceRoot: '/a',
      lastUsedAt: 1,
      pinned: true,
    });
    seedMemory(t.raw, { id: 'corpus', workspaceRoot: '/a', lastUsedAt: 1 });
    t.raw
      .prepare(
        'INSERT INTO corpora (id, workspace_root, name, query_json, built_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run('c', '/a', 'c', '{}', 1);
    t.raw
      .prepare(
        'INSERT INTO corpus_memories (corpus_id, memory_id, ord) VALUES (?, ?, ?)',
      )
      .run('c', 'corpus', 0);
    const before = t.raw
      .prepare('SELECT updated_at FROM memories WHERE id = ?')
      .get('old');
    expect(store.archiveBatch(10, 100, 20)).toEqual({
      archived: 1,
      workspaceRoots: ['/a'],
    });
    expect(
      t.raw
        .prepare(
          'SELECT tier, archived_at, updated_at FROM memories WHERE id = ?',
        )
        .get('old'),
    ).toEqual({ tier: 'archival', archived_at: 100, ...(before as object) });
    expect(store.archiveBatch(10, 100, 20).archived).toBe(0);
  });

  it('deletes chunks, FTS, vec and concepts together without touching protected rows', () => {
    seedMemory(t.raw, {
      id: 'delete',
      tier: 'archival',
      archivedAt: 9,
      concepts: ['alpha'],
      chunks: 2,
    });
    seedMemory(t.raw, {
      id: 'edge',
      tier: 'archival',
      archivedAt: 10,
      concepts: ['beta'],
    });
    seedMemory(t.raw, { id: 'core', tier: 'core', archivedAt: 1 });
    const chunkRowids = t.raw
      .prepare('SELECT rowid FROM memory_chunks WHERE memory_id = ?')
      .all('delete') as Array<{ rowid: number }>;
    expect(store.deleteArchivedBatch(10, 20).deleted).toBe(1);
    expect(
      t.raw
        .prepare('SELECT COUNT(*) AS n FROM memories WHERE id = ?')
        .get('delete'),
    ).toEqual({ n: 0 });
    expect(
      t.raw
        .prepare('SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?')
        .get('delete'),
    ).toEqual({ n: 0 });
    for (const { rowid } of chunkRowids) {
      expect(
        t.raw
          .prepare(
            'SELECT COUNT(*) AS n FROM memory_chunks_fts_docsize WHERE id = ?',
          )
          .get(rowid),
      ).toEqual({ n: 0 });
      expect(
        t.raw
          .prepare(
            'SELECT COUNT(*) AS n FROM memory_chunks_vec_rowids WHERE rowid = ?',
          )
          .get(rowid),
      ).toEqual({ n: 0 });
    }
    expect(
      t.raw
        .prepare(
          'SELECT COUNT(*) AS n FROM memory_concepts_fts WHERE memory_id = ?',
        )
        .get('delete'),
    ).toEqual({ n: 0 });
    expect(
      t.raw
        .prepare('SELECT COUNT(*) AS n FROM memories WHERE id IN (?, ?)')
        .get('edge', 'core'),
    ).toEqual({ n: 2 });
  });

  it('uses IS for null and non-null workspace cap eviction and applies archival grace', () => {
    seedMemory(t.raw, {
      id: 'null-old',
      tier: 'archival',
      workspaceRoot: null,
      archivedAt: 1,
      lastUsedAt: 1,
    });
    seedMemory(t.raw, {
      id: 'null-new',
      tier: 'archival',
      workspaceRoot: null,
      archivedAt: 10,
      lastUsedAt: 2,
    });
    seedMemory(t.raw, {
      id: 'empty',
      tier: 'archival',
      workspaceRoot: '',
      archivedAt: 1,
      lastUsedAt: 1,
    });
    expect(store.evictBatch(null, 'archival', 10, 10).evicted).toBe(1);
    expect(t.raw.prepare('SELECT id FROM memories ORDER BY id').all()).toEqual([
      { id: 'empty' },
      { id: 'null-new' },
    ]);
  });

  it('blocks deletes without vec only while the vec cleanup trigger exists', () => {
    t.reopenWithoutVec();
    available = false;
    expect(store.canDelete()).toEqual({
      allowed: false,
      reason: 'vec-unavailable',
    });
    t.raw.exec('DROP TRIGGER memory_chunks_vec_ad');
    t.raw
      .exec(`CREATE TRIGGER memory_chunks_vec_42_g2_ad AFTER DELETE ON memory_chunks BEGIN
      DELETE FROM memory_chunks_vec_42_g2 WHERE rowid=old.rowid;
    END`);
    expect(store.canDelete()).toEqual({
      allowed: false,
      reason: 'vec-unavailable',
    });
    t.raw.exec('DROP TRIGGER memory_chunks_vec_42_g2_ad');
    expect(store.canDelete()).toEqual({ allowed: true });
  });

  it('returns one local over-cap read error and clears it after repair', () => {
    t.raw.exec('ALTER TABLE corpus_memories RENAME TO corpus_memories_broken');
    const failed = store.overCapWorkspaces(1_000);
    expect(failed.workspaces).toEqual([]);
    expect(failed.readErrors).toHaveLength(1);
    expect(failed.readErrors[0]).toMatch(/^overCapWorkspaces: /);

    t.raw.exec('ALTER TABLE corpus_memories_broken RENAME TO corpus_memories');
    expect(store.overCapWorkspaces(1_000)).toEqual({
      workspaces: [],
      readErrors: [],
    });
  });

  it('returns null for each failed preview read without carrying errors forward', () => {
    t.raw.exec('DROP INDEX idx_memories_tier_last_used');
    expect(store.readPreview(10, 20, 1_000)).toEqual({
      archiveEligible: null,
      deleteEligible: 0,
      overCap: 0,
      readErrors: [expect.stringMatching(/^archiveEligible: /)],
    });
    t.raw.exec(
      'CREATE INDEX idx_memories_tier_last_used ON memories(tier, last_used_at)',
    );

    t.raw.exec('DROP INDEX idx_memories_tier_archived');
    expect(store.readPreview(10, 20, 1_000)).toEqual({
      archiveEligible: 0,
      deleteEligible: null,
      overCap: 0,
      readErrors: [expect.stringMatching(/^deleteEligible: /)],
    });
    t.raw.exec(
      'CREATE INDEX idx_memories_tier_archived ON memories(tier, archived_at)',
    );

    t.raw.exec('ALTER TABLE corpus_memories RENAME TO corpus_memories_broken');
    const failed = store.readPreview(10, 20, 1_000);
    expect(failed).toMatchObject({
      archiveEligible: null,
      deleteEligible: null,
      overCap: null,
    });
    expect(failed.readErrors).toHaveLength(3);
    expect(failed.readErrors).toEqual([
      expect.stringMatching(/^archiveEligible: /),
      expect.stringMatching(/^deleteEligible: /),
      expect.stringMatching(/^overCapWorkspaces: /),
    ]);

    t.raw.exec('ALTER TABLE corpus_memories_broken RENAME TO corpus_memories');
    expect(store.readPreview(10, 20, 1_000)).toEqual({
      archiveEligible: 0,
      deleteEligible: 0,
      overCap: 0,
      readErrors: [],
    });
  });

  it('rolls back the chunk delete when the memory delete fails', () => {
    seedMemory(t.raw, { id: 'rollback', tier: 'archival', archivedAt: 1 });
    t.raw.exec(
      "CREATE TRIGGER fail_memory_delete BEFORE DELETE ON memories BEGIN SELECT RAISE(ABORT, 'forced'); END",
    );
    expect(() => store.deleteArchivedBatch(10, 10)).toThrow(RetentionStepError);
    expect(
      t.raw
        .prepare('SELECT COUNT(*) AS n FROM memory_chunks WHERE memory_id = ?')
        .get('rollback'),
    ).toEqual({ n: 1 });
    expect(
      t.raw
        .prepare('SELECT COUNT(*) AS n FROM memories WHERE id = ?')
        .get('rollback'),
    ).toEqual({ n: 1 });
  });

  it('maps BEGIN IMMEDIATE contention to database-busy', () => {
    const second = t.openSecondHandle();
    second.exec('BEGIN IMMEDIATE');
    try {
      expect(() => store.archiveBatch(10, 10, 1)).toThrow(
        expect.objectContaining({ reason: 'database-busy' }),
      );
    } finally {
      second.exec('ROLLBACK');
      second.close();
    }
  });

  it('filters every lifecycle statement on memories with a fixed owner_bot_id IS NULL', () => {
    for (const [name, sql] of Object.entries(MEMORY_LIFECYCLE_SQL)) {
      if (name === 'TRIGGER_EXISTS_SQL') continue;
      expect(sql).toMatch(/owner_bot_id IS NULL/);
      expect(sql).not.toMatch(/SET[^]*owner_bot_id\s*=/i);
      expect(sql).not.toMatch(/SET[^]*workspace_root\s*=/i);
    }
  });

  it('leaves owned rows byte-identical through a full maintenance pass', () => {
    seedMemory(t.raw, {
      id: 'u-arch',
      workspaceRoot: '/a',
      tier: 'archival',
      lastUsedAt: 1,
      archivedAt: 1,
    });
    seedMemory(t.raw, { id: 'u-rec', workspaceRoot: '/a', lastUsedAt: 1 });
    const owned: OwnedSeed[] = [
      {
        id: 'o-arch',
        ownerBotId: 'bot-1',
        workspaceRoot: '/a',
        tier: 'archival',
        lastUsedAt: 1,
        archivedAt: 1,
      },
      {
        id: 'o-rec',
        ownerBotId: 'bot-1',
        workspaceRoot: '/a',
        tier: 'recall',
        lastUsedAt: 1,
        archivedAt: null,
      },
      {
        id: 'o-only',
        ownerBotId: 'bot-2',
        workspaceRoot: '/b',
        tier: 'recall',
        lastUsedAt: 1,
        archivedAt: null,
      },
    ];
    for (const seed of owned) seedOwnedMemory(t.raw, seed);
    const before = ownedSnapshot(t.raw);

    expect(store.readPreview(10, 10, 0)).toEqual({
      archiveEligible: 1,
      deleteEligible: 1,
      overCap: 2,
      readErrors: [],
    });
    expect(store.overCapWorkspaces(0).workspaces).toEqual([
      { workspaceRoot: '/a', evictable: 2, recallEvictable: 1 },
    ]);
    expect(store.deleteArchivedBatch(10, 20)).toEqual({
      deleted: 1,
      workspaceRoots: ['/a'],
    });
    expect(store.archiveBatch(10, 100, 20)).toEqual({
      archived: 1,
      workspaceRoots: ['/a'],
    });
    expect(store.evictBatch('/a', 'archival', 1_000, 20)).toEqual({
      evicted: 1,
    });
    expect(store.evictBatch('/a', 'recall', 1_000, 20)).toEqual({
      evicted: 0,
    });
    expect(store.evictBatch('/b', 'recall', 1_000, 20)).toEqual({
      evicted: 0,
    });
    expect(store.overCapWorkspaces(0).workspaces).toEqual([]);
    expect(store.readPreview(10, 10, 0)).toEqual({
      archiveEligible: 0,
      deleteEligible: 0,
      overCap: 0,
      readErrors: [],
    });

    expect(
      t.raw
        .prepare(
          'SELECT COUNT(*) AS n FROM memories WHERE owner_bot_id IS NULL',
        )
        .get(),
    ).toEqual({ n: 0 });
    expect(ownedSnapshot(t.raw)).toEqual(before);
  });

  it('archive UPDATE and delete statements skip owned ids even when handed them', () => {
    seedOwnedMemory(t.raw, {
      id: 'o-rec',
      ownerBotId: 'bot-1',
      workspaceRoot: '/a',
      tier: 'recall',
      lastUsedAt: 1,
      archivedAt: null,
    });
    const before = ownedSnapshot(t.raw);
    const ids = { ids: JSON.stringify(['o-rec']) };
    expect(
      Number(
        t.raw
          .prepare(MEMORY_LIFECYCLE_SQL.ARCHIVE_UPDATE_SQL)
          .run({ ...ids, now: 100 }).changes,
      ),
    ).toBe(0);
    expect(
      Number(
        t.raw.prepare(MEMORY_LIFECYCLE_SQL.DELETE_CHUNKS_SQL).run(ids).changes,
      ),
    ).toBe(0);
    expect(
      Number(
        t.raw.prepare(MEMORY_LIFECYCLE_SQL.DELETE_MEMORIES_SQL).run(ids)
          .changes,
      ),
    ).toBe(0);
    expect(ownedSnapshot(t.raw)).toEqual(before);
  });

  it('contains no salience update in lifecycle SQL', () => {
    expect(Object.values(MEMORY_LIFECYCLE_SQL).join('\n')).not.toMatch(
      /SET\s+salience/i,
    );
  });
});
