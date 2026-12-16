import {
  runMaintenance,
  type MaintenanceFile,
  type MaintenanceStatement,
} from './vector-maintenance';
import type { Space } from './embedder/embedder.interface';
import type {
  IndexKind,
  IndexLease,
  Route,
  VectorIndexHandle,
} from './embedding-index.types';
import type { SqliteDatabase } from './sqlite-connection.service';

interface Namespace extends Space {
  namespaceId: number;
  kind: IndexKind;
  generation: number;
  schemaState: 'pending' | 'ready';
}

const SELECT_NAMESPACE = `SELECT namespace_id AS namespaceId, kind,
  provider_id AS providerId, endpoint_id AS endpointId, model_id AS modelId,
  format_revision AS formatRevision, generation, dim, schema_state AS schemaState
  FROM embedding_index_meta`;

function validSpace(space: Space, kind: IndexKind): boolean {
  return (
    (kind === 'memory' || kind === 'code') &&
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
  const base = kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec';
  const table = providerId === 'local' ? base : `${base}_${namespaceId}`;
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

function triggerSql({ table }: VectorIndexHandle): string {
  return `CREATE TRIGGER ${table}_ad AFTER DELETE ON memory_chunks BEGIN
    DELETE FROM ${table} WHERE rowid = old.rowid;
  END`;
}

function retirement(owner: Namespace, now: number): MaintenanceStatement[] {
  const id = owner.namespaceId;
  const steps: MaintenanceStatement[] = [
    {
      sql: `UPDATE embedding_index_meta SET schema_state='pending',
      generation=generation+1, updated_at=? WHERE namespace_id=?`,
      params: [now, id],
    },
    {
      sql: `UPDATE embedding_index_jobs SET generation=?, stage='pending',
      cursor=NULL, completed=0, total=0, lease_owner=NULL, lease_expiry=NULL,
      sequence=sequence+1, error_code=NULL, updated_at=? WHERE namespace_id=?`,
      params: [owner.generation + 1, now, id],
    },
    {
      sql: 'DELETE FROM embedding_index_dirty WHERE namespace_id=?',
      params: [id],
    },
  ];
  if (owner.kind === 'code')
    steps.push({
      sql: 'DELETE FROM code_vector_keys WHERE namespace_id=?',
      params: [id],
    });
  return steps;
}

function replacementSql(handle: VectorIndexHandle): string {
  const { table, kind } = handle;
  return [
    kind === 'memory' ? `DROP TRIGGER IF EXISTS ${table}_ad` : '',
    `DROP TABLE IF EXISTS ${table}`,
    tableSql(handle),
    kind === 'memory' ? triggerSql(handle) : '',
  ]
    .filter(Boolean)
    .join(';');
}

/** No DDL or lease acquisition. Use withResolved to pin a read across statements. */
export class VectorIndexReader {
  constructor(protected readonly db: SqliteDatabase) {}

  lookup(space: Space, kind: IndexKind, selectionRevision = 0): Route | null {
    if (!validSpace(space, kind))
      throw new RangeError('Invalid embedding space');
    const row = this.db
      .prepare(
        `${SELECT_NAMESPACE}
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
        `${SELECT_NAMESPACE}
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
        WHERE type='table' AND name='embedding_index_meta'`,
        )
        .get() &&
      !!this.db
        .prepare(
          `SELECT 1 WHERE
        (SELECT count(*) FROM schema_migrations WHERE version IN (7,13,19,98))=4
        AND NOT EXISTS (SELECT 1 FROM schema_migrations_vec_pending)`,
        )
        .get()
    );
  }

  private matches(handle: VectorIndexHandle): boolean {
    const exists = this.db.prepare(
      'SELECT 1 FROM sqlite_schema WHERE name=? AND sql=?',
    );
    return (
      !!exists.get(handle.table, tableSql(handle)) &&
      (handle.kind === 'code' ||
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
        `INSERT INTO embedding_index_meta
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

  async countSources(kind: IndexKind, file?: MaintenanceFile): Promise<number> {
    const read =
      kind === 'memory'
        ? 'SELECT count(*) n FROM memory_chunks c JOIN memories m ON m.id=c.memory_id WHERE c.owned=(m.owner_bot_id IS NOT NULL)'
        : 'SELECT count(DISTINCT text_hash) n FROM code_symbols';
    const rows = file
      ? await runMaintenance<{ n: number }[]>(file, { read, params: [] })
      : (this.db.prepare(read).all() as { n: number }[]);
    return rows[0].n;
  }

  /** The coverage scan may visit every occurrence. Only return a repair page. */
  async localGaps(lease: IndexLease, file?: MaintenanceFile) {
    const handle = this.resolve(lease);
    if (!handle || handle.space.providerId !== 'local') return null;
    const memory = handle.kind === 'memory';
    const read = memory
      ? `SELECT c.id AS sourceKey,NULL AS orphan FROM memory_chunks c
      JOIN memories m ON m.id=c.memory_id
      LEFT JOIN memory_chunks_vec_rowids v ON v.rowid=c.rowid
      WHERE v.rowid IS NULL AND c.owned=(m.owner_bot_id IS NOT NULL)
      UNION ALL SELECT NULL, v.rowid FROM memory_chunks_vec_rowids v
      WHERE NOT EXISTS(SELECT 1 FROM memory_chunks c WHERE c.rowid=v.rowid) LIMIT 32`
      : `SELECT s.text_hash AS sourceKey,NULL AS orphan
        FROM (SELECT DISTINCT text_hash FROM code_symbols) s
        LEFT JOIN code_vector_keys k ON k.namespace_id=? AND k.text_hash=s.text_hash
        LEFT JOIN code_symbols_vec_rowids v ON v.rowid=k.vector_id
        WHERE v.rowid IS NULL AND s.text_hash IS NOT NULL
        UNION ALL SELECT text_hash,NULL FROM code_vector_keys k WHERE namespace_id=?
        AND NOT EXISTS(SELECT 1 FROM code_symbols s WHERE s.text_hash=k.text_hash)
        LIMIT 32`;
    const params = memory ? [] : [lease.namespaceId, lease.namespaceId];
    type Gap =
      { sourceKey: string; orphan: null } | { sourceKey: null; orphan: number };
    return file
      ? runMaintenance<Gap[]>(file, { read, params })
      : (this.db.prepare(read).all(...params) as Gap[]);
  }

  /** Legacy vec0 shadows can span gigabytes. Retire them off the host thread. */
  async installLocal(
    file: MaintenanceFile,
    space: Space,
    kind: IndexKind,
    lease: IndexLease,
  ) {
    const route = this.lookup(space, kind, lease.selectionRevision);
    if (
      !route ||
      route.namespaceId !== lease.namespaceId ||
      route.generation !== lease.generation ||
      space.providerId !== 'local' ||
      !this.available()
    )
      return null;
    const current = this.resolve(route);
    if (current) return current;
    const owner = this.db
      .prepare(
        `${SELECT_NAMESPACE} WHERE provider_id='local' AND kind=? AND schema_state='ready'`,
      )
      .get(kind) as Namespace | undefined;
    const job = this.db
      .prepare(
        'SELECT lease_expiry AS expires FROM embedding_index_jobs WHERE namespace_id=? AND scope=?',
      )
      .get(route.namespaceId, lease.scope) as { expires: number } | undefined;
    if (!job?.expires) return null;
    const handle = handleFor(
      { ...space, ...route, kind, schemaState: 'pending' },
      route.selectionRevision,
    );
    // Recheck both the observed owner and lease inside the worker's IMMEDIATE
    // transaction. A competing install or lease takeover invalidates this plan.
    const guard = {
      sql: `SELECT 1 FROM embedding_index_jobs j JOIN embedding_index_meta m USING(namespace_id)
      WHERE j.namespace_id=@id AND j.scope=@scope AND j.generation=@generation AND j.selection_revision=@revision
        AND j.sequence=@sequence AND j.lease_owner=@writer AND j.lease_expiry>@now AND m.generation=j.generation
        AND m.kind=@kind AND m.provider_id='local' AND m.dim=@dim AND m.model_id=@model AND m.format_revision=@format
        AND (SELECT namespace_id FROM embedding_index_meta WHERE kind=@kind AND provider_id='local' AND schema_state='ready') IS @previous
        AND NOT EXISTS(SELECT 1 FROM embedding_index_meta WHERE namespace_id=@previous AND generation<>@previousGeneration)
        AND NOT EXISTS(SELECT 1 FROM embedding_index_jobs WHERE namespace_id IN (@id,@previous)
          AND lease_expiry>@now AND lease_owner IS NOT NULL AND NOT(namespace_id=@id AND scope=@scope AND lease_owner=@writer))
        AND NOT EXISTS (SELECT 1 FROM schema_migrations_vec_pending)
        AND vec_length(zeroblob(@dim*4))=@dim AND m.endpoint_id=@endpoint`,
      params: {
        id: lease.namespaceId,
        scope: lease.scope,
        generation: lease.generation,
        revision: lease.selectionRevision,
        sequence: lease.sequence,
        writer: lease.owner,
        kind,
        dim: route.dim,
        model: space.modelId,
        format: space.formatRevision,
        previous: owner?.namespaceId ?? null,
        previousGeneration: owner?.generation ?? null,
        endpoint: space.endpointId,
      },
    };
    const installed = await runMaintenance<boolean>(file, {
      guard,
      namespaceId: route.namespaceId,
      expires: job.expires,
      retire: owner ? retirement(owner, Date.now()) : [],
      ddl: replacementSql(handle),
    });
    const next = installed && this.lookup(space, kind, route.selectionRevision);
    return next ? this.resolve(next) : null;
  }

  ensure(
    space: Space,
    kind: IndexKind,
    lease?: IndexLease,
  ): VectorIndexHandle | null {
    if (!validSpace(space, kind))
      throw new RangeError('Invalid embedding space');
    if (this.db.inTransaction)
      throw new Error('Vector maintenance requires its own transaction');
    const timeout = Number(this.db.pragma('busy_timeout', { simple: true }));
    if (!Number.isSafeInteger(timeout) || timeout < 0)
      throw new Error('Invalid busy timeout');
    this.db.pragma('busy_timeout = 100');
    try {
      if (!this.available()) return null;
      this.db.exec('BEGIN IMMEDIATE');
      const result = this.install(space, kind, lease);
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
    if (
      lease &&
      (lease.namespaceId !== route.namespaceId ||
        lease.dim !== route.dim ||
        lease.generation !== route.generation ||
        !this.db
          .prepare(
            `SELECT 1 FROM embedding_index_jobs WHERE namespace_id=? AND scope=?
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
          ))
    )
      return null;
    const current = this.resolve(route);
    if (current) return current;
    const owner = this.db
      .prepare(
        `${SELECT_NAMESPACE} WHERE schema_state='ready'
      AND (namespace_id=? OR (kind=? AND provider_id='local' AND ?='local'))`,
      )
      .get(route.namespaceId, kind, space.providerId) as Namespace | undefined;
    if (
      this.db
        .prepare(
          `SELECT 1 FROM embedding_index_jobs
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
    if (owner)
      for (const step of retirement(owner, now))
        this.db.prepare(step.sql).run(...step.params);
    const next = this.register(space, kind, route.selectionRevision);
    const handle = handleFor(
      { ...space, ...next, kind, schemaState: 'pending' },
      next.selectionRevision,
    );
    this.db.exec(replacementSql(handle));
    this.db
      .prepare(
        `UPDATE embedding_index_meta SET schema_state='ready', updated_at=?
      WHERE namespace_id=?`,
      )
      .run(now, next.namespaceId);
    const installed = this.resolve(next);
    if (!installed) throw new Error('Vector schema verification failed');
    return installed;
  }
}
