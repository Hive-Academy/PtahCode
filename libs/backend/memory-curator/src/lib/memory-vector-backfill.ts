import {
  VectorIndexRegistry,
  VectorIndexReader,
  type IndexLease,
  type IndexProgress,
  type SqliteDatabase,
  type DirtyKey,
} from '@ptah-extension/persistence-sqlite';

export interface MemorySource {
  rowid: number;
  id: string;
  memory_id: string;
  text: string;
  owned: number;
  owner_bot_id: string | null;
  workspace_root: string | null;
}
export interface MemoryPage {
  rows: readonly MemorySource[];
  dirty: readonly DirtyKey[];
}
const eligible =
  'FROM memory_chunks c JOIN memories m ON m.id=c.memory_id WHERE c.owned=(m.owner_bot_id IS NOT NULL)';
const select = `SELECT c.rowid,c.id,c.memory_id,c.text,c.owned,m.owner_bot_id,m.workspace_root ${eligible}`;

export function countMemoryChunks(db: SqliteDatabase): number {
  return (db.prepare(`SELECT count(*) n ${eligible}`).get() as { n: number }).n;
}

/** Normal scan uses rowid. Dirty work follows stable chunk IDs, including tombstones. */
export function readMemoryPage(
  db: SqliteDatabase,
  lease: IndexLease,
  cursor: string | null,
  dirty: readonly DirtyKey[] = [],
): MemoryPage | null {
  return new VectorIndexReader(db).withResolved(lease, (handle) => {
    if (handle.kind !== 'memory' || handle.space.providerId !== 'local')
      return null;
    const keys = dirty.slice(0, 32);
    const rows = keys.length
      ? db
          .prepare(
            `${select} AND c.id IN (${keys.map(() => '?').join(',')}) ORDER BY c.rowid`,
          )
          .all(...keys.map((key) => key.sourceKey))
      : db
          .prepare(`${select} AND c.rowid>? ORDER BY c.rowid LIMIT 32`)
          .all(Number(cursor ?? 0));
    return { rows: rows as MemorySource[], dirty: keys };
  });
}

export function publishMemoryPage(
  db: SqliteDatabase,
  lease: IndexLease,
  progress: IndexProgress,
  page: MemoryPage,
  vectors: readonly Float32Array[],
): IndexLease | null {
  return new VectorIndexRegistry(db).publish(
    lease,
    progress,
    (handle) => {
      if (
        handle.kind !== 'memory' ||
        handle.space.providerId !== 'local' ||
        vectors.length !== page.rows.length
      )
        return false;
      const live =
        db.prepare(`${select} AND c.rowid=? AND c.id=? AND c.memory_id=? AND c.text=? AND c.owned=?
      AND m.owner_bot_id IS ? AND m.workspace_root IS ?`);
      const remove = db.prepare(`DELETE FROM ${handle.table} WHERE rowid=?`);
      const insert = db.prepare(
        `INSERT INTO ${handle.table}(rowid,embedding) VALUES (?,?)`,
      );
      for (const [i, row] of page.rows.entries()) {
        const vector = vectors[i];
        if (
          !vector ||
          vector.length !== handle.dim ||
          vector.byteLength !== 4 * handle.dim ||
          !live.get(
            row.rowid,
            row.id,
            row.memory_id,
            row.text,
            row.owned,
            row.owner_bot_id,
            row.workspace_root,
          )
        )
          return false;
        remove.run(BigInt(row.rowid));
        insert.run(
          BigInt(row.rowid),
          Buffer.from(vector.buffer, vector.byteOffset, vector.byteLength),
        );
      }
      return true;
    },
    page.dirty,
  );
}
