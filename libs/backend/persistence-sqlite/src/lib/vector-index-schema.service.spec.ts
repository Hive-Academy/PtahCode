import { VectorIndexRegistry } from './vector-index-registry';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { SqliteDatabase } from './sqlite-connection.service';
import { sql as memory } from './migrations/0002_memory';
import { vecSql as local } from './migrations/0007_fix_vec0_rowid';
import { sql as symbols, vecSql as code } from './migrations/0013_code_symbols';
import { vecSql as cleanup } from './migrations/0019_memory_chunks_vec_cleanup';
import { sql as fingerprints } from './migrations/0077_code_symbol_files';
import { sql as registry } from './migrations/0098_embedding_index_meta';
import { sql as workspace } from './migrations/0099_embedding_workspace';
import { sql as workspaceConsentMarker } from './migrations/0100_embedding_workspace_consent_marker';
import {
  readEmbeddingWorkspace,
  VectorIndexReader,
  VectorIndexSchemaService,
} from './vector-index-schema.service';

const Database = require('better-sqlite3') as new (
  file: string,
  options?: { readonly: boolean },
) => SqliteDatabase;
const vec = require('sqlite-vec') as { getLoadablePath(): string };
const space = {
  providerId: 'local',
  endpointId: 'local',
  modelId: 'gte',
  dim: 768,
  formatRevision: 'cls',
};

function required<T>(value: T | null): T {
  if (value === null)
    throw new Error('Expected available vector index or lease');
  return value;
}

