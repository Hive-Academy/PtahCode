// Host-private selection. No row means local at revision zero. Retain a
// local row after disabling a provider so stale writes cannot reuse revision 0.
export const sql = `
CREATE TABLE embedding_workspace (
  workspace_root TEXT PRIMARY KEY CHECK(length(trim(workspace_root)) > 0),
  source_root TEXT,
  directory_id TEXT UNIQUE,
  provider_id TEXT NOT NULL CHECK(provider_id IN ('local','openai-compat','voyage','cohere','jina')),
  endpoint TEXT,
  model_id TEXT,
  dim INTEGER,
  rerank_model TEXT,
  selection_revision INTEGER NOT NULL CHECK(typeof(selection_revision) = 'integer' AND selection_revision BETWEEN 1 AND 9007199254740991),
  consent_digest TEXT,
  consent_at INTEGER,
  CHECK (
    (provider_id = 'local' AND endpoint IS NULL AND model_id IS NULL AND dim IS NULL AND consent_digest IS NULL)
    OR (provider_id <> 'local' AND endpoint IS NOT NULL AND length(trim(endpoint)) > 0
        AND model_id IS NOT NULL AND length(trim(model_id)) > 0
        AND typeof(dim) = 'integer' AND dim BETWEEN 32 AND 4096)
  ),
  CHECK (rerank_model IS NULL OR (provider_id IN ('voyage','cohere','jina') AND length(trim(rerank_model)) > 0)),
  CHECK (
    (consent_digest IS NULL AND consent_at IS NULL)
    OR (consent_digest IS NOT NULL AND length(consent_digest) = 64 AND consent_digest NOT GLOB '*[^0-9a-f]*'
        AND typeof(consent_at) = 'integer' AND consent_at >= 0)
  )
) WITHOUT ROWID;
`;
