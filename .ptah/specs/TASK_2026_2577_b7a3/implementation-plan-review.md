# Implementation plan review — TASK_2026_2577_b7a3

VERDICT: REVISE

Reviewed: `.ptah/specs/TASK_2026_2577_b7a3/implementation-plan.md` (1273 lines).
Binding sources: `decisions.md`, `task-description.md`, `research-section16.md`, and the cited files under `libs/` and `apps/`.

The storage direction is right: separate knowledge tables, a parallel index registry, CREATE-only migration `0104`, and a D17 populated-copy gate. The plan is not ready to implement. Host injection is wired to a first-turn hook that cannot serve a named Stage A decision step, several binding-document citations point at the wrong lines, and two version 1 paths (workspace-free New Project, and IndexKind widening) are unimplementable as written against the current code.

## BLOCKING DEFECTS

1. **U9 / criterion 12: host injection is attached to a first-turn hook, and the plan never names the runtime signal that identifies a decision step.**
   - Plan `implementation-plan.md:755-757` says host injection "runs at Rank 1 (`sdk-query-options-builder.ts:2762`, mirrored at `provider-session-start-options.ts:128-137`) and in the New Project seed flow".
   - Plan `:763-765` then requires injection "only for three named Stage A decision steps" and "never every turn". Plan `:1055-1056` also cuts per-turn injection.
   - `sdk-query-options-builder.ts:2754-2771` is `buildInitialQueryContext`. It is invoked from `build()` at `:1664-1668` with `initialUserQuery`. `context.md:620` already records the limitation: "first turn only."
   - `provider-session-start-options.ts:128-137` injects session-start memory and first-prompt recall. It has no decision-step identity.
   - `harness-constants.ts:288-309` builds the New Project seed once, at start.
   - Stage A asks tenancy, authentication, and billing on later turns. A first-turn or session-start injector either misses those steps or injects on an ordinary first turn.
   - The plan names the three steps and a unit test (`:1163`) but never says how the host knows the current turn is `tenancy-model`, `authentication`, or `billing-model`.
   - **Fix:** Name one injection hook that can fire on the turn where a named Stage A step is asked, including later turns. Name the detector (for example the current Stage A question id). Keep the five U9 limits. Do not use first-turn `buildInitialQueryContext` as the only injection path. Add a test that a later-turn tenancy question injects, and that an ordinary later turn does not.

2. **U4 / workspace-free New Project is unimplementable against the current launch path, and the plan does not name the blocking checks.**
   - Plan `:72-73`, `:614-615`, `:889-891`, and `:1019-1021` require enabling a base for New Project before a workspace exists.
   - `harness-chat-launcher.service.ts:90-93` throws `Open a workspace before starting a new project.` Plan `:117` only says "Accept base id for workspace-free launch" at `:85-100`.
   - `harness-rpc.handlers.ts:1076` reads `this.workspaceProvider.getWorkspaceRoot()` and then writes plugin config for that workspace (`:1100-1108`).
   - **Fix:** Name the launcher throw and the RPC workspace read as required edits. Specify the pre-workspace binding key, how Setup Hub enables a base with no folder open, and how that binding transfers when the folder is created (`implementation-plan.md:632-634` currently leaves the transfer unverified).

3. **Widening `IndexKind` without naming the remaining binary branches recreates the silent-else hazard D16a recorded.**
   - Plan `:86` and `:388-392` widen `IndexKind` from `'memory' | 'code'` (`embedding-index.types.ts:4`) to include `'knowledge'`.
   - Plan `:385-432` names six sites in `vector-index-schema.service.ts`. Those six citations are accurate.
   - Other production branches still treat every non-memory kind as code, or every non-code kind as memory:
     - `search-worker-host-calls.ts:199`: `parent.kind === 'memory' ? 'memory' : 'code'`
     - `vector-coverage.ts:33`: `if (kind === 'memory')` then a non-memory path
     - `workspace-vector-targets.ts:51,63,118,166,203,274` and `:385-386` (`job('memory')`, `job('code')`)
     - `reembed-coordinator.ts:516-517`: `kinds: IndexKind[] = ... ['memory', 'code']`
     - `scoped-vector-search.ts:73` hardcodes `'memory'`; `:86` rejects `handle.kind !== 'memory'`
   - B1 write set (`:1136`) includes diagnostics and the schema/registry files. It does not include the files above. B2 includes `scoped-vector-search.ts`.
   - If knowledge jobs reuse `VectorIndexRegistry` / workspace vector targets, a `'knowledge'` kind falls through those branches with no error.
   - **Fix:** List every remaining `IndexKind` branch. Either keep knowledge off those call paths with an explicit guard, or make each branch exhaustive. Add those files to a named batch. Add a regression that a knowledge namespace never enters the memory or code reembed/coverage path.

