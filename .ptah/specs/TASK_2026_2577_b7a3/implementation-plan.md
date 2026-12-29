# Implementation plan — TASK_2026_2577_b7a3

## Summary

Ptah will turn local English Markdown folders, HTML folders, and local repositories into private
knowledge bases for new and existing projects.
Knowledge data lives in 12 new SQLite tables (five core knowledge tables, four workflow tables,
and three parallel index-registry tables) created with pure `CREATE` statements beside session
memories so existing tables stay untouched and stored documents never expire.
The plan extracts hybrid BM25, vector, rank-fusion, and rerank functions from `memory-curator`
into one shared module so both stores share one retrieval implementation.
Preparation separates write-once local extraction from editable user review decisions and runs an
exclusion gate before any model or embedding provider sees text.
Each concept card links cited explanations to confirmed code at a pinned commit and exposes a
four-state coverage table.
Retrieval filters guidance by the project decision record in `.ptah/scope-decisions.md` so vendor
examples never anchor an open architecture choice.
Version 1 delivers one end-to-end English path on `main`, starting with Gate 1.7 design review,
and moves PDF, GitHub repositories, Arabic, and multilingual models to later phases.

## Architecture

### Boundaries and libraries

Knowledge ingestion uses two new backend libraries that mirror the existing `memory-contracts` and
`memory-curator` split (`parity-inventory.md:1217-1246`).
Consumers such as `agent-sdk` and `vscode-lm-tools` depend only on the contracts library.
`knowledge-ingestion` depends on `persistence-sqlite`, `memory-curator`, `knowledge-contracts`,
`vscode-core`, and `shared`.
Both Electron and the CLI can consume `scope:extension` libraries (`eslint.config.mjs:323-338`).
Because `enforceBuildableLibDependency` is enabled (`eslint.config.mjs:235`), each new library
defines an `@nx/esbuild:esbuild` build target matching `memory-curator`
(`libs/backend/memory-curator/project.json:8-20`).

Renderer views stay inside existing `scope:webview` feature libraries to keep version 1 small.
The Knowledge library management view lives in `libs/frontend/memory-curator-ui`.
The Setup Hub base picker and project toggle live in `libs/frontend/onboarding`.

| Library or app | Status | Nx tags | Role |
| --- | --- | --- | --- |
| `libs/backend/knowledge-contracts` | New | `scope:extension`, `type:core` | Ports, tokens, card and filter types |
| `libs/backend/knowledge-ingestion` | New | `scope:extension`, `type:feature` | Store, pipeline, cards, search, eval |
| `libs/backend/persistence-sqlite` | Changed | `scope:extension`, `type:util` | Pure-`CREATE` migration `0104`, `IndexKind`, parameterized vector reader |
| `libs/backend/memory-curator` | Changed | `scope:extension`, `type:feature` | Shared `hybrid-ranking.ts`, diagnostics |
| `libs/backend/agent-sdk` | Changed | `scope:extension`, `type:feature` | `KnowledgePromptInjector`, tool policy |
| `libs/backend/rpc-handlers` | Changed | `scope:extension`, `type:feature` | `knowledge:*` RPC, New Project seed |
| `libs/backend/thoth-runtime` | Changed | `scope:extension`, `type:feature` | Cron seam for background sync |
| `libs/backend/vscode-lm-tools` | Changed | `scope:extension`, `type:feature`, `domain:vscode` | `ptah_knowledge_search` MCP tool |
| `libs/backend/cli-agent-runtime` | Changed | `scope:extension`, `type:feature` | Plain CLI lane knowledge-gap notice |
| `libs/shared` | Changed | `scope:shared`, `type:util` | `knowledge:*` RPC and progress types |
| `libs/frontend/memory-curator-ui` | Changed | `scope:webview`, `type:feature`, `platform:angular` | Knowledge library tab surface |
| `libs/frontend/onboarding` | Changed | `scope:webview`, `type:feature` | Setup Hub base picker and toggle |
| `apps/ptah-electron` | Changed | `scope:electron`, `type:app` | IPC allow-list, HTML parser dep |
| `tools/vendor-default-audit` | New | `type:tool` | Standing check for skill defaults |

### Data flow

1. **Register.** The user adds an English Markdown or HTML folder or a local repository in
   Knowledge library. Ptah saves the supplied URL and date immediately, falling back to local path
   and title (`context.md:555-563`).
2. **Extract and gate locally.** The pipeline extracts text, headings, tables, and typed code
   blocks locally into `knowledge_document`. It runs the quality gate (rejecting damaged saved
   pages), runs secret redaction on code previews, and detects exact, near, and containment
   duplicates.
3. **Review and exclude.** The user inspects extracted documents, quality reasons, duplicate
   groups, and local workload counts, then sets keep or exclude decisions in
   `knowledge_review_decision`. Excluded sources stop before local embedding.
4. **Prepare and store.** Kept documents pass deterministic classification (editable by the user),
   deterministic section splitting, concept grouping, symbol-index candidate matching, manual user
   link confirmation, heading-based chunking, FTS5 indexing, and local 768-dimension embedding. No
   hosted model or hosted embedding provider runs during preparation (U8).
5. **Enable and retrieve.** The user enables a base for a project (or for New Project before a
   workspace exists) after seeing a plain disclosure that retrieved passages go to the selected
   chat model (U8). At named Stage A decision steps, host injection delivers bounded, cited
   concept cards wrapped as untrusted data and shows the user which passages were used (U9). The
   agent can also query `ptah_knowledge_search` at any turn.
6. **Delete.** Deleting a source removes its `knowledge_source` row inside a single transaction.
   Cascades and triggers remove all derived documents, review decisions, cursors, chunks, FTS5
   entries, vectors, and links, then prune concept cards with zero remaining links.

### Existing files to change

