import type { IEmbedder, IndexKind, Space } from '@ptah-extension/persistence-sqlite';
import { LOCAL_INFERENCE } from './embedder/embedder-worker-protocol';

import type { SqlFragment } from './memory-partition';
import type { SqliteDbProvider } from './sqlite-reader-deps.types';
import {
  VectorIndexReader,
  type VectorIndexHandle,
} from '@ptah-extension/persistence-sqlite';

export interface VectorCandidate {
  readonly rowid: number;
  readonly distance: number;
}

/** Called inside VectorIndexReader.withResolved. Restrict the heap before expansion. */
export function codeVectorCandidates(
  connection: Pick<SqliteDbProvider, 'db'>,
  handle: VectorIndexHandle,
  embedding: Buffer,
  limit: number,
  root?: string,
): VectorCandidate[] {
  if (handle.kind !== 'code' || embedding.length !== handle.dim * 4) return [];
  const k = Math.max(1, Math.min(limit, 100));
  const filter = root === undefined ? '' : 'AND s.workspace_root = ?';
  const params = root === undefined ? [] : [root];
  const eligible = `SELECT DISTINCT v.vector_id FROM code_symbols s
    JOIN code_vector_keys v ON v.text_hash = s.text_hash
    WHERE v.namespace_id = ? ${filter}`;
  const nearest = connection.db
    .prepare(
      `
    SELECT rowid, distance FROM ${handle.table}
    WHERE embedding MATCH ? AND k = ? AND rowid IN (${eligible})
    ORDER BY distance`,
    )
    .all(embedding, k + 1, handle.namespaceId, ...params) as VectorCandidate[];
  if (!nearest.length) return [];
  // vec0 can cut a tie arbitrarily. Only pay for exact ordering on a boundary tie.
  const tied =
    nearest.length > k && nearest[k].distance === nearest[k - 1].distance;
  const candidates = tied
    ? `SELECT rowid, vec_distance_l2(embedding, ?) distance FROM ${handle.table}
       WHERE rowid IN (${eligible})`
    : 'VALUES ' + nearest.map(() => '(?, ?)').join(',');
  const values = tied
    ? [embedding, handle.namespaceId, ...params]
    : nearest.flatMap((hit) => [hit.rowid, hit.distance]);
  return connection.db
    .prepare(
      `
    WITH hits(vector_id, distance) AS MATERIALIZED (${candidates})
    SELECT s.rowid AS rowid, hits.distance FROM hits
    JOIN code_vector_keys v ON v.vector_id = hits.vector_id
    JOIN code_symbols s ON s.text_hash = v.text_hash
    WHERE v.namespace_id = ? ${filter}
    ORDER BY hits.distance, s.id LIMIT ?`,
    )
    .all(...values, handle.namespaceId, ...params, k) as VectorCandidate[];
}

/** Ownership and partition restrictions must be applied before KNN. */
export function prefilteredVectorCandidates(
  connection: Pick<SqliteDbProvider, 'db'>,
  embedding: Buffer,
  limit: number,
  eligible: SqlFragment,
  handle?: VectorIndexHandle,
  /**
   * The namespace kind this call is allowed to read. Defaults to `'memory'`,
   * which keeps every shipped caller byte-identical, as D16-EXTRACTION
   * requires. A knowledge caller passes `'knowledge'`; the KNN statement is the
   * same, only the namespace it resolves and the handle it accepts differ.
   */
  expectedKind: IndexKind = 'memory',
): VectorCandidate[] {
  if (!handle) {
    const reader = new VectorIndexReader(connection.db, expectedKind);
    const route = reader.lookup(localSpace(), expectedKind);
    return route
      ? (reader.withResolved(route, (current) =>
          prefilteredVectorCandidates(
            connection,
            embedding,
            limit,
            eligible,
            current,
            expectedKind,
          ),
        ) ?? [])
      : [];
  }
  if (handle.kind !== expectedKind || embedding.length !== handle.dim * 4)
    return [];
  const k = Math.max(1, Math.min(limit, 100));
  const statement = connection.db.prepare(`
    SELECT rowid, distance FROM ${handle.table}
    WHERE embedding MATCH ? AND k = ? AND rowid IN (${eligible.sql})
    ORDER BY distance
  `);
  const rows: VectorCandidate[] = [];
  for (const raw of statement.all(embedding, k, ...eligible.params)) {
    const candidate = parseCandidate(raw);
    if (candidate) rows.push(candidate);
  }
  return rows;
}

function parseCandidate(raw: unknown): VectorCandidate | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const rowid: unknown = Reflect.get(raw, 'rowid');
  const distance: unknown = Reflect.get(raw, 'distance');
  const id = typeof rowid === 'bigint' ? Number(rowid) : rowid;
  return typeof id === 'number' && typeof distance === 'number'
    ? { rowid: id, distance }
    : null;
}

export function localSpace(
  model: Pick<IEmbedder, 'modelId' | 'dim'> = LOCAL_INFERENCE.embedder,
): Space {
  return {
    providerId: 'local',
    endpointId: 'local',
    modelId: model.modelId,
    dim: model.dim,
    formatRevision: 'q8-cls-normalized-v1',
  };
}
