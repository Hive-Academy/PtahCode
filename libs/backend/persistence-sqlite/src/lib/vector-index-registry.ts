import type {
  DirtyKey,
  IndexJob,
  IndexLease,
  IndexProgress,
  Route,
  VectorIndexHandle,
} from './embedding-index.types';
import type { IndexKind, IndexRegistryTables } from './embedding-index.types';
import {
  INDEX_REGISTRY_BY_KIND,
  LOCAL_INDEX_SCOPE,
} from './embedding-index.types';
import type { SqliteDatabase } from './sqlite-connection.service';
import { validRoute, VectorIndexReader } from './vector-index-schema.service';

const stale = Symbol('stale publication');

function expiry(now: number, ttlMs: number): number {
  if (!Number.isSafeInteger(now + ttlMs) || ttlMs <= 0)
    throw new RangeError('Invalid lease TTL');
  return now + ttlMs;
}

/** A lease sequence is consumed once per committed page, even on same-owner reacquisition. */
export class VectorIndexRegistry {
  private readonly reader: VectorIndexReader;
  /**
   * Job and dirty tables of this registry. Memory and code share
   * `embedding_index_*`, so a default instance emits exactly the SQL it did
   * before. Knowledge has its own registry (D16-REVISED) and is constructed
   * with `'knowledge'`.
   */
  private readonly tables: IndexRegistryTables;

  constructor(
    private readonly db: SqliteDatabase,
    registryKind: IndexKind = 'memory',
  ) {
    this.tables = INDEX_REGISTRY_BY_KIND[registryKind];
    this.reader = new VectorIndexReader(db, registryKind);
  }

  job(namespaceId: number, scope = LOCAL_INDEX_SCOPE): IndexJob | null {
    return (
      (this.db
        .prepare(
          `SELECT generation, selection_revision AS selectionRevision,
      stage, cursor, completed, total, lease_owner AS leaseOwner, lease_expiry AS leaseExpiry,
      sequence, error_code AS errorCode, updated_at AS updatedAt
      FROM ${this.tables.jobs} WHERE namespace_id=? AND scope=?`,
        )
        .get(namespaceId, scope) as IndexJob | undefined) ?? null
    );
  }

  claim(
    route: Route,
    owner: string,
    ttlMs: number,
    scope = LOCAL_INDEX_SCOPE,
  ): IndexLease | null {
    if (!validRoute(route) || !owner || !scope)
      throw new RangeError('Invalid lease');
    const { namespaceId, generation, dim, selectionRevision } = route;
    return this.db.transaction(() => {
      // Take the write lock before checking peers. A new revision starts at the beginning.
      this.db
        .prepare(
          `INSERT INTO ${this.tables.jobs}
        (namespace_id,scope,selection_revision,generation,updated_at)
        SELECT namespace_id,?,?,generation,? FROM ${this.tables.meta}
        WHERE namespace_id=? AND generation=? AND dim=?
        ON CONFLICT DO NOTHING`,
        )
        .run(
          scope,
          selectionRevision,
          Date.now(),
          namespaceId,
          generation,
          dim,
        );
      const now = Date.now();
      const until = expiry(now, ttlMs);
      if (
        this.db
          .prepare(
            `SELECT 1 FROM ${this.tables.jobs}
        WHERE namespace_id=? AND lease_expiry>? AND lease_owner IS NOT NULL`,
          )
          .get(namespaceId, now)
      ) {
        return null;
      }
      const result = this.db
        .prepare(
          `
        UPDATE ${this.tables.jobs}
        SET lease_owner=@owner, lease_expiry=@until, sequence=sequence+1, updated_at=@now,
          stage=CASE WHEN selection_revision=@revision AND stage!='retiring' THEN stage ELSE 'pending' END,
          cursor=CASE WHEN selection_revision=@revision AND stage!='retiring' THEN cursor END,
          completed=CASE WHEN selection_revision=@revision AND stage!='retiring' THEN completed ELSE 0 END,
          total=CASE WHEN selection_revision=@revision AND stage!='retiring' THEN total ELSE 0 END,
          error_code=NULL, selection_revision=@revision
        WHERE namespace_id=@namespaceId AND scope=@scope AND generation=@generation
          AND selection_revision<=@revision
          AND EXISTS (SELECT 1 FROM ${this.tables.meta}
            WHERE namespace_id=@namespaceId AND generation=@generation AND dim=@dim)
        RETURNING sequence`,
        )
        .get({
          owner,
          until,
          now,
          revision: selectionRevision,
          namespaceId,
          scope,
          generation,
          dim,
        }) as { sequence: number } | undefined;
      return result
        ? Object.freeze({
            namespaceId,
            generation,
            dim,
            selectionRevision,
            owner,
            scope,
            sequence: result.sequence,
          })
        : null;
    })();
  }