4. **Citation defects on binding documents. An implementer following the cited lines reads the wrong constraint.**
   The review brief treats a citation that does not say what the plan claims as blocking.
   - Plan `:148` and `:319` cite `decisions.md:173` for P2 (`agreement` / `conditions`). Line 173 is the D13 correction about `OVER_CAP_SQL`. P2 is `decisions.md:228`. The P2 note is `:234-235`.
   - Plan `:797` cites `decisions.md:175-177` for reading `tenancyModel` from `tenancy-model`. Those lines are the retention-correction paragraph. The tenancy note is `decisions.md:230-232`.
   - Plan `:1234` cites `decisions.md:170-180` for P1/P2. Those lines are the D13 retention correction.
   - Plan `:660` cites `task-description.md:126` for "never embed whole repositories". Lines 126-127 defer CLI-lane retrieval. The non-goal is `task-description.md:137`.
   - Plan `:821` cites `task-description.md:262-267` for origin-conflict display. Those lines are the decision-state table. Origin conflict is `task-description.md:283-288`.
   - Plan `:1188` cites `task-description.md:366-370` for in-flight embedding tasks. Those lines are privacy and delivery constraints. The dependency table is `task-description.md:397-405`.
   - Plan `:1126`, `:1198-1200`, and `:1206-1208` cite `decisions.md:71-78` as the scrub inventory. Those lines are U7–U10. The completed scrub is `decisions.md:101-116`, which already records zero remaining home paths.
   - **Fix:** Correct every one of those citations to the lines that actually hold the claim.

5. **`ipc-bridge.ts:87` is not an IPC allow-list.**
   - Plan `:111` and D23 (`:1235`) say allow-list `knowledge:progress` and `knowledge:injected` at `ipc-bridge.ts:87`.
   - Line 87 is `MESSAGE_TYPES.INDEXING_PROGRESS` inside `BATCHABLE_STREAM_TYPES` (`ipc-bridge.ts:80-89`). That set batches already-accepted stream types. It does not authorize a new channel.
   - A grep of `apps/ptah-electron/src/ipc/ipc-bridge.ts` finds `INDEXING_PROGRESS` only at that batching set.
   - **Fix:** Cite the real Electron push path for `indexing:progress` (message-type constant plus whatever sender/receiver gate actually drops unknown types). State whether `knowledge:progress` must also join `BATCHABLE_STREAM_TYPES`. Do not describe line 87 as an allow-list.

6. **Batch B3 cannot run in the foundation wave as written.**
   - Plan `:1108` says B3 starts after plan approval and gates B5a.
   - B3 write set (`:1138`) is `libs/backend/knowledge-ingestion/src/lib/__fixtures__/synthetic/**`.
   - B5a (`:1140`) is the batch that creates `libs/backend/knowledge-ingestion/{project.json,tsconfig*.json,eslint.config.mjs}`.
   - B3's own verify cell says the project exists "(after B5a)".
   - **Fix:** Either create the library skeleton in B3, or move fixtures into B5a, or place B3 after B5a and stop calling B3 a foundation-wave gate of B5a.