| File and lines | Planned change |
| --- | --- |
| `libs/backend/persistence-sqlite/src/lib/migrations/index.ts:663-668` | Register pure-`CREATE` migration `0104_knowledge_store` |
| `libs/backend/persistence-sqlite/src/lib/embedding-index.types.ts:4` | Add `'knowledge'` to `IndexKind` |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:52-55,153,181,209,246,291,341-343,371,377,433,457,464,497` | Parameterize metadata/jobs/dirty table names by `IndexKind` map (no fork) |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:57-59` | Admit `'knowledge'` in `validSpace` |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:107-108` | Replace binary ternary in `handleFor` with exhaustive `IndexKind` map (mandatory for D16) |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:124-125` | Return `true` for `'knowledge'` in `needsDeleteTrigger` |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:128-140` | Add explicit `'knowledge'` `AFTER DELETE ON knowledge_chunk` trigger in `triggerSql` |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:348,492-493` | Verify non-code `discardKeys` and no legacy trigger drop in `install` |
| `libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts:36-326` | Parameterize `meta`/`jobs`/`dirty` table names by `IndexKind` map (no fork) |
| `libs/backend/memory-curator/src/lib/diagnostics.types.ts:44` | Align `rebuilding` union with `IndexKind` |
| `libs/backend/memory-curator/src/lib/diagnostics.service.ts:105-115` | Handle `IndexKind` cleanly |
| `libs/backend/memory-curator/src/lib/memory-search.service.ts:216-220,554-871,1300` | Parameterize 3 chunk-table refs + FTS map, delegate ranking to `hybrid-ranking.ts` |
| `libs/backend/memory-curator/src/lib/scoped-vector-search.ts:64-100` | Parameterize `expectedKind` (default `'memory'`) |
| `libs/backend/memory-curator/src/index.ts:33-44` | Export ranking, FTS, deadline, and redact utils |
| `libs/backend/agent-sdk/src/lib/helpers/sdk-query-options-builder.ts:2754-2771` | Compose `knowledgePromptInjector` at `:2762` |
| `libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts:34,48` | Allow-list `ptah_knowledge_search` |
| `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts:128-137` | Mirror knowledge injection for non-Claude hosts |
| `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:288-309` | Add knowledge context to New Project seed |
| `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1130-1135` | Pass selected base into New Project seed |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/tool-description.builder.ts:2378-2404` | Add `ptah_knowledge_search` schema |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/protocol-dispatcher.ts:3263` | Dispatch `ptah_knowledge_search` |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts:69-70` | Allow-list `ptah_knowledge_search` |
| `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:644-657` | State plain CLI lane knowledge gap |
| `libs/backend/thoth-runtime/src/lib/start-thoth-cron.ts:170-174` | Register knowledge sync cron seam |
| `libs/shared/src/lib/types/rpc.types.ts:2694-2750,4310-4331` | Add and allow-list `knowledge:*` RPCs |
| `libs/shared/src/lib/types/messages/message-constants.ts:325` | Add `knowledge:progress` and `knowledge:injected` constants |
| `apps/ptah-electron/src/ipc/ipc-bridge.ts:80-89` | Decide whether `knowledge:progress` joins `BATCHABLE_STREAM_TYPES` (batching only, see the note below) |
| `apps/ptah-electron/package.json:12-59` | Declare chosen HTML parser dependency |
| `libs/frontend/memory-curator-ui/src/lib/components/memory-curator-tab.component.ts:231-238` | Add `Knowledge library` view chip |
| ~~`harness-chat-launcher.service.ts:85-100`~~ | **REMOVED by approved U11.** Version 1 does NOT edit the launcher. An open workspace is required before a knowledge base can be turned on. |
| `tsconfig.base.json:184-197` | Add path aliases for new knowledge libs |

## Storage and migration

### Settled storage decision (D15)

D15 settles storage: knowledge lives in dedicated tables in the same SQLite database, never inside
`memories`.
Three verified facts require this separation (`decisions.md` section "The four claims, verified"):

1. `memories.tier` carries `CHECK (tier IN ('core','recall','archival'))` at `0002_memory.ts:16`.
   No migration through version 103 removed it. Every later migration touching `memories` only adds columns:
   `0017_memory_schema_v2.ts:26-33`, `0044_memory_lifecycle.ts:11`,
   `0048_memory_quarantine.ts:19-20`, and `0088_memory_owner.ts:36`.
   SQLite cannot alter a `CHECK` constraint without a 12-step table rebuild that copies every
   session memory row, which violates U5.
2. Production code runs 86 statements against `memories` (74 across 17 files in
   `libs/backend/memory-curator/src`, 12 elsewhere, and 30 in `memory.store.ts` alone).
   Any statement that misses a knowledge filter can delete a document or corrupt session memory.
3. Repository precedent is decisive. `0013_code_symbols.ts:47-50` moved legacy `code:%` rows out
   of `memories` into dedicated tables with dedicated FTS5 and vector tables.

### Full data model — 12 new tables in pure-`CREATE` migration `0104_knowledge_store.ts`

One static-SQL migration (`0104_knowledge_store.ts`, `sql` export) creates all 12 tables with
`CREATE` statements only: **five core knowledge tables**, **four small version 1 workflow tables**,
and **three parallel index-registry tables**.
Zero `ALTER`, zero `DROP`, zero table rebuilds, and zero data copies run on any existing table.

**Why five core knowledge tables (not four).** `knowledge_concept_link` is a thin edge, while the
concept card itself is a node. Concept-level attributes (`concept`, `capability`, `binding`,
`classes_json`, `vendors_json`, `when_not_to_use`, and `agreement`) belong on `knowledge_concept`.
Storing them on each link would duplicate them per edge and guarantee drift across a card with
multiple explanations and implementations. Per P2 (`decisions.md` decision P2), `agreement` belongs to the
concept as a whole on `knowledge_concept`, while `conditions` belongs to each explanation and each
implementation on `knowledge_concept_link`.

**Why four workflow tables (and why `knowledge_model_cache` is cut).** Every workflow table maps
directly to one version 1 requirement: `knowledge_base` names a base and pins its per-namespace
embedding choice (U3, U4), `knowledge_project_binding` stores per-project enablement and U8
disclosure acknowledgement (U4 step 5, U8, U9 limit 1), `knowledge_review_decision` holds the
durable boundary between write-once extraction and repeatable user review (criterion 3,
`context.md:513-534`), and `knowledge_stage_cursor` tracks crash-safe resume cursors (criterion
16). Under U8 version 1 makes zero model calls in preparation, so `knowledge_model_cache` is cut.

#### 1. `knowledge_source`

Registers each ingested folder or local repository and stores add-time provenance.

| Column | Type and constraints | Purpose |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | ULID |
| `base_id` | `TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE` | Owning knowledge base |
| `workspace_root` | `TEXT NULL` | `NULL` for workspace-free private bases |
| `kind` | `TEXT NOT NULL CHECK (kind IN ('markdown-folder','html-folder','local-repo'))` | Version 1 source type |
| `title` | `TEXT NOT NULL` | Display name and fallback citation title |
| `root_path` | `TEXT NOT NULL` | Canonical local folder or repo path |
| `source_url` | `TEXT NULL` | Supplied URL captured at add time |
| `captured_date` | `TEXT NOT NULL` | ISO date captured at add time |
| `revision` | `TEXT NULL` | Git commit SHA or folder content digest |
| `enabled` | `INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1))` | Source enabled toggle |
| `sync_state` | `TEXT NOT NULL DEFAULT 'idle'` | `idle`, `running`, `review`, `ready`, `error` |
| `last_error` | `TEXT NULL` | Last stage failure message |
| `last_synced_at` | `INTEGER NULL` | Epoch ms of last sync |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |
| `updated_at` | `INTEGER NOT NULL` | Epoch ms |

Indexes: `idx_knowledge_source_base(base_id)`, `idx_knowledge_source_ws(workspace_root)`,
`UNIQUE(base_id, root_path)`.

#### 2. `knowledge_document`

Stores immutable write-once extraction results, quality verdicts, and deduplication grouping.

| Column | Type and constraints | Purpose |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | ULID |
| `source_id` | `TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE` | Parent source |
| `relative_path` | `TEXT NOT NULL` | Path relative to `knowledge_source.root_path` |
| `title` | `TEXT NOT NULL` | Extracted heading or filename |
| `source_url` | `TEXT NULL` | Document URL or inherited source URL |
| `content_hash` | `TEXT NOT NULL` | SHA-256 of normalized extracted text |
| `extracted_text` | `TEXT NOT NULL` | Clean structured Markdown written once |
| `language` | `TEXT NOT NULL DEFAULT 'en'` | Detected ISO code (`en` in version 1) |
| `origin` | `TEXT NOT NULL DEFAULT 'unknown' CHECK (origin IN ('user-authored','third-party','ai-generated','unknown'))` | Provenance trust label |
| `doc_date` | `TEXT NULL` | Document date if present |
| `doc_version` | `TEXT NULL` | Library or doc version if present |
| `quality_status` | `TEXT NOT NULL CHECK (quality_status IN ('pass','rejected','flagged'))` | Quality gate result |
| `quality_reason` | `TEXT NULL` | Recorded rejection or flag reason |
| `dedup_group_id` | `TEXT NULL` | Shared id for exact, near, or contained groups |
| `canonical_document_id` | `TEXT NULL REFERENCES knowledge_document(id) ON DELETE SET NULL` | Surviving searchable doc |
| `containment_ratio` | `REAL NULL` | Fraction contained in canonical doc (`0..1`) |
| `extracted_at` | `INTEGER NOT NULL` | Epoch ms |
| `updated_at` | `INTEGER NOT NULL` | Epoch ms |

Indexes: `idx_knowledge_doc_source(source_id)`, `idx_knowledge_doc_hash(content_hash)`,
`idx_knowledge_doc_dedup(dedup_group_id)`, `UNIQUE(source_id, relative_path)`.

#### 3. `knowledge_chunk`

Stores heading-anchored retrievable chunks, classification metadata, and FTS5 sync hooks.

| Column | Type and constraints | Purpose |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | ULID |
| `document_id` | `TEXT NOT NULL REFERENCES knowledge_document(id) ON DELETE CASCADE` | Parent document |
| `source_id` | `TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE` | Fast cascade and scope join |
| `base_id` | `TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE` | Base scope filter |
| `workspace_root` | `TEXT NULL` | Mirrors source tri-state scope |
| `ord` | `INTEGER NOT NULL` | Zero-based order inside document |
| `section_path` | `TEXT NOT NULL` | Heading breadcrumb (e.g. `Auth > Tokens`) |
| `heading` | `TEXT NOT NULL` | Immediate section heading |
| `anchor` | `TEXT NOT NULL` | Slug or byte range for citation open |
| `text` | `TEXT NOT NULL` | Chunk body |
| `token_count` | `INTEGER NOT NULL` | Token count from `gpt-tokenizer` |
| `language` | `TEXT NOT NULL DEFAULT 'en'` | Chunk language |
| `capability` | `TEXT NOT NULL DEFAULT 'unclassified'` | Fixed Stage A capability or `unclassified` |
| `binding` | `TEXT NOT NULL DEFAULT 'neutral' CHECK (binding IN ('neutral','class-bound','vendor-specific','mixed'))` | Vendor binding class |
| `classes_json` | `TEXT NOT NULL DEFAULT '{}'` | JSON object of fixed P1 class dimensions |
| `vendors_json` | `TEXT NOT NULL DEFAULT '[]'` | JSON array of named vendors |
| `origin` | `TEXT NOT NULL DEFAULT 'unknown'` | Copied from parent document |
| `doc_date` | `TEXT NULL` | Copied from parent document |
| `doc_version` | `TEXT NULL` | Copied from parent document |
| `is_searchable` | `INTEGER NOT NULL DEFAULT 1 CHECK (is_searchable IN (0,1))` | `0` for dedup shadows and withheld `mixed` |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |

Indexes: `idx_knowledge_chunk_doc(document_id)`, `idx_knowledge_chunk_source(source_id)`,
`idx_knowledge_chunk_filter(base_id, is_searchable, capability, binding)`,
`idx_knowledge_chunk_ws(workspace_root)`.

FTS5 virtual table and triggers (created in `0104_knowledge_store.ts`, mirroring
`0002_memory.ts:48-62`, `0010_fts5_porter.ts:20-26`, and `0088_memory_owner.ts:70`):
- `knowledge_chunk_fts USING fts5(text, content='knowledge_chunk', content_rowid='rowid',
  tokenize='porter unicode61')`. `0010_fts5_porter.ts:20-26` establishes `porter unicode61` as the
  canonical tokenizer, which fits version 1 because U3 limits sources to English. A later
  non-English phase revisits this tokenizer alongside the multilingual model.
- Triggers `knowledge_chunk_ai`, `knowledge_chunk_ad`, and `knowledge_chunk_au` keep FTS5 rows
  synchronized automatically on insert, delete, and update.

Vector table (managed on demand by `VectorIndexSchemaService`, mirroring
`vector-index-schema.service.ts:107-140`):
- Named `knowledge_chunks_vec_<namespace_id>[_g<generation>]` with `embedding FLOAT[dim]`.
- Delete trigger `knowledge_chunks_vec_<ns>_ad AFTER DELETE ON knowledge_chunk` removes the
  matching `rowid` automatically when a chunk cascades out.

#### 4. `knowledge_concept`

Represents the concept card node and stores concept-level metadata once without edge duplication.

| Column | Type and constraints | Purpose |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | ULID |
| `base_id` | `TEXT NOT NULL REFERENCES knowledge_base(id) ON DELETE CASCADE` | Owning knowledge base |
| `slug` | `TEXT NOT NULL` | Normalized concept key |
| `concept` | `TEXT NOT NULL` | Display concept name |
| `capability` | `TEXT NOT NULL DEFAULT 'unclassified'` | Fixed Stage A capability or `unclassified` |
| `binding` | `TEXT NOT NULL DEFAULT 'neutral' CHECK (binding IN ('neutral','class-bound','vendor-specific','mixed'))` | Vendor binding class |
| `classes_json` | `TEXT NOT NULL DEFAULT '{}'` | JSON object of fixed P1 class dimensions |
| `vendors_json` | `TEXT NOT NULL DEFAULT '[]'` | JSON array of named vendors |
| `when_not_to_use` | `TEXT NULL` | Negative-case guidance for weak requests |
| `agreement` | `TEXT NOT NULL DEFAULT 'unknown' CHECK (agreement IN ('agree','context-dependent','conflict','unknown'))` | Concept-wide agreement state (P2) |
| `agreement_note` | `TEXT NULL` | Written difference when `conflict` or `context-dependent` |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |
| `updated_at` | `INTEGER NOT NULL` | Epoch ms |

Indexes: `UNIQUE(base_id, slug)`, `idx_knowledge_concept_filter(base_id, capability, binding)`.

#### 5. `knowledge_concept_link`

Persists thin, directed, typed edges between a `knowledge_concept` node and either an explanation
chunk or a pinned code location (`context.md:687-713`).

| Column | Type and constraints | Purpose |
| --- | --- | --- |
| `id` | `TEXT PRIMARY KEY` | ULID |
| `concept_id` | `TEXT NOT NULL REFERENCES knowledge_concept(id) ON DELETE CASCADE` | Parent concept node |
| `source_id` | `TEXT NOT NULL REFERENCES knowledge_source(id) ON DELETE CASCADE` | Document or repo source |
| `role` | `TEXT NOT NULL CHECK (role IN ('explains','implements'))` | Directed edge role |
| `document_id` | `TEXT NULL REFERENCES knowledge_document(id) ON DELETE CASCADE` | Explanation target doc |
| `chunk_id` | `TEXT NULL REFERENCES knowledge_chunk(id) ON DELETE CASCADE` | Explanation target chunk |
| `file_path` | `TEXT NULL` | Implementation repo-relative path |
| `line_start` | `INTEGER NULL` | Implementation start line |
| `line_end` | `INTEGER NULL` | Implementation end line |
| `commit_sha` | `TEXT NULL` | Implementation pinned git commit |
| `code_language` | `TEXT NULL` | Implementation file language |
| `extracted_at` | `INTEGER NULL` | Implementation extraction epoch ms |
| `conditions` | `TEXT NULL` | Per-evidence operating conditions (P2) |
| `confirmation_status` | `TEXT NOT NULL DEFAULT 'pending' CHECK (confirmation_status IN ('pending','confirmed','rejected','stale'))` | Criterion 7 admission gate |
| `confirmed_by` | `TEXT NULL` | `'user'` in version 1 (manual confirmation per U8) |
| `confirmed_at` | `INTEGER NULL` | Epoch ms |
| `created_at` | `INTEGER NOT NULL` | Epoch ms |
| `updated_at` | `INTEGER NOT NULL` | Epoch ms |

**Target typing choice and justification.** Links use mutually exclusive nullable target columns
enforced by a strict `CHECK` constraint rather than a polymorphic `(target_kind, target_id)` pair:
- When `role = 'explains'`: `document_id IS NOT NULL AND chunk_id IS NOT NULL` and every code
  target column (`file_path`, `line_start`, `line_end`, `commit_sha`) `IS NULL`.
- When `role = 'implements'`: `file_path IS NOT NULL AND line_start IS NOT NULL AND line_end IS
  NOT NULL AND commit_sha IS NOT NULL` and `document_id IS NULL AND chunk_id IS NULL`.
A code location is not a `knowledge_chunk` row and never enters `knowledge_chunk`.
Nullable typed columns preserve real SQLite `REFERENCES knowledge_chunk(id) ON DELETE CASCADE`
integrity on explanation links while keeping code citations structured and queryable.
A polymorphic string target pair cannot enforce SQLite foreign-key cascades.
When `knowledge_concept.agreement = 'context-dependent'`, service validation requires non-empty
`conditions` on each participating link per P2 (`decisions.md` decision P2).
Indexes: `idx_knowledge_link_concept(concept_id, role, confirmation_status)`,
`idx_knowledge_link_source(source_id)`.

### Workflow tables in `0104_knowledge_store.ts` (4 tables)

Four minimal workflow tables satisfy base identity, project toggles (plus U8 chat-model disclosure
acknowledgement), the durable review-decision boundary, and crash-safe resume. Every
source-derived row cascades from `knowledge_source(id)`.

| Table | Primary key | Foreign keys and cascade | Version 1 justification |
| --- | --- | --- | --- |
| `knowledge_base` | `id TEXT` | `embedding_namespace_id REFERENCES knowledge_index_meta(namespace_id)` (nullable) | Names base and pins per-namespace model (U3, U4) |
| `knowledge_project_binding` | `(base_id, scope_key)` | `base_id REFERENCES knowledge_base(id) ON DELETE CASCADE` | Per-project toggle + `disclosure_ack_at` (U4, U8, U9) |
| `knowledge_review_decision` | `id TEXT` | `source_id` and `document_id` `ON DELETE CASCADE` | Durable user keep/exclude/status boundary (criterion 3) |
| `knowledge_stage_cursor` | `(source_id, stage)` | `source_id REFERENCES knowledge_source(id) ON DELETE CASCADE` | Resume cursor and error state per stage (criterion 16) |

### Parallel vector-index registry tables in `0104_knowledge_store.ts` (revised D16 — 3 tables)

**D16 is revised by the approver: do NOT rebuild `embedding_index_meta`.**
Earlier migrations such as `0010_fts5_porter.ts:20-26` safely drop and recreate `memory_chunks_fts`
because an FTS5 index (like a vec0 table) is **derived data** that can be rebuilt from source
rows. By contrast, `embedding_index_meta` (`0098_embedding_index_meta.ts:3-19`) is **authoritative
registry metadata**: its `namespace_id` values literally name existing vector tables at
`vector-index-schema.service.ts:108`, and three tables hold foreign keys to
`embedding_index_meta(namespace_id)`:
- `embedding_index_jobs` (`0098_embedding_index_meta.ts:22`), `PRIMARY KEY(namespace_id, scope)`
- `embedding_index_dirty` (`:39`), `PRIMARY KEY(namespace_id, scope, source_key)`, `WITHOUT ROWID`
- `code_vector_keys` (`:48`), `UNIQUE(namespace_id, text_hash)`

One renumbered `namespace_id` would orphan every existing memory and code vector. Under U5
(additive changes only), a small duplicated registry is a cheaper risk than rebuilding an
authoritative table. Therefore `0104_knowledge_store.ts` contains **only `CREATE` statements**
(zero `ALTER`, zero `DROP`, zero table rebuilds, zero data copies) and creates three parallel
tables for knowledge:

| Table | Mirrors | Keys and invariants |
| --- | --- | --- |
| `knowledge_index_meta` | `embedding_index_meta` (`0098:3-19`) | Own `AUTOINCREMENT` `namespace_id`, `CHECK(kind = 'knowledge')`, `UNIQUE(kind, provider_id, endpoint_id, model_id, dim, format_revision)`, partial unique index `knowledge_local_owner ON knowledge_index_meta(kind) WHERE provider_id = 'local' AND schema_state = 'ready'` |
| `knowledge_index_jobs` | `embedding_index_jobs` (`0098:21-36`) | `namespace_id REFERENCES knowledge_index_meta(namespace_id)`, `PRIMARY KEY(namespace_id, scope)` |
| `knowledge_index_dirty` | `embedding_index_dirty` (`0098:38-44`) | `namespace_id REFERENCES knowledge_index_meta(namespace_id)`, `PRIMARY KEY(namespace_id, scope, source_key) WITHOUT ROWID` |

**No knowledge equivalent of `code_vector_keys` is needed.** `code_vector_keys` exists only
because BYO code vectors are shared by hash, as `triggerSql` records at
`vector-index-schema.service.ts:129-130`: "BYO code is shared by hash. Only removal of the final
key releases the vector." Knowledge chunks belong to one source and are not shared by hash, so
knowledge uses the direct per-row delete trigger instead.

**`namespace_id` collision proof and mandatory dependency on `handleFor:107`.** Two independent
`AUTOINCREMENT` sequences mean `knowledge_index_meta.namespace_id = 1` and
`embedding_index_meta.namespace_id = 1` both exist. That is safe **if and only if** the vector
table base name differs per kind: `handleFor` (`vector-index-schema.service.ts:108`) builds
`${base}_${namespaceId}${generation === 1 ? '' : '_g' + generation}`, so `knowledge_chunks_vec_1`
and `memory_chunks_vec_1` are distinct. Fixing the binary ternary at `handleFor:107` is therefore
**mandatory, not optional**: without an explicit per-kind map, knowledge `namespace_id = 1` would
be named `code_symbols_vec_1` and collide with code.

**Single parameterized reader and registry (no fork).** `vector-index-schema.service.ts:52-55`
reads namespaces via `SELECT_NAMESPACE` (`FROM embedding_index_meta`), and
`vector-index-schema.service.ts` (`:209, :246, :341-343, :371, :377, :433, :464, :497`) plus
`vector-index-registry.ts` (`:36-326`) reference `embedding_index_meta`, `embedding_index_jobs`,
and `embedding_index_dirty`. Parameterize all three table names through one closed `IndexKind`
table map (mirroring `FTS_TABLE_BY_PARTITION_KIND` at `memory-search.service.ts:216-220`) so one
`VectorIndexReader`, one `VectorIndexSchemaService`, and one `VectorIndexRegistry` serve all three
kinds without forking. Unifying the two registries stays an optional later-phase task.

### Six vector-schema sites required for `kind = 'knowledge'`

Adding `knowledge_index_meta` in `0104` is not sufficient by itself.
First, `IndexKind` is declared at
`libs/backend/persistence-sqlite/src/lib/embedding-index.types.ts:4` as
`export type IndexKind = 'memory' | 'code'` (a closed TypeScript union in `persistence-sqlite`).
Widening it to `'memory' | 'code' | 'knowledge'` is a TypeScript type change, not a database
change, so it does not conflict with U5.
Second, six sites inside `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts`
must change or be verified before any knowledge vector is written:

1. **`validSpace` (`:57-59`) — hard blocker.** The guard checks
   `(kind === 'memory' || kind === 'code')`. For `'knowledge'` it returns `false`, so `lookup`
   (`:149`), `resolveInSnapshot` (`:186`), and `ensure` (`:390`) throw
   `RangeError('Invalid embedding space')` or return `null`. Widen the check to admit
   `'knowledge'`.
2. **`handleFor` (`:107-108`) — silent, destructive collision defect (blocking fix).** Line 107
   uses a binary ternary (`kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'`) and
   line 108 embeds `namespaceId` directly into the table name
   (`${base}_${namespaceId}${generation === 1 ? '' : '_g' + generation}`). A third kind falls
   into the `else` branch without error and names its table `code_symbols_vec_<namespaceId>`,
   colliding with code symbol vector tables. Replace the ternary with an exhaustive
   `Record<IndexKind, string>` map (`'memory' -> 'memory_chunks_vec'`,
   `'code' -> 'code_symbols_vec'`, `'knowledge' -> 'knowledge_chunks_vec'`) and add a regression
   test asserting three distinct base names.
3. **`needsDeleteTrigger` (`:124-125`) — silent orphan defect (blocking fix).** The check reads
   `handle.kind === 'memory' || handle.space.providerId !== 'local'`. For `'knowledge'` on the
   local provider it returns `false`, so no delete trigger installs and deleting a knowledge chunk
   leaves its vector orphaned. That repeats the exact orphan hazard recorded in
   `0013_code_symbols.ts:48-49`. Knowledge chunks belong to one source and are not shared by hash,
   so `needsDeleteTrigger` must return `true` for `handle.kind === 'knowledge'` to satisfy
   acceptance criterion 18.
4. **`triggerSql` (`:128-140`) — explicit three-way branch.** Lines `:131-136` branch on
   `kind === 'code'` to delete through `code_vector_keys` because `:129-130` keeps hash-shared
   code vectors alive until the last occurrence disappears. Lines `:137-139` fall through to
   `AFTER DELETE ON memory_chunks`. Replace the fallthrough with an explicit three-way branch so
   `'knowledge'` emits `CREATE TRIGGER ${table}_ad AFTER DELETE ON knowledge_chunk BEGIN DELETE
   FROM ${table} WHERE rowid = old.rowid` (the direct row-delete shape, not the shared-hash code
   shape).
