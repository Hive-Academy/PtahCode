import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { isReranker, type IEmbedder } from './embedder/embedder.interface';
import { sql } from './migrations/0098_embedding_index_meta';
import type { SqliteDatabase } from './sqlite-connection.service';
import type { Route } from './embedding-index.types';
import { VectorIndexSchemaService } from './vector-index-schema.service';
import { VectorIndexRegistry } from './vector-index-registry';

const Database = require('better-sqlite3') as new (
  file: string,
) => SqliteDatabase;
const vec = require('sqlite-vec') as { getLoadablePath(): string };
const space = {
  providerId: 'local',
  modelId: 'm',
  endpointId: 'local',
  dim: 768,
  formatRevision: 'cls',
};
const page = { stage: 'embedding', cursor: 'a', completed: 1, total: 2 };
const ready = { ...page, stage: 'ready', completed: 2 };

function required<T>(value: T | null): T {
  if (value === null)
    throw new Error('Expected available vector index or lease');
  return value;
}

describe('VectorIndexRegistry', () => {
  let root: string;
  let db: SqliteDatabase;
  let peer: SqliteDatabase;
  let registry: VectorIndexRegistry;
  let schema: VectorIndexSchemaService;
  let route: Route;
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'vector-jobs-'));
    const file = path.join(root, 'db');
    db = new Database(file);
    peer = new Database(file);
    for (const connection of [db, peer])
      connection.loadExtension?.(vec.getLoadablePath());
    db.exec(`CREATE TABLE code_symbols(text_hash TEXT, workspace_root TEXT);
      INSERT INTO code_symbols VALUES ('a','root');
      CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY);
      INSERT INTO schema_migrations VALUES (7),(13),(19),(98);
      CREATE TABLE schema_migrations_vec_pending(version INTEGER PRIMARY KEY);`);
    db.exec(sql);
    schema = new VectorIndexSchemaService(db);
    registry = new VectorIndexRegistry(db);
    route = schema.register(space, 'code');
  });
  afterEach(() => {
    jest.restoreAllMocks();
    db.close();
    peer.close();
    fs.rmSync(root, { recursive: true, force: true });
  });

  it('samples renewal time inside the write transaction', () => {
    const lease = required(registry.claim(route, 'first', 100));
    const clock = jest
      .spyOn(Date, 'now')
      .mockImplementation(() =>
        db.inTransaction ? Number.MAX_SAFE_INTEGER - 1000 : 1,
      );
    expect(registry.renew(lease, 100)).toBe(false);
    expect(clock).toHaveBeenCalled();
  });
  it('supports existing doubles and respects explicit rerank opt-out', () => {
    const double: IEmbedder = {
      dim: 32,
      modelId: 'm',
      embed: async () => [],
      dispose: async () => undefined,
    };
    expect(isReranker(double)).toBe(false);
    const capable = { ...double, rerank: async () => [] };
    expect(isReranker(capable)).toBe(true);
    expect(isReranker({ ...capable, canRerank: false })).toBe(false);
  });

  it('fences competing hosts and stale replies across expiry, restart and revision changes', () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(100);
    const second = new VectorIndexRegistry(peer);
    const first = required(registry.claim(route, 'first', 50));
    expect(second.claim(route, 'other', 50)).toBeNull();
    expect(second.claim(route, 'other', 50, 'other-scope')).toBeNull();
    expect(schema.ensure(space, 'code')).toBeNull();
    expect(registry.publish(first, page, () => true)).toBeNull();
    const hashed = required(
      registry.checkpoint(first, { ...page, stage: 'hash' }, () => true),
    );
    expect(schema.ensure(space, 'code', hashed)).toMatchObject(route);
    expect(registry.renew(first, 50)).toBe(false);
    expect(registry.renew(hashed, 100)).toBe(true);
    clock.mockReturnValue(201);
    const takeover = required(second.claim(route, 'first', 100));
    expect(second.job(route.namespaceId)).toMatchObject({
      stage: 'hash',
      cursor: 'a',
    });
    expect(registry.release(hashed)).toBe(false);
    expect(registry.publish(hashed, page, () => true)).toBeNull();
    expect(second.release(takeover)).toBe(true);
    const revised = required(
      registry.claim({ ...route, selectionRevision: 2 }, 'other', 100),
    );
    expect(registry.job(route.namespaceId)).toMatchObject({
      cursor: null,
      completed: 0,
    });
    expect(registry.release(revised)).toBe(true);
    expect(registry.claim(route, 'first', 50)).toBeNull();
    schema.ensure({ ...space, modelId: 'other' }, 'code');
    expect(registry.claim(route, 'first', 50)).toBeNull();
    expect(db.prepare('SELECT * FROM code_symbols').get()).toBeDefined();
  });

  it('commits vector, dirty acknowledgement and progress together or rolls back the entire page', () => {
    schema.ensure(space, 'code');
    const { namespaceId } = route;
    const lease = required(registry.claim(route, 'writer', 10000));
    const key = { sourceKey: 'a', sourceRevision: '1' };
    registry.markDirty(namespaceId, key);
    const newer = { ...key, sourceRevision: '2' };
    registry.markDirty(namespaceId, newer);
    const write = () => {
      const id = db
        .prepare(
          'INSERT INTO code_vector_keys(namespace_id,text_hash) VALUES (?,?)',
        )
        .run(namespaceId, 'a').lastInsertRowid;
      db.prepare(
        'INSERT INTO code_symbols_vec_1(rowid,embedding) VALUES (?,?)',
      ).run(BigInt(id), Buffer.alloc(768 * 4));
      return true;
    };
    expect(registry.publish(lease, page, write, [key])).toBeNull();
    expect(registry.publish(lease, ready, write)).toBeNull();
    expect(
      registry.publish(lease, page, () => {
        write();
        return false;
      }),
    ).toBeNull();
    expect(
      db.prepare('SELECT rowid FROM code_symbols_vec_1').get(),
    ).toBeUndefined();
    expect(db.prepare('SELECT * FROM code_vector_keys').get()).toBeUndefined();
    expect(registry.job(namespaceId)).toMatchObject({
      cursor: null,
      completed: 0,
    });
    expect(registry.dirty(namespaceId)).toEqual([newer]);
    const next = required(registry.publish(lease, ready, write, [newer]));
    expect(registry.publish(lease, page, write)).toBeNull();
    expect(registry.job(namespaceId)).toMatchObject(ready);
    expect(registry.dirty(namespaceId)).toEqual([]);
    expect(
      db.prepare('SELECT rowid FROM code_symbols_vec_1').get(),
    ).toBeDefined();
    expect(registry.release(next)).toBe(true);
    registry.markDirty(namespaceId, key);
    expect(registry.job(namespaceId)?.stage).toBe('dirty');
  });

  it('rolls back a page when its lease expires during the write', () => {
    const clock = jest.spyOn(Date, 'now').mockReturnValue(500);
    schema.ensure(space, 'code');
    const lease = required(registry.claim(route, 'host', 50));
    expect(
      registry.publish(lease, page, () => {
        db.exec('DELETE FROM code_symbols');
        clock.mockReturnValue(550);
        return true;
      }),
    ).toBeNull();
    expect(db.prepare('SELECT * FROM code_symbols').get()).toBeDefined();
    expect(registry.job(route.namespaceId)?.cursor).toBeNull();
  });

  it('rolls dirty writes back with source mutations and rejects raw error details', () => {
    expect(() =>
      db.transaction(() => {
        db.exec('DELETE FROM code_symbols');
        registry.markDirty(route.namespaceId, {
          sourceKey: 'a',
          sourceRevision: 'changed',
        });
        throw new Error('abort');
      })(),
    ).toThrow('abort');
    expect(registry.dirty(route.namespaceId)).toEqual([]);
    expect(db.prepare('SELECT * FROM code_symbols').get()).toBeDefined();
    const lease = required(registry.claim(route, 'writer', 10000));
    expect(() =>
      registry.checkpoint(
        lease,
        { ...page, errorCode: 'network: sensitive detail' },
        () => true,
      ),
    ).toThrow(RangeError);
  });
});
