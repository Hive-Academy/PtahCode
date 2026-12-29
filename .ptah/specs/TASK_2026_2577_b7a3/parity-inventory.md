# Parity inventory — TASK_2026_2577_b7a3 (knowledge ingestion)

Phase `p2-inventory`. Read-only pass over the worktree
`<worktree>`.
Every factual claim carries a `file:line` citation. Claims in the task brief that the
code refutes are marked **REFUTED** with the evidence.

## Summary

1. A complete hybrid retrieval stack exists: `memories` + `memory_chunks` + FTS5 + per-namespace
   sqlite-vec tables, RRF fusion, a local cross-encoder reranker, deadline budgets and a read-only
   search worker. Reuse it. Do not build a second store.
2. **REFUTED:** the local embedder is not `Xenova/bge-small-en-v1.5` (384 dim). It is
   `Alibaba-NLP/gte-modernbert-base` at 768 dim, with `Alibaba-NLP/gte-reranker-modernbert-base`
   (`embedder-worker-protocol.ts:14-27`).
3. **REFUTED:** "one vector table per namespace and model" is not a proposal. It is implemented.
   Vector tables are created per `(kind, namespace_id, generation)` with a dynamic `FLOAT[dim]`
   (`vector-index-schema.service.ts:107-121`).
4. **CONFIRMED:** a corpus is a named, workspace-scoped snapshot of existing memory ids selected by a
   `mem:searchIndex` filter. It never ingests files (`knowledge-agent.service.ts:76-90, 209-224`).
5. **CONFIRMED:** `insertMemoryWithChunks` has exactly two production callers,
   `memory-curator.service.ts:880` and `memory-writer.adapter.ts:91`.
6. **CONFIRMED:** no document ingestion exists anywhere. No parser, no chunker for files, no
   `ingest:*` or `doc:*` RPC, no renderer surface, and no task spec for one.
7. Host-injected context already exists and is automatic: `buildSessionStartBlock` into the system
   prompt and `buildBlock` into the first user turn (`sdk-query-options-builder.ts:2692, 2761`).
   It fires once per session, never per turn.
8. A skill cannot declare required knowledge. Repo-wide, skill frontmatter has only `name`,
   `description` and one `license`.
9. The memory schema has no column for a source path, a content hash, a source revision, a
   language or a section anchor. The existing seed writer had to hide its hash in an HTML comment
   inside `content` (`memory-writer.adapter.ts:5-9`).
10. **Biggest collision risk:** three tasks are `in_review` right now and own the exact embedding,
    vector-table and consent layer this feature must build on — `TASK_2026_2487_01f9`,
    `TASK_2026_2504_5c0f`, `TASK_2026_2563_a2c6`. Design on top of their merged result, not on
    today's `main`.
11. **Biggest design hazard:** the memory lifecycle job archives an unused `recall` row after 30 days
    and hard-deletes it after 60, capped at 25,000 rows per workspace
    (`memory-lifecycle-config.ts:12-17`). A document chunk nobody "uses" is deleted unless it is
    pinned, `core` tier, quarantined, bot-owned or corpus-linked
    (`memory-lifecycle.store.ts:12-22, 56-58`).
12. Sections 12 and 13 (hidden vendor defaults in skills, and the per-project decision record) are
    **NOT COVERED** by this pass. See those sections for the honest gap statement. No claim about a
    standing automated vendor-neutrality check is made here, because none was verified.

## Capability table

| Capability | Where today (`file:line`) | Backing RPC/API | Reuse for knowledge ingestion | Note |
| --- | --- | --- | --- | --- |
| Memory row store | `memory.store.ts:265-1669`; schema `0002_memory.ts:12-29` | `memory:list`, `memory:get` | extend | No source, hash, revision, language or anchor column |
| Chunk store | `0002_memory.ts:37-45`; writer `memory.store.ts:743-814` | — | extend | Chunk carries `ord`, `text`, `token_count` only |
| Atomic insert of memory + chunks + vectors | `memory.store.ts:523-545` | — | reuse | Two production callers only |
| Content-hash idempotent upsert | `memory-writer.adapter.ts:38-99` | `IMemoryWriter.upsert` | reuse | Hash hidden in an HTML comment in `content` |
| Document-shaped seeding of memory | `setup-rpc.handlers.ts:1871-1933` | setup wizard | reuse as pattern | Three pinned/core seeds from analysis documents |
| FTS5 keyword index | `0002_memory.ts:48-62`; `0088_memory_owner.ts:70-80` | — | extend | `porter unicode61`; English stemmer only |
| Query stopword filter | `fts-query.util.ts:9-...` | — | extend | English stopword list only |
| Vector index, per namespace and model | `vector-index-schema.service.ts:107-121`; `0098_embedding_index_meta.ts:3-19` | — | reuse | Already implemented; `FLOAT[dim]` is dynamic |
| Local embedder | `embedder-worker-protocol.ts:14-21` | — | reuse | `gte-modernbert-base`, 768 dim, q8, cls, normalized |
| Local reranker | `embedder-worker-protocol.ts:22-26`; `memory-rerank.ts:28-80` | — | reuse | `gte-reranker-modernbert-base`, maxLength 512 |
| Embedding batching and queue | `embed-batches.ts:20`; `inference-queue.ts:23-60` | — | reuse | `EMBED_BATCH_SIZE = 1`; two-lane queue |
| Hosted embedding providers | `providers/{voyage,jina,cohere,openai-compatible}.ts`; `embedding-provider-router.ts:126-131` | `embedder:configure` | reuse | Five provider ids incl. `local` |
| Per-workspace provider selection and consent | `0099_embedding_workspace.ts:4-28`; `workspace-embedding-settings.ts:217-223, 255, 326-360` | `embedder:settings`, `embedder:configure`, `embedder:key` | reuse | Fails closed; directory marker token |
| Re-embed / backfill coordinator | `reembed-coordinator.ts:1-60`; `vector-index-registry.ts:29-243` | `embedder:*` progress | reuse | Lease, cursor, generation fencing |
| Hybrid search pipeline | `memory-search.service.ts:474-872` | `memory:search`, `mem:searchIndex` | reuse | BM25 + vec, RRF fuse, optional rerank |
| Search deadline budget | `search-deadline.ts:12-30`; `memory-rerank.ts:19-42` | — | reuse | Wire budget clamped to 60 s |
| Read-only search worker | `search-worker-runtime.ts:1-12` | — | reuse | `readonly: true` + `PRAGMA query_only` |
| Rich search filter | `memory-search.service.ts:74-82` | `mem:searchIndex` | extend | `type`, `concepts`, `files`, `dateRange` |
| Agent search tool | `tool-description.builder.ts:2378-2404`; `protocol-dispatcher.ts:3263` | `ptah_memory_search` | extend | `query`, `maxResults`, `global` |
| Code symbol index | `0013_code_symbols.ts:14-45`; `0077_code_symbol_files.ts:12-24` | `memory:searchSymbols`, `ptah_code_search_symbols` | extend | Per-file fingerprint, model-qualified `text_hash` |
| Code symbol indexer | `code-symbol-indexer.service.ts:631-656, 1096-1136` | `ptah_code_reindex` | extend | Root is a parameter; no caller passes a foreign root |
| Corpora (named memory bundles) | `0018_corpora.ts:17-34`; `knowledge-agent.service.ts:76-232` | `corpus:build/prime/query/reprime/rebuild/delete/list/get/suggest` | extend | Selection over existing memories; never files |
| Corpus prompt injection | `memory-prompt-injector.ts:414-470` | via `sessionConfig.corpusName` | reuse | Summaries only; no chunk text |
| Session-start context injection | `sdk-query-options-builder.ts:2689-2727` | host-invoked | extend | Automatic, once per session |
| First-turn retrieval injection | `sdk-query-options-builder.ts:2754-2771` | host-invoked | extend | Automatic; first user turn only |
| Per-turn context channel | `user-prompt-submit-hook-handler.ts:102-134` | `UserPromptSubmit` hook | extend | 600-char reminder cap today; no memory query |
| Skill-expansion hook | `user-prompt-expansion-hook-handler.ts:24-80` | `UserPromptExpansion` hook | extend | Carries `skillSlug`; notify-only today |
| New Project seed prompt | `harness-constants.ts:288-309` | `harness:start-new-project` | extend | Hidden first-user-turn prefix |
| Skill knowledge declaration | — | — | **new** | Frontmatter is `name`/`description`/`license` only |
| Lifecycle archive and delete | `memory-lifecycle.store.ts:12-71`; `memory-lifecycle-config.ts:12-17` | `memory:runNow` | extend | 30/60 days, 25,000 cap |
| Quarantine (reversible hide) | `0048_memory_quarantine.ts:19-20`; `0049_memory_sediment_quarantine.ts:33-39` | `memory:listQuarantined`, `memory:restoreQuarantined` | reuse | Guard exempts pinned, core and corpus rows |
| Curator subject merge | `memory.store.ts:905-974`; `memory-curator.service.ts:835-875` | `memory:runNow` | extend | Matches lowercased subject workspace-wide |
| Hard delete | `memory.store.ts:1113-1128` | `memory:forget`, `memory:purgeBySubjectPattern` | reuse | FK cascade plus vec delete trigger |
| Resumable idle-gated background job | `memory-retention.service.ts:194-401`; `retention-run-budget.ts:37-178` | cron `memory:retention` | reuse as pattern | Budget object, hard-stop token, state row |
| Background-work governor | `background-work-governor.ts:103-144, 227-327` | `BackgroundWorkAdmission` | reuse | `whenClear`, `maxDeferMs`, fail-open |
| Job progress to UI | `indexing-control.service.ts:1198-1229`; `0012_indexing_state.ts:5-17` | `indexing:progress`, `indexing.getStatus` | reuse as pattern | Persisted `symbols_cursor` |
| Memory UI | `memory-curator-tab.component.ts:64` | `/thoth/memory` | extend | Six view chips incl. "Knowledge boards" |
| Setup Hub | `onboarding-home.component.ts:46` | `/onboarding` | extend | Three path tiles; room for a fourth |
| New Project wizard | `new-project-intake.page.ts:42` | `/onboarding/new-project` | extend | Single intake form; already mounts an attachment tray |
| Embedding settings UI | `embedding-provider.component.ts:105` | `/settings` → Advanced | extend | Electron-only, non-remote |
| Document ingestion (parse, clean, dedup, classify, chunk) | — | — | **new** | Nothing exists |
| Source registry for documents and repositories | — | — | **new** | Nothing exists |
| Citation-bearing retrieval result | — | — | **new** | Hits carry no source anchor |
| Per-project technology decision record | — | — | **new** | See section 13 |
| Vendor-neutrality check on skill text | — | — | **new** | See section 12 |

---

## 1. Memory store and schema

### `memories` row shape

Base table, `libs/backend/persistence-sqlite/src/lib/migrations/0002_memory.ts:12-29`:
`id` (ULID), `session_id`, `workspace_root`, `tier` with
`CHECK (tier IN ('core','recall','archival'))`, `kind`, `subject`, `content`,
`source_message_ids` (JSON array), `salience REAL DEFAULT 0`,
`decay_rate REAL DEFAULT 0.01`, `hits`, `pinned`, `created_at`, `updated_at`,
`last_used_at`, `expires_at`.