7. **`scoped-vector-search.ts:69` and `:86` are cited as if `expectedKind` already exists.**
   - Plan `:513-514`: `prefilteredVectorCandidates` "adds an optional `expectedKind` parameter defaulting to `'memory'` at line 69 and checks `handle.kind !== expectedKind` at line 86".
   - Current `:69` is `handle?: VectorIndexHandle`. Current `:73` hardcodes `reader.lookup(localSpace(), 'memory')`. Current `:86` is `handle.kind !== 'memory'`.
   - Knowledge vector search cannot run until this function accepts a knowledge handle. The plan's line citations describe code that is not there.
   - **Fix:** Cite the current lines as the defect. State the exact signature change. Keep the default `'memory'` so existing memory callers stay unchanged (D16-EXTRACTION).

## NON-BLOCKING OBSERVATIONS

- Criterion 4 still asks for estimated workload and cost, and for "unknown cost when no rate exists" (`task-description.md:197-199`). U8 (`decisions.md:78`) says no cost-estimate screen is needed because version 1 makes no paid call. The plan follows U8 (`:697-700`, `:1049`) and shows local workload counts. Record that U8 overrides the paid-cost screen, and keep a concrete step for unknown cost / local workload so criterion 4 is not silently dropped.
- Criterion 8 still asks to compare claims (`task-description.md:211-215`). The same task description (`:77-78`) and U8 defer claim comparison. The plan stores `agreement = 'unknown'` (`:690-694`). That matches U8. Add one explicit criterion-8 test that missing comparison evidence is stored and displayed as `unknown`.
- Criterion 9 still asks for separate Arabic and English token budgets (`task-description.md:216-218`). U3 is English only. The plan keeps a per-language budget map (`:961`). That is enough if version 1 ships only the English entry.
- Plan `:148` adds `knowledge_concept`, so D15's four named tables become five core tables. That is compatible with D15. `decisions.md:255-258` later counts 12 tables by including `knowledge_chunk_fts` and omitting `knowledge_base`. The plan's 5+4+3 count (`:7-8`, `:139-141`) includes `knowledge_base` and treats FTS as extra. Keep one inventory in the revised plan.
- Plan `:126` says "No migration in 103 removed" the tier CHECK. `migrations/index.ts:663-667` registers version 103. The count is still directionally right; say "through version 103".
- Plan `:339` cites `0010_fts5_porter.ts:5-7` for a DROP/recreate of `memory_chunks_fts`. Lines 5-7 are comments. The DROP is at `:20`.
- Plan `:650-652` cites `code-symbol-indexer.service.ts:631-656` as accepting any root. The real file is `libs/backend/workspace-intelligence/src/services/code-symbol-indexer.service.ts`. `indexWorkspace` takes a `workspaceRoot` string and skips an empty one (`:631-641`). `0013_code_symbols.ts:16` stores `workspace_root TEXT NOT NULL`. Version 1 still needs a named caller that indexes the chosen local repository path.
- Plan `:925` cites `memory-curator.service.ts:828` for `maskHomeDirectory`. Line 828 is inside curator merge redaction, which is a real call, but knowledge previews should not reuse the curator write path.
- B10 (`:1147`, `:1206-1208`) still orders a scrub of five spec files. `decisions.md:101-116` records that scrub as done. Keep the U10 pre-push scan; drop the stale "before the first commit" scrub unless a fresh scan finds a path.
- `knowledge-contracts` tagged `type:core` (`:41`) matches `memory-contracts/project.json:6` and `parity-inventory.md:1234-1235`. `task-description.md:348-349` requires `type:feature` for a `knowledge-*` feature library. `knowledge-ingestion` has that pair (`:42`). No change required if the contracts library stays `type:core`.
- Plan `:842` says Rank 3 is "capped at 600 characters today". `next-turn-reminder.queue.ts:9` is `MAX_TEXT_LENGTH = 600`. The claim is true; the plan does not cite that file.
- `research-section16.md` supports retrieval-time vendor filtering. The plan uses that research at `:847-859`. No research contradiction found.
- The plan does not hide a migration `ALTER`/`DROP` behind neutral wording. The only `DROP TRIGGER` mention is the existing memory-local cleanup at `vector-index-schema.service.ts:492-493`, which the plan correctly leaves as a memory-only no-op for knowledge (`:424-427`).
- D16-REVISED forbids touching `sqlite_sequence`. The plan never names `sqlite_sequence`. CREATE TABLE ... AUTOINCREMENT does not rewrite existing sequence rows. Add an explicit D17 assertion that `embedding_index_meta` sequence values are unchanged.
- Skills: this review writes a document, not UI. `ui-ux-designer` and `angular-frontend-patterns` are present in the workspace skill list and were not required for this lane.