  renew(lease: IndexLease, ttlMs: number): boolean {
    return this.db.transaction(() => {
      // A no-op write upgrades the deferred transaction before the clock read.
      this.db
        .prepare(`UPDATE ${this.tables.jobs} SET sequence=sequence WHERE 0`)
        .run();
      const now = Date.now();
      return (
        this.db
          .prepare(
            `UPDATE ${this.tables.jobs} SET lease_expiry=?, updated_at=?
      WHERE namespace_id=? AND scope=? AND generation=? AND selection_revision=?
      AND lease_owner=? AND sequence=? AND lease_expiry>?`,
          )
          .run(
            expiry(now, ttlMs),
            now,
            lease.namespaceId,
            lease.scope,
            lease.generation,
            lease.selectionRevision,
            lease.owner,
            lease.sequence,
            now,
          ).changes === 1
      );
    })();
  }

  release(lease: IndexLease): boolean {
    return (
      this.db
        .prepare(
          `UPDATE ${this.tables.jobs} SET lease_owner=NULL, lease_expiry=NULL, updated_at=?
      WHERE namespace_id=? AND scope=? AND generation=? AND selection_revision=?
      AND lease_owner=? AND sequence=?`,
        )
        .run(
          Date.now(),
          lease.namespaceId,
          lease.scope,
          lease.generation,
          lease.selectionRevision,
          lease.owner,
          lease.sequence,
        ).changes === 1
    );
  }

  /** Call in the source mutation transaction, including when vec is offline. */
  markDirty(
    namespaceId: number,
    key: DirtyKey,
    scope = LOCAL_INDEX_SCOPE,
  ): void {
    this.db.transaction(() => {
      this.db
        .prepare(
          `INSERT INTO ${this.tables.dirty}
        (namespace_id,scope,source_key,source_revision) VALUES (?,?,?,?)
        ON CONFLICT(namespace_id,scope,source_key) DO UPDATE SET source_revision=excluded.source_revision`,
        )
        .run(namespaceId, scope, key.sourceKey, key.sourceRevision);
      this.db
        .prepare(
          `UPDATE ${this.tables.jobs} SET stage='dirty', updated_at=?
        WHERE namespace_id=? AND scope=? AND stage='ready'`,
        )
        .run(Date.now(), namespaceId, scope);
    })();
  }

  dirty(namespaceId: number, scope = LOCAL_INDEX_SCOPE): readonly DirtyKey[] {
    return this.db
      .prepare(
        `SELECT source_key AS sourceKey, source_revision AS sourceRevision
      FROM ${this.tables.dirty} WHERE namespace_id=? AND scope=? ORDER BY source_key LIMIT 32`,
      )
      .all(namespaceId, scope) as DirtyKey[];
  }

  dirtyForKeys(
    lease: IndexLease,
    keys: readonly string[],
  ): readonly DirtyKey[] {
    if (!keys.length) return [];
    return this.db
      .prepare(
        `SELECT source_key AS sourceKey, source_revision AS sourceRevision
      FROM ${this.tables.dirty} WHERE namespace_id=? AND scope=? AND source_key IN (${keys.map(() => '?').join(',')})`,
      )
      .all(lease.namespaceId, lease.scope, ...keys) as DirtyKey[];
  }

