import {
  VectorIndexReader,
  VectorIndexRegistry,
  type IndexLease,
  type IndexProgress,
  type SqliteDatabase,
  type DirtyKey,
} from '@ptah-extension/persistence-sqlite';
import {
  textHash,
  resolveMisses,
  publish,
  releaseUnreferenced,
  type CodeSource,
} from './code-vector-keys';

/** Progress.cursor is the last normalized symbol rowid. Empty page ends this phase. */
export function normalizeCodeHashes(
  db: SqliteDatabase,
  lease: IndexLease,
  progress: IndexProgress,
): IndexLease | null {
  const rows = db
    .prepare(
      'SELECT rowid,id,text,text_hash FROM code_symbols WHERE rowid>? ORDER BY rowid LIMIT 256',
    )
    .all(Number(progress.cursor ?? 0)) as {
    rowid: number;
    id: string;
    text: string;
    text_hash: string | null;
  }[];
  if (!rows.length) return lease;
  const hashes = rows.map((row) => textHash(row.text));
  return new VectorIndexRegistry(db).checkpoint(
    lease,
    { ...progress, cursor: String(rows.at(-1)?.rowid) },
    () => {
      const update = db.prepare(
        'UPDATE code_symbols SET text_hash=? WHERE rowid=? AND id=? AND text=?',
      );
      for (const [i, row] of rows.entries()) {
        // A replacement or delete owns its new hash and dirty record.
        if (row.text_hash !== hashes[i])
          update.run(hashes[i], row.rowid, row.id, row.text);
      }
      return true;
    },
  );
}

export function countCodeHashes(db: SqliteDatabase): number {
  return (
    db
      .prepare('SELECT COUNT(DISTINCT text_hash) n FROM code_symbols')
      .get() as { n: number }
  ).n;
}

export interface CodePage {
  hashes: readonly string[];
  sources: readonly CodeSource[];
  dirty: readonly DirtyKey[];
}

export function readCodePage(
  db: SqliteDatabase,
  lease: IndexLease,
  cursor: string | null,
  dirty: readonly DirtyKey[] = [],
): CodePage | null {
  return new VectorIndexReader(db).withResolved(lease, (handle) => {
    if (handle.kind !== 'code' || handle.space.providerId !== 'local')
      return null;
    const keys = dirty.slice(0, 32);
    const hashes = keys.length
      ? keys.map((k) => k.sourceKey)
      : (
          db
            .prepare(
              'SELECT DISTINCT text_hash FROM code_symbols WHERE text_hash>? ORDER BY text_hash LIMIT 32',
            )
            .all(cursor ?? '') as { text_hash: string }[]
        ).map((row) => row.text_hash);
    return { hashes, sources: resolveMisses(db, handle, hashes), dirty: keys };
  });
}

export function publishCodePage(
  db: SqliteDatabase,
  lease: IndexLease,
  progress: IndexProgress,
  page: CodePage,
  vectors: readonly Float32Array[],
): IndexLease | null {
  return new VectorIndexRegistry(db).publish(
    lease,
    progress,
    (handle) => {
      if (handle.kind !== 'code' || handle.space.providerId !== 'local')
        return false;
      releaseUnreferenced(db, handle, page.hashes);
      return (
        publish(db, handle, page.sources, vectors) &&
        !resolveMisses(db, handle, page.hashes).length
      );
    },
    page.dirty,
  );
}
