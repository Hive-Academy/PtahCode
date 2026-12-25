import type { Space } from './embedder/embedder.interface';
import {
  INDEX_REGISTRY_BY_KIND,
  VECTOR_BASE_TABLE_BY_KIND,
  VECTOR_DELETE_SOURCE_BY_KIND,
  assertNeverIndexKind,
} from './embedding-index.types';
import type {
  IndexKind,
  IndexLease,
  IndexRegistryTables,
  Route,
  VectorIndexHandle,
} from './embedding-index.types';
import type { SqliteDatabase } from './sqlite-connection.service';

/** Host-private SQLite fields. The caller validates the destination and
 * recomputes consent against the canonical root before authorizing a call. */
export interface EmbeddingWorkspaceRow {
  readonly workspace_root: string;
  readonly source_root: string | null;
  readonly directory_id: string | null;
  readonly provider_id:
    'local' | 'openai-compat' | 'voyage' | 'cohere' | 'jina';
  readonly endpoint: string | null;
  readonly model_id: string | null;
  readonly dim: number | null;
  readonly rerank_model: string | null;
  readonly selection_revision: number;
  readonly consent_digest: string | null;
  readonly consent_at: number | null;
  readonly consent_marker: string | null;
}

export function readEmbeddingWorkspace(
  db: SqliteDatabase,
  workspaceRoot: string,
  identity?: string,
): EmbeddingWorkspaceRow | null {
  const row = db
    .prepare(
      `SELECT workspace_root, source_root, directory_id, provider_id, endpoint, model_id, dim,
    rerank_model, selection_revision, consent_digest, consent_at, consent_marker
    FROM embedding_workspace WHERE directory_id=@identity OR workspace_root=@workspaceRoot
    ORDER BY directory_id=@identity DESC, selection_revision DESC, provider_id='local' DESC LIMIT 1`,
    )
    .get({ workspaceRoot, identity: identity ?? null }) as
    EmbeddingWorkspaceRow | undefined;
  return row ?? null;
}

interface Namespace extends Space {
  namespaceId: number;
  kind: IndexKind;
  generation: number;
  schemaState: 'pending' | 'ready';
}

/**
 * Namespace projection against one registry's metadata table. Memory and code
 * both resolve to `embedding_index_meta`, so the string this produces for them
 * is byte-identical to the constant it replaced.
 */
function selectNamespace(tables: IndexRegistryTables): string {
  return `SELECT namespace_id AS namespaceId, kind,
  provider_id AS providerId, endpoint_id AS endpointId, model_id AS modelId,
  format_revision AS formatRevision, generation, dim, schema_state AS schemaState
  FROM ${tables.meta}`;
}

function validSpace(space: Space, kind: IndexKind): boolean {
  return (
    kind in VECTOR_BASE_TABLE_BY_KIND &&
    Number.isSafeInteger(space.dim) &&
    space.dim >= 32 &&
    space.dim <= 4096 &&
    [
      space.providerId,
      space.modelId,
      space.endpointId,
      space.formatRevision,
    ].every((value) => typeof value === 'string' && value.trim().length > 0) &&
    (space.providerId === 'local'
      ? space.endpointId === 'local'
      : /^[a-f0-9]{64}$/.test(space.endpointId))
  );
}

export function validRoute(route: Route): boolean {
  return (
    Number.isSafeInteger(route.namespaceId) &&
    route.namespaceId > 0 &&
    Number.isSafeInteger(route.generation) &&
    route.generation > 0 &&
    Number.isSafeInteger(route.selectionRevision) &&
    route.selectionRevision >= 0 &&
    Number.isSafeInteger(route.dim) &&
    route.dim >= 32 &&
    route.dim <= 4096
  );
}

function handleFor(
  row: Namespace,
  selectionRevision: number,
): VectorIndexHandle {
  const {
    namespaceId,
    kind,
    generation,
    dim,
    providerId,
    endpointId,
    modelId,
    formatRevision,
  } = row;
  const route = { namespaceId, generation, dim, selectionRevision };
  if (!validRoute(route) || !validSpace(row, kind)) {
    throw new RangeError('Invalid vector namespace');
  }
  // Exhaustive per-kind map, never a binary ternary: knowledge and memory
  // have independent AUTOINCREMENT sequences, so both own a namespace_id 1.
  // Distinct base names are the only thing keeping their vector tables apart.
  const base = VECTOR_BASE_TABLE_BY_KIND[kind];
  const table = `${base}_${namespaceId}${generation === 1 ? '' : '_g' + generation}`;
  const space = Object.freeze({
    dim,
    providerId,
    endpointId,
    modelId,
    formatRevision,
  });
  return Object.freeze({ ...route, kind, space, table });
}

