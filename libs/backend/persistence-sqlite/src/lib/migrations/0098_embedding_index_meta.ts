// Relational only. Historical vec migrations may still be pending.
export const sql = `
CREATE TABLE embedding_index_meta (
  namespace_id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('memory', 'code')),
  provider_id TEXT NOT NULL,
  endpoint_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  dim INTEGER NOT NULL CHECK(typeof(dim) = 'integer' AND dim BETWEEN 32 AND 4096),
  format_revision TEXT NOT NULL,
  generation INTEGER NOT NULL DEFAULT 1 CHECK(generation > 0),
  schema_state TEXT NOT NULL DEFAULT 'pending' CHECK(schema_state IN ('pending','ready')),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(kind, provider_id, endpoint_id, model_id, dim, format_revision)
);
-- Only one space can own each fixed local table.
CREATE UNIQUE INDEX embedding_local_owner ON embedding_index_meta(kind)
  WHERE provider_id = 'local' AND schema_state = 'ready';

CREATE TABLE embedding_index_jobs (
  namespace_id INTEGER NOT NULL REFERENCES embedding_index_meta(namespace_id),
  scope TEXT NOT NULL,
  selection_revision INTEGER NOT NULL,
  generation INTEGER NOT NULL,
  stage TEXT NOT NULL DEFAULT 'pending',
  cursor TEXT,
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed >= 0),
  total INTEGER NOT NULL DEFAULT 0 CHECK(total >= completed),
  lease_owner TEXT,
  lease_expiry INTEGER,
  sequence INTEGER NOT NULL DEFAULT 0,
  error_code TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(namespace_id, scope)
);

CREATE TABLE embedding_index_dirty (
  namespace_id INTEGER NOT NULL REFERENCES embedding_index_meta(namespace_id),
  scope TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  PRIMARY KEY(namespace_id, scope, source_key)
) WITHOUT ROWID;

CREATE TABLE code_vector_keys (
  vector_id INTEGER PRIMARY KEY AUTOINCREMENT,
  namespace_id INTEGER NOT NULL REFERENCES embedding_index_meta(namespace_id),
  text_hash TEXT NOT NULL,
  UNIQUE(namespace_id, text_hash)
);
-- 0077 already indexes text_hash. Do not rebuild large occurrence indexes on open.
DROP TRIGGER IF EXISTS code_symbols_au;
CREATE TRIGGER code_symbols_au AFTER UPDATE OF text ON code_symbols WHEN old.text IS NOT new.text BEGIN
  INSERT INTO code_symbols_fts(code_symbols_fts,rowid,text) VALUES('delete',old.rowid,old.text);
  INSERT INTO code_symbols_fts(rowid,text) VALUES(new.rowid,new.text);
END;
`;
