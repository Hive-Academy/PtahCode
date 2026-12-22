/**
 * Knowledge ingestion store (TASK_2026_2577_b7a3, decision D15).
 *
 * PURE `CREATE` MIGRATION. This file must contain zero `ALTER`, zero `DROP`,
 * zero table rebuilds and zero data copies against any pre-existing table.
 * User decision U5 requires every database change to be additive, and decision
 * D16-REVISED forbids rebuilding `embedding_index_meta`: its `namespace_id`
 * values literally name the existing vector tables
 * (`vector-index-schema.service.ts` `handleFor`), so one renumbered id would
 * orphan every memory and code vector. Knowledge therefore gets its own
 * parallel registry instead of a wider `kind` CHECK on the shared one.
 *
 * Twelve tables: five core knowledge tables, four version 1 workflow tables
 * and three parallel index-registry tables. Everything derived from a source
 * cascades from `knowledge_source(id)`, so deleting a source removes every
 * derived row in one statement (acceptance criterion 18).
 */
export const sql = `
-- ---------------------------------------------------------------------------
-- Workflow: a knowledge base names a collection and pins its embedding space.
-- Created before knowledge_source because sources reference it.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_base (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT,
  workspace_root TEXT,
  embedding_namespace_id INTEGER REFERENCES knowledge_index_meta(namespace_id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX idx_knowledge_base_name ON knowledge_base(name);

-- ---------------------------------------------------------------------------
-- Parallel vector-index registry (D16-REVISED). Mirrors 0098 for kind
-- 'knowledge' only. Its AUTOINCREMENT sequence is independent, so
-- knowledge namespace_id 1 and memory namespace_id 1 both exist. That is safe
-- only because the vector base name differs per kind, which is why the
-- per-kind base-name map in vector-index-schema.service.ts is mandatory.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_index_meta (
  namespace_id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind = 'knowledge'),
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
-- Only one space can own the fixed local knowledge table.
CREATE UNIQUE INDEX knowledge_local_owner ON knowledge_index_meta(kind)
  WHERE provider_id = 'local' AND schema_state = 'ready';

CREATE TABLE knowledge_index_jobs (
  namespace_id INTEGER NOT NULL REFERENCES knowledge_index_meta(namespace_id),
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

CREATE TABLE knowledge_index_dirty (
  namespace_id INTEGER NOT NULL REFERENCES knowledge_index_meta(namespace_id),
  scope TEXT NOT NULL,
  source_key TEXT NOT NULL,
  source_revision TEXT NOT NULL,
  PRIMARY KEY(namespace_id, scope, source_key)
) WITHOUT ROWID;
-- No knowledge equivalent of code_vector_keys exists on purpose. That table
-- only serves hash-shared BYO code vectors. A knowledge chunk belongs to one
-- source, so knowledge uses the direct per-row delete trigger instead.

-- ---------------------------------------------------------------------------
-- Core 1: knowledge_source. One ingested folder or local repository.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_source (
  id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  workspace_root TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('markdown-folder','html-folder','local-repo')),
  title TEXT NOT NULL,
  root_path TEXT NOT NULL,
  source_url TEXT,
  captured_date TEXT NOT NULL,
  revision TEXT,
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  sync_state TEXT NOT NULL DEFAULT 'idle'
    CHECK (sync_state IN ('idle','running','review','ready','error')),
  last_error TEXT,
  last_synced_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(base_id, root_path)
);
CREATE INDEX idx_knowledge_source_base ON knowledge_source(base_id);
CREATE INDEX idx_knowledge_source_ws ON knowledge_source(workspace_root);

-- ---------------------------------------------------------------------------
-- Core 2: knowledge_document. Write-once extraction result per file.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_document (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
  relative_path TEXT NOT NULL,
  title TEXT NOT NULL,
  source_url TEXT,
  content_hash TEXT NOT NULL,
  extracted_text TEXT NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  origin TEXT NOT NULL DEFAULT 'unknown'
    CHECK (origin IN ('user-authored','third-party','ai-generated','unknown')),
  doc_date TEXT,
  doc_version TEXT,
  quality_status TEXT NOT NULL CHECK (quality_status IN ('pass','rejected','flagged')),
  quality_reason TEXT,
  dedup_group_id TEXT,
  canonical_document_id TEXT REFERENCES knowledge_document(id) ON DELETE SET NULL,
  containment_ratio REAL,
  extracted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(source_id, relative_path)
);
CREATE INDEX idx_knowledge_doc_source ON knowledge_document(source_id);
CREATE INDEX idx_knowledge_doc_hash ON knowledge_document(content_hash);
CREATE INDEX idx_knowledge_doc_dedup ON knowledge_document(dedup_group_id);

-- ---------------------------------------------------------------------------
-- Core 3: knowledge_chunk. Heading-anchored retrievable passage.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_chunk (
  id TEXT PRIMARY KEY,
  document_id TEXT NOT NULL REFERENCES knowledge_document(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
  base_id TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  workspace_root TEXT,
  ord INTEGER NOT NULL,
  section_path TEXT NOT NULL,
  heading TEXT NOT NULL,
  anchor TEXT NOT NULL,
  text TEXT NOT NULL,
  token_count INTEGER NOT NULL,
  language TEXT NOT NULL DEFAULT 'en',
  capability TEXT NOT NULL DEFAULT 'unclassified',
  binding TEXT NOT NULL DEFAULT 'neutral'
    CHECK (binding IN ('neutral','class-bound','vendor-specific','mixed')),
  classes_json TEXT NOT NULL DEFAULT '{}',
  vendors_json TEXT NOT NULL DEFAULT '[]',
  origin TEXT NOT NULL DEFAULT 'unknown',
  doc_date TEXT,
  doc_version TEXT,
  is_searchable INTEGER NOT NULL DEFAULT 1 CHECK (is_searchable IN (0,1)),
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_knowledge_chunk_doc ON knowledge_chunk(document_id);
CREATE INDEX idx_knowledge_chunk_source ON knowledge_chunk(source_id);
CREATE INDEX idx_knowledge_chunk_filter
  ON knowledge_chunk(base_id, is_searchable, capability, binding);
CREATE INDEX idx_knowledge_chunk_ws ON knowledge_chunk(workspace_root);

-- Knowledge keeps its own FTS5 table. A shared one would mix BM25 corpus
-- statistics with session memory and silently change memory ranking, which U5
-- forbids. 'porter unicode61' matches the canonical tokenizer of
-- 0010_fts5_porter.ts and fits U3 (English sources only in version 1).
CREATE VIRTUAL TABLE knowledge_chunk_fts USING fts5(
  text,
  content='knowledge_chunk', content_rowid='rowid',
  tokenize='porter unicode61'
);
CREATE TRIGGER knowledge_chunk_ai AFTER INSERT ON knowledge_chunk BEGIN
  INSERT INTO knowledge_chunk_fts(rowid, text) VALUES (new.rowid, new.text);
END;
CREATE TRIGGER knowledge_chunk_ad AFTER DELETE ON knowledge_chunk BEGIN
  INSERT INTO knowledge_chunk_fts(knowledge_chunk_fts, rowid, text) VALUES('delete', old.rowid, old.text);
END;
CREATE TRIGGER knowledge_chunk_au AFTER UPDATE ON knowledge_chunk BEGIN
  INSERT INTO knowledge_chunk_fts(knowledge_chunk_fts, rowid, text) VALUES('delete', old.rowid, old.text);
  INSERT INTO knowledge_chunk_fts(rowid, text) VALUES (new.rowid, new.text);
END;
-- The knowledge vector table (knowledge_chunks_vec_<namespace_id>) and its
-- AFTER DELETE ON knowledge_chunk trigger are installed on demand by
-- VectorIndexSchemaService, not here, exactly as memory and code vectors are.

-- ---------------------------------------------------------------------------
-- Core 4: knowledge_concept. The concept-card node.
-- Concept-level attributes live here once, never duplicated per edge.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_concept (
  id TEXT PRIMARY KEY,
  base_id TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,
  concept TEXT NOT NULL,
  capability TEXT NOT NULL DEFAULT 'unclassified',
  binding TEXT NOT NULL DEFAULT 'neutral'
    CHECK (binding IN ('neutral','class-bound','vendor-specific','mixed')),
  classes_json TEXT NOT NULL DEFAULT '{}',
  vendors_json TEXT NOT NULL DEFAULT '[]',
  when_not_to_use TEXT,
  agreement TEXT NOT NULL DEFAULT 'unknown'
    CHECK (agreement IN ('agree','context-dependent','conflict','unknown')),
  agreement_note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  UNIQUE(base_id, slug)
);
CREATE INDEX idx_knowledge_concept_filter
  ON knowledge_concept(base_id, capability, binding);

-- ---------------------------------------------------------------------------
-- Core 5: knowledge_concept_link. A thin directed, typed edge.
-- Mutually exclusive typed target columns, not a polymorphic target pair: a
-- polymorphic pair cannot carry a real foreign key, so an explanation link
-- would lose its ON DELETE CASCADE. A code location is never a knowledge_chunk.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_concept_link (
  id TEXT PRIMARY KEY,
  concept_id TEXT NOT NULL REFERENCES knowledge_concept(id) ON DELETE CASCADE,
  source_id TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('explains','implements')),
  document_id TEXT REFERENCES knowledge_document(id) ON DELETE CASCADE,
  chunk_id TEXT REFERENCES knowledge_chunk(id) ON DELETE CASCADE,
  file_path TEXT,
  line_start INTEGER,
  line_end INTEGER,
  commit_sha TEXT,
  code_language TEXT,
  extracted_at INTEGER,
  conditions TEXT,
  confirmation_status TEXT NOT NULL DEFAULT 'pending'
    CHECK (confirmation_status IN ('pending','confirmed','rejected','stale')),
  confirmed_by TEXT,
  confirmed_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (
    (role = 'explains'
      AND document_id IS NOT NULL AND chunk_id IS NOT NULL
      AND file_path IS NULL AND line_start IS NULL
      AND line_end IS NULL AND commit_sha IS NULL)
    OR
    (role = 'implements'
      AND file_path IS NOT NULL AND line_start IS NOT NULL
      AND line_end IS NOT NULL AND commit_sha IS NOT NULL
      AND document_id IS NULL AND chunk_id IS NULL)
  )
);
CREATE INDEX idx_knowledge_link_concept
  ON knowledge_concept_link(concept_id, role, confirmation_status);
CREATE INDEX idx_knowledge_link_source ON knowledge_concept_link(source_id);

-- ---------------------------------------------------------------------------
-- Workflow 2: per-project enablement and the U8 disclosure acknowledgement.
-- scope_key is the workspace root in version 1. U11 defers pre-workspace
-- binding, so version 1 always has a workspace root to key on.
-- ---------------------------------------------------------------------------
-- decision_branch is the decision state the user set for this project. NULL
-- means they have not set one, which is not the same as 'open': the gate then
-- falls back to the workspace decision record. Version 1 has no writer for that
-- record, so without this column the gate resolves to 'open' forever and
-- withholds every class-bound and vendor-specific passage.
CREATE TABLE knowledge_project_binding (
  base_id TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE,
  scope_key TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
  disclosure_ack_at INTEGER,
  decision_branch TEXT CHECK (
    decision_branch IS NULL
    OR decision_branch IN ('open','proposed','class-accepted','product-accepted')
  ),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(base_id, scope_key)
);
CREATE INDEX idx_knowledge_binding_scope ON knowledge_project_binding(scope_key);

-- ---------------------------------------------------------------------------
-- The per-area decision state the user sets in the Setup Hub.
--
-- Keyed on the SCOPE and the area, not on a base: which classes a project has
-- accepted is a fact about the project, not about which knowledge base happens
-- to be enabled for it.
--
-- It carries choice and class_name, not only a branch, and that is the point.
-- vendorAllowList licenses vendors from the chosen product or the accepted
-- class, so a branch on its own moves 'product-accepted' no further than
-- 'open' and the setting would silently do nothing.
--
-- NEVER written back into .ptah/scope-decisions.md. That file is the user's
-- document; this table is Ptah's own side of the same question, and the search
-- response reports which of the two applied.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_decision_state (
  scope_key TEXT NOT NULL,
  area TEXT NOT NULL,
  branch TEXT NOT NULL CHECK (
    branch IN ('open','proposed','class-accepted','product-accepted')
  ),
  choice TEXT,
  class_name TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(scope_key, area)
);
CREATE INDEX idx_knowledge_decision_scope ON knowledge_decision_state(scope_key);

-- ---------------------------------------------------------------------------
-- Workflow 3: the durable review boundary. Extraction is write-once; the
-- user's keep/exclude verdict is repeatable and must survive a re-run.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_review_decision (
  id TEXT PRIMARY KEY,
  source_id TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
  document_id TEXT REFERENCES knowledge_document(id) ON DELETE CASCADE,
  decision TEXT NOT NULL CHECK (decision IN ('keep','exclude')),
  reason TEXT,
  decided_by TEXT NOT NULL DEFAULT 'user',
  decided_at INTEGER NOT NULL,
  UNIQUE(source_id, document_id)
);
CREATE INDEX idx_knowledge_review_source ON knowledge_review_decision(source_id);
-- SQLite treats NULLs as distinct in a UNIQUE constraint, so the constraint
-- above does not stop two source-wide decisions (document_id IS NULL) for the
-- same source. This partial index does.
CREATE UNIQUE INDEX idx_knowledge_review_source_only
  ON knowledge_review_decision(source_id) WHERE document_id IS NULL;

-- ---------------------------------------------------------------------------
-- Workflow 4: crash-safe resume cursor per pipeline stage.
-- ---------------------------------------------------------------------------
CREATE TABLE knowledge_stage_cursor (
  source_id TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE,
  stage TEXT NOT NULL,
  cursor TEXT,
  completed INTEGER NOT NULL DEFAULT 0 CHECK (completed >= 0),
  total INTEGER NOT NULL DEFAULT 0 CHECK (total >= 0),
  state TEXT NOT NULL DEFAULT 'pending'
    CHECK (state IN ('pending','running','done','error')),
  error_code TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY(source_id, stage)
);
`;