// Only accept DDL produced here, including implicit rowid and the deletion target.
function tableSql({ table, dim }: VectorIndexHandle): string {
  return `CREATE VIRTUAL TABLE ${table} USING vec0(embedding FLOAT[${dim}])`;
}

function needsDeleteTrigger(handle: VectorIndexHandle): boolean {
  switch (handle.kind) {
    case 'memory':
      return true;
    // A knowledge chunk belongs to exactly one source and is never shared by
    // hash, so it always needs the trigger. Without it a cascaded chunk delete
    // leaves its vector behind, the orphan hazard 0013_code_symbols.ts:48-49
    // recorded and acceptance criterion 18 forbids.
    case 'knowledge':
      return true;
    case 'code':
      return handle.space.providerId !== 'local';
    default:
      return assertNeverIndexKind(handle.kind);
  }
}

function triggerSql({ table, kind, namespaceId }: VectorIndexHandle): string {
  switch (kind) {
    // BYO code is shared by hash. Only removal of the final key releases the
    // vector. Deleting an individual source occurrence must leave it intact.
    case 'code':
      return `CREATE TRIGGER ${table}_ad AFTER DELETE ON code_vector_keys
      WHEN old.namespace_id = ${namespaceId} BEGIN
      DELETE FROM ${table} WHERE rowid = old.vector_id;
    END`;
    case 'memory':
    case 'knowledge':
      return `CREATE TRIGGER ${table}_ad AFTER DELETE ON ${VECTOR_DELETE_SOURCE_BY_KIND[kind]} BEGIN
    DELETE FROM ${table} WHERE rowid = old.rowid;
  END`;
    default:
      return assertNeverIndexKind(kind);
  }
}

class ExpiredLease extends Error {}

/** No DDL or lease acquisition. Use withResolved to pin a read across statements. */
export class VectorIndexReader {
  /**
   * The registry this instance reads. Memory and code share one registry, so a
   * default instance serves both exactly as before. Knowledge has its own
   * registry (D16-REVISED), so a knowledge instance is constructed separately
   * and every method rejects a kind that does not belong to it.
   */
  protected readonly tables: IndexRegistryTables;
  protected readonly registryKind: IndexKind;

  constructor(
    protected readonly db: SqliteDatabase,
    registryKind: IndexKind = 'memory',
  ) {
    this.registryKind = registryKind;
    this.tables = INDEX_REGISTRY_BY_KIND[registryKind];
  }

  /** Fail closed rather than read a kind out of the wrong registry table. */
  protected assertOwnKind(kind: IndexKind): void {
    if (INDEX_REGISTRY_BY_KIND[kind] !== this.tables) {
      throw new RangeError(
        `Vector index kind '${kind}' does not belong to the '${this.registryKind}' registry`,
      );
    }
  }

  protected get selectNamespaceSql(): string {
    return selectNamespace(this.tables);
  }

  lookup(space: Space, kind: IndexKind, selectionRevision = 0): Route | null {
    if (!validSpace(space, kind))
      throw new RangeError('Invalid embedding space');
    this.assertOwnKind(kind);
    const row = this.db
      .prepare(
        `${this.selectNamespaceSql}
      WHERE kind=? AND provider_id=? AND endpoint_id=? AND model_id=?
        AND dim=? AND format_revision=?`,
      )
      .get(
        kind,
        space.providerId,
        space.endpointId,
        space.modelId,
        space.dim,
        space.formatRevision,
      ) as Namespace | undefined;
    if (!row) return null;
    const { namespaceId, generation, dim } = handleFor(row, selectionRevision);
    return Object.freeze({ namespaceId, generation, dim, selectionRevision });
  }

  resolve(route: Route): VectorIndexHandle | null {
    if (!this.db.inTransaction) {
      return this.db.transaction(() => this.resolveInSnapshot(route))();
    }
    return this.resolveInSnapshot(route);
  }