## Citation spot-check

| Plan line | Citation | Claim | What the code actually shows | Verdict |
| --- | --- | --- | --- | --- |
| 85 | `migrations/index.ts:663-668` | Register `0104` after the current last migration | `:663-667` registers version 103 `0103_lane_outcome_run_facts`; `:668` closes the array. Next free version is 104. | SUPPORTS |
| 86 | `embedding-index.types.ts:4` | `IndexKind` is the closed union to widen | `export type IndexKind = 'memory' \| 'code';` | SUPPORTS |
| 87 | `vector-index-schema.service.ts:52-55` | Reader SQL is `FROM embedding_index_meta` | `SELECT_NAMESPACE` ends with `FROM embedding_index_meta` at `:55` | SUPPORTS |
| 88 | `vector-index-schema.service.ts:57-59` | `validSpace` admits only memory and code | `:57-59` starts `validSpace`; the kind check is `(kind === 'memory' \|\| kind === 'code')` at `:59` | SUPPORTS |
| 89 | `vector-index-schema.service.ts:107-108` | Binary ternary names the vec table | `:107` `kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'`; `:108` embeds `namespaceId` | SUPPORTS |
| 90 | `vector-index-schema.service.ts:124-125` | Local non-memory skips the delete trigger | `needsDeleteTrigger` returns `handle.kind === 'memory' \|\| handle.space.providerId !== 'local'` | SUPPORTS |
| 91 | `vector-index-schema.service.ts:128-140` | `triggerSql` branches code vs memory | `:128-140` is `triggerSql`: code uses `code_vector_keys`; else `AFTER DELETE ON memory_chunks` | SUPPORTS |
| 92 | `vector-index-schema.service.ts:348,492-493` | `discardKeys` / `install` special-case code and memory+local | `:348` `owner.kind === 'code'`; `:492-493` drops `memory_chunks_vec_ad` only for memory+local | SUPPORTS |
| 93 | `vector-index-registry.ts:36-326` | Registry SQL names the three embedding tables | 18 hits from `:36` through `:326` on `embedding_index_jobs`, `embedding_index_meta`, `embedding_index_dirty` | SUPPORTS |
| 99 | `sdk-query-options-builder.ts:2754-2771` | Compose knowledge injection at `:2762` | `:2754-2771` is `buildInitialQueryContext`; `:2761-2765` calls memory then code-symbol injectors. First-turn only (`build()` at `:1664`). | SUPPORTS |
| 103 | `harness-rpc.handlers.ts:1130-1135` | Pass selected base into New Project seed | `:1130-1134` calls `buildNewProjectSeedPrompt(intake, { toolchain, missingExternalPlugins, availableSkillIds })`. No base id today. | SUPPORTS |
| 107 | `cli-adapter.utils.ts:644-657` | Place the CLI lane knowledge-gap notice | `:644-657` is `PTAH_LANE_POLICY`, the lane brief text | SUPPORTS |
| 108 | `start-thoth-cron.ts:170-174` | Cron seam for background sync | `:170-174` is the comment on the memory-retention registration seam | SUPPORTS |
| 111 | `ipc-bridge.ts:87` | Allow-list knowledge IPC channels | `:87` is `MESSAGE_TYPES.INDEXING_PROGRESS` inside `BATCHABLE_STREAM_TYPES` (`:80-89`) | CONTRADICTS |
| 114 | `memory-curator-tab.component.ts:231-238` | Add a Knowledge library chip; boards already exist | `:231-238` is `viewChips`; `:235` is `{ id: 'boards', label: 'Knowledge boards' }` | SUPPORTS |
| 125 | `0002_memory.ts:16` | `memories.tier` CHECK is core/recall/archival | `tier TEXT NOT NULL CHECK (tier IN ('core','recall','archival'))` | SUPPORTS |
| 127-128 | `0017_memory_schema_v2.ts:26-33` | Later memories migrations only add columns | Eight `ALTER TABLE memories ADD COLUMN` statements | SUPPORTS |
| 127-128 | `0044_memory_lifecycle.ts:11` | Adds a column only | `ALTER TABLE memories ADD COLUMN archived_at INTEGER;` | SUPPORTS |
| 128 | `0048_memory_quarantine.ts:19-20` | Adds columns only | `quarantined_at` and `quarantine_reason` ADD COLUMN | SUPPORTS |
| 128 | `0088_memory_owner.ts:36` | Adds a column only | `ALTER TABLE memories ADD COLUMN owner_bot_id TEXT NULL;` | SUPPORTS |
| 134-135 | `0013_code_symbols.ts:47-50` | Precedent for moving a second content type out of `memories` | Comment plus `DELETE FROM memories WHERE subject LIKE 'code:%';` | SUPPORTS |
| 246 | `0002_memory.ts:48-62` | FTS virtual table and triggers to mirror | `memory_chunks_fts` plus `memory_chunks_ai/_ad/_au` | SUPPORTS |
| 248 | `0010_fts5_porter.ts:5-7` | Canonical `porter unicode61` tokenizer | `:5-7` are comments that 0002 already used porter and this migration enforces it. Tokenizer SQL is `:26`. | WRONG LINES |
| 339 | `0010_fts5_porter.ts:5-7` | This migration drops and recreates the FTS table | DROP is at `:20`; CREATE is `:21-27` | WRONG LINES |
| 341 | `0098_embedding_index_meta.ts:3-19` | Authoritative embedding registry schema | `CREATE TABLE embedding_index_meta` with CHECK, UNIQUE, and `embedding_local_owner` | SUPPORTS |
| 345-347 | `0098_embedding_index_meta.ts:22,39,48` | Jobs, dirty, and `code_vector_keys` FK to `namespace_id` | `:22` jobs FK; `:39` dirty FK; `:48` `code_vector_keys` FK | SUPPORTS |
| 363-364 | `vector-index-schema.service.ts:129-130` | BYO code vectors are hash-shared | Comment: "BYO code is shared by hash. Only removal of the final key releases the vector." | SUPPORTS |
| 376-377 | `vector-index-schema.service.ts:52-55` | `SELECT_NAMESPACE` reads `embedding_index_meta` | Same as row for plan line 87 | SUPPORTS |
| 381 | `memory-search.service.ts:216-220` | Closed FTS table map | `FTS_TABLE_BY_PARTITION_KIND` with unowned/workspace/owned | SUPPORTS |
| 389-390 | `embedding-index.types.ts:4` | Closed `IndexKind` union | Same as row for plan line 86 | SUPPORTS |
| 445 | `memory-lifecycle.store.ts:12-71` | Lifecycle SQL queries `memories` only | Archive/delete/evict/cap SQL all select from `memories` | SUPPORTS |
| 480 | `memory-search.service.ts:216-220` | FTS already routed through one map | Same map as plan line 381 | SUPPORTS |
| 483 | `memory-search.service.ts:661,792,1300` | `memory_chunks` inlined in three statements | JOIN/FROM `memory_chunks` at those three lines; grep finds no fourth FROM/JOIN of that table | SUPPORTS |
| 501 | `memory-search.service.ts:597-599` | Token-count BM25/vector weights | `:597-599` compute `0.6/0.4` or `0.3/0.7` | SUPPORTS |
| 502 | `memory-search.service.ts:821-871` | RRF fusion with `k = 25` | `rrfFuse` (not `rrfFuseRows`) at `:821-871`; caller passes `{ k: 25 }` at `:600` | SUPPORTS |
| 506 | `memory-search.service.ts:554-620` | Hybrid ranking orchestration | `:554-620` is the post-cache body of `searchRich`, not a function named `runHybridRanking` | SUPPORTS |
| 513-514 | `scoped-vector-search.ts:64-100` | `expectedKind` already defaults at `:69` and is checked at `:86` | `:69` is `handle?: VectorIndexHandle`; `:86` is `handle.kind !== 'memory'` | CONTRADICTS |
| 536-537 | `memory-search.service.spec.ts:1026,1069,1082,1108,1153` | Existing tri-state and cache tests | Those five `it(...)` titles match the plan | SUPPORTS |
| 549 | `memory-search.service.spec.ts:1015-1024` | SQL-text assertion pattern; `:1022` checks workspace bind | `:1022` `expect(bm25Sql).toContain('m.workspace_root IS ?')` | SUPPORTS |
| 577-580 | `memory-search.service.ts:210-220` | Owned FTS isolation comment and map | Comment `:210-215`; map `:216-220` | SUPPORTS |
| 612 | `memory-search.service.ts:464-468` | Tri-state `workspaceRoot` | Doc comment on `searchRich` | SUPPORTS |
| 628 | `knowledge-agent.service.ts:99-104` | Corpus priming requires a workspace | Real path `knowledge-agents/knowledge-agent.service.ts:99-104` throws `WORKSPACE_NOT_OPEN` | SUPPORTS |
| 628 | `0018_corpora.ts:17-34` | Corpora schema | `CREATE TABLE corpora` and `corpus_memories` | SUPPORTS |
| 650-651 | `code-symbol-indexer.service.ts:631-656` | Indexer accepts any root path | Real path is under `workspace-intelligence`. `:631-656` is `indexWorkspace`; empty root returns early | WRONG LINES |
| 706 | `redact-secrets.ts:99` | Secret redaction entry | `export function redactSecrets` | SUPPORTS |
| 768-769 | `memory-prompt-injector.ts:73-74` | 3-card / 400-char excerpt cap to mirror | Real path `agent-sdk/.../memory-prompt-injector.ts`: `MAX_HITS = 5`, `MAX_CHUNK_CHARS = 400`. Plan's 3-card cap is a new choice; 400 chars matches | WRONG LINES |
| 777-778 | `memory-prompt-injector.ts:75-76` | `MIN_QUERY_LENGTH = 8`, `MIN_SCORE = 0.05` | Those two constants | SUPPORTS |
| 795 | `stack-summary.extractor.ts:11` | Fenced-block extractor pattern | `blockPattern` for `stack-summary`, not `tech-decisions` | SUPPORTS |
| 836-837 | `sdk-query-options-builder.ts:2754-2771` | Rank 1 already injects memory and symbols | Same as plan line 99 | SUPPORTS |
| 838 | `sdk-query-options-builder.ts:2689-2699` | Rank 2 session-start / corpus blocks | `:2689-2699` builds `sessionStartBlock` and `corpusPrimeBlock` | SUPPORTS |
| 841-842 | `user-prompt-submit-hook-handler.ts:102-134` | Per-turn additionalContext channel | `:102-134` drains reminder, pointer, and UI hint into `additionalContext` | SUPPORTS |
| 844-845 | `user-prompt-expansion-hook-handler.ts:24-80` | Skill expansion is notify-only | `createHooks` calls `notifyAll` and returns `{ continue: true }` | SUPPORTS |
| 875 | `memory-curator-tab.component.ts:231-238` | Knowledge library chip location | Same as plan line 114 | SUPPORTS |
| 880 | `corpus-list.component.ts:66-68` | Knowledge boards are memory corpora | Heading "Knowledge boards" and "Named, primeable bundles of memories." | SUPPORTS |
| 897 | `message-constants.ts:325` | Mirror `indexing:progress` | `INDEXING_PROGRESS: 'indexing:progress'` | SUPPORTS |
| 925 | `memory-curator.service.ts:828` | `maskHomeDirectory` on stored text | `maskHomeDirectory(redactSecrets(r.content))` in curator merge | SUPPORTS |
| 965-966 | `embedder-worker-protocol.ts:14-27` | Local gte-modernbert 768-dim and reranker ids | `LOCAL_INFERENCE` model ids and `dim: 768` | SUPPORTS |
| 966 | `fts-query.util.ts:9-85` | English stopword list | `STOPWORDS` set from `:9` through `:85` | SUPPORTS |
| 1086 | `vendor-default-audit.md:28-33` | 15 case-2 and 41 case-3 findings | Case 2 = 15, case 3 = 41 | SUPPORTS |
| 1182 | `vendor-default-audit.md:147-150` | Fenced `tech-decisions` JSON shape | Those lines propose that fenced block | SUPPORTS |
| 1254-1256 | `apps/ptah-electron/package.json:35,37,43` | `gpt-tokenizer`, `gray-matter`, `marked` already declared | Those three lines | SUPPORTS |
| 1269-1271 | `memory-search.service.ts:598-600` | `k = 25` and `0.6 / 0.3` BM25 split | `:598-600` | SUPPORTS |
| 148 | `decisions.md:173` | P2 places `agreement` on the concept | `:173` is the D13 `OVER_CAP_SQL` correction. P2 is `:228` | WRONG LINES |
| 797 | `decisions.md:175-177` | Read `tenancyModel` from `tenancy-model` | Those lines continue the retention correction. The tenancy note is `:230-232` | WRONG LINES |
| 660 | `task-description.md:126` | Non-goal: do not embed whole repositories | `:126-127` defer CLI-lane retrieval. Non-goal is `:137` | WRONG LINES |
| 821 | `task-description.md:262-267` | Origin-conflict display rule | `:262-267` is the decision-state table. Origin rule is `:283-288` | WRONG LINES |
| 1188 | `task-description.md:366-370` | In-flight embedding tasks are hardening | `:366-370` are privacy/delivery constraints. Dependency table is `:397-405` | WRONG LINES |

