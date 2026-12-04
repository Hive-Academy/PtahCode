// 0088_memory_owner — bot-owned memory partition (bots phase 2a).
//
// Additive only. Every pre-0088 row stays unowned (NULL owner) and keeps all
// of its other columns.
//
// - `memories.owner_bot_id` / `observation_queue.owner_bot_id`: the owning
//   bot, NULL for ordinary and workspace memory. No FK to `bots`: a deleted
//   bot keeps its id as a tombstone, and `ON DELETE SET NULL` would turn owned
//   rows into ordinary ones.
// - `observation_queue.acting_bot_id`: the trusted actor of a queued row, so a
//   workspace-memory row (owner NULL) still names the bot that captured it.
// - `bot_session_provenance`: durable session -> bot association (root/child
//   role, active/aliased/refused state). A child row always names its parent
//   unless it is a refusal, so a child is never stored as a root.
// - Owner-isolated lexical index. Owned chunk text never enters
//   `memory_chunks_fts`; it goes to the regular FTS5 table
//   `memory_chunks_owned_fts`, keyed by the chunk rowid. Routing is durable:
//   `memory_chunks.owned` records the parent's ownership at insert (checked by
//   `memory_chunks_owned_consistent`), and `memories_owner_immutable` keeps
//   it true for the row's lifetime. The delete trigger routes by `old.owned`
//   because a cascade delete has already removed the parent row.
// - The three chunk triggers keep their names, so 0019 and every
//   `DROP TRIGGER` elsewhere stay valid. Pre-0088 chunks are all unowned, so
//   `memory_chunks_fts` content and statistics are untouched: no backfill and
//   no `('rebuild')`.
// - No sqlite-vec dependency: this runs on a vec-deferred or vec-unavailable
//   database. The vec cleanup trigger from 0019 is independent of these.
//
// Each trigger header ends with BEGIN on its line and each body ends with
// `END;` on its own line, so the statement splitter of the test fake keeps
// the body whole.
//
// Static SQL only - no template interpolation (enforced by ESLint
// `no-template-curly-in-migration` + Semgrep `sql-injection-in-migration`).
export const sql = `
ALTER TABLE memories ADD COLUMN owner_bot_id TEXT NULL;
ALTER TABLE observation_queue ADD COLUMN owner_bot_id TEXT NULL;
ALTER TABLE observation_queue ADD COLUMN acting_bot_id TEXT NULL;
CREATE INDEX idx_memories_owner_root ON memories(owner_bot_id, workspace_root)
  WHERE owner_bot_id IS NOT NULL;
CREATE INDEX idx_obs_queue_owner ON observation_queue(owner_bot_id, session_id)
  WHERE owner_bot_id IS NOT NULL;
CREATE INDEX idx_obs_queue_actor ON observation_queue(acting_bot_id, session_id)
  WHERE acting_bot_id IS NOT NULL;

CREATE TABLE bot_session_provenance (
  session_id        TEXT PRIMARY KEY,
  role              TEXT NOT NULL CHECK (role IN ('root', 'child')),
  state             TEXT NOT NULL CHECK (state IN ('active', 'aliased', 'refused')),
  bot_id            TEXT NULL,
  workspace_root    TEXT NULL,
  parent_session_id TEXT NULL,
  alias_of          TEXT NULL,
  refusal_reason    TEXT NULL,
  created_at        INTEGER NOT NULL,
  updated_at        INTEGER NOT NULL,
  CHECK (role = 'root' OR parent_session_id IS NOT NULL OR state = 'refused')
);
CREATE INDEX idx_bot_session_provenance_bot ON bot_session_provenance(bot_id);
CREATE INDEX idx_bot_session_provenance_alias ON bot_session_provenance(alias_of)
  WHERE alias_of IS NOT NULL;

ALTER TABLE memory_chunks ADD COLUMN owned INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0, 1));
CREATE TRIGGER memory_chunks_owned_consistent BEFORE INSERT ON memory_chunks WHEN new.owned IS NOT ((SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NOT NULL) BEGIN
  SELECT RAISE(ABORT, 'memory_chunks.owned must match the parent owner');
END;
CREATE TRIGGER memory_chunks_owned_stable BEFORE UPDATE OF owned, memory_id ON memory_chunks WHEN new.owned IS NOT ((SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NOT NULL) BEGIN
  SELECT RAISE(ABORT, 'memory_chunks.owned must match the parent owner');
END;
CREATE VIRTUAL TABLE memory_chunks_owned_fts USING fts5(text, tokenize='porter unicode61');
CREATE TRIGGER memories_owner_immutable BEFORE UPDATE OF owner_bot_id ON memories WHEN old.owner_bot_id IS NOT new.owner_bot_id BEGIN
  SELECT RAISE(ABORT, 'memories.owner_bot_id is immutable');
END;

DROP TRIGGER memory_chunks_ai;
DROP TRIGGER memory_chunks_ad;
DROP TRIGGER memory_chunks_au;
CREATE TRIGGER memory_chunks_ai AFTER INSERT ON memory_chunks BEGIN
  INSERT INTO memory_chunks_fts(rowid, text) SELECT new.rowid, new.text
    WHERE (SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NULL;
  INSERT INTO memory_chunks_owned_fts(rowid, text) SELECT new.rowid, new.text
    WHERE (SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NOT NULL;
END;
CREATE TRIGGER memory_chunks_ad AFTER DELETE ON memory_chunks BEGIN
  INSERT INTO memory_chunks_fts(memory_chunks_fts, rowid, text)
    SELECT 'delete', old.rowid, old.text
    WHERE old.owned = 0;
  DELETE FROM memory_chunks_owned_fts WHERE rowid = old.rowid AND old.owned = 1;
END;
CREATE TRIGGER memory_chunks_au AFTER UPDATE ON memory_chunks BEGIN
  INSERT INTO memory_chunks_fts(memory_chunks_fts, rowid, text)
    SELECT 'delete', old.rowid, old.text
    WHERE old.owned = 0;
  DELETE FROM memory_chunks_owned_fts WHERE rowid = old.rowid AND old.owned = 1;
  INSERT INTO memory_chunks_fts(rowid, text) SELECT new.rowid, new.text
    WHERE (SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NULL;
  INSERT INTO memory_chunks_owned_fts(rowid, text) SELECT new.rowid, new.text
    WHERE (SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NOT NULL;
END;
`;