  private resolveInSnapshot(route: Route): VectorIndexHandle | null {
    if (!validRoute(route) || !this.available()) return null;
    const row = this.db
      .prepare(
        `${this.selectNamespaceSql}
      WHERE namespace_id=? AND generation=? AND dim=? AND schema_state='ready'`,
      )
      .get(route.namespaceId, route.generation, route.dim) as
      Namespace | undefined;
    if (!row || !validSpace(row, row.kind)) return null;
    const handle = handleFor(row, route.selectionRevision);
    return this.matches(handle) ? handle : null;
  }

  withResolved<T>(
    route: Route,
    read: (handle: VectorIndexHandle) => T,
  ): T | null {
    return this.db.transaction(() => {
      const handle = this.resolveInSnapshot(route);
      return handle ? read(handle) : null;
    })();
  }

  available(): boolean {
    return (
      !!this.db
        .prepare("SELECT 1 FROM pragma_module_list WHERE name='vec0'")
        .get() &&
      !!this.db
        .prepare(
          `SELECT 1 FROM sqlite_schema
        WHERE type='table' AND name='${this.tables.meta}'`,
        )
        .get() &&
      !!this.db
        .prepare(
          `SELECT 1 WHERE
        (SELECT count(*) FROM schema_migrations WHERE version IN (${this.requiredMigrations.join(',')}))=${this.requiredMigrations.length}
        AND NOT EXISTS (SELECT 1 FROM schema_migrations_vec_pending)`,
        )
        .get()
    );
  }

  /**
   * Migrations that must have run before this registry's vector tables may be
   * touched. Memory and code keep the shipped list unchanged; knowledge adds
   * 104, which creates its own registry and `knowledge_chunk`.
   */
  protected get requiredMigrations(): readonly number[] {
    return this.registryKind === 'knowledge'
      ? [7, 13, 19, 98, 104]
      : [7, 13, 19, 98];
  }

  private matches(handle: VectorIndexHandle): boolean {
    const exists = this.db.prepare(
      'SELECT 1 FROM sqlite_schema WHERE name=? AND sql=?',
    );
    return (
      !!exists.get(handle.table, tableSql(handle)) &&
      (!needsDeleteTrigger(handle) ||
        !!exists.get(`${handle.table}_ad`, triggerSql(handle)))
    );
  }
}