Later columns, each added by one migration:

| Column | Migration | Line |
| --- | --- | --- |
| `request`, `investigated`, `learned`, `completed`, `next_steps` | `0017_memory_schema_v2.ts` | `26-30` |
| `type NOT NULL DEFAULT 'discovery'` | `0017_memory_schema_v2.ts` | `31` |
| `concepts_json`, `files_json` | `0017_memory_schema_v2.ts` | `32-33` |
| `archived_at` | `0044_memory_lifecycle.ts` | `11` |
| `quarantined_at`, `quarantine_reason` | `0048_memory_quarantine.ts` | `19-20` |
| `owner_bot_id` (immutable) | `0088_memory_owner.ts` | `36`, trigger `71-73` |

The domain type is `Memory` in `libs/backend/memory-curator/src/lib/memory.types.ts:31-67`. Note that
it omits `archived_at`, `quarantined_at`, `quarantine_reason` and `owner_bot_id`: those are store-
internal and surface through dedicated shapes such as `QuarantinedMemoryRow`
(`memory.types.ts:139-149`).

### Tiers

`MemoryTier = 'core' | 'recall' | 'archival'` (`memory.types.ts:28`), and
`MemoryKind = 'fact' | 'preference' | 'event' | 'entity'` (`memory.types.ts:29`).

### `insertMemoryWithChunks`

Signature, `libs/backend/memory-curator/src/lib/memory.store.ts:523-527`:

```ts
async insertMemoryWithChunks(
  insert: MemoryInsert,
  chunks: readonly Omit<ChunkInsert, 'memoryId'>[],
  access?: PartitionPrincipal,
): Promise<MemoryId>
```

It resolves the partition (`:528`, `resolveInsertTarget` at `:488-515`), builds the row (`:529`),
embeds the chunks outside the transaction (`:530`), then writes row, chunks, FTS and vectors in one
transaction (`:531-536`).

**Production callers — exactly two. The brief's claim is CONFIRMED.**

- `libs/backend/memory-curator/src/lib/memory-curator.service.ts:880` — the curator's own extraction
  output.
- `libs/backend/memory-curator/src/lib/memory-writer.adapter.ts:91` — the `IMemoryWriter` seed path.

Everything else is a test double or the offline bench under `tools/mcp-bench/`
(for example `tools/mcp-bench/src/transport/bench-host.entry.ts:81`).

A third write path exists and matters for ingestion: `MemoryStore.appendChunks`
(`memory.store.ts:1307-1387`), called by `memory-curator.service.ts:847` on the merge path and by
`bot-memory-access.ts:242`.

### Chunk table

`0002_memory.ts:37-45`: `id`, `memory_id TEXT NOT NULL REFERENCES memories(id) ON DELETE CASCADE`,
`ord`, `text`, `token_count`, `created_at`. `0088_memory_owner.ts:63` adds
`owned INTEGER NOT NULL DEFAULT 0` with two consistency triggers (`:64-69`).

### Vector tables and dimensions

Two generations coexist in the migration history.

- **Legacy fixed tables.** `memory_chunks_vec` with `embedding FLOAT[384]`
  (`0002_memory.ts:69-73`, comment at `:65` naming bge-small-en-v1.5), repaired by
  `0007_fix_vec0_rowid.ts:9-14`, cleaned by `0019_memory_chunks_vec_cleanup.ts`. The code index has
  the same shape at `0013_code_symbols.ts:53-57`. Both are retired at runtime by
  `VectorIndexSchemaService.retireBatch` (`vector-index-schema.service.ts:280-282`).
- **Current per-namespace tables.** `vector-index-schema.service.ts:107-108`:

  ```ts
  const base = kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec';
  const table = `${base}_${namespaceId}${generation === 1 ? '' : '_g' + generation}`;
  ```

  and `:120-121`:

  ```ts
  return `CREATE VIRTUAL TABLE ${table} USING vec0(embedding FLOAT[${dim}])`;
  ```

  The memory table gets a cascading delete trigger on `memory_chunks`
  (`vector-index-schema.service.ts:137-139`); the code table deletes on `code_vector_keys`
  (`:132-135`).

### FTS tables

| Table | Migration | Line | Note |
| --- | --- | --- | --- |
| `memory_chunks_fts` | `0002_memory.ts` | `48-52` | External content, `tokenize='porter unicode61'` |
| `memory_concepts_fts` | `0017_memory_schema_v2.ts` | `36` | Concept tags |
| `code_symbols_fts` | `0013_code_symbols.ts` | `31-35` | External content, same tokenizer |
| `memory_chunks_owned_fts` | `0088_memory_owner.ts` | `70` | Bot-owned rows, separate index |

`0088_memory_owner.ts:75-80` replaces the three original chunk triggers so an owned chunk goes to the
owned index and an unowned chunk to the shared one.

### Quarantine columns

`0048_memory_quarantine.ts:19-20` adds `quarantined_at INTEGER` and `quarantine_reason TEXT`.
`0049_memory_sediment_quarantine.ts:33-39` is the worked example of a rule-driven quarantine and
states the contract at `:20-23`: *"REVERSIBLE: quarantine hides a row; it does not remove it ... every
memory, chunk, FTS row and corpus link stays in place, and a restore by id or by reason sets both
columns back to NULL."* Its guard at `:37` is the established exemption set:
`pinned = 0 AND tier <> 'core' AND NOT EXISTS (SELECT 1 FROM corpus_memories ...)`.

A second, unrelated table `observation_quarantine` holds rejected observation batches
(`0043_memory_retention.ts:41-53`).

### Decay and salience

`libs/backend/memory-curator/src/lib/salience-ranking.ts`:

- `SALIENCE_RANK_HALF_LIFE_MS = 604_800_000` (7 days), `SALIENCE_USE_WEIGHT = 0.3`,
  `SALIENCE_USE_SATURATION = 3`, `SALIENCE_PIN_BONUS = 1` (`:1-4`).
- `rankSalience` (`:18-27`) decays `salience` by age since `last_used_at`, adds a saturating hit
  bonus, and adds `1` when the row is pinned.
- The same formula is inlined as SQL at `:29-34` and used as `ORDER BY` at `:36-38`.

`decay_rate` itself is a stored column (`0002_memory.ts:22`) defaulted to `0.01` at write time
(`memory.store.ts:637`); the retrieval ranking above does not read it.

### Pinning

`pinned INTEGER NOT NULL DEFAULT 0` (`0002_memory.ts:24`), written at `memory.store.ts:639`, toggled
by `MemoryStore.setPinned` (`memory.store.ts:1092-1110`) behind `memory:pin` / `memory:unpin`
(`rpc.types.ts:2698-2699`).

### Ownership and partition columns

`owner_bot_id` on `memories` (`0088_memory_owner.ts:36`), `owned` on `memory_chunks` (`:63`), plus
`bot_session_provenance` (`:46-58`). `owner_bot_id` is immutable by trigger (`:71-73`).
Partition logic lives in `libs/backend/memory-curator/src/lib/memory-partition.ts`, applied at every
read and write through `partitionPredicate` (for example `memory.store.ts:923`).
`workspace_root` is the other partition axis and is tri-state at the search boundary: a string scopes
to that root, `null` scopes to rows with no root, `undefined` searches every root
(`memory-search.service.ts:464-468`).

### Soft versus hard delete

| Operation | Kind | Evidence |
| --- | --- | --- |
| Quarantine | Soft, fully reversible | `0049_memory_sediment_quarantine.ts:20-23` |
| Lifecycle archive | Soft (tier change plus `archived_at`) | `memory-lifecycle.store.ts:24-26` |
| Lifecycle delete of archived rows | **Hard** | `memory-lifecycle.store.ts:50-58` |
| Lifecycle eviction over cap | **Hard** | `memory-lifecycle.store.ts:37-48` |
| `memory:forget` | **Hard**, FK cascade plus vec trigger | `memory.store.ts:1113-1128` |
| `memory:purgeBySubjectPattern` | **Hard** | `memory.store.ts:1177-1215` |

### Relevant migrations, by number

`0002_memory` (base), `0007_fix_vec0_rowid`, `0010_fts5_porter`, `0013_code_symbols`,
`0015_memories_subject_tier_idx`, `0016_observation_queue`, `0017_memory_schema_v2`,
`0018_corpora`, `0019_memory_chunks_vec_cleanup`, `0043_memory_retention`,
`0044_memory_lifecycle`, `0046_memory_merge_subject_index`, `0047_memory_retention_health`,
`0048_memory_quarantine`, `0049_memory_sediment_quarantine`, `0052`/`0053` boot-scan failures,
`0077_code_symbol_files`, `0088_memory_owner`, `0098_embedding_index_meta`,
`0099_embedding_workspace`, `0100_embedding_workspace_consent_marker`.
All under `libs/backend/persistence-sqlite/src/lib/migrations/`.

---

## 2. Could a document chunk live in this schema?

Structurally yes, and today the only honest answer is: it would be written, then silently degraded
by four existing mechanisms.

### Columns a document-sourced memory needs and does not have

`MemoryStore.buildInsertRow` (`memory.store.ts:606-661`) enumerates every bound column. None of the
following exists:

| Needed | Status | Closest existing thing |
| --- | --- | --- |
| Source file path | Missing per chunk | `files_json` on the memory (`0017_memory_schema_v2.ts:33`, `memory.types.ts:98`) — an array on the parent, not an anchor |
| Content hash | Missing | Encoded in an HTML comment inside `content` (see below) |
| Source revision (commit, mtime, etag) | Missing | `embedding_index_dirty.source_revision` (`0098_embedding_index_meta.ts:42`) exists for vectors only |
| Language | Missing | — |
| Section path or heading | Missing | — |
| Position or byte offset | Missing | `memory_chunks.ord` (`0002_memory.ts:40`) is an ordinal only |
| Capability / vendor binding | Missing | — |

The repository already recorded this gap in prose. `memory-writer.adapter.ts:5-9`:

> *"Identity model: the upsert key is `(workspaceFingerprint, subject)`. The fingerprint is encoded
> inside the memory's `content` field via the `<!-- ptah-seed:hash=<hex64>;fp=<hex16>;v=1 -->` prefix
> line — the `Memory` schema has no metadata column, so the prefix is the only schema-free way to
> attach this identity."*

The regular expression is at `memory-writer.adapter.ts:38-39` and the formatter at `:45-47`. This is
direct, cited evidence that the next metadata consumer has no column to use.

### What would act on a document chunk that nobody uses

**(a) The lifecycle job archives it, then deletes it.**
Defaults: `archiveAfterDays: 30`, `deleteAfterDays: 60`, `maxPerWorkspace: 25_000`
(`retention/memory-lifecycle-config.ts:12-17`). The selection SQL is explicit
(`retention/memory-lifecycle.store.ts`):

- Archive, `:18-22`: `tier = 'recall' AND last_used_at < @cutoff AND pinned = 0 AND quarantined_at IS
  NULL AND owner_bot_id IS NULL AND NOT EXISTS (SELECT 1 FROM corpus_memories ...)`.
- Hard delete of archived rows, `:12-16`: the same predicate with `tier = 'archival' AND archived_at <
  @cutoff`.
