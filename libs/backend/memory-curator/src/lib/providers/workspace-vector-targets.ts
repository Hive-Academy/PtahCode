import { randomUUID } from 'node:crypto';
import {
  VectorIndexSchemaService,
  VectorIndexRegistry,
  VectorIndexReader,
  type SqliteDatabase,
  type IndexKind,
  type IndexLease,
  type VectorIndexHandle,
  type Route,
} from '@ptah-extension/persistence-sqlite';
import type { ReembedProgressWire } from '@ptah-extension/shared';
import { publish, textHash, type CodeSource } from '../code-vector-keys';
import {
  authorize,
  workspaceTableAvailable,
  type Authorization,
} from './workspace-embedding-settings';
import type { EmbeddingProviderRouter } from './embedding-provider-router';

function selections(db: SqliteDatabase) {
  if (!workspaceTableAvailable(db)) return [];
  const roots = db
    .prepare(
      "SELECT workspace_root FROM embedding_workspace WHERE provider_id!='local'",
    )
    .all() as { workspace_root: string }[];
  return roots
    .map((r) => authorize(db, r.workspace_root))
    .filter((a): a is Authorization => !!a);
}

// Writers without secret access also queue changes. Absent namespaces start with a full scan.
export function queueWorkspaceVectors(
  db: SqliteDatabase,
  kind: IndexKind,
  keys: readonly string[],
  memoryId?: string,
) {
  const targets = selections(db);
  if (!targets.length) return;
  const reader = new VectorIndexReader(db);
  const registry = new VectorIndexRegistry(db);
  const root = memoryId
    ? (
        db
          .prepare('SELECT workspace_root FROM memories WHERE id=?')
          .get(memoryId) as { workspace_root: string | null } | undefined
      )?.workspace_root
    : null;
  for (const auth of targets) {
    if (kind === 'memory' && auth.root !== root) continue;
    const route = reader.lookup(auth.space, kind, auth.revision);
    if (!route) continue;
    for (const sourceKey of new Set(keys))
      registry.markDirty(
        route.namespaceId,
        { sourceKey, sourceRevision: randomUUID() },
        auth.root,
      );
  }
}

function eligibleRoots(db: SqliteDatabase, handle: VectorIndexHandle) {
  const reader = new VectorIndexReader(db);
  return new Set(
    selections(db)
      .filter(
        (a) =>
          reader.lookup(a.space, handle.kind)?.namespaceId ===
          handle.namespaceId,
      )
      .map((a) => a.root),
  );
}

function releaseKeys(
  db: SqliteDatabase,
  handle: VectorIndexHandle,
  hashes: readonly string[],
) {
  if (!hashes.length) return;
  const roots = eligibleRoots(db, handle);
  const refs = db.prepare(
    'SELECT DISTINCT workspace_root FROM code_symbols WHERE text_hash=?',
  );
  const remove = db.prepare(
    'DELETE FROM code_vector_keys WHERE namespace_id=? AND text_hash=?',
  );
  for (const hash of hashes) {
    const rows = refs.all(hash) as { workspace_root: string }[];
    if (!rows.some((r) => roots.has(r.workspace_root)))
      remove.run(handle.namespaceId, hash);
  }
}

// A stale job is also the durable cleanup cursor. Drop shared keys only after the last authorized reference.
function retire(db: SqliteDatabase, route: Route, root: string) {
  const handle = new VectorIndexReader(db).resolve(route);
  if (!handle) return;
  db.transaction(() => {
    if (eligibleRoots(db, handle).has(root)) return;
    const job = new VectorIndexRegistry(db).job(route.namespaceId, root);
    if (!job || (job.leaseExpiry ?? 0) > Date.now()) return;
    const cursor = job.stage === 'retiring' ? Number(job.cursor) : 0;
    const rows = (
      handle.kind === 'code'
        ? db
            .prepare(
              'SELECT vector_id AS id,text_hash FROM code_vector_keys WHERE namespace_id=? AND vector_id>? ORDER BY vector_id LIMIT 64',
            )
            .all(route.namespaceId, cursor)
        : db
            .prepare(
              'SELECT c.rowid AS id FROM memory_chunks c JOIN memories m ON m.id=c.memory_id WHERE m.workspace_root=? AND c.rowid>? ORDER BY c.rowid LIMIT 64',
            )
            .all(root, cursor)
    ) as { id: number; text_hash: string }[];
    if (handle.kind === 'code')
      releaseKeys(
        db,
        handle,
        rows.map((r) => r.text_hash),
      );
    else {
      const drop = db.prepare(`DELETE FROM ${handle.table} WHERE rowid=?`);
      for (const row of rows) drop.run(BigInt(row.id));
    }
    if (rows.length)
      db.prepare(
        "UPDATE embedding_index_jobs SET stage='retiring',cursor=? WHERE namespace_id=? AND scope=?",
      ).run(String(rows[rows.length - 1].id), route.namespaceId, root);
    else {
      db.prepare(
        'DELETE FROM embedding_index_dirty WHERE namespace_id=? AND scope=?',
      ).run(route.namespaceId, root);
      db.prepare(
        'DELETE FROM embedding_index_jobs WHERE namespace_id=? AND scope=?',
      ).run(route.namespaceId, root);
    }
  })();
}