/** Writer only. Call ensure from a background maintenance window after preflight. */
export class VectorIndexSchemaService extends VectorIndexReader {
  /** Reserve identity before hash normalization or while vec is unavailable. */
  register(space: Space, kind: IndexKind, selectionRevision = 0): Route {
    const existing = this.lookup(space, kind, selectionRevision);
    if (existing) return existing;
    if (!Number.isSafeInteger(selectionRevision) || selectionRevision < 0) {
      throw new RangeError('Invalid selection revision');
    }
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO ${this.tables.meta}
      (kind, provider_id, endpoint_id, model_id, dim, format_revision, created_at, updated_at)
      VALUES (?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING`,
      )
      .run(
        kind,
        space.providerId,
        space.endpointId,
        space.modelId,
        space.dim,
        space.formatRevision,
        now,
        now,
      );
    const route = this.lookup(space, kind, selectionRevision);
    if (!route) throw new Error('Vector namespace registration failed');
    return route;
  }

  /**
   * Retirement is shared-registry only.
   *
   * `embedding_retired_tables` is keyed by `(namespace_id, generation)` with no
   * kind, and it is created at runtime, not by a migration, so U5 forbids
   * widening it here. With an independent knowledge sequence, knowledge
   * namespace 1 and memory namespace 1 would be indistinguishable in it.
   * Version 1 therefore never retires a knowledge namespace: a knowledge base
   * pins one local embedding space (U3) and cannot change it. Both retirement
   * entry points fail closed on a knowledge registry rather than risk draining
   * a memory vector table.
   */
  private get retirementSupported(): boolean {
    return this.registryKind !== 'knowledge';
  }

  hasRetiredTables(): boolean {
    if (!this.retirementSupported) return false;
    return (
      this.exists('memory_chunks_vec') ||
      this.exists('code_symbols_vec') ||
      (this.exists('embedding_retired_tables') &&
        !!this.db
          .prepare('SELECT 1 FROM embedding_retired_tables LIMIT 1')
          .get())
    );
  }

  /** The shadows themselves record retirement progress across restarts. */
  retireBatch(): boolean {
    if (!this.retirementSupported) return false;
    if (!this.available()) return false;
    return this.maintenance(() => {
      for (const table of ['memory_chunks_vec', 'code_symbols_vec']) {
        if (this.drain(table)) return true;
      }
      if (!this.exists('embedding_retired_tables')) return false;
      const retired = this.db
        .prepare(
          'SELECT namespace_id, generation FROM embedding_retired_tables LIMIT 1',
        )
        .get() as { namespace_id: number; generation: number } | undefined;
      if (!retired) return false;
      const row = this.db
        .prepare(
          `${this.selectNamespaceSql} WHERE namespace_id=? AND generation>?`,
        )
        .get(retired.namespace_id, retired.generation) as Namespace | undefined;
      if (!row) throw new Error('Invalid retired vector generation');
      const old = handleFor({ ...row, generation: retired.generation }, 0);
      if (this.drain(old.table)) return true;
      // A reactivated namespace owns its keys again. Its fresh table
      // reuses the stable vector ids during the backfill.
      if (row.schemaState === 'pending' && this.discardKeys(row)) return true;
      this.db
        .prepare(
          'DELETE FROM embedding_retired_tables WHERE namespace_id=? AND generation=?',
        )
        .run(old.namespaceId, old.generation);
      return true;
    });
  }

  private exists(table: string) {
    return !!this.db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?")
      .get(table);
  }

  private drain(table: string) {
    if (!this.exists(table)) return false;
    // Read only a bounded key page. vec0 releases the underlying chunk
    // when its last row is deleted. Point deletes avoid a virtual table scan.
    this.db.exec(`DROP TRIGGER IF EXISTS ${table}_ad`);
    const keys = this.db
      .prepare(
        `SELECT CAST(rowid AS TEXT) AS id FROM ${table}_rowids ORDER BY rowid LIMIT 128`,
      )
      .all() as { id: string }[];
    if (keys.length) {
      const remove = this.db.prepare(`DELETE FROM ${table} WHERE rowid=?`);
      const start = performance.now();
      for (const key of keys) {
        remove.run(BigInt(key.id));
        if (performance.now() - start >= 10) break;
      }
      return true;
    }
    this.db.exec(`DROP TABLE ${table}`);
    return true;
  }

  private discardKeys(owner: Namespace): boolean {
    const id = owner.namespaceId;
    const dirty = this.db
      .prepare(
        `DELETE FROM ${this.tables.dirty}
      WHERE (namespace_id,scope,source_key) IN
      (SELECT namespace_id,scope,source_key FROM ${this.tables.dirty} WHERE namespace_id=? LIMIT 256)`,
      )
      .run(id);
    if (dirty.changes) return true;
    // Only code populates code_vector_keys, because only BYO code vectors are
    // shared by hash. Memory and knowledge both take the direct per-row delete
    // trigger instead, so taking the non-code branch here is correct for them.
    return (
      owner.kind === 'code' &&
      this.db
        .prepare(
          `DELETE FROM code_vector_keys WHERE vector_id IN
      (SELECT vector_id FROM code_vector_keys WHERE namespace_id=? LIMIT 256)`,
        )
        .run(id).changes > 0
    );
  }

  private retireOwner(owner: Namespace, now: number) {
    if (!this.retirementSupported) {
      throw new RangeError(
        'Knowledge vector namespace retirement is not supported; the embedding space of a knowledge base is fixed',
      );
    }
    const id = owner.namespaceId;
    const handle = handleFor(owner, 0);
    if (needsDeleteTrigger(handle))
      this.db.exec(`DROP TRIGGER IF EXISTS ${handle.table}_ad`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS embedding_retired_tables (
      namespace_id INTEGER NOT NULL, generation INTEGER NOT NULL,
      PRIMARY KEY(namespace_id, generation)) WITHOUT ROWID`);
    this.db
      .prepare('INSERT INTO embedding_retired_tables VALUES (?,?)')
      .run(id, owner.generation);
    this.db
      .prepare(
        `UPDATE ${this.tables.meta} SET schema_state='pending',
      generation=generation+1, updated_at=? WHERE namespace_id=?`,
      )
      .run(now, id);
    this.db
      .prepare(
        `UPDATE ${this.tables.jobs} SET generation=?, stage='pending',
      cursor=NULL, completed=0, total=0, lease_owner=NULL, lease_expiry=NULL,
      sequence=sequence+1, error_code=NULL, updated_at=? WHERE namespace_id=?`,
      )
      .run(owner.generation + 1, now, id);
    this.discardKeys(owner);
  }