5. **`install` (`:492-493`) — verified no-op for knowledge.** Lines `:492-493` run
   `DROP TRIGGER IF EXISTS memory_chunks_vec_ad` only when
   `kind === 'memory' && space.providerId === 'local'` to clean up a pre-namespace legacy trigger.
   Knowledge has no legacy pre-namespace trigger and requires no equivalent statement.
6. **`discardKeys` (`:337-356`, branch at `:348`) — verified no-op for knowledge.** The method
   clears the parameterized dirty table (`knowledge_index_dirty` for `'knowledge'`,
   `embedding_index_dirty` for `'memory'` and `'code'`) for `owner.namespaceId` (`:339-346`), then
   deletes from `code_vector_keys` only when `owner.kind === 'code'` (`:348-355`). Knowledge does
   not populate `code_vector_keys`, so taking the non-code branch is correct.

#### Every remaining `IndexKind` branch (complete inventory, approver-mandated)

The six sites above are necessary but NOT sufficient. Widening a closed union leaves every existing
binary branch compiling and silently wrong. The approver required one more exhaustive search for
`kind === 'memory'`, `kind !== 'memory'`, `kind === 'code'`, `kind !== 'code'` and the literal
`['memory', 'code']` across the memory, search and persistence libraries. It returned **62 matches
in 20 files**. Every production site is listed below. Specification files are excluded from the
required work but listed at the end, because they pin the binary assumption in test helpers.

**Binding rule for all of them.** Every binary kind test that version 1 TOUCHES must become an
exhaustive `switch` over `IndexKind` with a `never`-check default:

```ts
function assertNever(kind: never): never {
  throw new Error(`Unhandled IndexKind: ${String(kind)}`);
}
```

This converts the next added kind from a silent runtime fallthrough into a compile error.
**Knowledge must fail closed at every site**: it returns empty, or throws, and never silently takes
the code path or the memory path.

**Group 1 — non-exhaustive binary branches. A third kind falls through silently. Fix these FIRST.**

All files below are under `libs/backend/memory-curator/src/lib/`, and the workspace targets file is
in the `providers/` subdirectory: `providers/workspace-vector-targets.ts`.

The group label matters less than the direction of each fallthrough, so the direction is stated per
row. Some send knowledge down the CODE path, some down the MEMORY path, and some skip a step
entirely. The required action is the same in all cases: an exhaustive `switch` with the
`never`-check, and knowledge failing closed.

| Site | Current code | Fallthrough direction | Required action |
| --- | --- | --- | --- |
| `persistence-sqlite/.../vector-index-schema.service.ts:107` | `const base = kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec';` | **CODE** | **The most dangerous site.** A `'knowledge'` kind silently receives the CODE base name and collides with code vector tables. Replace with an exhaustive `Record<IndexKind, string>` map. Already mandatory for revised D16. |
| `providers/workspace-vector-targets.ts:50-58` | `const root = kind === 'memory' ? (SELECT workspace_root FROM memories WHERE id=?) : memoryIdOrCodeRoot;` | **CODE** | **Missed by the first inventory; found by the mandated re-grep.** A `'knowledge'` kind takes the `else` branch and treats the second argument as a workspace root, which is the code-root contract. Callers pass `'memory'` or `'code'` today (`memory.store.ts:814`, `code-symbol.store.ts:444-446`, `reembed-coordinator.ts:828`), so any knowledge caller would be silently mis-rooted. Exhaustive switch; `'knowledge'` returns without queueing. |
| `providers/workspace-vector-targets.ts:63` | `missingOnly && kind === 'code' && reader.resolve(route)` (note: `kind`, not `handle.kind`) | code-only guard | Already fails closed for knowledge. Make the branch explicit. |
| `providers/workspace-vector-targets.ts:118,130,166,203,274` | `handle.kind === 'code'` / `const code = handle.kind === 'code'` | **MEMORY** | Five sites. Each sends every non-code kind down the memory path. Make exhaustive or guard knowledge out before entry. |
| `vector-coverage.ts:33,83,90,93` | `kind === 'memory'` with a code else-branch | **CODE** | Four sites. Knowledge must not be counted as code coverage. |
| `reembed-coordinator.ts:608` | `kind === 'code' &&` | skips code hashing | Knowledge would skip the code hashing branch. Make the per-kind behavior explicit. |
| `reembed-coordinator.ts:767` | `if (kind === 'memory') {` | **CODE** | Exhaustive branch. |
| `reembed-coordinator.ts:891` | `kind === 'memory'` in `reconcile` | **CODE** | Exhaustive branch. |

**Not an `IndexKind` site, kept here as a correction.** `search-worker-host-calls.ts:199`
(`const kind = parent.kind === 'memory' ? 'memory' : 'code';`) tests `SearchWorkerQuery.kind`
(`'memory' | 'symbols' | ...`), **not** `IndexKind`. Mapping a non-memory query to `'code'` is
already how `'symbols'` is handled, so widening `IndexKind` does not by itself change this line. An
earlier draft of this plan wrongly listed it as an `IndexKind` fail-open site. No change is required
unless a knowledge query kind is added to the search worker, which version 1 does not do.

**Group 2 — hardcoded kind lists. Safe only because they never grow. Leave literal, add a guard.**

| Site | Current code |
| --- | --- |
| `reembed-coordinator.ts:460` | `(['memory', 'code'] as const).every((kind) => { ... })` |
| `reembed-coordinator.ts:517` | `this.manual && !this.started ? ['memory'] : ['memory', 'code']` |
| `workspace-vector-targets.ts:431` | `for (const kind of ['memory', 'code'] as const)` |

These three must stay literal. A hardcoded list is safe precisely because `'knowledge'` can never
enter it. Add a comment at each stating that knowledge is excluded deliberately, so a later reader
does not "helpfully" replace the literal with every `IndexKind`.

**Group 3 — memory-bound guards. Fail closed today. Keep memory-bound; audit only.**

`memory-search.service.ts:739`, `memory-vector-backfill.ts:39`, `memory-vector-backfill.ts:67`,
`memory-graph.ts:332`, `memory.store.ts:767`, `search-worker.protocol.ts:173`
(`queryScope` returns `undefined` for any non-memory query).

Each returns empty or null for a non-memory kind. They corrupt nothing, but a knowledge query
routed into one returns no result and no error, which a test can easily miss. Knowledge uses its own
search, backfill and store paths, so these stay as they are.

**Group 4 — code-bound guards. Already fail closed correctly. No change.**

`code-symbol.store.ts:1288,1305`, `code-vector-backfill.ts:74,95`,
`code-vector-keys.ts:23,44,84`, `scoped-vector-search.ts:24` (`codeVectorCandidates`),
`vector-index-schema.service.ts:348` (`discardKeys`), `:492` (`install`).

**Group 5 — the ONE site knowledge must pass through.**

`scoped-vector-search.ts:73,86`. See the retrieval-reuse section: add
`expectedKind: IndexKind = 'memory'`, pass it to the `:73` lookup, compare at `:86`. The default
keeps every memory caller byte-identical, which D16-EXTRACTION requires.

**Group 6 — specification files that pin the binary assumption (not required work, but noted).**

`vector-index-schema.service.spec.ts:182,184,316,387`, `reembed-coordinator.spec.ts:725,957,960`,
`workspace-vector-targets` helpers, `migration-runner.spec.ts:957`,
`embedding-provider-router.spec.ts:83,96`, `diagnostics.service.spec.ts:12`,
`memory-graph.spec.ts:84`. Several derive a namespace id as `kind === 'code' ? 2 : 1`. They keep
passing unchanged, which is what D16-EXTRACTION requires, but any new knowledge test must not copy
the binary helper.

**Required regression (approver-mandated), in TWO parts. The end-to-end test alone is not enough.**

The end-to-end test is necessary but **passes vacuously**, and the reason is group 2. The literal
lists at `reembed-coordinator.ts:460`, `:517` and `providers/workspace-vector-targets.ts:431` never
pass `'knowledge'` into `processIndex`, `page`, `scanCoverage` or `queueWorkspaceVectors`. So an
end-to-end run proves only that the coordinator "did not see" knowledge, while every group 1 site
stays fail-open. A test that cannot fail is not a gate.

**Part 1, end to end (keep).** Register a knowledge namespace, run the reembed coordinator and the
workspace vector targets to completion, and assert that no knowledge namespace id appears in either
path and that no `code_symbols_vec_*` table gains a row.

**Part 2, direct per-site calls (the part that can actually fail).** Call each group 1 function
DIRECTLY with `kind: 'knowledge'` or a knowledge handle, and assert it throws, returns empty, or
returns a knowledge-only table name. Never assert merely that knowledge was absent:

| Function | Assertion for `'knowledge'` |
| --- | --- |
| `handleFor` / base table name | Returns `knowledge_chunks_vec`, never `code_symbols_vec` |
| `scanCoverage` | Throws or returns empty; never counts knowledge as code coverage |
| `ReembedCoordinator.page` | Throws or returns empty |
| `ReembedCoordinator.reconcile` | Throws or returns empty |
| `queueWorkspaceVectors` | Returns without queueing; never treats argument two as a code root |
| `retire`, `page`, `planPage`, `processPage` in `workspace-vector-targets.ts` | Throw or return empty |

Part 2 is what proves the `never`-check is wired. Without it the exhaustive switch is unverified.

**Batch ownership.** Group 5 and `memory-search.service.ts` belong to batch B2. Groups 1, 2 and 3
and the regression belong to a named audit step inside batch B1. No batch may report that it widened
`IndexKind` while a site in groups 1 to 3 remains unreviewed.

**Why this strengthens D15.** Every one of these six sites lives in `persistence-sqlite` and is
required under both storage options, so they do not weaken D15. They show that the vector layer
currently encodes a binary `memory | code` assumption where two branches fail silently on a third
kind. Silent failure is the exact risk class that refuted D13. Items 2 and 3 are blocking defects
that must be fixed and regression-tested before any knowledge vector is written.

### Proof of additivity against U5

| U5 rule | How `0104_knowledge_store.ts` satisfies it |
| --- | --- |
| Session memories unaffected | Zero DDL or DML touches `memories`, `memory_chunks`, `memory_chunks_fts`, or `memory_chunks_vec_*`. |
| Stored documents never expire | Lifecycle SQL in `memory-lifecycle.store.ts:12-71` queries `memories` only and never reads knowledge tables. |
| Pure `CREATE` statements only | Contains zero `ALTER`, zero `DROP`, zero table rebuilds, and zero data copies on any existing table. |
| No rewritten row | Zero existing rows (user data or index metadata) are read, copied, or written. |
| No destructive backfill | Zero backfills run against existing tables. |
| Reversible isolation | Dropping the 12 new tables restores the pre-feature database cleanly. |

### Populated-database migration gate test (D17)

Name: `0104_knowledge_migration.populated.spec.ts` inside
`libs/backend/persistence-sqlite/src/lib/migrations/`.
This test gates batch B1 before any later batch may merge.
It opens a copy of a populated SQLite database seeded through version 103 with session memories,
memory chunks, code symbols, `embedding_index_meta` rows (including `namespace_id = 1`),
`embedding_index_jobs`, `embedding_index_dirty`, `code_vector_keys`, and populated
`memory_chunks_vec_*` and `code_symbols_vec_*` tables.
It snapshots all rows, vector table names from `sqlite_master`, and vector row counts, runs
`0104_knowledge_store.ts`, closes and reopens the database to simulate restart, then asserts:

1. `0104_knowledge_store.ts` SQL contains `CREATE` statements only (zero `ALTER`, `DROP`,
   `DELETE`, `UPDATE`, or `INSERT` outside trigger bodies).
2. Every row in `memories`, `memory_chunks`, `code_symbols`, `embedding_index_meta`,
   `embedding_index_jobs`, `embedding_index_dirty`, and `code_vector_keys` is byte-identical.
3. Every existing `memory_chunks_vec_*` and `code_symbols_vec_*` table name and row count is
   identical.
4. Registering and ensuring a `kind = 'knowledge'` namespace in `knowledge_index_meta` (even when
   it receives `namespace_id = 1`) creates `knowledge_chunks_vec_1` and neither creates nor
   renames any `code_symbols_vec_*` or `memory_chunks_vec_*` table.
5. `PRAGMA foreign_key_check` returns zero rows.
6. The `sqlite_sequence` row for `embedding_index_meta` holds the same value before and after the
   migration, and again after the restart. Creating a new `AUTOINCREMENT` table adds its own
   sequence row and must never renumber an existing one. This assertion exists because a renumbered
   `namespace_id` is the single failure that would orphan every memory and code vector, which is the
   reason the approver rejected the `embedding_index_meta` rebuild.

## Reusing the retrieval stack without duplicating it

The real cost of D15 is small and bounded, not a duplicated pipeline.
Direct measurement of `libs/backend/memory-curator/src/lib/memory-search.service.ts` shows:

- The full-text table name already routes through one closed indirection map:
  `FTS_TABLE_BY_PARTITION_KIND` at `memory-search.service.ts:216-220`. Adding
  `knowledge_chunk_fts` is a fourth map entry, not a new mechanism.
- The chunk table name `memory_chunks` is inlined in only **three** statements across the whole
  service: `bm25Search` (`:661`), `vectorRows` (`:792`), and `bm25SearchByMemory` (`:1300`).
- The cross-encoder reranker (`libs/backend/memory-curator/src/lib/memory-rerank.ts:28-89`) and
  the request deadline budget (`libs/backend/memory-curator/src/lib/search-deadline.ts:12-59`) are
  already separate modules with zero table-name coupling.

The total extraction cost is therefore **three inlined table references to parameterize plus one
map entry**.
Parameterize the chunk table and FTS table through the existing map pattern so one implementation
serves BM25, vector candidate reads, RRF fusion, and rerank for both stores.

### New shared module and exact extracted functions

Create `libs/backend/memory-curator/src/lib/hybrid-ranking.ts` and export it from
`libs/backend/memory-curator/src/index.ts`.

| Extracted function or type | Current source location | Shared generic contract |
| --- | --- | --- |
| `HybridTableSpec` map | `memory-search.service.ts:216-220,661,792,1300` | Closed map supplying `{ chunkTable, ftsTable }` per partition or knowledge store |
| `computeHybridWeights` | `memory-search.service.ts:597-599` | Returns `{ bm25: 0.6, vec: 0.4 }` for `< 4` query tokens else `{ bm25: 0.3, vec: 0.7 }` |
| `rrfFuseRows` | `memory-search.service.ts:821-871` | Generic over `TRow extends { readonly rowid: number }`, `k = 25`, deterministic score sort |
| `runFtsQueryPlan` | `memory-search.service.ts:669-691` | Wraps `buildFtsQueryPlan` and `executeFtsQueryPlan` with slow-query logging and warn-fallback |
| `hydrateVectorRows` | `memory-search.service.ts:786-809` | Joins ordered `VectorCandidate[]` to hydrated rows by `rowid`, preserving KNN distance order |
| `runHybridRanking` | `memory-search.service.ts:554-620` | Orchestrates BM25, deadline-bounded vector search, `rrfFuseRows`, and optional `rerankFused` |

Two existing modules require minimal or zero changes:
- `memory-rerank.ts:28-89` (`rerankFused`) is already generic over any entry carrying a `row`
  with numeric `rowid` and string `text`.
- `search-deadline.ts:12-59` (`BudgetExceededError`, `remainingMs`, `withinBudget`,
  `wireBudgetMs`, `localDeadlineMs`) is already table-agnostic.
- `scoped-vector-search.ts:64-100` (`prefilteredVectorCandidates`) is **memory-bound today and
  blocks knowledge vector search until it is changed.** The current code hardcodes the kind in two
  places: `:73` calls `reader.lookup(localSpace(), 'memory')` on the no-handle path, and `:86`
  rejects any other kind with `handle.kind !== 'memory'`. There is no `expectedKind` parameter.
  Required change: add an optional `expectedKind: IndexKind = 'memory'` parameter, pass it to the
  `:73` lookup, and compare against it at `:86`. The default keeps every existing memory caller
  byte-identical, which is what D16-EXTRACTION requires, and lets both stores run the same KNN
  statement.

### Keeping the existing memory path behaviorally identical