- Row deletion, `:50-58`: `DELETE FROM memory_chunks` then `DELETE FROM memories` under
  `tier <> 'core' AND pinned = 0 AND quarantined_at IS NULL AND owner_bot_id IS NULL`.
- Over-cap eviction, `:28-48`: counts and evicts per `workspace_root`.

So exactly five properties protect a row: `pinned = 1`, `tier = 'core'`, a non-null
`quarantined_at`, a non-null `owner_bot_id`, or membership in `corpus_memories`. A document chunk
stored as an ordinary unpinned `recall` memory has none of them.

Two further numbers make the cap a real constraint: the cap is 25,000 rows per workspace
(`memory-lifecycle-config.ts:16`), and the live database measured during
`0049_memory_sediment_quarantine.ts:6` already held 26,706 rows.

**(b) Salience ranking pushes it down.** `rankSalience` (`salience-ranking.ts:18-27`) multiplies
stored salience by `half_life / (half_life + age_since_last_used)`. A document chunk that is never
retrieved has `hits = 0` and a `last_used_at` fixed at insert time (`memory.store.ts:642`), so it
decays toward zero and loses to any recent session memory. The only offsetting term is
`SALIENCE_PIN_BONUS = 1` (`:4`, applied at `:25`).

**(c) The curator can merge session text into it.** `MemoryStore.findMergeCandidates`
(`memory.store.ts:916-974`) matches *"on lowercased subject across the WHOLE workspace"* (doc comment
`:905-907`). The predicate at `:939-944` filters only by `workspace_root`, a non-null subject, the
lowercased subject key, `quarantined_at IS NULL` and the partition. There is **no** filter on `type`,
`kind`, pin state, tier or source. The commit-time guard `getMergeTarget` (`:876-888`) adds nothing
beyond id, root, quarantine and partition. When the curator LLM picks such a row,
`memory-curator.service.ts:847-862` calls `appendChunks` and the session draft is appended to the
document memory. Pinning does not prevent it.

**(d) Quarantine would treat it as ordinary sediment.** The rule shape established by
`0049_memory_sediment_quarantine.ts:37` exempts pinned, `core` and corpus-linked rows, so a document
chunk with those properties is safe from a future rule. One without them is not. The planned sediment
classifier (`TASK_2026_568_3933`, see section 7) targets exactly "stale rows nobody uses".

### Two further mismatches

- **The classification taxonomy does not describe documents.** `MemoryType` is
  `'bugfix' | 'feature' | 'decision' | 'discovery' | 'refactor' | 'change'`
  (`libs/backend/memory-contracts/src/lib/curator-llm.port.ts:8-14`), and the doc comment at `:2-6`
  says it *"mirrors the claude-mem categorisation"* of coding episodes. There is no value meaning
  reference material, doctrine or pattern. Legacy and unset rows default to `'discovery'`
  (`0017_memory_schema_v2.ts:31`, `memory.store.ts:650`).
- **Keyword retrieval is English-shaped.** Both chunk FTS tables use
  `tokenize='porter unicode61'` (`0002_memory.ts:51`, `0088_memory_owner.ts:70`), and the query
  stopword list in `fts-query.util.ts:9-...` is English. The header comment at `:1-8` explains the
  list exists because *"in a 38k-chunk FTS index every chunk matches 'the'"*. Arabic source text is
  tokenized but unstemmed and unfiltered.

---

## 3. Corpora

**The brief's claim is CONFIRMED verbatim.** `libs/backend/memory-curator/src/lib/knowledge-agents/corpus.types.ts:4-6`:

> *"A 'corpus' is a workspace-scoped, named snapshot of memory ids derived from a persisted
> `mem:searchIndex` filter. Corpora power priming sessions where the corpus contents are pre-loaded
> into the system prompt for fast Q&A."*

### What it stores

`0018_corpora.ts:17-25` — `corpora(id, name TEXT NOT NULL UNIQUE, workspace_root, query_json TEXT NOT
NULL, built_at, rebuilt_at, primed_session_ids_json)`, indexed by `workspace_root` at `:26`.
`0018_corpora.ts:28-33` — `corpus_memories(corpus_id, memory_id, ord)` with both foreign keys
`ON DELETE CASCADE` and `PRIMARY KEY (corpus_id, memory_id)`. `0044_memory_lifecycle.ts:17` adds
`idx_corpus_mem_memory`, which is what makes the lifecycle exemption subquery cheap.

Internal shape: `CorpusRecord extends CorpusRef` with `queryJson` and `primedSessionIds`
(`corpus.types.ts:26-29`); the filter blob is parsed by `corpus-filter.util.ts:16-26`.

### How it is scoped

Workspace, not session. `workspace_root` is a nullable column (`0018_corpora.ts:20`), `listCorpora`
takes an optional root (`knowledge-agent.service.ts:204-206`), and priming refuses without one:
`knowledge-agent.service.ts:99-104` throws `RpcUserError('cannot prime corpus outside a workspace',
'WORKSPACE_NOT_OPEN')`. Corpora hold unowned rows only — `knowledge-agent.service.ts:212-213`:
*"Corpora are unowned-only, so a bot-owned memory never becomes a corpus member."*

### How it is built — no file ever enters

`buildCorpus` (`knowledge-agent.service.ts:76-90`) creates the row and calls `runFilter`, which at
`:209-224` is a single `MemorySearchService.searchIndex` call returning
`response.rows.map((r) => r.id)`. The only inputs are `query`, `workspaceRoot`, `type`, `concepts`,
`files`, `dateRange` and `limit`. There is no filesystem access, no parser and no chunker anywhere in
the `knowledge-agents/` directory.

### How it primes a session

`primeCorpus` (`knowledge-agent.service.ts:92-137`) opens a throwaway SDK session with
`sessionConfig.corpusName` and `isCorpusPrimingSession: true` (`:113-114`) and an initial prompt that
is only a marker string, `[corpus-prime] Loaded knowledge corpus '<name>'.` (`:122`). The content
arrives later: `SdkQueryOptionsBuilder.buildSystemPrompt` reads `sessionConfig.corpusName`
(`sdk-query-options-builder.ts:2695-2699`) and calls
`MemoryPromptInjector.buildCorpusBlock` (`memory-prompt-injector.ts:414-470`). What crosses the
boundary is declared at `memory-prompt-injector.ts:411`: *"only subject + 5-field summaries + type"* —
the `CorpusMemberView` shape at `:50-59`. **No chunk text and no file content.** The block is bounded
by `CORPUS_PRIMING_BUDGET_RATIO` of the configured token budget (`:440-454`).

`queryCorpus` (`:139-155`) reuses a live primed session or primes a new one, then sends the question.
Nothing in the host primes a corpus on its own; every entry point is a user click in
`libs/frontend/memory-curator-ui/src/lib/components/corpus-list.component.ts:373, 396`.

### `corpus:*` RPC methods

From `libs/shared/src/lib/types/rpc.types.ts:2754-2786`, all allow-listed at `:4333-4341`:
`corpus:list`, `corpus:get`, `corpus:build`, `corpus:prime`, `corpus:query`, `corpus:reprime`,
`corpus:rebuild`, `corpus:delete`, `corpus:suggest`.

### Field note

`TASK_2026_266/context.md:27` records that `corpora` and `corpus_memories` are **both empty** in the
live database. No corpus has ever been built in practice.

---

## 4. Embedding

### Local models — the brief is REFUTED

`libs/backend/memory-curator/src/lib/embedder/embedder-worker-protocol.ts:14-27`:

```ts
export const LOCAL_INFERENCE = {
  embedder: {
    modelId: 'Alibaba-NLP/gte-modernbert-base',
    dim: 768,
    dtype: 'q8',
    pooling: 'cls',
    normalize: true,
  },
  reranker: {
    modelId: 'Alibaba-NLP/gte-reranker-modernbert-base',
    dtype: 'q8',
    maxLength: 512,
  },
} as const;
```

The default setting agrees: `libs/backend/platform-core/src/file-settings-keys.ts:460` sets
`'memory.embeddingModel': 'Alibaba-NLP/gte-modernbert-base'`.

`Xenova/bge-small-en-v1.5` survives only in doc comments —
`libs/backend/persistence-sqlite/src/lib/embedder/embedder.interface.ts:15` and
`0002_memory.ts:65`. `Xenova/ms-marco-MiniLM-L-6-v2` does not appear in non-test source at all.

**Design consequence:** the local dimension is 768, not 384, and the model is an English
ModernBERT. The Arabic requirement in `context.md:93-94` is therefore a live gap against the
current model, and `TASK_2026_2487_01f9/research-report.md:14` already names
`Snowflake/snowflake-arctic-embed-m-v2.0` (768-dim, 100+ languages) as the multilingual option it
considered and did not take.

### Loading and caching

The embedder runs in a separate worker. Init carries only an `intraOpThreads` count, a
`lowerProcessPriority` flag and a writable `modelCacheDir`
(`embedder-worker-protocol.ts:30-41`), with the comment at `:34-39` explaining that the cache must
live outside `app.asar`. Download progress streams out of band as `pipeline-progress`
(`:104-123`). Client side: `embedder/embedder-worker-client.ts`; status surface:
`embedder/embedder-status.service.ts`.

### Batch size and inference budget

- `EMBED_BATCH_SIZE = 1` (`embedder/embed-batches.ts:20`). The rationale at `:13-19` is explicit:
  *"One, because the q8 model quantizes each call as a whole: a text's vector depends on its batch
  neighbours and their padding ... It costs the same CPU per text as 32, and a waiting search waits
  for one text, not for 32."* This is the throughput ceiling any bulk ingestion must plan around.
- `MemoryStore.embedChunks` still slices its input into groups of 32 before calling the embedder
  (`memory.store.ts:693-698`); each group is then one pipeline call per text.
- `InferenceQueue` (`embedder/inference-queue.ts:23-60`) keeps two queues, `interactive` and
  `background`, with `MAX_INTERACTIVE_BURST = 4` (`:13`) and a staleness check for cancellation and
  deadline (`:15-21`).
- `embedderThreadBudget(logicalCpus) = clamp(floor(cpus / 4), 1, 4)` with
  `MAX_EMBEDDER_THREADS = 4` (`embedder/inference-budget.ts:1-7`).

### Re-embed coordinator

`libs/backend/memory-curator/src/lib/reembed-coordinator.ts` injects both
`BackgroundWorkAdmission` and `BackgroundWorkSignal` (`:13-17`) and drives the lease, cursor and
generation machinery of `VectorIndexRegistry` (`libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts`:
`job()` `:29`, `claim()` `:42`, `renew()` `:121`, `release()` `:150`, `markDirty()` `:171`,
`checkpoint()` `:229-236`, `publish()` `:243`). Progress is published as `ReembedProgressWire`.

### Hosted providers

Four adapters plus the local path: `providers/voyage.ts`, `providers/jina.ts`,
`providers/cohere.ts`, `providers/openai-compatible.ts`, selected in
`providers/embedding-provider-router.ts:126-131`. The persisted provider set is closed by a CHECK
constraint, `0099_embedding_workspace.ts:8`:
`provider_id IN ('local','openai-compat','voyage','cohere','jina')`.

### How a workspace selects a provider