describe('VectorIndexSchemaService', () => {
  let root: string;
  let file: string;
  let db: SqliteDatabase;
  let schema: VectorIndexSchemaService;

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-schema-'));
    file = path.join(root, 'test.db');
    db = new Database(file);
    db.loadExtension?.(vec.getLoadablePath());
    db.exec(
      memory + symbols + fingerprints + registry + local + code + cleanup,
    );
    db.exec(`
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
      CREATE TABLE schema_migrations_vec_pending(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (7),(13),(19),(98);
      INSERT INTO memories(id,tier,kind,subject,content,created_at,updated_at,last_used_at)
        VALUES ('m','core','fact','s','body',1,1,1);
      INSERT INTO memory_chunks VALUES ('c','m',0,'needle',1,1);
      INSERT INTO code_symbols VALUES ('id','root','file','kind','name','s','needle',1,1,1,'hash');
    `);
    schema = new VectorIndexSchemaService(db);
  });

  afterEach(() => {
    if (db.open) db.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  function expectSources(): void {
    expect(db.prepare('SELECT id FROM memory_chunks').get()).toEqual({
      id: 'c',
    });
    expect(db.prepare('SELECT id FROM code_symbols').get()).toEqual({
      id: 'id',
    });
    expect(
      db
        .prepare(
          "SELECT rowid FROM memory_chunks_fts WHERE memory_chunks_fts MATCH 'needle'",
        )
        .get(),
    ).toBeDefined();
    expect(
      db
        .prepare(
          "SELECT rowid FROM code_symbols_fts WHERE code_symbols_fts MATCH 'needle'",
        )
        .get(),
    ).toBeDefined();
  }

  it('keeps the existing hash index and does no FTS writes on hash normalization', () => {
    expect(
      db
        .prepare(
          "SELECT name FROM sqlite_schema WHERE name LIKE 'idx_code_symbols_%hash%'",
        )
        .all(),
    ).toEqual([{ name: 'idx_code_symbols_text_hash' }]);
    const changes = () =>
      (db.prepare('SELECT total_changes() n').get() as { n: number }).n;
    const before = changes();
    db.exec("UPDATE code_symbols SET text_hash='normalized'");
    expect(changes() - before).toBe(1);
    db.exec("UPDATE code_symbols SET text='updated'");
    expect(
      db
        .prepare(
          "SELECT rowid FROM code_symbols_fts WHERE code_symbols_fts MATCH 'needle'",
        )
        .get(),
    ).toBeUndefined();
    expect(
      db
        .prepare(
          "SELECT rowid FROM code_symbols_fts WHERE code_symbols_fts MATCH 'updated'",
        )
        .get(),
    ).toBeDefined();
  });

  it('removes dirty entries of the superseded local namespace', () => {
    const old = required(schema.ensure(space, 'code'));
    db.prepare(
      "INSERT INTO embedding_index_dirty VALUES (?,'*','old','rev')",
    ).run(old.namespaceId);
    required(schema.ensure({ ...space, modelId: 'next' }, 'code'));
    expect(
      db.prepare('SELECT 1 FROM embedding_index_dirty').get(),
    ).toBeUndefined();
  });

  it('rolls back an installation that outlives its lease and accepts a new claim', () => {
    const registry = new VectorIndexRegistry(db);
    const route = schema.register(space, 'memory');
    const lease = required(registry.claim(route, 'sleep', 60000));
    const now = Date.now();
    const clock = jest
      .spyOn(Date, 'now')
      .mockReturnValueOnce(now)
      .mockReturnValue(now + 120000);
    try {
      expect(schema.ensure(space, 'memory', lease)).toBeNull();
      expect(schema.resolve(route)).toBeNull();
      const fresh = required(registry.claim(route, 'awake', 60000));
      expect(schema.ensure(space, 'memory', fresh)).toMatchObject(route);
    } finally {
      clock.mockRestore();
    }
  });

  it('fences stale background DDL, rolls back failed installs and retires an old owner', () => {
    const registry = new VectorIndexRegistry(db);
    const route = schema.register(space, 'code');
    const stale = required(registry.claim(route, 'one', 60000));
    registry.release(stale);
    const lease = required(registry.claim(route, 'two', 60000));
    expect(schema.ensure(space, 'code', stale)).toBeNull();
    db.exec(
      "CREATE TRIGGER abort_install BEFORE UPDATE ON embedding_index_meta BEGIN SELECT RAISE(ABORT,'reject'); END",
    );
    expect(() => schema.ensure(space, 'code', lease)).toThrow('reject');
    expect(
      db
        .prepare("SELECT sql FROM sqlite_schema WHERE name='code_symbols_vec'")
        .get(),
    ).toMatchObject({ sql: expect.stringContaining('384') });
    db.exec('DROP TRIGGER abort_install');
    expect(schema.ensure(space, 'code', lease)).toMatchObject(route);
    registry.release(lease);
    const next = { ...space, modelId: 'next' };
    const other = schema.register(next, 'code');
    const replacement = required(registry.claim(other, 'other', 60000));
    expect(schema.ensure(next, 'code', replacement)).toMatchObject(other);
    expect(schema.resolve(route)).toBeNull();
  });

  it('replaces both 384 tables with implicit 768 rowids, survives restart and deletes by chunk', () => {
    const route = schema.register(space, 'memory');
    expect(schema.resolve(route)).toBeNull();
    for (const kind of ['memory', 'code'] as const) {
      const legacy =
        kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec';
      db.prepare(`INSERT INTO ${legacy}(rowid,embedding) VALUES (1,?)`).run(
        Buffer.alloc(384 * 4),
      );
      const { table, namespaceId } = required(schema.ensure(space, kind));
      expect(table).toBe(`${legacy}_${namespaceId}`);
      expect(db.prepare(`SELECT rowid FROM ${table}`).get()).toBeUndefined();
      db.prepare(`INSERT INTO ${table}(rowid,embedding) VALUES (1,?)`).run(
        Buffer.alloc(768 * 4),
      );
      expect(
        db.prepare('SELECT sql FROM sqlite_schema WHERE name=?').get(table),
      ).toEqual({
        sql: `CREATE VIRTUAL TABLE ${table} USING vec0(embedding FLOAT[768])`,
      });
    }
    expectSources();
    db.close();
    db = new Database(file);
    const restarted = new VectorIndexSchemaService(db);
    expect(restarted.resolve(route)).toBeNull();
    expect(restarted.ensure(space, 'memory')).toBeNull();
    expectSources();
    db.loadExtension?.(vec.getLoadablePath());
    expect(restarted.ensure(space, 'memory')).toMatchObject(route);
    const readonly = new Database(file, { readonly: true });
    try {
      readonly.loadExtension?.(vec.getLoadablePath());
      const reader = new VectorIndexReader(readonly);
      expect(
        reader.withResolved(route, (handle) =>
          readonly.prepare(`SELECT rowid FROM ${handle.table}`).get(),
        ),
      ).toEqual({ rowid: 1 });
    } finally {
      readonly.close();
    }
    db.exec('DELETE FROM memory_chunks');
    expect(
      db
        .prepare(
          `SELECT rowid FROM ${required(restarted.resolve(route)).table}`,
        )
        .get(),
    ).toBeUndefined();
    expect(
      db
        .prepare(
          `SELECT rowid FROM ${required(restarted.ensure(space, 'code')).table}`,
        )
        .get(),
    ).toBeDefined();
  });

  it('defers while migrations are pending, rejects untrusted dimensions and identifiers', () => {
    db.exec('INSERT INTO schema_migrations_vec_pending VALUES (19)');
    expect(schema.ensure(space, 'code')).toBeNull();
    for (const dim of [31, 4097, Infinity, 32.5, NaN]) {
      expect(() => schema.ensure({ ...space, dim }, 'memory')).toThrow(
        RangeError,
      );
    }
    expect(() =>
      schema.ensure(space, 'code; DELETE FROM code_symbols' as 'code'),
    ).toThrow(RangeError);
    const route = schema.register(space, 'memory');
    for (const namespaceId of [0, -1, 1.2, Number.MAX_SAFE_INTEGER + 1]) {
      expect(schema.resolve({ ...route, namespaceId })).toBeNull();
    }
    expectSources();
  });

  it.each([32, 4096])('accepts a supported boundary dimension of %i', (dim) => {
    const handle = required(schema.ensure({ ...space, dim }, 'code'));
    db.prepare(`INSERT INTO ${handle.table}(rowid,embedding) VALUES (?,?)`).run(
      BigInt(1),
      Buffer.alloc(dim * 4),
    );
    expect(schema.resolve(handle)).toEqual(handle);
    expectSources();
  });

  it('fences stale routes on same-width switches and physical mismatch', () => {
    const old = required(schema.ensure(space, 'code'));
    const other = required(schema.ensure({ ...space, modelId: 'new' }, 'code'));
    expect(old.namespaceId).not.toBe(other.namespaceId);
    expect(schema.resolve(old)).toBeNull();
    const read = jest.fn();
    expect(schema.withResolved(old, read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
    const current = required(schema.ensure(space, 'code'));
    expect(current.generation).toBeGreaterThan(old.generation);
    expect(schema.resolve(old)).toBeNull();
    db.exec(
      `DROP TABLE ${current.table}; CREATE VIRTUAL TABLE ${current.table} USING vec0(embedding FLOAT[384])`,
    );
    expect(schema.resolve(current)).toBeNull();
    expect(schema.ensure(space, 'code')?.generation).toBeGreaterThan(
      current.generation,
    );
    const repaired = required(schema.ensure(space, 'code'));
    for (let i = 0; i < 32 && schema.hasRetiredTables(); i++)
      schema.retireBatch();
    expect(schema.hasRetiredTables()).toBe(false);
    expect(schema.resolve(repaired)).toEqual(repaired);
    expectSources();
  });

  it('keeps the legacy table and trigger on busy or failed DDL and restores timeout', () => {
    const peer = new Database(file);
    db.pragma('busy_timeout=1357');
    try {
      peer.exec('BEGIN IMMEDIATE');
      expect(() => schema.ensure(space, 'memory')).toThrow(/locked/);
    } finally {
      peer.close();
    }
    expect(db.pragma('busy_timeout', { simple: true })).toBe(1357);
    db.exec(`CREATE TRIGGER fail_ready BEFORE UPDATE ON embedding_index_meta
      BEGIN SELECT RAISE(ABORT, 'abort publication'); END`);
    expect(() => schema.ensure(space, 'memory')).toThrow(/abort publication/);
    expect(db.inTransaction).toBe(false);
    expectSources();
    db.prepare(
      'INSERT INTO memory_chunks_vec(rowid,embedding) VALUES (1,?)',
    ).run(Buffer.alloc(384 * 4));
    db.exec('DELETE FROM memory_chunks');
    expect(
      db.prepare('SELECT rowid FROM memory_chunks_vec').get(),
    ).toBeUndefined();
  });

  it.each(['memory', 'code'] as const)(
    'keeps %s selections separate across hosts, equal widths and restart',
    (kind) => {
      db.exec(workspace + workspaceConsentMarker);
      const wide = {
        ...space,
        providerId: 'voyage',
        endpointId: 'a'.repeat(64),
        dim: 1536,
      };
      const other = { ...wide, providerId: 'jina', endpointId: 'b'.repeat(64) };
      const localHandle = required(schema.ensure(space, kind));
      const peer = new Database(file);
      peer.loadExtension?.(vec.getLoadablePath());
      try {
        const second = new VectorIndexSchemaService(peer);
        db.prepare(
          `INSERT INTO embedding_workspace
        (workspace_root,provider_id,endpoint,model_id,dim,selection_revision,consent_digest,consent_at)
        VALUES (?,?,'https://example.org',?,?,1,?,1)`,
        ).run('/a', wide.providerId, wide.modelId, wide.dim, 'c'.repeat(64));
        peer
          .prepare(
            `INSERT INTO embedding_workspace
        (workspace_root,provider_id,endpoint,model_id,dim,selection_revision,consent_digest,consent_at)
        VALUES (?,?,'https://other.example.org',?,?,1,?,1)`,
          )
          .run(
            '/b',
            other.providerId,
            other.modelId,
            other.dim,
            'd'.repeat(64),
          );
        const first = required(schema.ensure(wide, kind));
        const next = required(second.ensure(other, kind));
        expect(second.ensure(wide, kind)).toEqual(first);
        const handles = [localHandle, first, next];
        expect(new Set(handles.map((h) => h.table)).size).toBe(3);
        for (const [index, h] of handles.entries()) {
          db.prepare(
            `INSERT INTO ${h.table}(rowid,embedding) VALUES (1,?)`,
          ).run(Buffer.alloc(h.dim * 4, index + 1));
        }
        const disable =
          db.prepare(`UPDATE embedding_workspace SET provider_id='local',endpoint=NULL,
        model_id=NULL,dim=NULL,consent_digest=NULL,consent_at=NULL,selection_revision=selection_revision+1
        WHERE workspace_root=? AND selection_revision=?`);
        expect(disable.run('/a', 1).changes).toBe(1);
        expect(disable.run('/a', 1).changes).toBe(0);
        expect(schema.ensure(space, kind)).toEqual(localHandle);
        db.close();
        db = new Database(file);
        db.loadExtension?.(vec.getLoadablePath());
        schema = new VectorIndexSchemaService(db);
        expect(readEmbeddingWorkspace(db, '/a')).toMatchObject({
          provider_id: 'local',
          selection_revision: 2,
          consent_digest: null,
        });
        expect(readEmbeddingWorkspace(db, '/b')).toMatchObject({
          provider_id: 'jina',
          selection_revision: 1,
          dim: 1536,
        });
        for (const [index, h] of handles.entries()) {
          expect(schema.resolve(h)).toEqual(h);
          expect(
            db.prepare(`SELECT embedding FROM ${h.table} WHERE rowid=1`).get(),
          ).toEqual({ embedding: Buffer.alloc(h.dim * 4, index + 1) });
        }
        if (kind === 'memory') {
          db.exec('DELETE FROM memory_chunks');
          for (const h of handles)
            expect(
              db.prepare(`SELECT rowid FROM ${h.table}`).get(),
            ).toBeUndefined();
        }
      } finally {
        peer.close();
      }
    },
  );

  it('releases BYO code by registry key and repairs a missing trigger without touching local', () => {
    const target = {
      ...space,
      providerId: 'cohere',
      endpointId: 'c'.repeat(64),
    };
    const remote = required(schema.ensure(target, 'code'));
    const localHandle = required(schema.ensure(space, 'code'));
    db.prepare(
      'INSERT INTO code_vector_keys(namespace_id,text_hash) VALUES (?,?)',
    ).run(remote.namespaceId, 'hash');
    for (const h of [remote, localHandle]) {
      db.prepare(`INSERT INTO ${h.table}(rowid,embedding) VALUES(1,?)`).run(
        Buffer.alloc(768 * 4),
      );
    }
    db.exec('DELETE FROM code_symbols');
    expect(db.prepare(`SELECT rowid FROM ${remote.table}`).get()).toEqual({
      rowid: 1,
    });
    db.prepare('DELETE FROM code_vector_keys WHERE namespace_id=?').run(
      remote.namespaceId,
    );
    expect(
      db.prepare(`SELECT rowid FROM ${remote.table}`).get(),
    ).toBeUndefined();
    expect(db.prepare(`SELECT rowid FROM ${localHandle.table}`).get()).toEqual({
      rowid: 1,
    });
    db.exec(`DROP TRIGGER ${remote.table}_ad`);
    expect(schema.resolve(remote)).toBeNull();
    const replacement = required(schema.ensure(target, 'code'));
    expect(replacement.generation).toBeGreaterThan(remote.generation);
    expect(schema.resolve(localHandle)).toEqual(localHandle);
  });

  it('derives additional table names from numeric IDs and cleans up every namespace', () => {
    const localHandle = required(schema.ensure(space, 'memory'));
    const provider = {
      ...space,
      providerId: 'remote',
      modelId: 'unsafe; DROP TABLE memories',
      endpointId: 'a'.repeat(64),
    };
    const remote = required(schema.ensure(provider, 'memory'));
    expect(remote.table).toBe(`memory_chunks_vec_${remote.namespaceId}`);
    expect(schema.resolve(localHandle)).toEqual(localHandle);
    db.prepare(`INSERT INTO ${remote.table}(rowid,embedding) VALUES (1,?)`).run(
      Buffer.alloc(768 * 4),
    );
    expectSources();
    db.exec('DELETE FROM memory_chunks');
    expect(
      db.prepare(`SELECT rowid FROM ${remote.table}`).get(),
    ).toBeUndefined();
  });

  it('releases allocated chunks after virtual row deletion on the bundled vec0', () => {
    const insert = db.prepare(
      'INSERT INTO memory_chunks_vec(rowid,embedding) VALUES(?,?)',
    );
    const vector = Buffer.alloc(384 * 4);
    db.transaction(() => {
      for (let i = 1; i <= 2048; i++) insert.run(BigInt(i), vector);
    })();
    const chunks = db.prepare(
      'SELECT count(*) n FROM memory_chunks_vec_vector_chunks00',
    );
    expect(chunks.get()).toEqual({ n: 2 });
    const remove = db.prepare('DELETE FROM memory_chunks_vec WHERE rowid=?');
    db.transaction(() => {
      for (let i = 1; i <= 1024; i++) remove.run(BigInt(i));
    })();
    expect(chunks.get()).toEqual({ n: 1 });
    db.transaction(() => {
      for (let i = 1025; i <= 2048; i++) remove.run(BigInt(i));
    })();
    expect(
      db.prepare('SELECT rowid FROM memory_chunks_vec').get(),
    ).toBeUndefined();
    expect(chunks.get()).toEqual({ n: 0 });
  });

  it('retires 384-d tables in resumable batches with peer writes between commits', () => {
    db.pragma('journal_mode=WAL');
    db.exec('CREATE TABLE peer_writes(id INTEGER PRIMARY KEY)');
    const vector = Buffer.alloc(384 * 4);
    for (const table of ['memory_chunks_vec', 'code_symbols_vec']) {
      const insert = db.prepare(
        `INSERT INTO ${table}(rowid,embedding) VALUES (?,?)`,
      );
      db.transaction(() => {
        for (let i = 1; i <= 8192; i++) insert.run(BigInt(i), vector);
      })();
    }
    const active = required(schema.ensure(space, 'memory'));
    required(schema.ensure(space, 'code'));
    db.prepare(`INSERT INTO ${active.table}(rowid,embedding) VALUES(1,?)`).run(
      Buffer.alloc(768 * 4),
    );
    db.pragma('wal_checkpoint(TRUNCATE)');
    const measure = () => ({
      bytes: fs.statSync(file).size,
      free: Number(db.pragma('freelist_count', { simple: true })),
    });
    const before = measure();
    const times: number[] = [];
    // Fail after the first virtual deletion but before commit. The same
    // batch must be available on the next attempt.
    const exec = db.exec.bind(db);
    const fault = jest.spyOn(db, 'exec').mockImplementation((sql) => {
      if (sql === 'COMMIT') throw new Error('interrupted');
      return exec(sql);
    });
    try {
      expect(() => schema.retireBatch()).toThrow('interrupted');
    } finally {
      fault.mockRestore();
    }
    expect(
      db.prepare('SELECT count(*) n FROM memory_chunks_vec_rowids').get(),
    ).toEqual({ n: 8192 });
    const peer = new Database(file);
    peer.pragma('busy_timeout=0');
    try {
      for (;;) {
        const start = performance.now();
        if (!schema.retireBatch()) break;
        times.push(performance.now() - start);
        peer.exec('INSERT INTO peer_writes DEFAULT VALUES');
        expect(times.length).toBeLessThan(1000);
        if (times.length === 3 || times.length === 41 || times.length === 93) {
          db.close();
          db = new Database(file);
          db.loadExtension?.(vec.getLoadablePath());
          schema = new VectorIndexSchemaService(db);
        }
        expect(schema.resolve(active)).toEqual(active);
      }
      expect(times.length).toBeGreaterThan(128);
      expect(
        db
          .prepare(
            "SELECT name FROM sqlite_schema WHERE name IN ('memory_chunks_vec','code_symbols_vec')",
          )
          .all(),
      ).toEqual([]);
      db.pragma('wal_checkpoint(TRUNCATE)');
      const after = measure();
      if (process.env['PTAH_MEASURE_VEC'])
        console.info({
          before,
          after,
          batches: times.length,
          meanMs: times.reduce((sum, value) => sum + value, 0) / times.length,
          maxMs: Math.max(...times),
        });
      expect(after.free - before.free).toBeGreaterThan(5000);
      expect(db.prepare(`SELECT rowid FROM ${active.table}`).get()).toEqual({
        rowid: 1,
      });
      db.exec('DELETE FROM memory_chunks');
      expect(
        db.prepare(`SELECT rowid FROM ${active.table}`).get(),
      ).toBeUndefined();
    } finally {
      peer.close();
    }
  }, 30000);
});