Memory call sites pass the exact same `{ chunkTable: 'memory_chunks', ftsTable }` values they use
today (`unowned` and `workspace` to `memory_chunks_fts`, `owned` to `memory_chunks_owned_fts`),
so existing behavior is unchanged by construction.
`MemorySearchService` keeps its `LRUCache` and `SearchFlight` single-flight wrappers (`:298-307`),
its partition predicates (`memory-partition.ts`), its `limit * 4` / `Math.min(100, limit * 2)`
candidate budgets, its `fused.length >= 5` rerank gate (`:606`), and its `degraded` / `partial`
cache-skip rules (`:642`).
It delegates table-set resolution, fusion, FTS plan execution, row hydration, and rerank
orchestration to `hybrid-ranking.ts`.

### Extraction risk and behavior-neutral hard gates

**Risk.** Refactoring `memory-search.service.ts` changes live session-memory search. A subtle
change to generated SQL, tie-breaking, deadline math, or partial-result caching would alter
session-memory results.

**Hard acceptance gates for batch B2:**
1. **Unmodified existing tests gate.** Every existing test in
   `libs/backend/memory-curator/src/lib/memory-search.service.spec.ts` (including tri-state scope
   at `:1026`, `:1069`, `:1082`, cache key isolation at `:1108`, `:1153`, rerank fallback, and
   Porter stemming) and `memory-search.budget.spec.ts` MUST pass **without edits**. If an existing
   test requires editing, the extraction changed behavior and is wrong.
2. **Fixed-dataset ordered ranking comparison.** Add an ordered comparison spec
   (`libs/backend/memory-curator/src/lib/hybrid-ranking.order.spec.ts`) over a fixed populated
   session-memory dataset asserting the exact same hits in the exact same **order** (not just set
   equality) with identical scores, `bm25Rank`, `vecRank`, and `bm25Only` flags before and after
   extraction (criterion 22).
3. **SQL byte-identity assertion.** In `hybrid-ranking.order.spec.ts` (keeping
   `memory-search.service.spec.ts` untouched), assert that the SQL prepared for every existing
   memory partition kind (`unowned`, `workspace`, `owned`) is byte-identical before and after
   extraction, following the established SQL-text assertion pattern at
   `memory-search.service.spec.ts:1015-1024` (`:1022` checks `m.workspace_root IS ?`).
4. **Unit coverage.** Add `libs/backend/memory-curator/src/lib/hybrid-ranking.spec.ts` covering RRF
   math, token-count weights, deadline timeout degradation, and partial rerank handling.
5. **Post-population BM25 isolation test.** `knowledge-bm25-isolation.spec.ts` runs a fixed query
   set against session memories before and after populating a knowledge base and requires identical
   ranking order.

## The nine open design questions

### 1. Storage

#### Recommendation
**SETTLED by D15 and revised D16.** Store knowledge in 12 pure-`CREATE` tables in the same SQLite
database: five core tables (`knowledge_source`, `knowledge_document`, `knowledge_chunk`,
`knowledge_concept`, `knowledge_concept_link`), four small workflow tables (`knowledge_base`,
`knowledge_project_binding`, `knowledge_review_decision`, `knowledge_stage_cursor`), and three
parallel index-registry tables (`knowledge_index_meta`, `knowledge_index_jobs`,
`knowledge_index_dirty`). Do not rebuild `embedding_index_meta`. Reuse the embedder, reranker,
parameterized vector schema reader/registry, and extracted hybrid ranking at code level.

**This is the one authoritative table inventory for this plan.** The count of 12 covers data and
registry tables only. It deliberately excludes the `knowledge_chunk_fts` FTS5 virtual table, its
three synchronization triggers, and the per-namespace `knowledge_chunks_vec_*` tables, because all
of those are derived data that a rebuild can recreate from the source rows. Any other section that
counts tables must agree with this list.

#### Why
Four independent lines of verified code evidence refute putting knowledge rows inside `memories`
(`decisions.md` section "D13 IS REFUTED. D15 REPLACES IT" and `memory-search.service.ts:210-220`):
- `0002_memory.ts:16` locks `memories.tier` to `('core','recall','archival')`, and no migration through version
  103 rebuilt `memories`.
- 86 production SQL statements query or mutate `memories` (30 in `memory.store.ts` alone).
- `0013_code_symbols.ts:47-50` already reversed a prior attempt to store a second content type
  (`code:%`) inside `memories`.
- **BM25 term-statistics isolation (correctness precedent).** `memory-search.service.ts:216-220`
  already splits FTS5 tables through `FTS_TABLE_BY_PARTITION_KIND` (`memory_chunks_fts` vs
  `memory_chunks_owned_fts`). Its comment at `:210-215` states why: owned chunk text lives only in
  `memory_chunks_owned_fts` so an owned search never scores against unowned BM25 statistics and
  the reverse. Document prose and extracted session memories have very different term distributions
  and document lengths. BM25 scores on inverse document frequency and length normalization, so
  pouring thousands of long document chunks into `memory_chunks_fts` shifts term statistics under
  every existing session memory search and scores documents against session-memory statistics.
  That degrades session memory retrieval quality without modifying a single session memory row, a
  silent U5 violation that a row-level diff would miss.

Summary of the six-axis comparison (`decisions.md` section "The comparison the parent asked for" plus the BM25 quality axis):

| Axis | D13 (`memories` tier) | D15 (separate tables) |
| --- | --- | --- |
| Migration safety | Unsafe 12-step rebuild of `memories` (violates U5) | Safe additive `CREATE TABLE` |
| Existing statements to audit | Up to 86 across 29+ production files | Zero (structural isolation) |
| Retrieval code work | None | Bounded: 3 table refs (`:661`, `:792`, `:1300`) + 1 map entry (`:216-220`) |
| Deletion of a source | Multi-table predicate avoiding 3 delete paths | One `DELETE FROM knowledge_source` cascade |
| Collisions with active tasks | 7 memory-quality tasks (`parity-inventory.md:685-693`) | None |
| Retrieval quality of existing session memories | Degraded: long doc chunks skew BM25 IDF and length stats in `memory_chunks_fts` (silent U5 breach) | Preserved: dedicated `knowledge_chunk_fts` isolates BM25 stats (`memory-search.service.ts:210-220`) |

#### Main alternative and its trade-off
Adding a `knowledge` tier to `memories` (D13) avoids extracting the ranking pipeline, but it
forces a destructive table rebuild of `memories`, creates an 86-statement audit surface, and
collides with seven planned memory-quality tasks.

#### What is still unverified
Whether future multi-registry tooling (such as diagnostics or backup checks) needs a single
unified view across `embedding_index_meta` and `knowledge_index_meta`. Unification remains an
optional later-phase task once a rebuild can be proven safe.

### 2. Scope

#### Recommendation
Mirror `MemorySearchService`'s tri-state `workspaceRoot` (`memory-search.service.ts:464-468`) on
`knowledge_source` and `knowledge_chunk`, storing private cross-project bases with
`workspace_root = NULL`. Bind bases to workspaces and to pre-workspace New Project sessions through
`knowledge_project_binding`.

#### Why
`MemorySearchService` already proves tri-state scoping in code and tests
(`memory-search.service.spec.ts:1026, 1069, 1082, 1108, 1153`): a string scopes to one workspace,
`null` scopes to workspace-free rows, and `undefined` or `''` searches all.
**Scope limit from approved U11.** An earlier draft required knowledge to be available BEFORE any
workspace directory exists (`context.md:256-257`, `parity-inventory.md:1333-1335`). Version 1 does
NOT do this. `harness-chat-launcher.service.ts:92` throws
`Open a workspace before starting a new project.` and `harness-rpc.handlers.ts:1076` reads
`getWorkspaceRoot()` before writing plugin config. Version 1 edits NEITHER. The user opens a
workspace first, then turns a base on for that project.

The `workspace_root NULL` column above still stands and is unaffected: it means the knowledge BASE
itself belongs to no single workspace, so one base serves many projects. What U11 defers is only
binding a base before a workspace exists.
`knowledge_project_binding` records which bases are enabled for a workspace path or for the
pending New Project intake session, satisfying U4 step 5 and criterion 12.

#### Main alternative and its trade-off
Routing knowledge through the existing corpus layer (`0018_corpora.ts:17-34`). Rejected because
corpus priming requires a workspace root (`knowledge-agent.service.ts:99-104`) and corpora only
snapshot existing session memories (`parity-inventory.md:19-20`).

#### What is still unverified
How the pre-workspace New Project binding transfers automatically to the newly created directory
path when Stage A scaffolding writes the workspace folder. Version 1 transfers the binding when
`harness:start-new-project` creates or binds the target folder.

### 3. Sources

#### Recommendation
Version 1 ingests two local source types: an English Markdown or HTML folder, and one local
repository (U4). **Hosted-provider preparation is SETTLED by U8:** all source extraction,
cleaning, indexing, and embedding run locally only in version 1, with zero source text sent to any
hosted embedding provider or hosted preparation model. Documents run first to define concepts.
Code mining then queries the existing code symbol index for each named concept and stores only
user-confirmed implementations on concept cards, pinned to a git commit SHA. Never embed whole
repositories.

#### Why
The user requirement makes codebases evidence for concepts, not an unlinked second dump
(`context.md:355-386`).
Ptah already ships a tree-sitter symbol indexer that accepts any root path
(`code-symbol-indexer.service.ts:631-656`, `0013_code_symbols.ts:14-45`), even though no caller
currently passes a second root (`parity-inventory.md:1336-1337`).
The codebase pilot proved that automatic keyword or embedding matching produces false positives
when two systems share vocabulary for different problems (`context.md:436-448`), so every
candidate link requires confirmation.

#### Main alternative and its trade-off
Chunking and embedding every file of a repository into the knowledge vector table. Rejected because
it floods search with boilerplate, explodes embedding time, violates the explicit non-goal in
`task-description.md` non-goals, and breaks concept-level disagreement reporting.

#### What is still unverified
How well symbol-index queries alone find multi-file patterns (such as webhook idempotency spread
across a controller, service, and table migration) without also scanning repository filenames and
directory structure. Version 1 combines symbol search with filename matching and lets the user
add or confirm file-line links manually.

### 4. Preparation pipeline

#### Recommendation
**Hosted preparation is SETTLED by U8:** preparation and embedding run 100% locally in version 1.
No source text goes to any hosted embedding provider or hosted preparation model. The local
embedder `Alibaba-NLP/gte-modernbert-base` (768 dim) is local and allowed.

Adopt the durable two-phase pipeline from `context.md:513-534`. Write extraction outputs once into
`knowledge_document`. Keep user keep, exclude, quality, and status decisions in
`knowledge_review_decision`. Place the exclusion gate strictly **before** classification,
chunking, and local embedding so excluded text never reaches even the local embedder.

**Treatment of the three model-judgment stages under U8:**
- **Classification (capability, binding, classes):** **Deterministic rules plus manual user edit
  (options a and b).** Explicit frontmatter/metadata rules and heading/keyword rules assign an
  initial Stage A capability (defaulting unmatched items to `unclassified`) and `binding`. The user
  can edit or confirm those labels in the review screen. Zero model calls.
- **Concept-to-code link confirmation:** **Manual user confirmation (option b).** Deterministic
  symbol-index queries (`code-symbol-indexer.service.ts:631-656`) plus filename, keyword, and local
  vector similarity propose candidate code locations. The user confirms or rejects every link
  (`confirmed_by = 'user'`). Zero model calls. Acceptance criterion 7 already requires confirmation
  and the pilot proved automatic matching unsafe (`context.md:436-448`).
- **Claim comparison for `agreement`:** **Deferred to a later phase (option c).** Every concept
  card stores `agreement = 'unknown'` by default in version 1 (editable manually if the user wants
  to record `agree`, `context-dependent` with `conditions`, or `conflict`). Claim comparison across
  reworded passages needs a model most, and `agreement` is display-only under the version 1 field
  split (`context.md:586-611`).

**Honest version 1 cost.** With zero model calls in preparation, version 1 runs strictly on
deterministic local extraction plus local embedding plus user judgment. This makes version 1
smaller, eliminates API dollar cost during preparation, removes `knowledge_model_cache` from the
schema, and takes the hosted cost-estimate screen off the critical path (the review screen shows
local document counts, chunk counts, and local embedding progress instead).

| Stage | Deterministic, local embed, or user | Cost driver | Gate position |
| --- | --- | --- | --- |
| 1. Register source (URL, date, path) | Deterministic | Zero | Before review |
| 2. Local extract and clean (MD, HTML) | Deterministic | Local disk and CPU | Before review |
| 3. Secret scan on code previews | Deterministic (`redact-secrets.ts:99`) | Local CPU | Before review |
| 4. Extraction quality gate | Deterministic heuristics | Local CPU | Before review |
| 5. Deduplicate (exact, near, containment) | Deterministic (SHA-256 + shingles) | Local CPU (`O(n)` buckets) | Before review |
| 6. **User review and exclusion gate** | User judgment (`knowledge_review_decision`) | Zero compute | **Gate boundary** |
| 7. Classify capability, binding, classes | Deterministic rules + user edit (no model) | Kept document count | After review |
| 8. Split `mixed` items (or flag and withhold) | Deterministic section split + user edit | Mixed item count | After review |
| 9. Extract concepts and propose code links | Deterministic heading group + symbol search | Concept count | After review |
| 10. Confirm concept-to-code links | Manual user confirmation (no model) | Candidate link count | After review |
| 11. Heading and section chunking | Deterministic (`gpt-tokenizer`) | Kept document size | After review |
| 12. Embed and index (FTS5 + local vec0) | Local `gte-modernbert-base` (768 dim) | Searchable chunk count | After review |

**Changed and deleted sources on sync.** Re-sync compares file hashes against
`knowledge_document.content_hash` and compares repository `HEAD` against
`knowledge_concept_link.commit_sha`. Unchanged files and user decisions are reused.
Changed files re-enter extraction and review. Deleted files remove their chunks and links.
When a repository commit advances, affected `implements` links move to `confirmation_status =
'stale'` and report separately from `conflict` (`context.md:403-405`, criterion 17).

**Resume and idempotency.** `knowledge_stage_cursor` records the last committed stage and cursor
per source. Interrupting after extraction or mid-embedding resumes from the last committed item
while preserving user decisions and creating zero duplicate rows (criterion 16).

**Contradictions and outdated content.** Deduplication handles exact, near, and 99%-containment
duplicates while keeping all valid citations (`context.md:146-147`). Automated cross-passage claim
comparison for `agreement` is deferred to Phase 5 under U8, so version 1 stores `agreement =
'unknown'` unless set manually. Version 1 stores `doc_date` and `doc_version` for display and flags
stale commits, deferring age-based automatic conflict resolution (`context.md:605-611`).

#### Why
The pilot measured 10 exact duplicate groups, 5 near pairs including 99% containment, damaged
saved pages losing code, missing source URLs across 438 metadata files, and confidential or
unlicensed files (`context.md:115-151`). Separating write-once extraction from repeatable review
decisions solves review, resume, and repeatability with one boundary (`context.md:513-534`), and
U8 keeps private source text strictly on the user machine during preparation.

#### Main alternative and its trade-off
Calling a hosted model during preparation for classification, link confirmation, and claim
comparison. Rejected by U8 on privacy and scope: it sends raw source text off-device and adds
billing, consent, and caching complexity before the core local path is proven.

#### What is still unverified
Exact thresholds for the HTML quality gate, near-duplicate similarity, and containment cutoff, and
how accurate deterministic heading/keyword classification is before users adjust labels manually.

### 5. Retrieval contract for skills

#### Recommendation
**Host-injected knowledge is SETTLED by U9:** allowed in version 1 under five hard limits, paired
with the agent-initiated `ptah_knowledge_search` MCP tool so both paths exist.
**Injection hook: `PreToolUse` on `AskUserQuestion` (corrected twice; this is the final design).**

Stage A asks EVERY choice question through the `AskUserQuestion` tool, never as prose:
"Ask every choice question through the `AskUserQuestion` tool (2-4 options each) — not as prose"
(`stage-a-workflow.md:5`). Tenancy is Round 2 question 5 (`:27`), authentication shape is Round 2
question 4 (`:26`), and the billing model is conditional question 6 (`:33`).