`0099_embedding_workspace.ts:4-28` defines `embedding_workspace`, keyed by `workspace_root`, with
`source_root`, `directory_id UNIQUE`, `provider_id`, `endpoint`, `model_id`, `dim`, `rerank_model`,
`selection_revision`, `consent_digest`, `consent_at`. Two CHECK clauses enforce that `local` carries
no endpoint, model, dim or consent (`:17`) and that a non-local provider carries all of them
(`:18-20`); a rerank model is allowed only for `voyage`, `cohere` and `jina` (`:22`).
`0100_embedding_workspace_consent_marker.ts:17-18` adds `consent_marker`.

`providers/workspace-embedding-settings.ts` reads and writes it: `readSelection` (`:217-223`),
`authorize` (`:255`), `configure` (`:326-360`).
`providers/workspace-vector-targets.ts:27-37` lists every non-local selection and
`queueWorkspaceVectors` (`:40-73`) queues dirty keys for the selected namespace.

### Consent — required, and enforced where it is read

Consent is not advisory. `readSelection` (`workspace-embedding-settings.ts:217-223`) refuses the
selection when `consent_at` is null, when `consent_marker` is null, when the hash of the on-disk
marker token does not match, or when the consent digest does not match. The marker design is
documented at `0100_embedding_workspace_consent_marker.ts:1-15`: a random token is written to a file
*inside* the consented directory, so deleting the directory invalidates the consent even if the inode
is reused. Several code paths carry the comment
*"degradation-audit: optional-capability - a missing or unreadable marker cannot authorize traffic"*
(`workspace-embedding-settings.ts:109`). The system fails closed.
`configure` mints the token only when consent is given (`:337`) and stores only its hash.

### Can more than one model or dimension coexist?

**Yes, by design, with one restriction.** `0098_embedding_index_meta.ts:3-16` keys
`embedding_index_meta` by `UNIQUE(kind, provider_id, endpoint_id, model_id, dim, format_revision)`
with `dim` free between 32 and 4096, and `vector-index-schema.service.ts:107-121` creates one vec0
table per namespace and generation at that namespace's own `dim`. So several namespaces with
different models and dimensions can be registered and populated at the same time.

The restriction is on the *local* provider: `0098_embedding_index_meta.ts:18-19` creates
`CREATE UNIQUE INDEX embedding_local_owner ON embedding_index_meta(kind) WHERE provider_id = 'local'
AND schema_state = 'ready'`, with the comment *"Only one space can own each fixed local table."*
One ready local namespace per `kind` ('memory' or 'code').

---

## 5. Retrieval

### Pipeline, end to end

`libs/backend/memory-curator/src/lib/memory-search.service.ts`, class `MemorySearchService`
(`:297`), which implements `IMemoryReader`.

1. **Entry.** `search(query, topK = 10, workspaceRoot?, partition?, principal?)` (`:430-462`) wraps
   `searchRich(query, topK, workspaceRoot?, deadlineMs?, partition?, principal?)` (`:474-480`).
   The contract at `:464-472`: `workspaceRoot` is tri-state; *"Quarantined memories are never
   returned, and neither are bot-owned ones"*; a `partition` overrides `workspaceRoot` entirely.
2. **Candidate generation.** `bm25Search` (`:646`) over `memory_chunks_fts`, and `vecSearch` /
   `vecSearchInner` / `vectorRows` (`:694`, `:707`, `:764`) over the resolved vec table.
   Query terms are cleaned by `fts-query.util.ts`.
3. **Fusion.** `rrfFuse` (`:821`). The hit shape records both ranks — `MemorySearchHit.bm25Rank` and
   `.vecRank` (`memory.types.ts:118-120`) — and `bm25Only` flags a result built without any
   sqlite-vec contribution (`memory.types.ts:125-126`).
4. **Rerank.** Optional cross-encoder pass, `memory-rerank.ts:28-80`. It takes
   `head = fused.slice(0, Math.min(limit * 2, 24))` (`:45`). Outcomes are
   `'reranked' | 'partial' | 'failed'` (`:22`); too little time left or a missed deadline leaves the
   RRF order and reports `'partial'` (`:39-42`, `:75-76`).
5. **Caching and single-flight.** Two `LRUCache` instances (`:301`, `:307`) and two `SearchFlight`
   dedupers (`:298-299`), keyed by in-process write counters (`makeCacheKey` `:377`).

### Budget and deadline

`libs/backend/memory-curator/src/lib/search-deadline.ts`: `BudgetExceededError` (`:12`),
`remainingMs` (`:21-23`), `wireBudgetMs` clamped to 60,000 ms (`:26-28`), `localDeadlineMs` (`:30`).
The header at `:1-9` states the limit honestly: *"The caller stops waiting at the budget; the work
itself is not cancelled. A better-sqlite3 statement cannot be interrupted."*

### Scope and filter arguments a caller can pass

- Programmatic: `query`, `topK`, `workspaceRoot` (tri-state), `deadlineMs`, `partition`, `principal`
  (`memory-search.service.ts:474-480`).
- Rich filter: `MemSearchIndexFilter` (`:74-82`) — `query`, `topK`, `workspaceRoot`, `type[]`,
  `concepts[]`, `files[]`, `dateRange{fromMs,toMs}`. Output rows carry `id`, `subject`, `type`,
  `concepts`, `files`, `capturedAt`, `score`, `workspaceRoot` (`:84-93`).
- Vector scoping: `scoped-vector-search.ts:17-35` restricts the code KNN heap to a
  `workspace_root` before expansion.

### Search worker

`libs/backend/memory-curator/src/lib/search-worker-runtime.ts:1-12` — the SQLite search runs in an
Electron utility process on a connection opened `readonly: true` with `PRAGMA query_only`, beside the
writing main process under WAL. `PRAGMA data_version` detects an external commit.

### `memory:*` RPC methods

`libs/shared/src/lib/types/rpc.types.ts:2694-2738`, allow-listed at `:4310-4327`:
`memory:list`, `memory:graph`, `memory:search`, `memory:get`, `memory:pin`, `memory:unpin`,
`memory:forget`, `memory:rebuildIndex`, `memory:stats`, `memory:searchSymbols`,
`memory:purgeBySubjectPattern`, `memory:purgeJunk`, `memory:diagnostics`, `memory:runNow`,
`memory:setTriggers`, `memory:getTriggers`, `memory:listQuarantined`, `memory:restoreQuarantined`.

A separate `mem:*` namespace carries the rich reads: `mem:searchIndex`, `mem:timeline`,
`mem:getObservations` (`rpc.types.ts:2742-2750`, allow-listed `:4329-4331`).

**Gap worth naming now:** `memory:search` over the wire accepts only `query`, `topK` and
`workspaceRoot` (`libs/shared/src/lib/types/rpc/rpc-memory.types.ts:50-54`). The `type`, `concepts`,
`files` and `dateRange` filters reach callers only through `mem:searchIndex`, which returns compact
rows without chunk text.

### MCP tools that expose search

| Tool | Definition | Dispatcher | Parameters |
| --- | --- | --- | --- |
| `ptah_memory_search` | `tool-description.builder.ts:2378-2404` | `protocol-dispatcher.ts:3263` | `query` (required), `maxResults`, `global` |
| `ptah_code_search_symbols` | `tool-description.builder.ts:2309-2346` | `protocol-dispatcher.ts:3189` | `query` (required), `maxResults`, `filePath`, `includeCoverage` |