type Source = CodeSource & { rowid: number; owner_bot_id: string | null };
const memoryFrom =
  'FROM memory_chunks c JOIN memories m ON m.id=c.memory_id WHERE m.workspace_root=? AND m.quarantined_at IS NULL AND c.owned=(m.owner_bot_id IS NOT NULL)';
const codeFrom = 'FROM code_symbols WHERE workspace_root=?';
function page(
  db: SqliteDatabase,
  handle: VectorIndexHandle,
  root: string,
  cursor: string | null,
  keys: string[],
) {
  const code = handle.kind === 'code';
  const select = code
    ? `SELECT rowid,id,workspace_root,text,text_hash ${codeFrom}`
    : `SELECT c.rowid,c.id,m.workspace_root,c.text,m.owner_bot_id ${memoryFrom}`;
  const key = code ? 'text_hash' : 'c.id';
  const where = keys.length
    ? `${key} IN (${keys.map(() => '?').join(',')})`
    : `${key}>?`;
  const rows = db
    .prepare(`${select} AND ${where} GROUP BY ${key} ORDER BY ${key} LIMIT 32`)
    .all(root, ...(keys.length ? keys : [cursor ?? ''])) as Source[];
  const exists = code
    ? db.prepare(
        `SELECT 1 FROM code_vector_keys k JOIN ${handle.table} v ON v.rowid=k.vector_id WHERE k.namespace_id=? AND k.text_hash=?`,
      )
    : db.prepare(`SELECT 1 FROM ${handle.table} WHERE rowid=?`);
  const missing = rows.filter((row) =>
    code
      ? !exists.get(handle.namespaceId, row.text_hash)
      : !exists.get(BigInt(row.rowid)),
  );
  const last = rows[rows.length - 1];
  return {
    missing,
    next: last ? (code ? last.text_hash : last.id) : null,
    count: rows.length,
  };
}

async function processPage(
  db: SqliteDatabase,
  router: EmbeddingProviderRouter,
  auth: Authorization,
  lease: IndexLease,
  handle: VectorIndexHandle,
) {
  const registry = new VectorIndexRegistry(db);
  const job = registry.job(lease.namespaceId, auth.root);
  if (!job) return;
  const code = handle.kind === 'code';
  const draining = job.stage === 'dirty';
  const dirty = draining ? registry.dirty(lease.namespaceId, auth.root) : [];
  const keys = dirty.map((k) => k.sourceKey);
  const batch =
    draining && !keys.length
      ? { missing: [], next: null, count: 0 }
      : page(db, handle, auth.root, job.cursor, keys);
  const valid = () =>
    router.current(auth) &&
    batch.missing.every((row) =>
      code
        ? textHash(row.text) === row.text_hash &&
          !!db
            .prepare(
              'SELECT 1 FROM code_symbols WHERE id=? AND workspace_root=? AND text_hash=? AND text=?',
            )
            .get(row.id, auth.root, row.text_hash, row.text)
        : !!db
            .prepare(
              `SELECT 1 ${memoryFrom} AND c.id=? AND c.rowid=? AND c.text=? AND m.owner_bot_id IS ?`,
            )
            .get(auth.root, row.id, row.rowid, row.text, row.owner_bot_id),
    );
  const count = () =>
    (
      db
        .prepare(
          code
            ? `SELECT count(DISTINCT text_hash) n ${codeFrom}`
            : `SELECT count(*) n ${memoryFrom}`,
        )
        .get(auth.root) as { n: number }
    ).n;
  const total = job.stage === 'pending' ? count() : job.total;
  // Never combine bot and ordinary documents in the same provider request.
  const groups = new Map<string | null, Source[]>();
  for (const row of batch.missing) {
    const owner = code ? null : row.owner_bot_id;
    const group = groups.get(owner) ?? [];
    group.push(row);
    groups.set(owner, group);
  }
  const vectors: Float32Array[] = [];
  batch.missing = [...groups.values()].flat();
  for (const group of groups.values())
    vectors.push(
      ...(await router.documents(
        auth,
        group.map((row) => row.text),
        valid,
      )),
    );
  const ready = draining && !keys.length;
  const completed = ready
    ? count()
    : Math.min(total, job.completed + batch.count);
  const next = registry.publish(
    lease,
    {
      cursor: batch.next,
      stage: ready ? 'ready' : draining || !batch.next ? 'dirty' : 'embedding',
      completed,
      total: ready ? completed : total,
    },
    (current) => {
      if (!valid()) return false;
      if (code) {
        releaseKeys(db, current, keys);
        return publish(db, current, batch.missing, vectors);
      }
      const insert = db.prepare(
        `INSERT INTO ${current.table}(rowid,embedding) VALUES (?,?)`,
      );
      for (const [i, row] of batch.missing.entries()) {
        const vector = vectors[i];
        if (vector?.length !== current.dim) return false;
        insert.run(
          BigInt(row.rowid),
          Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
        );
      }
      return true;
    },
    dirty,
  );
  if (next) registry.release(next);
}

