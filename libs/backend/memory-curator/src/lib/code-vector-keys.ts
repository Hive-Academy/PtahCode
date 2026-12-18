import { createHash } from 'node:crypto';
import type {
  SqliteDatabase,
  VectorIndexHandle,
} from '@ptah-extension/persistence-sqlite';

export function textHash(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface CodeSource {
  id: string;
  workspace_root: string;
  text: string;
  text_hash: string;
}

export function resolveMisses(
  db: SqliteDatabase,
  handle: VectorIndexHandle,
  hashes: Iterable<string>,
): CodeSource[] {
  if (handle.kind !== 'code') throw new Error('Expected code index');
  const lookup =
    db.prepare(`SELECT s.id,s.workspace_root,s.text,s.text_hash FROM code_symbols s
    WHERE s.text_hash=? AND NOT EXISTS (
      SELECT 1 FROM code_vector_keys k JOIN ${handle.table} v ON v.rowid=k.vector_id
      WHERE k.namespace_id=? AND k.text_hash=s.text_hash) LIMIT 1`);
  const sources: CodeSource[] = [];
  for (const hash of new Set(hashes)) {
    const row = lookup.get(hash, handle.namespaceId) as CodeSource | undefined;
    if (row) sources.push(row);
  }
  return sources;
}

/** Inside registry.publish only. Recheck the representative even if a peer filled the key. */
export function publish(
  db: SqliteDatabase,
  handle: VectorIndexHandle,
  sources: readonly CodeSource[],
  vectors: readonly Float32Array[],
): boolean {
  if (handle.kind !== 'code' || sources.length !== vectors.length) return false;
  const live = db.prepare(
    'SELECT 1 FROM code_symbols WHERE id=? AND workspace_root=? AND text_hash=? AND text=?',
  );
  const insert = db.prepare(
    'INSERT INTO code_vector_keys(namespace_id,text_hash) VALUES (?,?) ON CONFLICT DO NOTHING',
  );
  const missing =
    db.prepare(`SELECT vector_id FROM code_vector_keys k WHERE namespace_id=? AND text_hash=?
    AND NOT EXISTS (SELECT 1 FROM ${handle.table} v WHERE v.rowid=k.vector_id)`);
  const write = db.prepare(
    `INSERT INTO ${handle.table}(rowid,embedding) VALUES (?,?)`,
  );
  return sources.every(({ id, workspace_root, text_hash, text }, i) => {
    const vector = vectors[i];
    if (
      !vector ||
      vector.length !== handle.dim ||
      vector.byteLength !== 4 * handle.dim ||
      textHash(text) !== text_hash ||
      !live.get(id, workspace_root, text_hash, text)
    )
      return false;
    insert.run(handle.namespaceId, text_hash);
    const key = missing.get(handle.namespaceId, text_hash) as
      { vector_id: number } | undefined;
    if (key)
      write.run(
        BigInt(key.vector_id),
        Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
      );
    return true;
  });
}

export function releaseUnreferenced(
  db: SqliteDatabase,
  handle: VectorIndexHandle,
  hashes: Iterable<string>,
): void {
  if (handle.kind !== 'code' || handle.space.providerId !== 'local')
    throw new Error('Expected local code index');
  const remove =
    db.prepare(`DELETE FROM code_vector_keys WHERE namespace_id=? AND text_hash=?
    AND NOT EXISTS (SELECT 1 FROM code_symbols s WHERE s.text_hash=code_vector_keys.text_hash)
    RETURNING vector_id`);
  const drop = db.prepare(`DELETE FROM ${handle.table} WHERE rowid=?`);
  for (const hash of new Set(hashes)) {
    const key = remove.get(handle.namespaceId, hash) as
      { vector_id: number } | undefined;
    if (key) drop.run(BigInt(key.vector_id));
  }
}