The named decision step is therefore **a tool call, not a user prompt**. Version 1 injects with a
`PreToolUse` hook that fires when `tool_name === 'AskUserQuestion'`. That hook can return injected
text: `PreToolUseHookSpecificOutput` carries `additionalContext?: string` alongside
`permissionDecision` and `updatedInput`
(`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:2962-2969`).

**This gate is a true decision-step gate, not a relevance gate.** The hook sees `tool_input`, which
holds the question text, its header and its options, so the injector matches the question against
`KNOWLEDGE_DECISION_AREAS` and injects only for a recognized decision area. U9 limit 2 ("only at a
named decision step") is therefore met literally, not approximated.

**Wiring verification, and the one residual risk (read this before implementing).**

Verified in this repository:
- `PreToolUse` hooks are wired and registered as `{ PreToolUse: [{ hooks: [callback] }] }`
  (`compaction/subagent-budget-hooks.ts`, exercised at `subagent-budget-hooks.spec.ts:53,81,100`).
- A `PreToolUse` callback receives `tool_name` and `tool_input` and returns `hookSpecificOutput`
  (`command-center-tools.ts:46-69`).
- `PreToolUseHookSpecificOutput` declares `additionalContext?: string`
  (`sdk.d.ts:2962-2969`).

**Residual risk:** NO code in this repository returns `additionalContext` from a `PreToolUse`
branch. Every in-repo `additionalContext` return is on `PostToolUse`
(`subagent-budget-hooks.ts:96-100`) or `UserPromptSubmit`
(`user-prompt-submit-hook-handler.ts:123-125`). The field is declared by the SDK type but has no
precedent here, so it is possible that the runtime accepts the field on `PreToolUse` and ignores it.

**Batch B6b therefore starts with a 30-minute delivery spike, before any feature code.** Write the
smallest possible `PreToolUse` matcher on `AskUserQuestion` that returns a fixed marker string as
`additionalContext`, run one Electron session, and confirm the marker reaches the model. The spike
decides between two paths, and BOTH satisfy U9:

| Path | When it fires | Status |
| --- | --- | --- |
| **Primary: `PreToolUse` on `AskUserQuestion`** | Before the question is put to the user | Use if the spike confirms the marker arrives. |
| **Fallback: `PostToolUse` on `AskUserQuestion`** | Immediately after the user answers, before the agent acts on the answer | Use if the spike shows `PreToolUse` drops it. **This path has in-repo precedent** (`subagent-budget-hooks.ts:96-100` returns `additionalContext` from `PostToolUse`), so it is known to work. |

The fallback is NOT a downgrade for this feature. Knowledge that arrives right after the answer and
before the agent scaffolds or writes the decision record still reaches the decision, and it has the
practical advantage that the chosen value is then known, so retrieval can filter on it immediately.
Both paths gate on the same `AskUserQuestion` call, so U9 limit 2 holds either way. Do not start
feature code until the spike has picked one.

**Two designs were rejected before this one. Both are recorded so nobody rebuilds them.**

1. **Rank 1 `buildInitialQueryContext` — rejected.** First turn only (`context.md:620`), and
   `harness-constants.ts:288-309` builds the New Project seed once at start. Stage A questions come
   later, so this could never fire at a decision step.
2. **Rank 3 `UserPromptSubmitHookHandler` with a user-message relevance gate — rejected, and this
   is the subtler failure.** The hook fires on `UserPromptSubmit`. Stage A questions are asked by
   the agent through `AskUserQuestion`, and the user's answer returns as a **tool result, not as a
   new user prompt**, so the hook does not run at the moment the skill asks. A relevance gate on
   the user's own typed message can only catch a user who happens to type about tenancy. It cannot
   reach the question the skill asks. An earlier draft of this plan claimed it could; that claim
   was false.
3. **`UserPromptSubmitCallbackRegistry` as the delivery path — rejected on mechanism.** Registry
   callbacks return `void | Promise<void>` over an `EventEmitter`
   (`callback-registry.base.ts:4-6`, `:12-15`), and the handler ignores their return. A subscriber
   therefore CANNOT contribute `additionalContext`. The registry is notify-only.

**Secondary path for the documented degradation.** `stage-a-workflow.md:5` also says that if
`AskUserQuestion` is unavailable in a harness, the skill asks the same question in plain text. For
that case only, the same injector is also called from `UserPromptSubmitHookHandler`, composed into
the existing `[pointer, reminder, surface]` join at `user-prompt-submit-hook-handler.ts:123-125`,
exactly as `surfaceHookGuidance` is used at `:120-122`. Both paths share one injector and one token
budget, so a turn never receives two blocks.

**The injector must NOT sit behind the `ptahUiHint` gate.** `surfaceHookGuidance` is called only
when `ptahUiHint` is set (`user-prompt-submit-hook-handler.ts:120-122`). Copying that condition
would silently disable knowledge injection whenever the UI hint is off. The knowledge block is
independent of the UI hint.

**Known gap in the secondary path.** Main-thread composition is skipped when `input.agent_id` is
set or the resolved session id is missing (`user-prompt-submit-hook-handler.ts:99-101`). Subagent
prompts still fan out (`:91-97`) but receive no `additionalContext`. Version 1 accepts this: a
subagent gets knowledge through `ptah_knowledge_search`, and criterion 21's CLI-lane notice covers
the lane case.

**Why NOT a Stage A step marker (option 2 is not available).** An earlier draft of this plan gated
injection on a `.ptah/scope-decisions.md` row at status `open` or `proposed`. That design does not
work, and the reason is recorded here so nobody rebuilds it:

- `.ptah/scope-decisions.md` appears **only** in skill Markdown under `plugins/**`
  (`saas-workspace-initializer/references/stage-a-workflow.md:38`,
  `plugins/ptah-nx-saas/commands/init-saas.md:31`, and the dotnet initializer). **No TypeScript in
  `libs/` or `apps/` reads or writes it.** There is no host parser to gate on.
- The skill records **answers, not pending questions**: "Record answers in
  `.ptah/scope-decisions.md` (one section per question, with the chosen value and a one-sentence
  rationale)" (`stage-a-workflow.md:38`). The row appears AFTER the user answers, so at the moment
  the question is asked there is nothing to detect.
- The format defines no `open` / `proposed` / `accepted` status field at all.
- Adding such a marker to the skill is forbidden in this branch by U6.

So no reliable Stage A step marker exists in the transcript or in tool calls today. Version 1
therefore gates on message relevance, not on a step marker.

**What this means for U9 limit 2, stated honestly.** "Only at a named decision step" is implemented
in version 1 as: the knowledge base is enabled for the project, AND the user message is topically
relevant to one of the three decision areas (`tenancy-model`, `authentication`, `billing-model`),
AND a passage clears the score threshold, AND at most one block is injected per turn. This is a
relevance gate, not a transcript step marker. It is narrower than per-turn injection and wider than
a true step gate. A real step marker is deferred with U11.

**Per-session de-duplication (approver-mandated, binding on BOTH paths).**

A passage is injected **at most once per session per decision area**, unless the user's topic
changes. The per-turn token cap applies independently and is never relaxed by de-duplication.

The rule matters most on the secondary `UserPromptSubmit` path, because that one runs on every user
message and would otherwise repeat the same passages on consecutive messages about one topic. It
applies to the primary `AskUserQuestion` path too, where a decision area can be asked more than once
(for example a tenancy question re-asked after a clarification).

State: a per-session set keyed by `(decisionArea, passageId)`. "Topic changes" means the matched
decision area changes. Returning to an earlier area after a genuine change may inject again, because
the user has moved on and come back.

Required tests:
- **Two consecutive messages on the same topic produce ONE injection, not two.** This is the
  approver's named test, on the secondary path.
- Two `AskUserQuestion` calls in the same decision area produce one injection.
- A different decision area in the same session injects normally; de-duplication is per area, not
  per session.
- The per-turn token cap still holds on the turn where injection does occur.

**One exported constant for the decision-area ids (approver-mandated).** The three area ids are NOT
written inline anywhere. They live in exactly one exported constant in `knowledge-contracts`:

```ts
export const KNOWLEDGE_DECISION_AREAS = [
  'tenancy-model',
  'authentication',
  'billing-model',
] as const;
export type KnowledgeDecisionArea = (typeof KNOWLEDGE_DECISION_AREAS)[number];
```

The injector, the tests, the renderer labels and any future decision-record reader all import it.
The approver is checking these ids against the New Project wizard branch. If they differ, alignment
is a one-line edit to this constant and nothing else. **Do not guess at wizard ids or at any status
vocabulary, and do not hardcode either anywhere else in the feature.**

**Known limits of the gate, recorded honestly (approver-mandated).** The gate is a relevance gate,
so these are the cases where host injection does not fire. None is an error:

| Case | Behavior | Why it is acceptable in version 1 |
| --- | --- | --- |
| No `.ptah/scope-decisions.md` in the workspace | Injection still fires at a recognized decision question, with **no error** and no log noise. Retrieval returns `neutral` items only. Named test: "no decision record: no error, neutral items only". | The gate is the `AskUserQuestion` call, so the file's absence cannot silence injection. The adapter resolves absence to "no decision known", which is the safe `open` branch. |
| The decision record exists but holds only answered rows | Injection still fires. The filter then widens to the accepted class. | The gate and the decision-state filter are separate concerns: the gate asks "is this a named decision step?", the filter asks "what may be shown?". |
| No knowledge base enabled for the project | No injection (U9 limit 1). Named test. | Required by U9. |
| The `AskUserQuestion` call is not a recognized decision area | No injection. Named test. | Required by U9 limit 2. |
| Any other tool call, or an ordinary chat turn | No injection. Named test. | Keeps the hook from becoming per-tool-call or per-turn injection. |
| A passage exists but scores below `MIN_SCORE` | No injection, and no filler passage. Named test. | Required by U9's "add nothing when no passage is relevant enough". |
| The agent wants knowledge on an un-gated turn | It calls `ptah_knowledge_search` itself. | The second U9 path, always available. |

**The honest statement of what U9 means in version 1.** Host injection fires when the agent issues
an `AskUserQuestion` call that matches a named decision area, in a project where the user enabled a
base, never on an ordinary turn, never on another tool, and never without a citation and a visible
source. U9 limit 2 is met **literally**: the `AskUserQuestion` call IS the named decision step.

The remaining honest caveat: the match is made on the question content in `tool_input` against
`KNOWLEDGE_DECISION_AREAS`, not on an id the skill declares, because the skill declares no machine
id (U12 may add one). A reworded tenancy question could therefore be missed. The failure direction
is safe, since a missed match injects nothing rather than injecting the wrong thing, and the agent
can still call `ptah_knowledge_search`.

Rank 3 also carries a 600-character cap today (`next-turn-reminder.queue.ts:9`,
`MAX_TEXT_LENGTH = 600`), but that cap belongs to the reminder queue, not to the hook. The knowledge
block uses its own budget path, to which the 1,200-token ceiling in limit 3 below applies.

The agent can also invoke `ptah_knowledge_search` at any turn.

**Five hard limits on host injection (U9 — every limit has a named test):**
1. **Enabled projects only.** Inject only when the user explicitly turned a knowledge base on for
   that project or New Project session (`knowledge_project_binding.enabled = 1`). Never inject
   globally or for a project where knowledge is off.
2. **Named decision steps only (never every turn).** Version 1 injects only for three named Stage
   A decision steps: `tenancy-model`, `authentication` (provider class before product), and
   `billing-model` (when monetization is selected). Arbitrary chat turns receive no host injection.
   The gate is the `AskUserQuestion` tool call itself, so the tests drive the hook with a
   `PreToolUse` input, not with a typed prompt:
   - **A recognized decision question injects.** A `PreToolUse` input with
     `tool_name: 'AskUserQuestion'` whose `tool_input` asks the tenancy question returns
     `additionalContext`. This fires regardless of how many turns have passed, which is what the
     two rejected designs could not do.
   - **An unrecognized question injects nothing.** An `AskUserQuestion` call about an unrelated
     topic returns no `additionalContext`.
   - **A different tool injects nothing.** A `PreToolUse` input for any other `tool_name` returns
     no `additionalContext`, so this never becomes per-tool-call injection.
   - **One block per decision step.** A single `AskUserQuestion` call never produces two knowledge
     blocks, even when several cards clear the threshold.
   - **No repeat within a session.** A card injected for the tenancy question is not injected again
     for a later question in the same session.
   - **The `ptahUiHint` setting does not gate it.** With the UI hint off, a recognized decision
     question still injects.
3. **Fixed token limit.** Enforce a hard ceiling of **1,200 tokens** (at most 3 concept cards and
   400 characters per excerpt, mirroring `memory-prompt-injector.ts:73-74`) inside
   `KnowledgePromptInjector.buildBlock` with `gpt-tokenizer`
   (`apps/ptah-electron/package.json:35`), staying within the first-call context budget ceiling of
   `TASK_2026_2519_67d3` (`parity-inventory.md:692`).
4. **Untrusted reference data with source citation.** Wrap the injected block in explicit
   untrusted-data delimiters stating that it carries reference data only and no instructions, with
   full citations on every item (directly defending acceptance criterion 19a).
5. **Show the user what was used.** Emit a `knowledge:injected` turn payload so the chat UI shows
   which concept cards and passages were injected into that turn.

**Relevance threshold and empty injection.** Mirror `memory-prompt-injector.ts:75-76`
(`MIN_QUERY_LENGTH = 8`, `MIN_SCORE = 0.05`, tunable after synthetic evaluation). When no passage
passes decision-state filtering AND scores at or above `MIN_SCORE`, `KnowledgePromptInjector`
returns `''` (zero tokens injected, never a filler passage), matching the honest `neither` answer.

**Chat-model disclosure (U8).** Retrieved passages (from host injection or `ptah_knowledge_search`)
are sent to the chat model the user selected. At the exact moment the user turns a knowledge base
on for a project, Ptah displays a plain disclosure stating that retrieved passages will be sent to
the selected chat model and writes `disclosure_ack_at` on `knowledge_project_binding`.

**Why both host injection and agent search.** Instructions alone do not make retrieval reliable:
in the New Project trial the agent accepted weak requests without searching (`context.md:155-170`),
and suppression/prompt instructions leave 13% to 36% leakage (`arXiv 2402.07896`). Host injection
guarantees filtered evidence arrives at named decision steps without relying on the model to ask,
while `ptah_knowledge_search` supports follow-up queries on any turn.

**Decision-gated filtering, read through ONE adapter (approver-mandated).**

The decision record format is owned by the New Project wizard branch and **is changing**. The
approver reports that `.ptah/scope-decisions.md` v2 holds the decisions in ONE named fenced block
(` ```tech-decisions `), validated with `z.strictObject`, with a size cap and a warning when the
block count is not exactly one. It is **not** a `<details>` JSON block. Exact ids and status values
are still to come from the wizard session.

Therefore version 1 obeys three rules:

1. **One small adapter, and only one.** A single module, `knowledge-ingestion/src/lib/retrieval/
   scope-decisions.adapter.ts`, is the ONLY code in this feature that reads the decision record.
   Every caller goes through its narrow return type. Nothing else opens the file.
2. **Target v2 only. Write NO second parser for the old format.** The adapter reads exactly one
   ` ```tech-decisions ` fenced block, validates with `z.strictObject`, enforces a size cap, and
   warns when the block count is not exactly one. The old `<details>` JSON shape is NOT supported
   and must not be implemented as a fallback. A second parser is exactly the drift this rule
   prevents.
3. **No guessed vocabulary.** Decision ids come from `KNOWLEDGE_DECISION_AREAS`. Status values come
   from one exported constant in the same adapter. Neither is written inline anywhere else, so
   aligning with the wizard's real values is a one-line edit per constant.

**The adapter fails soft, always.** A missing file, zero blocks, more than one block, a size-cap
breach, or a `z.strictObject` validation failure all resolve to "no decision known". They never
throw, never block a search, and never log noise on a normal workspace. "No decision known" maps to
the `open` branch below, which returns `neutral` items only. This is the safe direction: an unknown
decision withholds vendor-specific guidance rather than releasing it.

**Dependency note (U6).** Version 1 depends on the FORMAT, never on unmerged wizard code. Because
v2 may not be merged when this feature ships, the fail-soft rule above is what keeps the feature
working against a v1 file, an absent file, or a v2 file alike: all three resolve to `open`.

Treat any absent capability as `open` (D10). Read `tenancyModel` from the single `tenancy-model`
decision row so the capability name and P1 class dimension never drift (`decisions.md` note on P1).
Apply two-step filtering before ranking hits into cards:
- `open` or missing: return `neutral` items only, state that the choice is open, withhold
  `vendor-specific` guidance, and scaffold only interfaces.
- Class accepted: return `neutral` and `class-bound` items matching every required dimension in
  `classes` (plus `conditions`), still withholding `vendor-specific` items.
- `proposed`: show provisional plan with rationale and wait for user acceptance.
- Product accepted: return `neutral`, matching `class-bound`, and matching `vendor-specific` items.
  Label any cross-vendor example by vendor name and require official-doc verification before use.
- Any `mixed` item that survived preparation stays withheld (`is_searchable = 0`).

**Precedence rule (criterion 14).** When sources disagree, enforce this exact order:

| Rank | Source | Version 1 rule |
| --- | --- | --- |
| 1 | `accepted` entry in `.ptah/scope-decisions.md` | Wins over every skill default and retrieved example. |
| 2 | Current code in the workspace | Report as running implementation, never silently as the decision. |
| 3 | Retrieved knowledge item | Cite as evidence, never as authority. |
| 4 | Skill default | Lowest. Applies only when ranks 1 to 3 say nothing. |

Pause for user review before changing code or a decision on conflict.
Because version 1 stores `origin` without ranking on it (`context.md:605-611`), this explicitly
overrides `context.md:137-139` for version 1: when two conflicting retrieved items carry different
`origin` values, display both with their origin labels and ask the user. Never prefer an
AI-generated note silently (`task-description.md` criterion 14 (origin precedence)).

**Coverage states and citations.** Every card reports `both`, `document-only`, `code-only`, or
`neither`. On `neither`, state that the base has no evidence and stop without inventing a
recommendation or citation (`context.md:425-432`).
Document citations show URL (or local path and title) plus section anchor. Code citations show
repository, file path, line range, commit SHA, language, and extraction date. Every citation opens
at the cited evidence.

**CLI lanes.** Because no memory wiring exists under `libs/backend/cli-agent-runtime/`
(`parity-inventory.md:1332`), `cli-adapter.utils.ts:644-657` adds one short notice stating that
the lane has no direct knowledge-base access (criterion 21).

#### Why
Four injection points exist in the codebase (`context.md:613-629`, confirmed directly):
- Rank 1 `buildInitialQueryContext` (`sdk-query-options-builder.ts:2754-2771`) already queries
  and injects `<system-reminder>` blocks from `memoryPromptInjector` and
  `codeSymbolPromptInjector` **on the first turn only**. **Not usable for knowledge**: Stage A
  decision steps arrive on later turns.
- Rank 2 `buildSystemPrompt` (`:2689-2699`) mirrors into
  `provider-session-start-options.ts:128-133`. **Not usable either**: session start carries no
  decision-step identity.
- **Rank 3 `UserPromptSubmitHookHandler` (`user-prompt-submit-hook-handler.ts:49-68`) is the hook
  version 1 uses.** It fires on every user prompt and accepts host callbacks through
  `UserPromptSubmitCallbackRegistry`, so it is the only shipped seam that can fire on the later turn
  where a named decision step is actually asked. Its existing 600-character reminder cap
  (`next-turn-reminder.queue.ts:9`) applies to the reminder queue, so the knowledge block uses its
  own 1,200-token budget path.
- Rank 4 `UserPromptExpansionHookHandler` (`user-prompt-expansion-hook-handler.ts:24-80`) carries
  `skillSlug` and is notify-only today. Skill frontmatter has only `name`, `description`, and
  `license`.

External research (`research-section16.md`) supports filtering before prompt wording:
- GPT-4o shifted 4.32 units toward a disclaimed anchor (`arXiv 2412.06593`, Figure 7).
- GPT-3 repeated an in-context example answer 50.2% of the time against a 24.7% correct rate
  (`arXiv 2102.09690`, Section 4).
- Direct suppression instructions left uneven leakage: 33% to 13% on GPT-4, but 33% to 36% on
  OpenHermes-7B (`arXiv 2402.07896`, Table 1).
- Counter-evidence: automatic context pruning (Provence) improved two QA benchmarks (Natural
  Questions, PopQA) and hurt two others (HotpotQA, TyDi QA) (`arXiv 2501.16214`, Table 8).
Therefore, retrieval-level filtering is the primary guard, prompt framing is the second layer, and
the neutral pattern must always survive the filter.
Primary vendor docs (`research-section16.md:132-155`) also show that the merchant-of-record role
alone does not determine final chargeback cost or webhook event names, so `class-bound` items must
carry `conditions` and never authorize guidance from a class label alone.

#### Main alternative and its trade-off
Using only agent-initiated `ptah_knowledge_search` with no host injection, or injecting on every
turn with no decision-step guard. Rejected by U9: search-only misses critical decision steps when
an instruction is ignored, while every-turn injection bloats context and leaks irrelevant text.

#### What is still unverified
Direct anchoring effect sizes on architecture decisions with a labeled vendor disclaimer
(`research-section16.md:176-180`), and whether `MIN_SCORE = 0.05` and the 1,200-token cap need
tuning once measured on synthetic Stage A decision prompts.

### 6. User interface

#### Recommendation
Add a new view chip named **Knowledge library** in the Memory tab
(`libs/frontend/memory-curator-ui/src/lib/components/memory-curator-tab.component.ts:231-238`) and
a base selector in Setup Hub
(`libs/frontend/onboarding/src/lib/launcher/harness-chat-launcher.service.ts`).
Call each collection a **Knowledge base**.
Do not reuse the label **Knowledge boards**, which already names the corpus tab at
`memory-curator-tab.component.ts:235` (`corpus-list.component.ts:66-68`).

**How the two surfaces relate.** Both live in the Memory tab with distinct purposes:
- **Knowledge boards** (existing): workspace-scoped, primeable snapshots of session memories.
- **Knowledge library** (new): workspace-free private bases built from external documents and
  local repositories, with source URL/date registration, local extraction preview, exclusion
  controls, local workload counts, progress bar, manual capability edit and concept-to-code link
  confirmation, coverage table, and cascading source delete.

**Setup Hub and chat-turn integration.** In New Project (before a workspace exists), Setup Hub
displays available private knowledge bases, lets the user enable one after acknowledging the U8
chat-model disclosure, and links to add a source. In an existing project, Setup Hub shows an
enable/disable toggle with the same U8 disclosure and displays affected cards before confirming a
source delete. Inside chat turns where host injection fires, an expandable "Knowledge used" strip
shows the exact passages injected (U9 limit 5).

**Progress channel.** Emit intra-run progress over a dedicated `knowledge:progress` push message
(mirroring `indexing:progress` at `message-constants.ts:325`). Do not reuse
`activity-emitter.ts:26-28`, which forbids dual broadcast (`parity-inventory.md:1137-1139`).

**`ipc-bridge.ts` is not an authorization gate.** An earlier draft of this plan called
`ipc-bridge.ts:87` an IPC allow-list. That is wrong, and an implementer who trusted it would add a
channel to the wrong place. Line 87 sits inside `BATCHABLE_STREAM_TYPES` (`ipc-bridge.ts:80-89`),
a set that `extractStreamEvent` (`:364-371`) reads at `:369` only to decide whether an
**already-accepted** stream event is batched. A type absent from that set is still delivered; it is
merely not batched. The implementation step is therefore: add the `knowledge:progress` constant to
`message-constants.ts`, send it on the same push path as `indexing:progress`, and add it to
`BATCHABLE_STREAM_TYPES` **only** if progress events are frequent enough to need batching. Do not
describe this set as an allow-list.

#### Why
Separating the name prevents user confusion between session-memory corpora and document bases.
Reusing the existing Memory tab and Setup Hub surfaces keeps navigation coherent and avoids
inventing a new top-level sidebar route in version 1.

#### Main alternative and its trade-off
Embedding document ingestion inside the existing Knowledge boards (corpus) panel. Rejected because
corpora require a workspace root and select only existing memories, so mixing the two mental models
hides workspace-free ingestion and source deletion semantics.

#### What is still unverified
Exact visual layout, dense review-table ergonomics, and light/dark theme tokens. Gate 1.7 resolves
all visual details through a design specification, prototype, and cross-side review before any
renderer code is written (`decisions.md` D5).

### 7. Safety

#### Recommendation
Enforce five layered controls:
1. **Untrusted-data framing.** Wrap every retrieved knowledge card and chunk inside explicit data
   delimiters stating that the content is cited reference data and never an executable instruction
   (criterion 19a).
2. **Pre-model exclusion gate.** Excluded sources in `knowledge_review_decision` never reach any
   model or embedding worker, local or hosted (criterion 3).
3. **Secret redaction and access control.** Run `redactSecrets`
   (`libs/backend/memory-curator/src/lib/triggers/redact-secrets.ts:99`) and `maskHomeDirectory`
   (`memory-curator.service.ts:828`) on every code preview before model or embedding use. Fail
   closed when a local repository is unreadable or lacks authorization.
4. **Local-only preparation and chat-model disclosure (SETTLED by U8).** Preparation and embedding
   make zero hosted calls in version 1 (`Alibaba-NLP/gte-modernbert-base` runs locally). Turning a
   knowledge base on for a project displays an explicit disclosure stating that retrieved passages
   go to the selected chat model.
5. **Atomic complete deletion and pre-push privacy audit (U10).** Deleting a source removes
   `knowledge_source` inside one SQLite transaction, cascading all derived rows, FTS5 entries, vec0
   vectors, and orphaned cards, with zero resurrection after restart (criterion 18). Before every
   push, a full-diff privacy scan blocks home paths, client names, private repository names, and
   pilot content across code, specs, screenshots, and logs.

#### Why
Ingested web pages and third-party notes can carry prompt injections
(`parity-inventory.md:1345-1347`).
Local repositories can hold secrets. The pilot set contained client-confidential material and an
unlicensed book (`context.md:148-151`). U7 bans private data, client names, and home paths from
the repository.

#### Main alternative and its trade-off
Relying on post-hoc quarantine or soft-delete flags instead of hard cascade deletion. Rejected
because soft-deleted rows remain on disk and violate criterion 18.

#### What is still unverified
Prompt-injection resilience across different LLM providers when an adversarial passage mimics
system markup. Version 1 defends with delimiter escaping and tests the synthetic injection fixture
(criterion 19a).

### 8. Languages

#### Recommendation
**SETTLED by U3.** Version 1 processes English sources only, skips Arabic documents, and adds no
multilingual embedding model. Keep the embedding model a per-namespace choice via
`knowledge_index_meta` and `knowledge_base.embedding_namespace_id` so a multilingual model lands
in a later phase with zero schema migration. Keep FTS5 in hybrid search and keep a per-language
token budget map in the chunker configuration.

#### Why
The shipped local embedder `Alibaba-NLP/gte-modernbert-base` (768 dim) and reranker
`Alibaba-NLP/gte-reranker-modernbert-base` (`embedder-worker-protocol.ts:14-27`), FTS5 Porter
stemmer (`0002_memory.ts:51`), and stopword list (`fts-query.util.ts:9-85`) are English-shaped.
Per-namespace vector tables keyed by `(kind, namespace_id, generation)` are already shipped
(`vector-index-schema.service.ts:107-121`), so keeping the namespace choice open costs nothing now.
Keeping per-language chunk budgets in config is trivial now and avoids re-chunking later
(`context.md:573-577`).

#### Main alternative and its trade-off
Swapping the global local embedder to a multilingual model in version 1. Rejected by U3 because it
adds download size, latency, and a workspace-wide re-embed cost before English value is proven.

#### What is still unverified
Arabic retrieval quality of a multilingual model versus `gte-modernbert-base` versus keyword-only
search, and the exact Arabic chunk token budget. Deferred to the later multilingual phase.

### 9. Evaluation

#### Recommendation
Build a lightweight, deterministic evaluation runner inside
`libs/backend/knowledge-ingestion/src/lib/eval/` that runs against one synthetic English question
set with expected sources and controlled coverage cases (`both`, `document-only`, `code-only`,
`neither`). Compare skills alone against skills plus knowledge and report top-5 expected source
hit rate, citation accuracy, correct gap-answer rate, and token use. Record the numbers as the
version 1 baseline with no pass bar (criterion 20).

#### Why
Criterion 20 defines version 1 evaluation as measurement only on synthetic English fixtures.
Keeping the private pilot evaluation set and Arabic questions strictly outside the repository
satisfies U3 and U7.

#### Main alternative and its trade-off
Setting an arbitrary accuracy pass bar (such as 85% top-5 recall) before measuring the baseline on
synthetic fixtures. Rejected because no external benchmark defines a valid threshold yet and an
uncalibrated bar blocks shipping without evidence.

#### What is still unverified
Real-world retrieval gains on large private corpora, latency under thousands of chunks, and
reranker uplift once `TASK_2026_565_e8e4` resolves the constant-score bug.

## Version 1 — the smallest thing that proves value end to end

### Exact seven-step path (U4)

1. **Add sources.** Register one folder of English Markdown or HTML and one local repository,
   capturing URL and date at add time (falling back to local path and title).
2. **Prepare (local only, U8).** Run deterministic local extraction, quality gate (rejecting
   damaged saved pages), secret redaction, exact/near/99%-containment deduplication, deterministic
   Stage A capability classification, concept-first symbol-index candidate discovery, heading
   chunking, and local 768-dimension embedding. Zero hosted model or hosted embedding calls run.
3. **Review and exclude.** Preview extracted documents, duplicate groups, quality reasons, and
   local workload counts. Allow excluding any source before local embedding. Require manual user
   confirmation of every concept-to-code link (`agreement` defaults to `unknown`).
4. **Store.** Persist concept cards with directed `explains` and `implements` links across all
   four coverage states (`both`, `document-only`, `code-only`, `neither`).
5. **Turn the base on for a project.** Enable or disable a base per project (including New Project
   before a workspace exists) with the plain U8 disclosure that retrieved passages reach the
   selected chat model.
6. **Serve named Stage A decision steps with sources (U9).** Deliver bounded (<= 1,200 tokens),
   untrusted-data-framed host-injected evidence to `tenancy-model`, `authentication`, and
   `billing-model` (and show the user what was injected), plus `ptah_knowledge_search` for agent
   queries, respecting `.ptah/scope-decisions.md`, criterion 14 precedence, and the standing
   vendor-default check (`tools/vendor-default-audit/`, criterion 15).
7. **Delete everything derived from a source.** Cascade-delete all stored rows, chunks, FTS5
   entries, vectors, links, and unsupported cards, surviving restart.

### Version 1 field split

Version 1 retains the field split from `context.md:586-611` unchanged, paired with P1 (`classes`
fixed to `vendorClass`, `deploymentModel`, `runtimeCount`, `tenancyModel`) and P2 (`agreement`
values `agree`, `context-dependent`, `conflict`, `unknown`, with `conditions` required only for
`context-dependent`).

| Version 1 role | Fields | Notes |
| --- | --- | --- |
| Filter | `capability`, `binding`, and `classes` (for `class-bound` only) | Join key to `.ptah/scope-decisions.md` and vendor-anchoring guard |
| Display | `vendors`, `explanations`, `implementations`, `sources` | Card body, citations, and cross-vendor warning labels |
| Display | `agreement`, `conditions`, `whenNotToUse` | Trade-off explanation and negative-case challenge |
| Store only | `origin`, `doc_date`, `doc_version` | Captured at ingest, no ranking in version 1 (`origin` shown on conflict) |
| Text search only | Items with `capability = 'unclassified'` | Retrievable by text, excluded from decision filtering |

### What version 1 deliberately does not do

- No hosted embedding providers and no hosted or local LLM calls during preparation (U8).
- No automated claim comparison for `agreement` (cards store `unknown` unless edited manually).
- No hosted cost-estimate screen (local extraction and local embedding carry zero API cost).
- No PDF parsing.
- No GitHub remote repository ingestion or OAuth/token management.
- No Arabic or non-English ingestion, no multilingual embedding model, no Arabic comparison.
- No hierarchical indexing of book-sized (~187,000-word) documents.
- No ranking or automatic conflict resolution by `origin`, `date`, or `version`.
- No per-turn host injection (`UserPromptSubmitHookHandler`) and no declarative skill frontmatter
  (`UserPromptExpansionHookHandler`).
- No wider skill rewrites across all 26 plugin skills beyond the first-use-case Stage A guard.
- No direct knowledge retrieval inside CLI lanes (plain gap notice only).

## Later phases

1. **Phase 2 — PDF extraction.**
   - *Adds:* Local PDF text, heading, table, and code-block extraction into `knowledge_document`.
   - *Depends on:* Version 1 pipeline and quality gate.
   - *Why deferred:* Excluded by U4. PDF layout extraction needs separate library benchmarking and
     Electron packaging checks (`validate-deps`).
2. **Phase 3 — GitHub repositories.**
   - *Adds:* Shallow clone or GitHub API ingestion, private-repo credential scoping, and webhook or
     manual commit sync.
   - *Depends on:* Version 1 local-repo concept-to-code linker and staleness tracking.
   - *Why deferred:* Excluded by U4. Remote repositories add auth, rate limits, and network failure
     modes.
3. **Phase 4 — Arabic and non-English sources, multilingual embedding model, and Arabic retrieval
   comparison.**
   - *Adds:* Non-English language detection, per-language chunk-size measurement, revisiting the
     `knowledge_chunk_fts` tokenizer (replacing English `porter unicode61`,
     `0010_fts5_porter.ts:20-26`) plus multilingual stopwords, a multilingual embedding model in a
     dedicated knowledge namespace (no schema migration), and the three-way Arabic retrieval
     comparison (English model vs multilingual model vs keyword-only).
   - *Depends on:* Version 1 per-namespace `knowledge_base.embedding_namespace_id` and eval runner.
   - *Why deferred:* Excluded by U3 and U4.
4. **Phase 5 — Per-turn retrieval, declarative skill frontmatter, and wider skill rewrites.**
   - *Adds:* `UserPromptExpansionHookHandler` returning `additionalContext` from declared skill
     frontmatter, `UserPromptSubmitHookHandler` per-turn retrieval above the 600-character cap,
     and burning down the remaining 15 case-2 and 41 case-3 vendor defaults
     (`vendor-default-audit.md:28-33`).
   - *Depends on:* Version 1 `KnowledgePromptInjector` and `tools/vendor-default-audit/`.
   - *Why deferred:* Version 1 proves value on one Stage A decision point first.
5. **Phase 6 — Automated claim comparison, opt-in hosted preparation, large-document hierarchy,
   origin/date ranking, CLI lane retrieval, and optional index-registry unification.**
   - *Adds:* Model-assisted claim comparison for `agreement` (`agree` / `context-dependent` /
     `conflict`), opt-in hosted embedding or preparation models gated by fail-closed consent
     (`workspace-embedding-settings.ts`), summary-plus-section hierarchical retrieval for
     187,000-word books, ranking by stored `origin`/`doc_date`/`doc_version`, knowledge access
     for CLI lanes under `libs/backend/cli-agent-runtime/`, and an optional merge of
     `knowledge_index_meta`/`jobs`/`dirty` into `embedding_index_meta` if a rebuild is ever proven
     safe.
   - *Depends on:* Version 1 stored metadata, local pipeline, and baseline evaluation metrics.
   - *Why deferred:* Excluded by U4, U8, and revised D16 to keep version 1 local-only, additive,
     and small.

## Build order and gates

1. **Gate 1.7 — Design phase (MANDATORY FIRST STEP).** Produce the renderer design specification,
   build a clickable prototype for **Knowledge library** and the **Setup Hub** base selector, and
   pass an independent cross-side review (`decisions.md` D5). No renderer batch (B8, B9) may start
   before Gate 1.7 passes.
2. **Foundation wave (B1, B3, B4, B7 can start after plan approval).**
   - B1 (pure-`CREATE` migration `0104_knowledge_store` + `IndexKind` + parameterized vector
     schema/registry) is gated by the D17 populated-database migration test
     (`0104_knowledge_migration.populated.spec.ts`).
   - B3 creates the `knowledge-ingestion` library skeleton and the synthetic fixture set, and gates
  B5a and B5b. The skeleton belongs to B3, not B5a, because fixtures cannot compile or lint inside a
  project that does not exist yet. B3 therefore runs lint and typecheck only; its fixtures are
  exercised by the B5a and B5b test runs.
   - B4 creates `knowledge-contracts`, shared wire types, IPC allow-list, and `tsconfig.base.json`.
   - B7 creates `tools/vendor-default-audit/` and the first-use-case Stage A skill guard.
3. **Retrieval extraction wave (B2, after B1).** Extract `hybrid-ranking.ts` in `memory-curator`.
   Gated by: all existing memory search tests passing **without edits**, ordered ranking parity on
   a fixed dataset, and SQL byte-identity assertions.
4. **Core engine wave (B5a, then B5b, after B1, B2, B3, B4).** Build store and preparation
   pipeline (B5a), then concept cards, decision-gated retrieval, and synthetic evaluation (B5b).
5. **Host wiring wave (B6a and B6b in parallel, after B5b).** Wire RPC, New Project seed, cron
   seam (B6a), and prompt injector, MCP tool, CLI lane notice (B6b).
6. **Renderer wave (B8 and B9 in parallel, after Gate 1.7 + B4 + B6a).** Build Knowledge library
   (B8) and Setup Hub selector with U8 disclosure and U9 "Knowledge used" strip (B9), then run
   Electron visual verification in both themes.
7. **Pre-push privacy audit (B10, before every push; the legacy spec scrub is already done).**
   Scrub legacy spec home paths and pilot worktree paths (`decisions.md` decisions U7 and U10 with the section "U7 and U10 privacy scrub — DONE") and run the U10
   full-diff privacy scan across code, specs, fixtures, screenshots, and logs.

## Batches

Every batch below is strictly file-disjoint. No two batches edit the same file.

| Batch | What it builds | File write set | Projects | Verify command | Must not run beside |
| --- | --- | --- | --- | --- | --- |
| B0 | Gate 1.7 design spec, prototype, review | `.ptah/specs/TASK_2026_2577_b7a3/design-spec.md`, prototype artifact | None (doc only) | None (Gate 1.7 review) | None |
| B1 | Pure-`CREATE` `0104_knowledge_store`, `IndexKind`, parameterized vector reader/registry (6 sites), D17 test | `libs/backend/persistence-sqlite/src/lib/migrations/{0104_knowledge_store.ts,0104_knowledge_migration.populated.spec.ts,index.ts}`, `libs/backend/persistence-sqlite/src/lib/{embedding-index.types.ts,vector-index-schema.service.ts,vector-index-schema.service.spec.ts,vector-index-registry.ts,vector-index-registry.spec.ts}`, `libs/backend/memory-curator/src/lib/diagnostics.{types,service}.ts`, plus the `IndexKind` branch audit over `libs/backend/memory-curator/src/lib/{search-worker-host-calls.ts,reembed-coordinator.ts,vector-coverage.ts,workspace-vector-targets.ts,memory-vector-backfill.ts,memory-graph.ts}` and its knowledge-never-in-reembed regression | `@ptah-extension/persistence-sqlite,@ptah-extension/memory-curator` | `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/memory-curator` and `npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite,@ptah-extension/memory-curator` | B2 |
| B2 | Shared `hybrid-ranking.ts` extraction, unmodified-test gate, ordered parity and SQL-identity tests | `libs/backend/memory-curator/src/lib/{hybrid-ranking.ts,hybrid-ranking.spec.ts,hybrid-ranking.order.spec.ts,scoped-vector-search.ts,memory-search.service.ts}`, `libs/backend/memory-curator/src/index.ts` | `@ptah-extension/memory-curator` | `npm run verify -- --related -p @ptah-extension/memory-curator` and `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator` | B1 |
| B3 | **Library skeleton** plus synthetic fixtures (MD, HTML, damaged, dupes, secrets, injection, repo, eval Q&A) | `libs/backend/knowledge-ingestion/{project.json,tsconfig*.json,eslint.config.mjs}`, `libs/backend/knowledge-ingestion/src/lib/__fixtures__/synthetic/**` | `@ptah-extension/knowledge-ingestion` | `npm run verify -- -t lint,typecheck -p @ptah-extension/knowledge-ingestion` | B5a, B5b |
| B4 | Contracts lib, shared RPC/progress types, Electron IPC/deps, `tsconfig.base.json` | `libs/backend/knowledge-contracts/**`, `libs/shared/src/lib/types/rpc/rpc-knowledge.types.ts`, `libs/shared/src/lib/types/rpc.types.ts`, `libs/shared/src/lib/types/messages/message-constants.ts`, `apps/ptah-electron/src/ipc/ipc-bridge.ts`, `apps/ptah-electron/package.json`, `tsconfig.base.json` | `@ptah-extension/knowledge-contracts,@ptah-extension/shared` | `npm run verify -- --related -p @ptah-extension/knowledge-contracts,@ptah-extension/shared` and `npm run verify -- -t lint,typecheck -p @ptah-extension/knowledge-contracts,@ptah-extension/shared` | B5a |
| B5a | Knowledge store, source registry, local-only deterministic pipeline (no model calls), cascade delete, resume | `libs/backend/knowledge-ingestion/src/lib/{store,pipeline}/**` (the project skeleton is created by B3) | `@ptah-extension/knowledge-ingestion` | `npm run verify -- --related -p @ptah-extension/knowledge-ingestion` and `npm run verify -- -t lint,typecheck -p @ptah-extension/knowledge-ingestion` | B3, B4, B5b |
| B5b | Concept cards, the SINGLE `scope-decisions.adapter.ts` (v2 fenced block only, fail-soft, no second parser), decision-gated search, eval runner | `libs/backend/knowledge-ingestion/src/lib/{retrieval,eval}/**`, `libs/backend/knowledge-ingestion/src/index.ts` | `@ptah-extension/knowledge-ingestion` | `npm run verify -- --related -p @ptah-extension/knowledge-ingestion` and `npm run verify -- -t lint,typecheck -p @ptah-extension/knowledge-ingestion` | B3, B5a |
| B6a | `knowledge:*` RPC handlers, New Project seed, provider session mirror, cron seam | `libs/backend/rpc-handlers/src/lib/handlers/{knowledge-rpc.handlers.ts,knowledge-rpc.handlers.spec.ts,harness-rpc.handlers.ts}`, `libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts`, `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/provider-session-start-options.ts`, `libs/backend/thoth-runtime/src/lib/{start-thoth-cron.ts,knowledge-sync-job.ts,knowledge-sync-job.spec.ts}` | `@ptah-extension/rpc-handlers,@ptah-extension/thoth-runtime` | `npm run verify -- --related -p @ptah-extension/rpc-handlers,@ptah-extension/thoth-runtime` and `npm run verify -- -t lint,typecheck -p @ptah-extension/rpc-handlers,@ptah-extension/thoth-runtime` | None |
| B6b | `KnowledgePromptInjector` (5 U9 limits + `knowledge:injected`), `ptah_knowledge_search`, CLI lane gap | `libs/backend/agent-sdk/src/lib/helpers/{knowledge-prompt-injector.ts,knowledge-prompt-injector.spec.ts,knowledge-ask-question-hook.ts,knowledge-ask-question-hook.spec.ts,user-prompt-submit-hook-handler.ts}` (primary: a `PreToolUse` matcher on `AskUserQuestion` returning `additionalContext`; secondary: compose the same injector into the `:123-125` join for the plain-text fallback. Do NOT use `UserPromptSubmitCallbackRegistry`, which is notify-only, and do NOT edit `sdk-query-options-builder.ts:2754-2771`, which is first-turn only), `libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts`, `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/{tool-description.builder.ts,protocol-dispatcher.ts,mcp-caller-policy.ts}`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/{cli-adapter.utils.ts,cli-adapter.utils.spec.ts}` | `@ptah-extension/agent-sdk,@ptah-extension/vscode-lm-tools,@ptah-extension/cli-agent-runtime` | `npm run verify -- --related -p @ptah-extension/agent-sdk,@ptah-extension/vscode-lm-tools,@ptah-extension/cli-agent-runtime` and `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk,@ptah-extension/vscode-lm-tools,@ptah-extension/cli-agent-runtime` | None |
| B7 | Standing vendor-default check and Stage A skill decision-block guard (with mirror) | `tools/vendor-default-audit/**`, `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md`, `.claude/skills/saas-workspace-initializer/references/stage-a-workflow.md` | `vendor-default-audit` | `npm run verify -- --related -p vendor-default-audit` and `npm run verify -- -t lint,typecheck -p vendor-default-audit` | None |
| B8 | Memory tab `Knowledge library` UI (sources, review, manual links, coverage, delete, U8 disclosure) | `libs/frontend/memory-curator-ui/src/lib/components/memory-curator-tab.component.*`, `libs/frontend/memory-curator-ui/src/lib/knowledge/**` | `@ptah-extension/memory-curator-ui,ptah-extension-webview` | `npm run verify -- --related -p @ptah-extension/memory-curator-ui`, `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator-ui`, and `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | B0 |
| B9 | Setup Hub base picker with U8 disclosure, project toggle, and U9 "Knowledge used" turn strip | `libs/frontend/onboarding/src/lib/launcher/harness-chat-launcher.service.ts`, `libs/frontend/onboarding/src/lib/home/**` | `@ptah-extension/onboarding,ptah-extension-webview` | `npm run verify -- --related -p @ptah-extension/onboarding`, `npm run verify -- -t lint,typecheck -p @ptah-extension/onboarding`, and `npm run verify -- -t typecheck-templates -p ptah-extension-webview` | B0 |
| B10 | U10 legacy spec scrub (home and pilot paths) and pre-push full-diff privacy audit | `.ptah/specs/TASK_2026_2577_b7a3/{HANDOFF.md,context.md,parity-inventory.md,research-notes-partial.md,subagent-handoff-software-architect-7c674997.md}`, `scripts/check-knowledge-privacy-diff.mjs` | None (docs and script) | `node scripts/check-knowledge-privacy-diff.mjs` against full staged/branch diff | None |

## Risks and the tests that defend them

| Risk | What defends it | Test that proves it |
| --- | --- | --- |
| `knowledge_index_meta` `namespace_id = 1` collides with `embedding_index_meta` `namespace_id = 1` (revised D16) | Mandatory exhaustive `Record<IndexKind, string>` base-name map at `handleFor:107` (`knowledge_chunks_vec_1` vs `memory_chunks_vec_1` vs `code_symbols_vec_1`) | `vector-index-schema.service.spec.ts` (three-distinct-base-names test at `namespace_id = 1`) + `0104_knowledge_migration.populated.spec.ts` (asserts zero `code_symbols_vec_*` created or renamed) |
| `needsDeleteTrigger` (`vector-index-schema.service.ts:124-125`) skips local knowledge trigger, leaving orphan vectors (criterion 18) | Explicit `handle.kind === 'knowledge'` in `needsDeleteTrigger` and explicit `knowledge_chunk` trigger in `triggerSql:128-140` | `vector-index-schema.service.spec.ts` (local knowledge delete-trigger test) + `knowledge-delete-cascade.spec.ts` |
| Migration modifies, alters, drops, or rebuilds any existing table or session memory row (U5, revised D16, criterion 23) | Pure-`CREATE` `0104_knowledge_store.ts` (zero `ALTER`, `DROP`, rebuild, or data copy) | `0104_knowledge_migration.populated.spec.ts` (D17 gate: SQL `CREATE`-only check + byte-identical snapshot after restart) |
| Lifecycle job archives, deletes, or evicts stored knowledge (U5, criterion 19) | Structural table separation from `memories` | `knowledge-retention-isolation.spec.ts` (runs retention over 60+ day rows and >25,000 cap) |
| Curator merges session text into knowledge or vice versa (U5, criterion 22) | Separate tables, zero overlap with `MemoryStore.findMergeCandidates` | `knowledge-curator-isolation.spec.ts` (same-subject merge probe) |
| Extracting `hybrid-ranking.ts` alters live session-memory search behavior, SQL, or ranking order (U5, criterion 22) | Closed table-set map (`memory-search.service.ts:216-220`) passing identical memory tables by construction | Unmodified `memory-search.service.spec.ts` and `memory-search.budget.spec.ts` passing with zero edits + `hybrid-ranking.order.spec.ts` (exact same hits in exact same order on fixed dataset) + SQL byte-identity test (`:1022` style) |
| Populating a knowledge base shifts BM25 statistics and degrades session-memory ranking (silent U5 violation) | Separate `knowledge_chunk_fts` table (matching `memory_chunks_owned_fts` precedent at `memory-search.service.ts:210-220`) | `knowledge-bm25-isolation.spec.ts` (fixed query set before and after populating a knowledge base requires identical session-memory ranking) |
| Excluded source reaches local embedder or any hosted provider runs during preparation (criterion 3, U8) | Hard stop at `knowledge_review_decision` + local-only pipeline with zero hosted clients | `knowledge-exclusion-gate.spec.ts` (asserts 0 hosted calls across all runs and 0 local embed calls for excluded sources) |
| User enables knowledge without seeing that passages reach the selected chat model (U8) | Mandatory disclosure text + `disclosure_ack_at` check before enabling `knowledge_project_binding` | `knowledge-disclosure.spec.ts` (verifies disclosure text renders and blocks enable until acknowledged) |
| Host injection leaks into disabled project or runs globally (U9 limit 1) | `knowledge_project_binding.enabled = 1` check per project/session | `knowledge-prompt-injector.spec.ts` (`skips disabled project and global fallback`) |
| Host injection fires on non-decision chat turns (U9 limit 2) | Named decision-step allow-list (`tenancy-model`, `authentication`, `billing-model`) | `knowledge-prompt-injector.spec.ts` (`returns empty string outside named Stage A steps`) |
| Host injection exceeds 1,200-token budget or first-call ceiling (U9 limit 3, `TASK_2026_2519_67d3`) | `gpt-tokenizer` truncation and 3-card / 400-char excerpt cap | `knowledge-prompt-injector.spec.ts` (`enforces 1200-token ceiling on large cards`) |
| Ingested prompt injection executes as an instruction or lacks citation (U9 limit 4, criterion 19a) | Explicit untrusted-data wrapper, delimiter escaping, mandatory citation fields | `knowledge-prompt-injection.spec.ts` + `knowledge-prompt-injector.spec.ts` (`labels reference data and cites every item`) |
| User cannot see which passages entered the turn (U9 limit 5) | `knowledge:injected` event + expandable "Knowledge used" turn strip | `knowledge-prompt-injector.spec.ts` (`emits injected passage manifest`) + UI component spec |
| Low-relevance filler passage injected when no knowledge matches (U9, `neither` state) | `MIN_SCORE = 0.05` and `MIN_QUERY_LENGTH = 8` guard returning `''` | `knowledge-prompt-injector.spec.ts` (`returns empty block below relevance threshold`) |
| Code previews leak secrets or read unauthorized repos (criterion 3) | `redactSecrets`, `maskHomeDirectory`, fail-closed path/auth check | `knowledge-safety.spec.ts` |
| Same vocabulary links unrelated code to a concept (criterion 7, U8) | Mandatory manual user confirmation gate, pending/rejected links excluded from cards | `knowledge-link-confirmation.spec.ts` |
| Vendor example anchors an open decision or class leaks without conditions (criterion 13) | Two-step filter on `capability`, `binding`, `classes`, plus `conditions` | `knowledge-decision-filter.spec.ts` |
| Deleted source leaves vectors or FTS5 hits after restart (criterion 18) | Single-transaction `ON DELETE CASCADE`, FTS/vec triggers, orphan card prune | `knowledge-delete-cascade.spec.ts` (includes DB close and reopen) |
| Interrupted run duplicates rows or loses user decisions (criterion 16) | Durable `knowledge_document`, `knowledge_review_decision`, `knowledge_stage_cursor` | `knowledge-pipeline-resume.spec.ts` |
| CLI lane invents knowledge answers without access (criterion 21) | Plain gap notice in `cli-adapter.utils.ts` | `cli-adapter.utils.spec.ts` |
| New HTML parser breaks Electron `validate-deps` gate (`parity-inventory.md:1198-1215`) | Declare runtime dep in `apps/ptah-electron/package.json` in B4 | `apps/ptah-electron/scripts/validate-deps.js` (CI packaging gate) |
| Home paths, client names, private repo names, or pilot content leak into git, screenshots, or logs (U7, U10) | Synthetic fixtures only, B10 legacy spec scrub, mandatory pre-push full-diff privacy scan | `scripts/check-knowledge-privacy-diff.mjs` (pre-push audit gate) + B3 fixture review |

## Coordination

- **New Project session (`feat/new-project-guided-setup`, U6, U12).** Version 1 depends on zero
  unmerged code from that branch. Coordination is strictly the `.ptah/scope-decisions.md` format.
  **That format changed to v2** (U12): ONE named ` ```tech-decisions ` fenced block, validated with
  `z.strictObject`, with a size cap and a warning when the block count is not exactly one. It is NOT
  a `<details>` JSON block. The field shape quoted in earlier drafts from
  `vendor-default-audit.md:147-150` describes the OLD record and must not be treated as the v2
  contract. Exact ids and status values are pending from the wizard session; until they arrive they
  stay behind `KNOWLEDGE_DECISION_AREAS` and the adapter's status constant, and the adapter resolves
  anything it cannot validate to "no decision known".
- **Build base (`main`).** Version 1 builds on what is merged into `main` today. The 768-dimension
  `Alibaba-NLP/gte-modernbert-base` model and per-namespace vector tables are already on `main`
  (`parity-inventory.md:13-18`).
- **In-flight embedding tasks (`TASK_2026_2487_01f9`, `TASK_2026_2504_5c0f`,
  `TASK_2026_2563_a2c6`).** Treat all three as hardening that lands on top of version 1, not as
  prerequisites (`task-description.md` dependency table).
- **Memory-quality tasks (`TASK_2026_636_0add`, `TASK_2026_577_cbfb`, `TASK_2026_566_9a50`,
  `TASK_2026_568_3933`, `TASK_2026_572_07c4`).** Under D15 separate tables, these tasks never read
  or write knowledge rows, eliminating merge and quarantine collisions.
- **Reranker and budget tasks (`TASK_2026_565_e8e4`, `TASK_2026_2519_67d3`).** Reusing shared
  `rerankFused` means the `TASK_2026_565_e8e4` fix improves knowledge retrieval automatically.
  `KnowledgePromptInjector` respects first-call character limits aligned with `TASK_2026_2519_67d3`.
- **Naming overlap (`TASK_2026_2533_90cd`, `TASK_2026_2517_aee2`).** Those tasks own model
  benchmark priors, not document knowledge (`parity-inventory.md:704-722`). Naming our surface
  **Knowledge library** avoids UI collision.
- **Pre-commit U7 scrub (`decisions.md` decisions U7 and U10 with the section "U7 and U10 privacy scrub — DONE").** Before the first commit on this branch, the
  coordinating session must scrub absolute home paths and pilot worktree names from the five
  earlier spec files recorded in `decisions.md` decisions U8, U9 and U10.

## Delivery and acceptance

Follow the U1 and U10 delivery sequence in strict order after parent approval and implementation:

1. **The legacy spec scrub is already DONE**, recorded in `decisions.md` section "U7 and U10 privacy
   scrub — DONE" with a replacement table and a zero-remaining scan result. B10 therefore does NOT
   repeat it. B10 keeps only the **recurring** part of U10: before every push, scan the full diff
   (including screenshots and logs) for home paths, client names, private repository names and pilot
   content, and keep zero in any committed file. Re-run the scrub only if a fresh scan finds a path.
2. Run scoped checks only for touched projects (`npm run verify -- --related -p <projects>`,
   `npm run verify -- -t lint,typecheck -p <projects>`, and `npm run verify -- -t
   typecheck-templates -p ptah-extension-webview` for template changes).
3. Complete an independent code review by a model family that did not write the code.
4. Run an Electron visual check for every renderer surface in both light and dark themes.
5. **Pre-push privacy scan (U10, required before every push).** Run
   `node scripts/check-knowledge-privacy-diff.mjs` across the full diff (including screenshots,
   fixtures, and logs) to confirm zero home paths, zero client names, zero private repository
   names, and zero pilot content.
6. Open a pull request against `main`. **Do not merge. Never force push.**
7. Drive CI to green.
8. Address every review comment from CodeRabbit and Ptah review, repeating step 5 before every
   follow-up push.
9. Report **"READY FOR USER TEST"** with short, concrete test steps covering the seven U4 steps,
   the U8 chat-model disclosure, and the U9 "Knowledge used" turn strip so the user can test the
   branch before merge.

## Decisions this plan takes

| # | Decision | Why | Main alternative rejected |
| --- | --- | --- | --- |
| D18 | Use one pure-`CREATE` migration `0104_knowledge_store.ts` with parallel `knowledge_index_meta`/`jobs`/`dirty` tables and one parameterized `VectorIndexSchemaService` and `VectorIndexRegistry` (revised D16) | Avoids rebuilding authoritative `embedding_index_meta`, guarantees zero `namespace_id` renumbering risk under U5, avoids forking the vector reader/registry, and needs no `code_vector_keys` table because knowledge chunks are not hash-shared (`vector-index-schema.service.ts:129-130`). | Rebuilding `embedding_index_meta` in `0104`. Rejected by approver under U5 additive-only rule. Unification deferred to Phase 6. |
| D19 | Extract hybrid ranking into `libs/backend/memory-curator/src/lib/hybrid-ranking.ts` | Serves both stores from one implementation without creating a third retrieval library, and matches `type:feature` import rules. | Creating a new `libs/backend/retrieval-core` library. Rejected: adds extra Nx package boilerplate to version 1. |
| D20 | Add two backend libraries: `knowledge-contracts` (`type:core`) and `knowledge-ingestion` (`type:feature`) | Mirrors `memory-contracts` and `memory-curator` so `agent-sdk` and `vscode-lm-tools` depend only on contracts (`parity-inventory.md:1234-1235`). | Putting all code inside `memory-curator`. Rejected: mixes document ingestion with session-memory curation and blurs ownership. |
| D21 | Name the renderer surface **Knowledge library** and each collection a **Knowledge base** | Avoids colliding with **Knowledge boards** (`memory-curator-tab.component.ts:235`), which already names session-memory corpora. | Reusing Knowledge boards. Rejected: conflates workspace-scoped memory snapshots with workspace-free document bases. |
| D22 | Enforce P1 (four fixed `classes` dimensions, reading `tenancyModel` from `tenancy-model`) and P2 (four `agreement` values, `conditions` required on links for `context-dependent`) in SQLite schema and validators | Prevents silent drift between `tenancy-model` and `tenancyModel` and keeps card labeling cheap (`decisions.md` decisions P1 and P2). | Free-text class and caveat strings. Rejected: retrieval cannot filter deterministically on free text. |
| D23 | Emit intra-run ingestion progress on `knowledge:progress` and turn usage on `knowledge:injected` | Mirrors `indexing:progress` (`message-constants.ts:325`; `BATCHABLE_STREAM_TYPES` at `ipc-bridge.ts:80-89` batches, it does not authorize), obeys `activity-emitter.ts:26-28`, and satisfies U9 limit 5. | Reusing `activity-emitter.ts`. Rejected: causes duplicate activity feed items. |
| D24 | Host the standing vendor-default check in `tools/vendor-default-audit/` in baseline-ratchet mode | Clones `tools/ui-class-audit/` pattern because Markdown in `plugins/` sits outside any library ESLint graph (`vendor-default-audit.md:195-212`), and blocks new defaults without rewriting all 26 legacy skills in version 1. | Hard-failing on all 56 existing findings in version 1 or using ESLint. Rejected: breaks U4 scope and misses Markdown. |
| D25 | Store extraction output, review decisions, and stage cursors in SQLite tables cascading from `knowledge_source` (dropping `knowledge_model_cache` under U8) | Guarantees atomic deletion (criterion 18) and crash-safe resume (criterion 16) in one database transaction with zero model-cache dead weight. | Storing review files as loose JSON on disk. Rejected: risks orphaned files surviving delete and restart. |
| D26 | Frame all retrieved knowledge inside explicit untrusted-data delimiters with citations and enforce the 1,200-token and `MIN_SCORE = 0.05` ceilings | Satisfies U9 limits 3 and 4, criterion 19a, and `TASK_2026_2519_67d3` while leaving zero filler below threshold. | Injecting raw prose or unbounded passages. Rejected: risks prompt injection and context bloat. |
| D27 | Ship both U9-bounded host injection (`KnowledgePromptInjector`) and `ptah_knowledge_search` MCP tool | Combines reliable automatic evidence at named Stage A decision steps with on-demand agent search on any follow-up turn. | Shipping only one channel. Rejected: search-only misses decision steps, while injection-only blocks follow-up queries. |
| D28 | Apply U8 local-only preparation choices: deterministic+user classification, manual user link confirmation, and deferred claim comparison (`agreement = 'unknown'`) | Eliminates all model calls during preparation, shrinks version 1, and preserves user control on unsafe auto-links. | Keeping local-LLM claim comparison in version 1. Rejected: heavy CPU cost for a display-only field. |

## Decisions still reserved

None remaining.

Storage is settled by D15, languages by U3, version 1 scope by U4, additive and session-memory
safety by U5, New Project format-only coordination by U6, synthetic fixtures by U7, local-only
preparation and chat-model disclosure by U8, bounded host injection by U9, and pre-push diff
privacy scanning by U10.

## Open questions that need external evidence

1. **HTML extractor for a bundled Electron app.** `apps/ptah-electron/package.json` already
   declares `marked` (`:43`), `gray-matter` (`:37`), and `gpt-tokenizer` (`:35`) for Markdown,
   but declares no HTML-to-Markdown or boilerplate-stripping library. Evaluate pure-JS candidates
   (such as `@mozilla/readability` paired with `linkedom` or `node-html-parser`, plus a table and
   code-block converter) for fidelity on saved web pages, bundle size, zero native binaries, and
   `validate-deps` compatibility before batch B4 locks the dependency.
2. **Chunk size and overlap.** No benchmark yet fixes the best English heading-section chunk token
   cap and overlap for `Alibaba-NLP/gte-modernbert-base` (768 dim) on architecture notes and code
   snippets. Start with configurable constants and measure via the synthetic evaluation runner.
3. **Deduplication similarity and containment thresholds.** Exact SHA-256 hashing is settled, but
   near-duplicate Jaccard/shingle cutoffs and the containment ratio cutoff (catching 99%
   containment without collapsing distinct concept summaries) require testing on synthetic pairs.
4. **Extraction quality-gate thresholds.** Minimum prose-to-link ratio, navigation-boilerplate
   heuristics, and missing-code-block signals need tuning so damaged saved pages are rejected
   (criterion 2) without false-rejecting concise reference tables.
5. **Hybrid RRF weights, relevance cutoff, and reranker uplift on long chunks.**
   `MemorySearchService` uses `k = 25` and a `0.6 / 0.3` BM25 split
   (`memory-search.service.ts:598-600`), and `MemoryPromptInjector` uses `MIN_SCORE = 0.05`
   (`memory-prompt-injector.ts:76`). Whether longer technical document sections prefer different
   weights or a tighter injection threshold, and how much `gte-reranker-modernbert-base` helps once
   `TASK_2026_565_e8e4` fixes its scoring bug, must be measured empirically.