  /** Publication checks the queue again under the write lock. */
  coversDirtyQueue(lease: IndexLease, keys: readonly string[]): boolean {
    return (
      keys.length > 0 &&
      !this.db
        .prepare(
          `SELECT 1 FROM ${this.tables.dirty}
      WHERE namespace_id=? AND scope=? AND source_key NOT IN (${keys.map(() => '?').join(',')}) LIMIT 1`,
        )
        .get(lease.namespaceId, lease.scope, ...keys)
    );
  }

  /** Before DDL, persist relational hash pages or a non-ready job status. */
  checkpoint(
    lease: IndexLease,
    progress: IndexProgress,
    write: () => boolean,
  ): IndexLease | null {
    if (progress.stage === 'ready')
      throw new Error('Readiness requires vector publication');
    return this.commit(lease, progress, write, []);
  }

  /**
   * Run synchronous source/owner/consent checks and vector writes under the same
   * lock. Return false to discard a stale page. Never run inference in write.
   */
  publish(
    lease: IndexLease,
    progress: IndexProgress,
    write: (handle: VectorIndexHandle) => boolean,
    acknowledged: readonly DirtyKey[] = [],
  ): IndexLease | null {
    return this.commit(
      lease,
      progress,
      () => {
        const handle = this.reader.resolve(lease);
        return handle !== null && write(handle);
      },
      acknowledged,
    );
  }

  private commit(
    lease: IndexLease,
    progress: IndexProgress,
    write: () => boolean,
    acknowledged: readonly DirtyKey[],
  ): IndexLease | null {
    const { stage, cursor, completed, total, errorCode } = progress;
    if (
      !validRoute(lease) ||
      !Number.isSafeInteger(completed) ||
      !Number.isSafeInteger(total) ||
      completed < 0 ||
      total < completed ||
      (stage === 'ready' && (completed !== total || errorCode != null)) ||
      !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(stage) ||
      (errorCode != null && !/^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/.test(errorCode))
    ) {
      throw new RangeError('Invalid vector job progress');
    }
    const {
      namespaceId,
      scope,
      generation,
      selectionRevision,
      owner,
      sequence,
    } = lease;
    try {
      return this.db.transaction(() => {
        const result = this.db
          .prepare(
            `UPDATE ${this.tables.jobs} SET sequence=sequence+1
          WHERE namespace_id=? AND scope=? AND generation=? AND selection_revision=?
          AND lease_owner=? AND sequence=? AND lease_expiry>?
          AND EXISTS (SELECT 1 FROM ${this.tables.meta} WHERE namespace_id=? AND generation=? AND dim=?)`,
          )
          .run(
            namespaceId,
            scope,
            generation,
            selectionRevision,
            owner,
            sequence,
            Date.now(),
            namespaceId,
            generation,
            lease.dim,
          );
        if (!result.changes || write() !== true) throw stale;
        if (acknowledged.length) {
          const remove = this.db.prepare(`DELETE FROM ${this.tables.dirty}
            WHERE namespace_id=? AND scope=? AND source_key=? AND source_revision=?`);
          for (const key of acknowledged) {
            if (
              !remove.run(namespaceId, scope, key.sourceKey, key.sourceRevision)
                .changes
            )
              throw stale;
          }
        }
        if (stage === 'ready' && this.dirty(namespaceId, scope).length)
          throw stale;
        const now = Date.now();
        if (
          !this.db
            .prepare(
              `UPDATE ${this.tables.jobs} SET stage=?, cursor=?, completed=?,
          total=?, error_code=?, updated_at=? WHERE namespace_id=? AND scope=? AND sequence=?
          AND lease_expiry>? AND lease_owner=? AND generation=? AND selection_revision=?`,
            )
            .run(
              stage,
              cursor,
              completed,
              total,
              errorCode ?? null,
              now,
              namespaceId,
              scope,
              sequence + 1,
              now,
              owner,
              generation,
              selectionRevision,
            ).changes
        )
          throw stale;
        return Object.freeze({ ...lease, sequence: sequence + 1 });
      })();
    } catch (error) {
      if (error !== stale) throw error;
      // A stale lease is expected: the transaction rolled back, caller must re-read the job.
      return null;
    }
  }
}