  ensure(
    space: Space,
    kind: IndexKind,
    lease?: IndexLease,
  ): VectorIndexHandle | null {
    if (!validSpace(space, kind))
      throw new RangeError('Invalid embedding space');
    this.assertOwnKind(kind);
    if (!this.available()) return null;
    try {
      return this.maintenance(() => this.install(space, kind, lease));
    } catch (error) {
      // degradation-audit: reported - caller defers and reclaims the lease.
      if (error instanceof ExpiredLease) return null;
      throw error;
    }
  }

  private maintenance<T>(work: () => T): T {
    if (this.db.inTransaction)
      throw new Error('Vector maintenance requires its own transaction');
    const timeout = Number(this.db.pragma('busy_timeout', { simple: true }));
    if (!Number.isSafeInteger(timeout) || timeout < 0)
      throw new Error('Invalid busy timeout');
    this.db.pragma('busy_timeout = 20');
    try {
      this.db.exec('BEGIN IMMEDIATE');
      const result = work();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      if (this.db.inTransaction) this.db.exec('ROLLBACK');
      throw error;
    } finally {
      this.db.pragma(`busy_timeout = ${timeout}`);
    }
  }

  private install(
    space: Space,
    kind: IndexKind,
    lease?: IndexLease,
  ): VectorIndexHandle | null {
    const route = this.register(space, kind, lease?.selectionRevision);
    const now = Date.now();
    const fence =
      lease &&
      (this.db
        .prepare(
          `SELECT lease_expiry AS expires FROM ${this.tables.jobs} WHERE namespace_id=? AND scope=?
        AND generation=? AND selection_revision=? AND sequence=? AND lease_owner=? AND lease_expiry>?`,
        )
        .get(
          route.namespaceId,
          lease.scope,
          route.generation,
          route.selectionRevision,
          lease.sequence,
          lease.owner,
          now,
        ) as { expires: number } | undefined);
    if (
      lease &&
      (lease.namespaceId !== route.namespaceId ||
        lease.dim !== route.dim ||
        lease.generation !== route.generation ||
        !fence)
    )
      return null;
    const current = this.resolve(route);
    if (current) return current;
    const owner = this.db
      .prepare(
        `${this.selectNamespaceSql} WHERE schema_state='ready'
      AND (namespace_id=? OR (kind=? AND provider_id='local' AND ?='local'))`,
      )
      .get(route.namespaceId, kind, space.providerId) as Namespace | undefined;
    if (
      this.db
        .prepare(
          `SELECT 1 FROM ${this.tables.jobs}
      WHERE namespace_id IN (?,?) AND lease_expiry>? AND lease_owner IS NOT NULL
        AND NOT (namespace_id=? AND scope=? AND lease_owner=?)`,
        )
        .get(
          route.namespaceId,
          owner?.namespaceId ?? route.namespaceId,
          now,
          route.namespaceId,
          lease?.scope ?? '',
          lease?.owner ?? '',
        )
    )
      return null;

    // Verify the installed extension interprets a float32 payload at this
    // width before retiring a table. CREATE vec0 is also inside the rollback.
    const supported = this.db
      .prepare('SELECT 1 WHERE vec_length(zeroblob(?))=?')
      .get(route.dim * Float32Array.BYTES_PER_ELEMENT, route.dim);
    if (!supported) throw new RangeError('Unsupported vector dimension');
    if (owner) this.retireOwner(owner, now);
    const next = this.register(space, kind, route.selectionRevision);
    const handle = handleFor(
      { ...space, ...next, kind, schemaState: 'pending' },
      next.selectionRevision,
    );
    this.db.exec(tableSql(handle));
    // Memory only: clears a pre-namespace legacy trigger. Code has none, and
    // knowledge is newer than namespacing, so neither needs an equivalent.
    if (kind === 'memory' && space.providerId === 'local')
      this.db.exec('DROP TRIGGER IF EXISTS memory_chunks_vec_ad');
    if (needsDeleteTrigger(handle)) this.db.exec(triggerSql(handle));
    this.db
      .prepare(
        `UPDATE ${this.tables.meta} SET schema_state='ready', updated_at=?
      WHERE namespace_id=?`,
      )
      .run(now, next.namespaceId);
    const installed = this.resolve(next);
    if (!installed) throw new Error('Vector schema verification failed');
    // A same-namespace repair resets the job, so retain the original
    // deadline while BEGIN IMMEDIATE excludes competing claims.
    if (fence && Date.now() >= fence.expires) throw new ExpiredLease();
    return installed;
  }
}