export function workspaceProgress(
  db: SqliteDatabase,
  auth: Authorization,
): ReembedProgressWire {
  const reader = new VectorIndexReader(db);
  const registry = new VectorIndexRegistry(db);
  const job = (kind: IndexKind) => {
    const route = reader.lookup(auth.space, kind, auth.revision);
    const state = route && registry.job(route.namespaceId, auth.root);
    return state?.selectionRevision === auth.revision ? state : null;
  };
  const memory = job('memory'),
    code = job('code');
  const counts = (state: typeof memory) => ({
    done: state?.completed ?? 0,
    total: state?.total ?? 0,
  });
  return {
    jobId: 'workspace-' + auth.revision,
    generation: auth.revision,
    sequence: 1 + (memory?.sequence ?? 0) + (code?.sequence ?? 0),
    stage:
      memory?.stage === 'ready' && code?.stage === 'ready'
        ? 'ready'
        : memory || code
          ? 'embedding'
          : 'preparing',
    memory: counts(memory),
    code: counts(code),
  };
}

export function pendingWorkspacePage(
  db: SqliteDatabase,
  router: EmbeddingProviderRouter,
  owner: string,
) {
  if (!router.enabled) return;
  const schema = new VectorIndexSchemaService(db);
  const registry = new VectorIndexRegistry(db);
  const targets = selections(db);
  const jobs = db
    .prepare(
      "SELECT j.namespace_id AS namespaceId,j.scope,j.selection_revision AS selectionRevision,j.generation,i.dim,i.kind FROM embedding_index_jobs j JOIN embedding_index_meta i ON j.namespace_id=i.namespace_id WHERE i.provider_id!='local' AND COALESCE(j.lease_expiry,0)<=?",
    )
    .all(Date.now()) as (Route & { scope: string; kind: IndexKind })[];
  for (const job of jobs) {
    const auth = targets.find((a) => a.root === job.scope);
    if (
      (!auth ||
        schema.lookup(auth.space, job.kind)?.namespaceId !== job.namespaceId) &&
      schema.resolve(job)
    )
      return async () => retire(db, job, job.scope);
  }
  for (const auth of targets) {
    if ((router.failure(auth)?.until ?? 0) > Date.now()) continue;
    for (const kind of ['memory', 'code'] as const) {
      const route = schema.lookup(auth.space, kind, auth.revision);
      const job = route && registry.job(route.namespaceId, auth.root);
      if (
        route &&
        job?.stage === 'ready' &&
        job.selectionRevision === auth.revision &&
        schema.resolve(route)
      )
        continue;
      if ((job?.leaseExpiry ?? 0) > Date.now()) continue;
      if (
        route &&
        db
          .prepare(
            'SELECT 1 FROM embedding_index_jobs WHERE namespace_id=? AND lease_expiry>? AND lease_owner IS NOT NULL',
          )
          .get(route.namespaceId, Date.now())
      )
        continue;
      return async () => {
        if (!router.current(auth)) return;
        const lease = registry.claim(
          schema.register(auth.space, kind, auth.revision),
          owner,
          120000,
          auth.root,
        );
        if (!lease) return;
        try {
          const handle =
            schema.resolve(lease) ?? schema.ensure(auth.space, kind, lease);
          if (handle && handle.generation === lease.generation)
            await processPage(db, router, auth, lease, handle);
        } finally {
          registry.release(lease);
        }
      };
    }
  }
  return undefined;
}