## Constraint table

| # | Constraint | Verdict | Evidence |
| --- | --- | --- | --- |
| 1 | D15: separate tables; do not add `knowledge` to `memories.tier` CHECK; do not widen `embedding_index_meta.kind` | PASS | Plan `:121-135` stores knowledge outside `memories`. Plan `:357` gives `knowledge_index_meta` its own `CHECK(kind = 'knowledge')`. Plan `:351-353` forbids rebuilding `embedding_index_meta`. Live CHECK values remain `0002_memory.ts:16` and `0098_embedding_index_meta.ts:5`. |
| 2 | D16-REVISED: own `knowledge_index_meta` / `_jobs` / `_dirty`; migration CREATE only; zero ALTER, DROP, rebuild of `embedding_index_meta`, zero `sqlite_sequence` touch | PASS | Plan `:336-359` creates the three tables. Plan `:142`, `:351-353`, `:446` require CREATE only. No planned ALTER/DROP of existing tables. `sqlite_sequence` is unnamed; add a D17 assertion (observation above). |
| 3 | D16-EXTRACTION: existing memory search tests pass with no edits, plus fixed-dataset same order | PASS | Plan `:534-548` states both gates, including unmodified `memory-search.service.spec.ts` and ordered `hybrid-ranking.order.spec.ts`. |
| 4 | D17: populated DB copy; memories, code symbols, and vectors unchanged after migration and restart | PASS | Plan `:451-472` restores a populated copy, snapshots rows and vec tables, runs `0104`, reopens, and asserts byte-identical memories, symbols, registry rows, and vec names/counts. |
| 5 | U5: every DB change additive; session memories unaffected; stored documents never expire through the memory lifecycle | PASS | Separate tables mean lifecycle SQL (`memory-lifecycle.store.ts:12-71`) never sees knowledge rows. Plan `:444-448` and criterion 19/22 tests (`:1156-1157`) cover this. Extraction risk is gated by constraint 3. |
| 6 | U8: preparation and embedding local only; no source text to a hosted embedding provider; model-needed prep is cut or manual | PASS | Plan `:71`, `:670-694`, `:1047` keep extraction, classification, link confirmation, and embedding local. `agreement` stays `unknown`. Observation: pin the knowledge namespace to the local provider so a workspace hosted-embedding setting cannot be inherited. |
| 7 | U9: inject only for a project that turned knowledge on, only at a named decision step, within a token limit, marked untrusted with source, shown to the user, nothing when nothing is relevant | FAIL | Token limit, untrusted marking, empty injection, disclosure, and the "Knowledge used" strip are specified (`:759-785`). Limit 2 fails: injection is wired to first-turn / session-start / seed hooks, and no decision-step detector is named. See blocking defect 1. |
| 8 | U1–U4, U6, U7, U10: English only; version 1 small but end to end; no dependency on unmerged `feat/new-project-guided-setup`; no private data or home paths in the repository | FAIL | English-only, PDF/GitHub/Arabic deferral, and format-only New Project coordination (`:1179-1181`) hold. The plan file itself has no home path. U4 fails on the workspace-free New Project path (blocking defect 2): current launch and RPC still require an open workspace, and the plan does not name those checks. |