Both are read-only (`annotations: { readOnlyHint: true }`) and both are allow-listed in
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts:69-70` and
`libs/backend/agent-sdk/src/lib/permission/plan-lane-tool-policy.ts:34, 48`.
All file paths above are under `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`.

### Injection thresholds a knowledge path would inherit

`memory-prompt-injector.ts:73-76`: `MAX_HITS = 5`, `MAX_CHUNK_CHARS = 400`,
`MIN_QUERY_LENGTH = 8`, `MIN_SCORE = 0.05`.

---

## 6. Code symbol index

### What it indexes and stores

`0013_code_symbols.ts:14-26` — `code_symbols(id, workspace_root TEXT NOT NULL, file_path, kind,
symbol_name, subject, text, token_count, created_at, updated_at)` with
`UNIQUE(workspace_root, subject)`. The migration header at `:10-12` states the separation of concerns:
*"Separates code navigation from Letta-style curated memory (previously conflated under
subject='code:%' in the memories table)"*, and `:50` deletes those legacy rows.

`0077_code_symbol_files.ts:12-24` adds the incremental machinery: `code_symbol_files(workspace_root,
file_path, fingerprint, updated_at)` so *"a later full run skips a file whose stat fingerprint and
embedder model did not change"* (`:3-5`), `code_index_roots(workspace_root, validated_at)`, and
`code_symbols.text_hash` — *"sha256 of model id + symbol text"* (`:6`) — so a writer can reuse a
vector another row or root already holds.

### Languages

The extension-to-language map is generated from `MODULES` in
`libs/backend/workspace-intelligence/src/ast/tree-sitter.config.ts:14-22`. The comment at `:41-44`
names the set in play: TypeScript, JavaScript, Python, Go, C#, Java, Rust, PHP, Ruby, C++ and Kotlin,
with public-declaration extraction present only for a subset.

### Does it embed?

Yes. The code namespace is a first-class vector kind: `embedding_index_meta.kind` accepts `'code'`
(`0098_embedding_index_meta.ts:5`), `code_vector_keys(vector_id, namespace_id, text_hash)` with
`UNIQUE(namespace_id, text_hash)` (`:46-51`) shares one vector across every root and row with the
same text, and the per-namespace code table is created by the same
`vector-index-schema.service.ts:107-121`. Key release on the last reference is
`workspace-vector-targets.ts:88-106`.

### Can it index a repository outside the open workspace?

**Structurally yes. In practice, no caller does.**

- `workspace_root` is a plain `TEXT NOT NULL` column (`0013_code_symbols.ts:16`) and every sink
  method takes it as a parameter: `symbol-sink.adapter.ts:35, 46, 60, 67, 71`.
- `CodeSymbolIndexer.indexWorkspace(workspaceRoot, options)`
  (`libs/backend/workspace-intelligence/src/services/code-symbol-indexer.service.ts:631-656`) treats
  the root as an argument and enforces containment relative to *that* root:
  `containDiscovered` (`:1096-1136`) resolves the real root (`:1099`), rewrites discovered paths
  against it (`:1107`) and skips out-of-scope link targets (`:1136`).
- Every production caller passes the open workspace root: `boot-thoth-runtime.ts:110` and `:519`,
  `workspace-index-lifecycle.ts:283` and `:591`, `code-namespace.builder.ts:417`,
  `task-end-hook-composition.ts:450`.
- There is no RPC, setting or UI to register a second root. The `indexing_state` table is keyed by a
  single workspace fingerprint (`0012_indexing_state.ts:5-17`).

**Verdict for reuse:** the store and the indexer would accept an ingested repository root today with
no schema change. What is missing is a registry of additional roots, their lifecycle, and the
decision about whether an ingested repository should appear in ordinary workspace code search.

---

## 7. Work in flight

### Overlap table

| Task | Status | Overlap | Recommended relation |
| --- | --- | --- | --- |
| `TASK_2026_2487_01f9` | `in_review` | Owns the gte-modernbert migration, per-namespace vector tables, the re-embed job and hosted-provider consent — the exact layer this feature builds on | **depends-on** |
| `TASK_2026_2504_5c0f` | `in_review` | Hosted-consent hardening, re-embed panel text, retirement preflight | **depends-on** |
| `TASK_2026_2563_a2c6` | `in_review` | Bounds the local embedding worker and background work by machine capability | **depends-on** |
| `TASK_2026_2533_90cd` | `in_review` | Name collision on "base knowledge"; real overlap is the local-file source-import pipeline and the settings source list | relates-to |
| `TASK_2026_2517_aee2` | in progress (see note) | Parent program of the above | relates-to |
| `TASK_2026_636_0add` | `backlog` | Epic for memory quality: dedup, merge, sediment, bench | depends-on (merge and dedup semantics) |
| `TASK_2026_577_cbfb` | `backlog` | Scheduled reversible merge of near-duplicates — the only planned bulk dedup job | depends-on |
| `TASK_2026_566_9a50` | `backlog` | Owner decision on tier-2 merge candidates; changes `MergeCandidateCollector` | depends-on |
| `TASK_2026_568_3933` | `backlog` | Research a content-level sediment classifier plus reversible quarantine | relates-to |
| `TASK_2026_565_e8e4` | `backlog` | Cross-encoder rerank is inert (softmax over one logit scores every pair 1.0) | depends-on |
| `TASK_2026_624_d671` | `backlog` | Memory bench provenance gate and first scored run | relates-to (evaluation) |
| `TASK_2026_619_af7f` | `backlog` | Memory and code-intelligence MCP tools missing their bench claims | relates-to |
| `TASK_2026_2519_67d3` | `in_review` | Caps first-call context size; cuts injected corpora from 5 to 2 | relates-to (budget ceiling) |
| `TASK_2026_572_07c4` | `backlog` | Memory UI to list and restore quarantined rows | relates-to |
| `TASK_2026_2551_4edc` | `backlog` | Browser attach mode for Google Takeout / NotebookLM export | relates-to (acquisition) |
| `TASK_2026_2391_c203` | `done` | Documents corpora as user-built selections, not capture | relates-to (evidence) |
| `TASK_2026_266` | `backlog` | Memory graph explorer; records that `corpora` is empty | relates-to |
| `TASK_2026_481_7b0f` | `backlog` | Move vector KNN off the main thread | relates-to |
| `TASK_2026_2270_18ad`, `TASK_2026_2403_92eb`, `TASK_2026_ONBOARDING_SHARING` | `done` | PDF/HTML **display** and chat attachments only | none |
| `TASK_2026_276` | `backlog` | Mentions Anthropic `document-skills` as prior art only | none |

Note: `TASK_2026_2517_aee2/task.md` has no readable `status:` line; the state is asserted in prose at
`TASK_2026_2517_aee2/decisions.md:29-33`.

### `TASK_2026_2533_90cd` — what its "base-knowledge layer" actually is

**It is not document knowledge.** It is an offline table of benchmark-derived capability priors for AI
models, used by the lane router. `TASK_2026_2517_aee2/implementation-plan.md:118`:

> *"Supply offline, reproducible task and effort priors across CLI families, with explicit
> uncertainty and a user-controlled source list."*

Its data shape is an `Observation` of `{ board, revision, reference, row, licenseId, asOf,
fetchedAt, modelId, effort, taskKind, rank, population, tags }`
(`TASK_2026_2517_aee2/implementation-plan.md:125-136`). Status is `in_review`
(`TASK_2026_2533_90cd/task.md:3`); the batch table in its `context.md:22-28` is stale — every batch
has a delivered report in the folder.

**"User sources" are local JSON files of benchmark observations only.** Gate 2, approved by the user,
is recorded at `TASK_2026_2517_aee2/decisions.md:25-28`: *"curated content = option A ... user sources
= local JSON import (no URL)"*. The plan is explicit that nothing else is parsed:
`implementation-plan.md:161` — *"Local JSON contains observations only"* — and `:174` — *"Use the
existing settings RPC and browser file input, no Node renderer access."*

**Where it overlaps document ingestion:**

1. **Name only, for the layer itself.** No extraction, cleaning, chunking, embedding or
   citation-bearing retrieval exists in PR3.
2. **Real and reusable: the user-source import pipeline.** Size check before parse, strict schema
   validation with field and row number and *no raw value echo*, inline preview before save, read-back
   after save, refusal leaves state unchanged, and the setting kept out of settings export
   (`implementation-plan.md:167, 171, 173, 175`;
   `TASK_2026_2533_90cd/design-spec.md:61, 77, 232`). A document source list should copy this shape.
3. **Shared settings vocabulary.** PR3 owns `decision-matrix-page.component` and
   `benchmark-sources.component` (`implementation-plan.md:306`). Different page, no file conflict,
   same design tokens.
4. **Same dedup-at-the-boundary rule.** `implementation-plan.md:167` requires deduplicating mirrored
   evidence across sources by identity and rejecting conflicting duplicates. A document imported twice
   from two sources is the same problem.

### Embedding migration — already decided and largely shipped

`TASK_2026_2487_01f9/decisions.md:15` (D11) selects `Alibaba-NLP/gte-modernbert-base` (768-d, cls, q8,
143 MB) and `Alibaba-NLP/gte-reranker-modernbert-base` (q8, 151 MB), Apache-2.0, replacing the 384-d
bge-small pair. `decisions.md:10` (D6) establishes separate vector namespaces for memory and code
under one provider setting, and `decisions.md:14` (D10) keys code vectors by
`(model namespace, text_hash)` shared across roots. Generation fencing in table names is recorded at
`phase4-fix-c-report.md:7`. Review confirms both as met (`implementation-plan-review.md:9-10`).

The phrase in the brief, *"one vector table per namespace and model"*, appears nowhere in a shipped
decision. The implemented keying is `(kind, namespace_id, generation)` for tables and
`(namespace_id, text_hash)` for shared code vectors.

Three blocking defects were still open in review at
`TASK_2026_2487_01f9/phase4-code-logic-review.md:16, 27, 40-41, 63`. Any plan built on this layer
should re-read that file before committing to its behaviour.

### Document ingestion tasks

**None exist.** A search of all ~668 task folders under `.ptah/specs/` found no spec describing text
extraction from Markdown, HTML or PDF, document chunking, or building a knowledge base from a
repository, other than `TASK_2026_2577_b7a3` itself. Every other `PDF`/`HTML` hit is file *display*
in chat or the file viewer, or a citation URL. Every other `ingest` hit is stream-event,
transcript, webhook or waitlist ingestion.

---

## 8. New Project flow and skills

### `buildNewProjectSeedPrompt`

`libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:288-309`:

```ts
export function buildNewProjectSeedPrompt(
  intake: NewProjectIntake,
  context: NewProjectPromptContext = {},
): string {
```

`NewProjectPromptContext` (`:29-53`) has exactly three optional fields: `toolchain`,
`missingExternalPlugins`, `availableSkillIds`. **There is no knowledge, corpus or source field.**

The architecture-guidance choice lives in the private `buildProcedureSteps` (`:178-269`). Skill gating,
`:184-193`:

```ts
const initializer =
  profile && availableSkillIds.has(profile.skills.initializer)
    ? profile.skills.initializer : null;
const architect =
  profile && availableSkillIds.has(profile.skills.architect)
    ? profile.skills.architect : null;
const domainSkillId = profile?.skills.domain ?? 'ddd-architecture';
const domain = availableSkillIds.has(domainSkillId) ? domainSkillId : null;
```

The guidance sentence itself, `:244-251`:

```ts
const domainClause = domain
  ? `invoke the \`${domain}\` skill to name the bounded contexts`
  : 'name the bounded contexts directly from the domain model';
...
steps.push(`Once discovery is settled, ${domainClause}, ${architectClause}.`);
```

The skill names come from the stack registry, not this file —
`libs/shared/src/lib/constants/stack-profiles.ts:59-63` (`node-ts`), `:118-122` (`dotnet`),
`:182-186` (`python`), each `{ initializer, architect, domain }`.

The only production caller is `libs/backend/rpc-handlers/src/lib/handlers/harness-rpc.handlers.ts:1130`,
inside `harness:start-new-project`, with `availableSkillIds` resolved at `:959-997`.

**How it reaches the model — a hidden first-user-turn prefix, not a system prompt.**
`harness-rpc.handlers.ts:1163` returns `seedPrompt`, the renderer stores it as a preamble
(`libs/frontend/onboarding/src/lib/launcher/harness-chat-launcher.service.ts:126`,
`libs/frontend/chat-state/src/lib/tab-manager.service.ts:2350`), and
`libs/frontend/chat/src/lib/services/message-sender.service.ts:865-870` prepends it to the backend
prompt only.

### How a skill gets context today

Repo-wide census of all 26 `SKILL.md` files under `plugins/`: the frontmatter keys present are
`name` (26), `description` (26) and `license` (1). **There is no `knowledge`, `corpora`, `sources`,
`retrieval`, `requires` or `allowed-tools` key anywhere.**

`plugins/ptah-core/skills/ddd-architecture/SKILL.md:1-4` has only `name` and `description`; its seven
reference files are loaded by an explicit instruction table at `SKILL.md:49-57`, not by retrieval.
The seven skills under `plugins/ptah-nx-saas/skills/` are the same.

The closest thing to a declaration is prose that nothing parses —
`plugins/ptah-nx-saas/skills/saas-workspace-initializer/SKILL.md:44-48` has a `## Requires` section
naming other skills. One skill acknowledges the seed prompt:
`saas-workspace-initializer/references/stage-a-workflow.md:7` — *"If the seed prompt already contains
an intake block (product, users, constraints), read it first."*

### Every injection point that exists

| # | Point | `file:line` | What it injects | When it fires |
| --- | --- | --- | --- | --- |
| 1 | `SdkQueryOptionsBuilder.buildSystemPrompt` | `agent-sdk/.../sdk-query-options-builder.ts:2671-2752` | `sessionStartBlock` (`:2692`) and `corpusPrimeBlock` (`:2695-2699`) into the block array (`:2716-2727`) or the preset `append` (`:2742-2751`) | Once per session or query build |
| 2 | `SdkQueryOptionsBuilder.buildInitialQueryContext` | `sdk-query-options-builder.ts:2754-2771` | `memoryPromptInjector.buildBlock(query, cwd)` plus `codeSymbolPromptInjector.buildBlock(...)`, wrapped in a reminder tag | **Before the model runs, first user turn only** |
| 3 | `withInitialQueryContext` | `sdk-query-options-builder.ts:587-630` | Attaches #2 to the first non-synthetic user turn | Once per stream |
| 4 | provider-session `instructions()` | `rpc-handlers/.../provider-session-start-options.ts:122-151` | `buildSessionStartBlock` and `buildBlock(prompt)` for non-Claude CLIs | Per session open or resume |
| 5 | `UserPromptSubmitHookHandler` | `agent-sdk/.../user-prompt-submit-hook-handler.ts:102-134` | `hookSpecificOutput.additionalContext` from a handoff pointer, a `NextTurnReminderQueue` entry and a surface hint | **Every main-thread turn** |
| 6 | `PostToolUseHookHandler` | `agent-sdk/.../post-tool-use-hook-handler.ts:204-250` | `additionalContext` after a tool result | Per tool call |
| 7 | `SessionStartHookHandler` | `agent-sdk/.../session-start-hook-handler.ts:23-76` | **Nothing** — observation only | Session start |
| 8 | `UserPromptExpansionHookHandler` | `agent-sdk/.../user-prompt-expansion-hook-handler.ts:24-80` | **Nothing** — notify-only, but carries `skillSlug` | Skill or slash expansion |
| 9 | Harness `CLAUDE.md` writer | `rpc-handlers/.../harness-prompt-builder.service.ts:67` | Persona, goals, agents, skills sections | On harness config save |
| 10 | Analysis `CLAUDE.md` index | `agent-generation/.../analysis-claude-md-linker.ts:16, 124` | A marked analysis index block | After workspace analysis |

All agent-sdk paths are under `libs/backend/agent-sdk/src/lib/helpers/`.

### Does anything call memory search automatically before a turn?

**Yes — two host-invoked families, and neither repeats per turn.**

| Caller | `file:line` | Invoker |
| --- | --- | --- |
| `buildInitialQueryContext` → `buildBlock(query, cwd)` | `sdk-query-options-builder.ts:2761` | **Host, automatic**, once per query build |
| `buildSystemPrompt` → `buildSessionStartBlock(cwd)` | `sdk-query-options-builder.ts:2692` | **Host, automatic**, every session |
| `buildSystemPrompt` → `buildCorpusBlock(corpusName)` | `sdk-query-options-builder.ts:2698` | Host, conditional on `sessionConfig.corpusName` |
| provider-session `instructions()` | `provider-session-start-options.ts:129, 132` | **Host, automatic** per session open |
| `ptah_memory_search` | `protocol-dispatcher.ts:3263` | **Agent** (tool) |
| `memory:search` | `memory-rpc.handlers.ts:331-366`; UI caller `memory-rpc.service.ts:112` | **User** (Memory UI) |
| `KnowledgeAgentService.runFilter` → `searchIndex` | `knowledge-agent.service.ts:214-222` | **User**, via `corpus:build` |

There is also a prompt-level nudge, not a call:
`libs/backend/agent-sdk/src/lib/prompt-harness/ptah-core-prompt.ts:40` instructs the model to call
`ptah_memory_search` when the user mentions past work.

### What does not exist

- No per-turn retrieval. Only the first user turn of a session is enriched.
- No knowledge injection on CLI lanes. There is no `MemoryPromptInjector` reference anywhere under
  `libs/backend/cli-agent-runtime/`.
- No skill-triggered retrieval. `UserPromptExpansion` fires with `skillSlug` and returns
  `{ continue: true }`.
- No corpus listing in the session-start block in practice. `buildSessionStartBlock` accepts a
  `corpora` argument and renders *"Available knowledge corpora (N)"*
  (`memory-prompt-injector.ts:387-393`), but both production callers pass only the workspace path
  (`sdk-query-options-builder.ts:2692`, `provider-session-start-options.ts:129`), so that section
  never renders.

**Direct answer to the task's open question 5:** host-injected context is not hypothetical. It exists,
it is automatic, and it is wired through one chokepoint (`MemoryPromptInjector`) that a knowledge
injector could join at `sdk-query-options-builder.ts:2762` with no other change. Its limitation is
the first turn, and the only implemented per-turn channel is `UserPromptSubmit` with a 600-character
reminder cap (`next-turn-reminder.queue.ts:9`).

---

## 9. Renderer surfaces

| Surface | Component | Route or nav entry |
| --- | --- | --- |
| Setup Hub (now "Onboarding") | `libs/frontend/onboarding/src/lib/home/onboarding-home.component.ts:46` | `/onboarding` |
| Onboarding shell | `libs/frontend/onboarding/src/lib/shell/onboarding-shell.component.ts` | `/onboarding` parent |
| New Project intake | `libs/frontend/onboarding/src/lib/proposal/new-project-intake.page.ts:42` | `/onboarding/new-project` |
| Thoth shell | `libs/frontend/thoth-shell/src/lib/components/thoth-shell.component.ts:89` | `/thoth/:tab` |
| Memory tab | `libs/frontend/memory-curator-ui/src/lib/components/memory-curator-tab.component.ts:64` | `/thoth/memory` |
| Knowledge boards (corpora) | `libs/frontend/memory-curator-ui/src/lib/components/corpus-list.component.ts:50` | `/thoth/memory`, "Knowledge boards" chip |
| Corpus build dialog | `libs/frontend/memory-curator-ui/src/lib/components/corpus-build-dialog.component.ts:43` | Modal inside corpus-list |
| Code index pane | `libs/frontend/memory-curator-ui/src/lib/components/memory-code-pane.component.ts:20` | `/thoth/memory`, "Code index" chip |
| Embedding provider settings | `libs/frontend/chat/src/lib/settings/embedding-provider.component.ts:105` | `/settings` → Advanced → "Memory upkeep" |
| Embedding API key | `libs/frontend/chat/src/lib/settings/providers/embedding-key.component.ts:17` | `/settings` → Providers |
| Re-embed progress | `libs/frontend/chat/src/lib/settings/memory-index-progress.component.ts:33` | Nested in the provider card |
| Document ingestion UI | **does not exist** | — |

### Setup Hub

The name survives only as an alias. The live entry is
`global-config-actions.component.ts:170` (`{ id: 'onboarding', testId: 'setup-hub', label: 'Setup' }`),
and `libs/frontend/core/src/lib/routing/surface-router.service.ts:236-246` rewrites a saved
`setup-hub` segment to `/onboarding`. `'setup-hub'` is still in the `ViewType` union
(`libs/shared/src/lib/types/webview-surface.types.ts:52-66`) but not in `SURFACE_ROUTE_IDS` (`:77-89`).

The hub renders three `ptah-onboarding-path-tile` cards in a two-column grid
(`onboarding-home.component.ts:137-259`): "Analyze current project" (`:143`), "New project" (`:240`)
and "AI team builder" (`:251`), plus a readiness strip, workspace header, connection banner and a
setup-runs list. **There is no knowledge or documents card.** This is the natural place for a fourth
tile.

### Memory UI

`memory-curator-tab.component.ts:232-237` defines six view chips: `graph` (default, `:240`), `list`,
`timeline`, `boards` ("Knowledge boards" → `ptah-corpus-list`, `:181`), `code` and `health`.
Non-Electron hosts take an early-out branch at `:85`. Public API:
`libs/frontend/memory-curator-ui/src/index.ts:1-17`.

### Corpus components and their RPC methods

`corpus-list.component.ts` calls `MemoryRpcService` at `:321, 340, 356, 373, 396, 412, 443`. The wire
method strings live in `libs/frontend/memory-curator-ui/src/lib/services/memory-rpc.service.ts`:
`'corpus:list'` `:312`, `'corpus:suggest'` `:338`, `'corpus:build'` `:351`, `'corpus:prime'` `:363`,
`'corpus:query'` `:379`, `'corpus:reprime'` `:392`, `'corpus:rebuild'` `:405`, `'corpus:delete'` `:418`.
Memory methods in the same file: `'memory:graph'` `:76`, `'memory:list'` `:90`, `'memory:search'`
`:112`, `'mem:searchIndex'` `:275`, `'mem:timeline'` `:287`, `'mem:getObservations'` `:300`.

`corpus-build-dialog.component.ts` makes no RPC call; it emits `submitParams` (`:182`). Its fields are
Name (`:66`), memory-type chips (`:80-95`), concepts (`:97`), files (`:108`), query (`:119`), limit
(`:130`) and a workspace-scope toggle (`:149`). **There is no file, folder or URL input.**

### Embedding settings

`EmbeddingProviderComponent` is mounted at
`libs/frontend/chat/src/lib/settings/advanced-settings.component.ts:243`, gated by
`@if (group.id === 'memory-upkeep' && isElectron && !isRemoteClient)` (`:242`) inside
`@defer (on viewport)` (`:241`). It writes through dedicated RPCs, not file settings:
`'embedder:settings'` (`embedding-settings.service.ts:104`), `'embedder:configure'` (`:149`),
`'embedder:key'` (`:171`). The payload union is `EmbeddingConfigWire` at
`libs/shared/src/lib/types/rpc/rpc-persistence.types.ts:273-282`, discriminated on
`EmbeddingProviderId` (`:263`).

Adjacent file-settings keys in the same "Memory upkeep" group, in
`libs/shared/src/lib/types/advanced-settings.types.ts`: `memory.symbolInjectionEnabled` (`:281`),
`memory.retention.processedDays` (`:290`), `memory.retention.stuckDays` (`:303`),
`memory.retention.batchSize` (`:316`), `memory.lifecycle.archiveAfterDays` (`:329`),
`memory.lifecycle.deleteAfterDays` (`:342`), `memory.lifecycle.maxPerWorkspace` (~`:355`).
**No chunk-size, chunk-overlap or ingestion-source key exists.**

### New Project wizard

It is a single intake page, not a stepper: five question blocks at
`new-project-intake.page.ts:138-266`. It already mounts `AttachmentTrayComponent` with a page-scoped
`ComposerAttachmentsService` (`:13-14, 54`) — the only existing file-attachment affordance in the
onboarding flow, and useful prior art.

It starts the flow through `HarnessChatLauncherService`: `'harness:initialize'` (`:76`),
`'harness:start-new-project'` with `{ intake }` (`:97`), called from
`new-project-intake.page.ts:438`.

### Routing tables

- `apps/ptah-extension-webview/src/app/app.routes.ts:80` — `appRoutes`; `onboarding` `:102-109`,
  `settings` `:110-116` (eager), `thoth` `:124-134`, fallbacks `:223-224`. The header comment
  `:14-79` explains why this table must live in the app, which matters if a new surface is added.
- `libs/frontend/thoth-shell/src/lib/thoth.routes.ts:36-46`.
- `libs/frontend/onboarding/src/lib/onboarding.routes.ts:35-109`.
- Surface id source of truth: `libs/shared/src/lib/types/webview-surface.types.ts:52-89`. Adding a
  surface means editing that constant **and** `app.routes.ts`; `app.routes.spec.ts` asserts they stay
  in step.

### UI patterns — one confirming example

`libs/frontend/memory-curator-ui/src/lib/components/memory-entry-list.component.ts` shows every
convention at once: `selector: 'ptah-memory-entry-list'` (`:23`), `standalone: true` (`:24`),
`ChangeDetectionStrategy.OnPush` (`:25`), `@if` (`:41`), `@for ... track` (`:70`), `computed()`
(`:192`), `input.required<...>()` (`:208`), `input<boolean>(false)` (`:209`), `output<string>()`
(`:211-213`). Writable local state uses `signal()` (`corpus-build-dialog.component.ts:186-192`).
Templates are inline in the decorator for most newer libs.

Backend access goes through `ClaudeRpcService`
(`libs/frontend/core/src/lib/services/claude-rpc.service.ts:124`), whose typed `call<T extends
RpcMethodName>(...)` entry point is at `:160`. Components never call it directly; each lib wraps it in
a feature RPC service that unwraps `RpcResult` and throws on error
(`memory-rpc.service.ts:71-80`).

---

## 10. Background work

### Registration shape

`libs/backend/thoth-runtime/src/lib/start-thoth-cron.ts` registers three jobs with one uniform
pattern: resolve `IJobStore` and `IHandlerRegistry`, `handlerRegistry.register(name, handler)` guarded
by `has(name)`, then `jobStore.upsert({ id, name, cronExpr, timezone, prompt: 'handler:<name>',
enabled })`. The `handler:` prefix is the dispatch convention
(`libs/backend/cron-scheduler/src/lib/types.ts:183-186`).

| Job | Id | Handler | Schedule | Registered at |
| --- | --- | --- | --- | --- |
| Daily SQLite Backup | `@ptah/daily-backup` | `backup:daily` | `0 3 * * *` UTC | `start-thoth-cron.ts:273-340` |
| Database Integrity Check | `@ptah/db-integrity-check` | `db:integrity` | `30 3 * * *` UTC | `start-thoth-cron.ts:74-164` |
| Memory Retention | `@ptah/memory-retention` | `memory:retention` | `17 * * * *` UTC | `start-thoth-cron.ts:179-211` |

The cron contract: `JobHandler = (ctx: JobHandlerContext) => Promise<JobHandlerResult>` and
`JobHandlerContext { job, scheduledFor, signal }`
(`libs/backend/cron-scheduler/src/lib/types.ts:196-205`).

Two important conventions stated in the file itself:

- **The registration seam.** `start-thoth-cron.ts:170-174`: *"This registration seam keeps
  `memory-curator` from importing `cron-scheduler` or `skill-synthesis`, so the battery and foreground
  signals reach `MemoryRetentionService.run` through the handler."* Same rule for integrity at
  `:60-63`.
- **Two hosts register independently.** The CLI registers the same retention job at
  `libs/backend/cli-engine/src/lib/bootstrap/thoth-runtime.ts:510-519`, which is why the job spec is a
  shared constant (`memory-retention-job.ts:30-32`).

### The governor

`libs/backend/vscode-core/src/diagnostics/background-work-governor.ts`. It is an admission signal, not
a job runner. The port a job depends on, `:135-138`:

```ts
export interface BackgroundWorkAdmission {
  isClear(): boolean;
  whenClear(options?: WhenClearOptions): Promise<WhenClearOutcome>;
}
```

`WhenClearOptions` (`:109-120`) carries `signal`, `maxDeferMs` (the starvation ceiling) and `lane`;
the outcome is `'clear' | 'timeout'` (`:120`). State is
`'clear' | 'foreground-busy' | 'lagging' | 'disposed'` (`:68-72`). Key constants:
`LAG_ENTER_P99_MS = 100` (`:152`), `DEFAULT_MAX_DEFER_MS = 600_000` (`:185`).
Cancellation has three channels: the caller's `AbortSignal` (`:287, 316-320`), `dispose()` which
rejects every waiter (`:384-401`), and `'timeout'`, which is **not** cancellation (`:122`).
The contract at `:124-134` requires optional injection and a fail-open default: *"treat a missing
governor as clear ... any other rejection is a defect — warn and run the unit."*
Token: `TOKENS.BACKGROUND_WORK_GOVERNOR` (`libs/backend/vscode-core/src/di/tokens.ts:194`), registered
at `libs/backend/vscode-core/src/di/register-platform-agnostic.ts:122`.

**The governor persists nothing.** Cursors are each job's own problem (`:16-18`).

### The retention job as the worked pattern

Entry, `libs/backend/memory-curator/src/lib/retention/memory-retention.service.ts:194-196`:

```ts
async run(options: MemoryRetentionRunOptions): Promise<MemoryRetentionReport>
```

with `MemoryRetentionRunOptions` (`retention/memory-retention.types.ts:45-54`):

```ts
readonly signal: AbortSignal;
readonly isOnBattery: () => boolean;
readonly msSinceForegroundActivity: () => number;
readonly now?: () => number;
```

Those function seams are supplied by the handler, not the service
(`libs/backend/thoth-runtime/src/lib/memory-retention-job.ts:84-88`), which is how the lib avoids a
dependency on `cron-scheduler` and `skill-synthesis`.

**Budget.** A first-class object constructed per run
(`memory-retention.service.ts:344-356`), class `RetentionRunBudget`
(`retention/retention-run-budget.ts:37`). Its API: `msLeft()` (`:57`), `hardStop()` (`:61-75`),
`waitForGovernor()` (`:77-136`), row budgets (`:138-152`), adaptive `batchSize(kind)` /
`observe(kind, durationMs)` which halves the batch on a slow step (`:154-174`), and
`yieldToEventLoop()` (`:176-178`). Values split into user settings
(`memory.retention.{enabled,processedDays,stuckDays,batchSize}`,
`retention/memory-retention-config.ts:22-27`) and non-settings limits
(`MEMORY_RETENTION_LIMITS`, `:141-159`), including `RETENTION_MAX_RUN_MS = 60_000` (`:79`),
`RETENTION_SLOW_CALL_MS = 120` (`:81`), `RETENTION_MAX_ROWS_PER_RUN = 50_000` (`:67`),
`RETENTION_FOREGROUND_BACKOFF_MS` 5 min (`:104`).

**Cancellation.** One place folds every stop condition into a single token,
`retention-run-budget.ts:61-75`: aborted, on-battery, foreground-active, time-budget, governor-busy.
The loop calls `hardStop()` and `waitForGovernor()` before every batch
(`memory-retention.service.ts:378-391`).

**Cursor, at two levels.**

1. In-run: a plain local `session_id` string advanced per batch
   (`memory-retention.service.ts:372, 393-395`; store method
   `retention/observation-retention.store.ts:372-376`). Not persisted; an interrupted run restarts
   the walk.
2. Cross-run: one row, `memory_retention_state WHERE id = 1`
   (`0043_memory_retention.ts:57-76`, widened by `0044_memory_lifecycle.ts:31-39`). Read by
   `readState()` (`observation-retention.store.ts:527-562`), written by `writeRun()` (`:565`) and
   `writeSkip()` (`:596-603`). The resume decision is `backlogRemaining` plus `lastCompletedAt`
   (`memory-retention.service.ts:299-307`).

**Gate order**, documented at `memory-retention.service.ts:10-21`: `memory-paused`, `disabled`,
`already-running`, `boot-deferred`, `on-battery`, `foreground-active`, `aborted`,
`persistence-unavailable`, `not-due`. The single-flight flag is set synchronously before the first
`await` (`:146, 208-210`).

**Progress reporting — per run only**, through three channels: the `MemoryRetentionReport`
(`memory-retention.types.ts:63-90`, which never rejects, `:4-7`), the state row, and the cron result
turned into a `job_runs` row plus one activity event (`memory-retention-job.ts:90-102`).
Intra-run visibility is `logger.debug` only (`memory-retention.service.ts:398-401`).

### Jobs that report progress to the UI

- **Activity events, one per run.** `libs/backend/thoth-runtime/src/lib/activity-emitter.ts:62-94`
  and `withActivityEmit` (`:114-133`). Constraint at `:26-28`: *"No subsystem that ALREADY broadcasts
  may emit here too ... a second event for the same work would render twice."*
- **`indexing:progress` — the real intra-run precedent.**
  `libs/backend/memory-curator/src/lib/control/indexing-control.service.ts:1198-1229` computes
  `percent`, `currentLabel`, `elapsedMs`, `processed`, `total`, `totalKnown` and fans out to
  in-process listeners plus the webview. Message constant at
  `libs/shared/src/lib/types/messages/message-constants.ts:325`; IPC allow-list at
  `apps/ptah-electron/src/ipc/ipc-bridge.ts:87`. The persisted cursor is
  `indexing_state.symbols_cursor` (`0012_indexing_state.ts:5-17`), shaped as `SymbolsCursor
  { remainingFiles, processed, total, batchIndex }`
  (`libs/shared/src/lib/types/rpc/rpc-indexing.types.ts:22-27`), with the state machine
  `'never-indexed' | 'indexing' | 'paused' | 'indexed' | 'stale' | 'error'` (`:12-18`) and eight RPC
  methods (`:3-5`).
- **`embedding_index_jobs` — the closest analogue to chunk-and-embed.** Lease, stage, cursor,
  `completed`, `total` (`0098_embedding_index_meta.ts:21-36`), driven by `VectorIndexRegistry`
  (`vector-index-registry.ts:29-243`) and `reembed-coordinator.ts`. The cursor advances per committed
  page (`code-vector-backfill.ts:28, 38`).

**Honest gap:** no existing job both runs on cron and emits intra-run RPC progress. An ingestion job
with a progress bar would be the first, and `activity-emitter.ts:26-28` forbids reusing the activity
channel for it — a dedicated message type is required.

---

## 11. Library boundaries

`ptah_project_detect_monorepo` returns `{"isMonorepo":true,"type":"nx","workspaceFiles":["nx.json"]}`.

### Where the rules live

`nx.json` contains **no** `depConstraints`. All boundary enforcement is in
`eslint.config.mjs:225-418`, under `@nx/enforce-module-boundaries` at severity `error`
(`:231-232`) with `enforceBuildableLibDependency: true` (`:235`).
`nx.json:64-66` only declares the `validate-deps` target inputs.

Relevant `scope:*` constraints (`eslint.config.mjs:288-338`):

```js
{ sourceTag: 'scope:shared',    onlyDependOnLibsWithTags: ['scope:shared'] },
{ sourceTag: 'scope:extension', onlyDependOnLibsWithTags: ['scope:shared', 'scope:extension'] },
{ sourceTag: 'scope:electron',  onlyDependOnLibsWithTags: ['scope:shared','scope:electron','scope:extension'] },
{ sourceTag: 'scope:cli',       onlyDependOnLibsWithTags: ['scope:shared','scope:cli','scope:extension'] },
```

Relevant `type:*` constraints (`:367-405`):

```js
{ sourceTag: 'type:feature',     onlyDependOnLibsWithTags: ['type:feature','type:data-access','type:ui','type:util','type:core'] },
{ sourceTag: 'type:data-access', onlyDependOnLibsWithTags: ['type:data-access','type:util'] },
{ sourceTag: 'type:util',        onlyDependOnLibsWithTags: ['type:util'] },
{ sourceTag: 'type:core',        onlyDependOnLibsWithTags: ['type:core','type:util'] },
```

### Tag values in use

`scope:*` — `scope:extension` (40 projects), `scope:webview` (31), `scope:shared` (6), `scope:web` (4),
`scope:electron` (4), `scope:cli` (3), `scope:landing` (2), `scope:e2e` (2), `scope:docs` (1).
There is **no `scope:backend`**; `libs/backend/*` libs are tagged `scope:extension`, `scope:shared`,
`scope:electron` or `scope:cli`, and the directory name carries no boundary meaning.

`type:*` — `type:feature` (62), `type:util` (10), `type:tool` (8), `type:core` (5), `type:app` (5),
`type:ui` (4), `type:data-access` (3), `type:e2e` (2), `type:test-harness` (1).

### Tags of the projects this feature touches

| Project | Tags | `file:line` |
| --- | --- | --- |
| `memory-curator` | `scope:extension`, `type:feature` | `libs/backend/memory-curator/project.json:6` |
| `memory-contracts` | `scope:extension`, `type:core` | `libs/backend/memory-contracts/project.json:6` |
| `persistence-sqlite` | `scope:extension`, `type:util` | `libs/backend/persistence-sqlite/project.json:6` |
| `vscode-core` | `scope:extension`, `type:util` | `libs/backend/vscode-core/project.json:6` |
| `platform-core` | `scope:shared`, `type:util` | `libs/backend/platform-core/project.json:6` |
| `platform-electron` | `scope:electron`, `type:feature` | `libs/backend/platform-electron/project.json:6` |
| `rpc-handlers` | `scope:extension`, `type:feature` | `libs/backend/rpc-handlers/project.json:6` |
| `shared` | `scope:shared`, `type:util` | `libs/shared/project.json:6` |
| `thoth-runtime` | `scope:extension`, `type:feature` | `libs/backend/thoth-runtime/project.json:6` |
| `cron-scheduler` | `scope:extension`, `type:feature` | `libs/backend/cron-scheduler/project.json:6` |
| `ptah-electron` | `scope:electron`, `type:app` | `apps/ptah-electron/project.json:6` |

### `validate-deps`

**It is not a tag or graph gate.** It is an Electron packaging gate. Target at
`apps/ptah-electron/project.json:624-630`, script
`apps/ptah-electron/scripts/validate-deps.js` (helper
`apps/ptah-electron/scripts/lib/bundle-imports.js`). It is the only project with the target.

It enforces, in order: native runtime preconditions — `require('sqlite-vec').getLoadablePath()` must
resolve and the binary must exist (`validate-deps.js:34-67`, rationale `:69-72`); the scanned bundle
must be the minified production artifact (`:84-101`); no replay-recorder markers in production main
(`:106-125`); the worker-host bundle must exist (`:127-141`); and **every external import in the
bundle must be declared in `apps/ptah-electron/package.json` dependencies** (`:143-156`), missing
being a hard failure (`:179`) and declared-but-unscanned only a warning (`:185-192`).

**Direct consequence for this feature:** any npm runtime dependency a knowledge library adds that
reaches Electron's `main.mjs` — a PDF parser, an HTML extractor, a tokenizer, a chunker — must be
added to `apps/ptah-electron/package.json` dependencies or the pre-push gate fails. A native binary
also needs `validateNativeDeps()` and `electron-builder` `asarUnpack` changes.

### Where a new `libs/backend/knowledge-*` library can sit

**Required tags: `["scope:extension", "type:feature"]`** — the same pair as `memory-curator` and
`thoth-runtime`.

- `scope:extension` is the only scope that can import the host-side libs the feature needs
  (`persistence-sqlite`, `vscode-core`, `memory-curator`, `memory-contracts`) **and** be consumed by
  both the Electron app (`eslint.config.mjs:323-330`) and the CLI (`:331-338`). `scope:shared` could
  not reach SQLite or the governor (`:290-291`); `scope:electron` or `scope:cli` would make it
  unusable from the other host.
- `type:feature` is the only non-app tag permitted to depend on another `type:feature`
  (`:380-389`), which is required to reach `memory-curator`'s embedder and vector stack.
  `type:util` is leaf-only (`:398-401`), `type:core` reaches contracts only (`:402-405`), and
  `type:data-access` cannot reach `memory-curator` (`:390-393`).
- The reverse edge works: `thoth-runtime` is `type:feature`, so it may import the new library to
  register the cron handler — the same seam retention uses.

A companion contracts library would be `["scope:extension", "type:core"]`, matching
`memory-contracts`.

**Forbidden imports that are likely to bite:** `platform-electron` and `remote-access`
(`scope:electron`), `cli-engine` / `platform-cli` / `worker-host` (`scope:cli`), any `scope:webview`
lib, and `apps/ptah-electron` itself.

**Two further constraints.** `enforceBuildableLibDependency: true` (`eslint.config.mjs:235`) requires
a real `build` target; copy the `@nx/esbuild:esbuild` skeleton from
`libs/backend/memory-curator/project.json:8-20`. And the registration-seam convention
(`start-thoth-cron.ts:60-63, 170-174`) says the scheduling handler belongs in `thoth-runtime`, with
the service exposing a `run(options)` that takes function seams — even though the tags would permit a
direct `cron-scheduler` import.

---

## 12. Hidden vendor defaults in existing skills

**NOT COVERED — no evidence gathered.**

This section was added to the brief after the inventory pass was already running. No audit of
`plugins/*/skills/**` or `.claude/skills/**` for vendor and product names was completed by this pass,
so no file, line, count or offender list is recorded here. A separate audit was started and had not
reported when this deliverable was closed.

Two things are recorded only to prevent duplicate work, and both are **coordinator-supplied, not
independently verified in this pass**:

- The coordinator reports having audited
  `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md` and found:
  labeled examples at `:26` (Clerk, Auth0, WorkOS, Cognito, Supabase Auth); a stated default with no
  decision step at `:29` (Angular, NestJS, Prisma + ZenStack, built-in JWT); a vendor baked into the
  scaffold at `:79` and `:81` (Prisma + ZenStack baseline, initial `schema.prisma`); product-keyed
  skill loading at `:22-23`; and the correct deferral pattern at `:80` (provider interface stub, "no
  concrete provider yet").
- Those four categories — labeled example, stated default, baked into generated code, correct
  deferral — are the classification the replacement audit should apply to every other skill.

The only related fact this pass verified first-hand is in section 8: skill frontmatter repo-wide
carries `name`, `description` and one `license`, so a skill cannot declare a capability, a vendor
list or a binding value today.

**No capability-table row is added for this section**, because no capability was located.
The table's existing `Vendor-neutrality check on skill text` row records only that nothing was found
to exist, which the frontmatter census in section 8 supports.

## 13. Does a per-project decision record exist today?

**NOT COVERED — no evidence gathered by this pass.**

No search of `.ptah/` conventions, ADR folders, settings schemas, `CLAUDE.md` generation, project
profile writers or `.ptah/analysis/` was completed for this question, and the three narrow follow-up
questions the coordinator asked were not reached:

1. Whether any code under `libs/` or `apps/` reads, writes, parses or validates
   `.ptah/scope-decisions.md` or `.ptah/roadmap.md`, or whether only skill prose touches them.
2. How strict
   `plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/roadmap-format.md` actually is,
   and whether anything validates it.
3. Which other `.ptah/` files an initializer skill writes into a generated project.

**Coordinator-supplied, not verified here:** the per-project decision record is
`.ptah/scope-decisions.md`, written into the *generated* project rather than into this repository,
cited at `plugins/ptah-nx-saas/commands/init-saas.md:31`,
`plugins/ptah-nx-saas/skills/saas-workspace-initializer/references/stage-a-workflow.md:38` and `:94`,
and `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:114`.

Three facts this pass did verify first-hand that bear on the question:

- A static stack registry exists and records presets, not a per-project choice:
  `libs/shared/src/lib/constants/stack-profiles.ts:59-63`, `:118-122`, `:182-186`, each a frozen
  `{ initializer, architect, domain }` skill triple keyed by platform (section 8).
- `buildNewProjectSeedPrompt` reads no decision record. Its whole context is
  `{ toolchain, missingExternalPlugins, availableSkillIds }`
  (`libs/backend/rpc-handlers/src/lib/harness/harness-constants.ts:29-53`).
- The closest machine-readable per-workspace record that Ptah code does own is
  `embedding_workspace` (`0099_embedding_workspace.ts:4-28`), a single row per workspace root with a
  provider choice, a `selection_revision` and a consent digest. It is the nearest existing shape for
  "a per-project choice with a status that code can query", and it is worth comparing against when a
  decision record is designed.

## Gaps — what does not exist at all today

1. **Document ingestion.** No extractor for Markdown, HTML or PDF; no cleaner; no deduplicator across
   documents; no document classifier; no chunker that respects document structure. Confirmed by
   search across `libs/`, `apps/` and all `.ptah/specs/`.
2. **A source registry.** Nothing records "these folders and repositories are my knowledge sources",
   their enabled state, their last sync, or their revision. The nearest shape is the benchmark source
   registry of `TASK_2026_2533_90cd` and `embedding_workspace` (`0099_embedding_workspace.ts:4-28`).
3. **Source-anchored metadata on a memory or chunk.** No column for path, hash, revision, language,
   section or offset (section 2).
4. **A classification taxonomy for reference material.** `MemoryType` describes coding episodes only
   (`curator-llm.port.ts:8-14`).
5. **Citation.** A `MemorySearchHit` (`memory.types.ts:112-121`) carries memory, chunk, score and two
   ranks. Nothing identifies where the text came from, so a cited answer cannot be produced.
6. **A knowledge declaration for skills.** Frontmatter is `name`, `description` and one `license`.
7. **Per-turn retrieval.** Injection fires on the first turn of a session only
   (`sdk-query-options-builder.ts:2754-2771`).
8. **Retrieval on CLI lanes.** No memory or knowledge wiring under `libs/backend/cli-agent-runtime/`.
9. **Cross-project / workspace-free knowledge.** Corpora require a workspace root to prime
   (`knowledge-agent.service.ts:99-104`), memories are partitioned by `workspace_root`, and the
   lifecycle cap is per workspace. A new project with no workspace yet has no scope to read from.
10. **A second code-index root.** The indexer accepts any root
    (`code-symbol-indexer.service.ts:631-656`) but no caller, RPC or UI registers one.
11. **Multilingual keyword retrieval.** FTS uses the English Porter stemmer
    (`0002_memory.ts:51`) and an English stopword list (`fts-query.util.ts:9`). The local embedder is
    an English ModernBERT (`embedder-worker-protocol.ts:16`).
12. **Ingestion settings.** No chunk-size, chunk-overlap or source key in
    `advanced-settings.types.ts`.
13. **A cron job that reports intra-run progress to the UI.** Each half exists separately
    (section 10).
14. **Untrusted-text handling for ingested content.** `redactSecrets` and `maskHomeDirectory` guard
    the curator's own LLM output (`memory-curator.service.ts:828-834`), but nothing treats stored text
    as a prompt-injection carrier at retrieval time.

## Could not verify

| Item | Why |
| --- | --- |
| Whether `@nx/enforce-module-boundaries` requires every tag of a source project to have a matching `sourceTag` entry, or only one | Not stated in `eslint.config.mjs`; relevant to the `type:test-harness` tag, which has no `depConstraints` entry |
| The exact `.github/workflows/ci.yml` lines that run `validate-deps` | Cited secondhand at `.ptah/analysis/ptah-extension/03-quality-audit.md:242` and `CLAUDE.md:56, 210`; the workflow file was not opened |
| The live tag inventory from Nx itself | Derived by reading `project.json` files, not by running `nx show projects --json`; tags inferred by Nx plugins would not appear |
| Whether the three blocking defects in `TASK_2026_2487_01f9/phase4-code-logic-review.md:16, 27, 40-41, 63` are fixed on the branch | The review file records them as open; the branch state was not inspected |
| Status of `TASK_2026_2517_aee2` | Its `task.md` has no readable `status:` line; the state is asserted in prose at `decisions.md:29-33` |
| Whether `gte-modernbert-base` has usable Arabic retrieval quality | A measurement question, not a code question. `TASK_2026_2487_01f9/research-report.md:14` names a multilingual alternative it did not take |
| Actual row counts in the live database today | `0049_memory_sediment_quarantine.ts:6` records 26,706 rows at the time that migration was written; no live query was run |
