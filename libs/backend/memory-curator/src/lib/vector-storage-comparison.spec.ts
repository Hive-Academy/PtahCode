import type { SqliteDatabase } from '@ptah-extension/persistence-sqlite';

// Paired, offline geometry fixture. Labels describe intended matches, not model quality.
it('measures scoped float and int8 retrieval with the installed extension', () => {
  let seed = 123;
  const noise = () =>
    (seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 - 0.5;
  const vector = (base?: Float32Array, jitter = 1) => {
    const raw = Float32Array.from(
      { length: 768 },
      (_, i) => (base?.[i] ?? 0) + noise() * jitter,
    );
    const norm = Math.hypot(...raw);
    return raw.map((v) => v / norm);
  };
  const topics = Array.from({ length: 32 }, () => vector());
  const docs = Array.from({ length: 2048 }, (_, i) =>
    vector(topics[i % 32], i % 32 === 2 ? 0.002 : 0.08),
  );
  const queries = [
    { text: 'resolveMisses', query: docs[0], label: 0 },
    {
      text: 'where are chunks stored?',
      query: vector(topics[1], 0.01),
      label: 1,
    },
    { text: 'near-tie overloads', query: topics[2], label: 2 },
  ];
  function measure(int8: boolean) {
    const db: SqliteDatabase = new (require('better-sqlite3'))(':memory:');
    try {
      require('sqlite-vec').load(db);
      const encode = (v: Float32Array) =>
        int8
          ? Buffer.from(
              Int8Array.from(v, (x) =>
                Math.max(-128, Math.min(127, Math.round(x * 1024))),
              ).buffer,
            )
          : Buffer.from(v.buffer);
      const value = int8 ? 'vec_int8(?)' : '?';
      db.exec(
        `CREATE VIRTUAL TABLE vectors USING vec0(embedding ${int8 ? 'int8' : 'float'}[768])`,
      );
      const insert = db.prepare(
        `INSERT INTO vectors(rowid,embedding) VALUES (?,${value})`,
      );
      db.transaction(() =>
        docs.forEach((v, i) => insert.run(BigInt(i + 1), encode(v))),
      )();
      const search =
        db.prepare(`SELECT rowid FROM vectors WHERE embedding MATCH ${value}
        AND k=10 AND rowid IN (SELECT rowid FROM vectors_rowids WHERE rowid<=1536) ORDER BY distance`);
      const results = queries.map(({ query, label }) => {
        const input = encode(query);
        const times: number[] = [];
        let ids: number[] = [];
        for (let i = 0; i < 51; i++) {
          const start = performance.now();
          const rows = search.all(input) as { rowid: number }[];
          if (i) times.push(performance.now() - start);
          ids = rows.map((r) => Number(r.rowid) - 1);
        }
        expect(ids).toHaveLength(10);
        return {
          ids,
          hit: ids.some((id) => id % 32 === label),
          p95: times.sort((a, b) => a - b)[47],
        };
      });
      const pages = db
        .prepare(
          'SELECT page_count, page_size FROM pragma_page_count, pragma_page_size',
        )
        .get();
      return { pages, results };
    } finally {
      db.close();
    }
  }
  const reference = measure(false);
  const compressed = measure(true);
  const overlap = reference.results.map(
    ({ ids }, i) =>
      ids.filter((id) => compressed.results[i].ids.includes(id)).length /
      ids.length,
  );
  process.stdout.write(JSON.stringify({ reference, compressed, overlap }));
});