## Acceptance criteria 1–23

| Criterion | Plan coverage | Gap |
| --- | --- | --- |
| 1 Add sources, URL/date, identity | `:58-60`, schema `knowledge_source`, B5a/B8 | Covered |
| 2 Reject damaged saved page | `:62`, quality gate stage 4 | Covered; thresholds left open (`:1266-1267`) |
| 3 Exclude before any embed; secrets; deny unauthorized repo | `:65-67`, `:922-927` | Covered |
| 4 Workload and cost before approval | Local counts only (`:699-700`) | Paid-cost screen cut by U8; say so and keep unknown-cost / workload |
| 5 Exact, near, 99% containment | Stage 5, `:728-729` | Covered; thresholds open |
| 6 Language, date, origin, field split, mixed | Schema + stages 7-8 | Covered |
| 7 Confirm every code link | Stage 10, `:687-689` | Covered |
| 8 Compare claims | Deferred; store `unknown` (`:690-694`) | Matches U8; add the `unknown` display test |
| 9 Heading chunks, parent section | Stage 11, `knowledge_chunk.section_path` | English path covered |
| 10 Four coverage states | `:823-825` | Covered |
| 11 Citations and open-at-evidence | `:826-828` | Covered in UI batches B8/B9 |
| 12 Five U9 limits, empty injection, disable one workspace | `:759-785`, tests `:1162-1167` | Limit 2 not implementable on the named hooks |
| 12a Chat-model disclosure; prep stays local | `:782-785`, `:1161` | Covered |
| 13 Read `.ptah/scope-decisions.md` | `:793-806` | Covered; P1/P2 citations are wrong |
| 14 Precedence and origin conflict | `:808-821` | Covered; origin citation is wrong |
| 15 Standing vendor-default check | B7, D24 | Covered |
| 16 Interrupt and resume | `knowledge_stage_cursor`, `:724-726` | Covered |
| 17 Sync, stale commit, reconfirm | `:717-722`, B6a cron | Covered in prose; B6a write set includes the cron job |
| 18 Delete derived data, survive restart | `:77-79`, `:932-934`, `:1171` | Covered |
| 19 Documents do not expire | Separate tables, `:1156` | Covered |
| 19a Ingested text is data | Untrusted wrapper, `:1165` | Covered |
| 20 Measurement only | Eval runner `:983-988` | Covered |
| 21 CLI lane states the gap | `:830-832`, B6b | Covered |
| 22 Session memories unaffected | Isolation tests `:1157-1159` | Covered if extraction stays neutral |
| 23 Additive migration | CREATE-only `0104`, D17 test | Covered |

## Internal consistency

- Table count 12 = 5 core + 4 workflow + 3 registry is consistent inside the plan (`:7-8`, `:139-141`, `:561-566`). FTS is extra.
- Migration number `0104` matches the registered head `0103` at `migrations/index.ts:663-667`.
- Batch ids B0–B10, including B5a/B5b and B6a/B6b, match the build-order waves except B3 vs B5a (defect 6).
- Cross-references from the plan into `decisions.md` and `task-description.md` are wrong at the lines listed in defect 4.
- "Every batch is strictly file-disjoint" (`:1131`) holds for the listed write sets. B1 and B2 both touch `memory-curator` but different files, and they are marked not to run beside each other.

## Destructive operations

The plan does not schedule a rebuild of `memories` or `embedding_index_meta`. "Reversible isolation: Dropping the 12 new tables" (`:449`) is a recovery comment, not a migration step. Runtime `DROP TRIGGER` / `DROP TABLE` in `VectorIndexSchemaService.drain` (`:318`, `:333`) is existing vec maintenance and is not added to `0104`.
