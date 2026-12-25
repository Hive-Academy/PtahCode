import { assertWorkspaceIndexKind } from '@ptah-extension/persistence-sqlite';
import type {
  IndexKind,
  SqliteDatabase,
  VectorIndexHandle,
} from '@ptah-extension/persistence-sqlite';

const PAGE_SIZE = 256;
type Gap = string | number;

// One indexed seek per distinct hash even for a file repeated in many roots.
// DISTINCT ... LIMIT alone can walk an unbounded run of duplicates.
export function nextHashes(db: SqliteDatabase, cursor: string, limit: number) {
  const next = db.prepare(
    'SELECT text_hash FROM code_symbols WHERE text_hash>? ORDER BY text_hash LIMIT 1',
  );
  const hashes: string[] = [];
  while (hashes.length < limit) {
    const row = next.get(cursor) as { text_hash: string } | undefined;
    if (!row) break;
    hashes.push(row.text_hash);
    cursor = row.text_hash;
  }
  return hashes;
}

/** No open iterator or snapshot across ticks. A lost lease discards the scan. */
export function* scanCoverage(
  db: SqliteDatabase,
  kind: IndexKind,
  handle?: VectorIndexHandle,
): Generator<Gap[], number> {
  // Fail closed before the binary branch below. Knowledge coverage is scanned
  // by the knowledge pipeline against knowledge_chunk; falling through here
  // would count a knowledge namespace as CODE coverage with no error.
  assertWorkspaceIndexKind(kind, 'scanCoverage');
  let total = 0;
  if (kind === 'memory') {
    const page =
      db.prepare(`SELECT c.rowid,c.id,m.id IS NOT NULL AND c.owned=(m.owner_bot_id IS NOT NULL) AS eligible
      FROM memory_chunks c LEFT JOIN memories m ON m.id=c.memory_id
      WHERE c.rowid>? ORDER BY c.rowid LIMIT ?`);
    const covered =
      handle &&
      db.prepare(`SELECT 1 FROM ${handle.table}_rowids WHERE rowid=?`);
    let cursor = 0;
    for (;;) {
      const rows = page.all(cursor, PAGE_SIZE) as {
        rowid: number;
        id: string;
        eligible: number;
      }[];
      const missing: string[] = [];
      for (const row of rows) {
        cursor = row.rowid;
        if (!row.eligible) continue;
        total++;
        if (covered && !covered.get(row.rowid)) missing.push(row.id);
      }
      yield* repairs(missing);
      if (rows.length < PAGE_SIZE) break;
      yield [];
    }
  } else {
    const covered =
      handle &&
      db.prepare(`SELECT 1 FROM code_vector_keys k
      JOIN ${handle.table}_rowids v ON v.rowid=k.vector_id
      WHERE k.namespace_id=? AND k.text_hash=?`);
    let cursor = '';
    for (;;) {
      const hashes = nextHashes(db, cursor, PAGE_SIZE);
      total += hashes.length;
      if (handle && covered) {
        yield* repairs(
          hashes.filter((hash) => !covered.get(handle.namespaceId, hash)),
        );
      }
      if (hashes.length < PAGE_SIZE) break;
      cursor = hashes[hashes.length - 1];
      yield [];
    }
  }
  if (!handle) return total;
  yield [];
  // Apply LIMIT before the anti-join so a fully covered index also yields.
  const orphans =
    kind === 'memory'
      ? db.prepare(`SELECT v.rowid AS key,c.rowid IS NULL AS orphan FROM
      (SELECT rowid FROM ${handle.table}_rowids WHERE rowid>? ORDER BY rowid LIMIT ?) v
      LEFT JOIN memory_chunks c ON c.rowid=v.rowid ORDER BY v.rowid`)
      : db.prepare(`SELECT text_hash AS key, NOT EXISTS(
      SELECT 1 FROM code_symbols s WHERE s.text_hash=k.text_hash) AS orphan
      FROM code_vector_keys k WHERE namespace_id=? AND text_hash>? ORDER BY text_hash LIMIT ?`);
  let cursor: Gap = kind === 'memory' ? Number.MIN_SAFE_INTEGER : '';
  for (;;) {
    const rows = (
      kind === 'memory'
        ? orphans.all(cursor, PAGE_SIZE)
        : orphans.all(handle.namespaceId, cursor, PAGE_SIZE)
    ) as { key: Gap; orphan: number }[];
    yield* repairs(rows.filter((row) => row.orphan).map((row) => row.key));
    if (rows.length < PAGE_SIZE) return total;
    cursor = rows[rows.length - 1].key;
    yield [];
  }
}

function* repairs(gaps: Gap[]) {
  for (let i = 0; i < gaps.length; i += 32) yield gaps.slice(i, i + 32);
}
