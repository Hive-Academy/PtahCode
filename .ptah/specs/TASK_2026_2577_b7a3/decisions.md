# Decisions — TASK_2026_2577_b7a3

Every decision taken without the user is recorded here with its evidence. The user can overturn
any of them.

## D13 IS REFUTED. D15 REPLACES IT. Approved direction: a separate knowledge store.

The parent session rejected D13 and supplied four pieces of code evidence. I verified all four. All
four hold, and the exposure is **larger** than the parent estimated. D13 is withdrawn.

### The four claims, verified

| # | Claim | Verdict | What I read |
| --- | --- | --- | --- |
| 1 | `0002_memory.ts:16` has `CHECK (tier IN ('core','recall','archival'))` | **CONFIRMED, and no later migration removed it.** | The constraint is verbatim at `0002_memory.ts:16`. Every later migration that touches `memories` only adds a column: `0017_memory_schema_v2.ts:26-33` (eight columns), `0044_memory_lifecycle.ts:11`, `0048_memory_quarantine.ts:19-20`, `0088_memory_owner.ts:36`. There is **no table rebuild of `memories` anywhere in 103 migrations**. SQLite cannot drop a `CHECK` with `ALTER TABLE`, so a `knowledge` tier forces a full 12-step table rebuild that copies **every existing session memory row**. That is not additive and it touches the user's existing memories, so it violates U5 directly. |
| 2 | `0098_embedding_index_meta.ts:5` has `CHECK(kind IN ('memory','code'))` | **CONFIRMED, and there is more that D13 missed.** | Beyond the CHECK at `:5`, the table carries `UNIQUE(kind, provider_id, endpoint_id, model_id, dim, format_revision)` at `:15` and a partial unique index `embedding_local_owner ON embedding_index_meta(kind) WHERE provider_id = 'local' AND schema_state = 'ready'` at `:18-19`, with the comment "Only one space can own each fixed local table." So `kind` is a first-class namespace discriminator. A knowledge namespace needs `kind = 'knowledge'`, and D13 did not mention this constraint at all. |
| 3 | About 40 production statements on `memories` | **CONFIRMED and UNDERSTATED. The real number is 86.** | Counted with a grep for `FROM memories`, `INTO memories`, `UPDATE memories` and `JOIN memories`, excluding `*.spec.ts`: **74 statements in 17 files** inside `libs/backend/memory-curator/src`, plus **12 statements** in production code outside it. `memory.store.ts` alone holds 30. Each one that forgets a knowledge filter can delete a document or mix it into session memory. |
| 4 | `0013_code_symbols.ts:50` deletes `code:%` rows from `memories` | **CONFIRMED, and it is the strongest argument.** | `0013_code_symbols.ts:47-50` reads: "Drop legacy code-symbol rows from the memories table; ON DELETE CASCADE on memory_chunks.memory_id removes their chunks. Orphan rows in memory_chunks_vec (no FK) are harmless until rebuildIndex runs." then `DELETE FROM memories WHERE subject LIKE 'code:%'`. **The project already stored a second content type in `memories` and moved it out** to `code_symbols` with its own FTS table and its own vec table. The migration comment even records the orphan-vector hazard the move left behind. Repeating that pattern would repeat a mistake the repository has already paid for and reversed. |

### The comparison the parent asked for

| Axis | D13, knowledge tier inside `memories` | D15, separate knowledge tables |
| --- | --- | --- |
| **Migration safety** | **Unsafe.** A 12-step rebuild of `memories`, copying every session memory row, to relax one `CHECK`. No migration in the repository has ever done this. Violates U5. | **Safe.** Pure `CREATE TABLE`. Zero existing rows read or written. Fully additive. |
| **Existing statements needing a change** | **Up to 86**, across 29 or more production files, each needing an audit and most needing a new filter. Silent data loss is the failure mode of a missed one. | **Zero.** Isolation is structural, not a list of exemptions. |
| **Retrieval code to extract or duplicate** | **None.** This was D13's only real advantage. | **Real cost, and the honest weakness of D15.** The hybrid pipeline must be parameterized by table set or duplicated: `memory-search.service.ts:662` `bm25Search`, `:793` `vectorRows`, the RRF fusion, the rerank and the deadline budget. Mitigation: extract the ranking functions and reuse them at code level, keeping one implementation. Reuse the embedder, the reranker and the vector-table naming unchanged. |
| **Deletion of a source** | Must delete across `memories`, `memory_chunks`, the vec table and FTS with a knowledge predicate, while avoiding collision with three existing delete paths: `forget` (`memory.store.ts:1121`), `purgeBySubjectPattern` (`:1200`) and `deleteBySubjectPrefix` (`:1146`). | **One statement.** `DELETE FROM knowledge_source` with `ON DELETE CASCADE` down to document, chunk and link. This is the cleanest difference between the two options. |
| **Conflicts with tasks now editing the memory jobs** | **Seven tasks** are editing the exact jobs that would need the exemptions (`parity-inventory.md:685-693`). Every future memory-quality job is a new chance to forget the filter. | **None.** Those tasks never see a knowledge row. |

**Conclusion: the evidence does not favor D13. It refutes it.** Four of the five axes favor D15
decisively, and the one axis that favors D13 is addressed by extracting the ranking code rather than
by duplicating it.

| # | Decision | Taken at | Evidence | Alternative rejected |
| --- | --- | --- | --- | --- |
| D15 | **Separate knowledge tables**: `knowledge_source`, `knowledge_document`, `knowledge_chunk` and `knowledge_concept_link`, in the same SQLite database. Reuse the embedder, the reranker, the vector-table naming and the hybrid ranking **at code level**, by extracting the ranking functions so one implementation serves both. | Parent session direction, 2026-12-21, confirmed against the code by this session | The four verified claims and the five-axis comparison above. Decisive points: `memories` carries a `CHECK` that no migration has ever rebuilt, 86 production statements would each need a filter, and migration `0013_code_symbols.ts:47-50` is direct precedent that a second content type inside `memories` was tried and reversed. | D13, the knowledge tier inside `memories`. Rejected on migration safety and on blast radius. Its single advantage, free reuse of the retrieval pipeline, is recovered by extracting the ranking functions instead of duplicating them. |
| D16-REVISED | **APPROVED 2026-12-21, and it REVERSES the original D16 below. Knowledge gets its OWN index metadata table. Do NOT rebuild `embedding_index_meta`. The migration contains only `CREATE` statements.** New tables: `knowledge_index_meta` with its own `AUTOINCREMENT` `namespace_id` and its own partial unique index equivalent to `embedding_local_owner` (`0098:18-19`), plus `knowledge_index_jobs` and `knowledge_index_dirty` with foreign keys to it. | Approver direction, with feasibility verified by this session | The approver's reasoning: the rule is additive changes only, and the D16 invariant shows one renumbered `namespace_id` can orphan every memory and code vector. A small duplicated registry is a cheaper risk than that. **Feasibility verified, and there is NO blocking constraint.** Three tables carry a foreign key to `embedding_index_meta(namespace_id)`: `embedding_index_jobs:22`, `embedding_index_dirty:39` and `code_vector_keys:48`. Knowledge needs a parallel `jobs` and `dirty` table, both pure `CREATE`. **Knowledge needs no equivalent of `code_vector_keys`**, because that table exists only for hash-shared BYO code vectors, recorded at `vector-index-schema.service.ts:129-130` ("BYO code is shared by hash. Only removal of the final key releases the vector."); knowledge chunks belong to one source and take a per-row delete trigger instead. **The two `AUTOINCREMENT` sequences do collide on value** (knowledge 1 and memory 1 both exist), and that is safe **only because the vector base name differs per kind** at `handleFor:108`. **This makes D16a item 2 mandatory, not optional:** the binary ternary at `handleFor:107` must become an explicit per-kind base-name map, or knowledge is named `code_symbols_vec_1` and collides with code. One TypeScript change is required: `vector-index-schema.service.ts:55` reads `FROM embedding_index_meta`, so the metadata table name must be parameterized in that reader, following the `FTS_TABLE_BY_PARTITION_KIND` map pattern at `memory-search.service.ts:216-220`. Keep one reader; do not fork the service. | The narrow rebuild, which is the original D16 below. Rejected: it cannot be expressed with `CREATE` statements only, and its failure mode is orphaning every existing vector. **Unification of the two registries is recorded as a later option**, available once a rebuild can be proven safe. |
| D16-EXTRACTION | **The ranking extraction must be behavior-neutral, proven two ways.** | Approver direction | Extraction changes live memory search. Gate 1: **the existing memory search tests must pass with NO edits.** A test that needs editing proves the behavior changed and the extraction is wrong. Gate 2: **a comparison on a fixed data set showing the same results in the same ORDER**, not merely the same set. `memory-search.service.spec.ts:1022` already asserts SQL text, so an SQL-identity assertion is an established and cheap addition. | Asserting neutrality by inspection. Rejected: ranking order changes are invisible in a read. |
| D16 (superseded) | **The vector index `kind` constraint changes by a narrow rebuild of `embedding_index_meta` only.** That table holds namespace metadata, not user text. The rebuild must preserve every existing `namespace_id` value **exactly**. | This session | `0098_embedding_index_meta.ts:5` blocks `kind = 'knowledge'`. The table is small and holds no user content, so a rebuild is cheap. **Critical invariant, now verified directly:** `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts:108` builds the table name as `` `${base}_${namespaceId}${generation === 1 ? '' : '_g' + generation}` ``, so the vector table name literally embeds `namespaceId`, and `embedding_index_jobs.namespace_id` is a foreign key to the metadata table (`0098:22`). If a rebuild renumbers `namespace_id`, every existing vector table name breaks and every memory and code vector is orphaned. The migration must therefore copy `namespace_id` as an explicit value, never let `AUTOINCREMENT` reassign it, and recreate the `UNIQUE` constraint at `:15` and the partial index at `:18-19`. | A separate `knowledge_embedding_index_meta` table. Rejected because it duplicates the namespace registry and the "one local owner per kind" invariant, which would then need to hold across two tables. It stays the fallback if the rebuild cannot be proven safe. |
| D16a | **A third vector `kind` needs six code changes, not one, and two of them fail silently.** Verified by reading `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts` directly. Note the path: the file is in `persistence-sqlite`, not in `memory-curator` as earlier citations implied. | This session | **(1) Hard blocker:** `validSpace:57-59` reads `(kind === 'memory' \|\| kind === 'code')`, so a third kind throws `RangeError` from `lookup:149`, `ensure:390` and `resolveInSnapshot:186`. **(2) Silent and destructive:** `handleFor:107` reads `kind === 'memory' ? 'memory_chunks_vec' : 'code_symbols_vec'`, a binary ternary. A third kind falls to the `else` and is named `code_symbols_vec_<namespaceId>`, **colliding with the code symbol vector tables**, with no error. **(3) Silent orphan:** `needsDeleteTrigger:124-125` reads `kind === 'memory' \|\| providerId !== 'local'`, so knowledge on the local provider installs **no delete trigger** and a deleted knowledge chunk leaves its vector behind. That is the exact hazard `0013_code_symbols.ts:48-49` recorded. It breaks acceptance criterion 18. **(4)** `triggerSql:128-134` branches on `kind === 'code'` for the hash-shared `code_vector_keys` indirection; knowledge needs the memory shape. **(5)** `install:492-493` special-cases memory plus local. **(6)** `discardKeys:348` branches on `owner.kind === 'code'`. The `IndexKind` type must also admit the new value. | Relaxing only the migration CHECK. Rejected: it leaves items 2 and 3, both of which fail without an error. Items 2 and 3 are blocking defects and each needs a named regression test. **Note: all six sites are needed under either storage option, so they are not evidence for or against D15.** |
| D17 | **Prove the migration on a copy of a populated database.** | Parent session requirement | Required by U5. The test restores a populated database copy, runs the migration, restarts, and asserts that session memory rows, code symbol rows and every vector table are unchanged, including vector table names and row counts. This test gates the migration batch. | Asserting additivity by reading the SQL only. Rejected: the `namespace_id` hazard in D16 is invisible in a read and visible in a test. |

### Note: a superseded plan exists outside the repository

The first architecture lane finished writing before its stop took effect, so a 63 KB
`implementation-plan.md` built on the **refuted D13 direction** reached disk. Its summary states
"Use the memory search engine with a protected knowledge tier", which is exactly the design the
evidence refutes. It also refers to the private question set, which U3 and U7 exclude.

It is preserved, not deleted, at
`.ptah/tmp/TASK_2026_2577_b7a3-superseded/implementation-plan-d13-superseded.md`.
`.ptah/tmp/` is git-ignored (`.gitignore:226`) while `.ptah/specs/**` is force-included
(`.gitignore:116`), so the superseded work survives for reference without being published. **Do not
treat that file as the plan.** The approved plan is `implementation-plan.md` in this folder, written
against D15.

## USER DECISIONS — 2026-12-21. These override any text below that conflicts.

The user is away and **delegated plan approval to the parent session**
(`ad8d30e2-0834-40a2-b6ec-a35945816a92`). The same instructions are mirrored in `HANDOFF.md`,
section "STANDING INSTRUCTIONS FROM THE APPROVER". Carry them into every later session, subagent
and CLI lane.

| # | User decision | Replaces |
| --- | --- | --- |
| U1 | **Build version 1 and open a pull request. DO NOT MERGE.** The user tests the branch first. No force push. | Any earlier text that said no code before user approval. Code is now authorized **after the parent approves the plan**. |
| U2 | **Plan approval is delegated to the parent session, not the user.** Finish the plan and its independent review, then send the parent a summary covering the storage choice, the database changes, the version 1 scope and the risks. **Start implementation only after the parent approves.** | D3, which set the document gate approval mode to `user`. The mode is now `parent`. Gate 2 goes to the parent and waits. |
| U3 | **English sources only for now.** Skip Arabic documents. Add **no** multilingual model in version 1. Keep the embedding model a **per-namespace choice** so a multilingual model can be added later. | Pending user-reserved decision 2. It is **SETTLED**. The shipped `(kind, namespace_id, generation)` keying already gives the namespace choice at no cost (`vector-index-schema.service.ts:107-121`). |
| U4 | **Version 1 is small and complete end to end**, and is exactly this path: add one English Markdown or HTML folder and **one local repository**; prepare; review and exclude; store; turn the base on for a project; give one skill or decision step the right knowledge **with its source**; delete everything derived from a source. Move the rest to later phases. | Pending user-reserved decision 4. It is **SETTLED**. Out of version 1 by name: PDF, GitHub repositories, Arabic and every non-English source, any multilingual model, and the Arabic retrieval comparison. |
| U5 | **Session memories must not be affected.** **Stored documents must not expire** through the memory lifecycle. **Every database change must be additive.** | Strengthens the storage constraint. D13 was later refuted and replaced by D15; U5 is one of the reasons. Additive means new tables, new columns with defaults and new index entries only: no dropped column, no rewritten row, no destructive migration, no backfill that changes existing data. |
| U6 | **New Project version 1 merges separately, on branch `feat/new-project-guided-setup`.** Do not depend on its unmerged code. Use only its **decision record format** in `.ptah/scope-decisions.md`. | D8 stands, but the dependency is now format-only. More generally, build version 1 on what is merged into `main` today. |
| U7 | **Private pilot data, client names and home paths must not enter the public repository.** Use **synthetic fixtures**. | Widens the earlier privacy rule. It now covers **home paths** and **client names**, not only the pilot content. |

### U8, U9 and U10 — 2026-12-21. These CLOSE the three remaining open decisions.

| # | Decision | Closes | Consequence |
| --- | --- | --- | --- |
| U8 | **Preparation and embedding are local only in version 1. No source text goes to a hosted embedding provider.** The local embedder is allowed. **If a preparation step needs a model, leave it out of version 1 or let the user confirm it manually.** Retrieved passages **do** reach the chat model the user selected, and this must be disclosed plainly when the user turns knowledge on for a project. | Pending user-reserved decision 3. **SETTLED.** | **This reshapes the pipeline.** The three stages that need a model to judge are classification, concept-to-code link confirmation, and claim comparison for `agreement`. None may call a hosted model in version 1. Each becomes deterministic, a manual user confirmation, or a later phase. Version 1 therefore runs on deterministic extraction plus local embedding plus user judgment, which makes it smaller and removes the cost-estimate screen from the critical path. |
| U9 | **Host-injected knowledge is ALLOWED in version 1**, under five hard limits: only for a project where the user turned the base on; only at a named decision step; within a fixed token limit; marked as untrusted reference data with its source; and the user can see what was used. **Add nothing when no passage is relevant enough.** The agent can also search by itself. | Pending user-reserved decision 5. **SETTLED.** | Acceptance criterion 12 now has ONE path, not two, so the dual pass condition written for it can collapse to the injection path plus the agent-search path. The "add nothing" rule is the honest "neither" answer from the coverage table. The token limit must respect the first-call context cap of `TASK_2026_2519_67d3`. The untrusted-data marking is also the defense for criterion 19a. |
| U10 | **Remove home paths and pilot paths before the first commit. Keep NONE in any committed file.** Originals may live only in a git-ignored folder. **Before each push, search the full diff for home paths, client names, private repository names and pilot content, including screenshots and logs.** | Extends U7 into a repeatable pre-push step. | The pre-push scan becomes a required delivery step, not a one-time cleanup. |

**No user-reserved decisions remain open.** All five original pending decisions are now closed: 1 by
D15, 2 by U3, 3 by U8, 4 by U4, and 5 by U9.

### Delivery sequence required after implementation

Run these in order and report the result of each. Reported by the coordinating session only.

1. Focused checks.
2. Independent review, by a model family that did not write the code.
3. Electron visual check, **in both themes**.
4. **Privacy scan of the full diff** for home paths, client names, private repository names and pilot
   content, including screenshots and logs. Required by U10 **before every push**, not once.
5. Open the pull request.
6. Drive CI to green.
7. Address **every** comment from CodeRabbit or the Ptah review.
8. Report **"READY FOR USER TEST"** with short test steps.

**Do not merge. No force push.**

### U7 and U10 privacy scrub — DONE, 2026-12-21

Thirteen absolute paths in six committed documents were scrubbed. The folder `.ptah/specs/**` is
committed (`.gitignore:116`), so those paths would have been published.

| Original | Replaced with | Count |
| --- | --- | --- |
| This task's worktree path | `<worktree>` | 6 |
| The document pilot worktree path | `<document-pilot-worktree>` | 2 |
| The code pilot worktree path | `<code-pilot-worktree>` | 2 |
| A local agent transcript path under the user's home directory | `<local agent transcript, outside the repository>` | 1 |
| Remaining bare home directory | `<home>` | 2 |

Files changed: `context.md`, `decisions.md`, `HANDOFF.md`, `parity-inventory.md`,
`research-notes-partial.md`, `subagent-handoff-software-architect-7c674997.md`.
**Verified: zero occurrences of the home directory remain in any committed task document.**

The unscrubbed originals are preserved only in the git-ignored folder
`.ptah/tmp/TASK_2026_2577_b7a3-superseded/originals-with-paths/`, as U10 permits.

**Wider U10 scan of the committed task documents.** Searched for pilot data references. The
remaining hits are safe and were kept deliberately: "NotebookLM export" names a vendor product and a
source type, not private content; `eval-questions.jsonl` appears only as a file name and only beside
its own instruction never to copy it into the repository; and one row of `parity-inventory.md`
references an existing Ptah task about browser attach for such an export. **No client name, no
private repository name, no document title and no question text appears in any committed document.**

**This scan repeats before every push, not once.** See the delivery sequence above.

### Convention for later sessions

Write no absolute path into a committed document. Use a repository-relative path, or one of the
placeholders above. A session that needs the real path reads it from its own environment.

| # | Decision | Taken at | Evidence | Alternative rejected |
| --- | --- | --- | --- | --- |
| D1 | Task type `FEATURE`, depth `Full` | Pre-flight, ladder step 1 | `ptah_route_decide` returned `taskType: null` and `depth: null` with `fallbackCause: low-confidence`. Its model proposal was `RESEARCH` at 0.306 and `Full` at 0.063, both under the 0.5 threshold. The skill table rule "implement, add, create, build" applies, and the request is a feature design with a later build. | `RESEARCH`. Rejected because the run produces a task description and an implementation plan for a shipping feature, not a standing answer. The research phase stays inside the FEATURE flow. |
| D2 | CLI lanes `enabled` | Gate 0.1 | `ptah_memory_search` returned no execution preference. `ptah_agent_list` shows `codex` installed with confirmed room and `grok`, `claude`, `antigravity` installed. The skill's no-preference default is `enabled` when a capable lane is spawnable. | `disabled`. Rejected because capable lanes exist and parallel document work is cheaper in a lane. |
| D3 | Document gate approval mode `user`, not `lane-review` | Gate 0.1 | The task goal states "then stop for user approval" and "No product code ... before the user approves". A current explicit instruction wins over the lane default. | `lane-review`. Rejected because the user asked to see the plan. |
| D4 | `p2-inventory` runs as the `software-architect` subagent, not the routed `research` subagent | Gate 0.1 | The routing card chose `Agent` with `subagent_type: research` for both research phases. The inventory needs architectural judgement about schema reuse and library boundaries, which is the `software-architect` discipline in `references/agent-catalog.md`. The executor family (claude) and the tool set are the same, so the review family exclusion is unaffected. | Keeping `researcher-expert` for the inventory. Rejected because the deliverable is a parity inventory with reuse verdicts, not a cited literature answer. |
| D5 | `design` phase and Gate 1.7 deferred to after the user approves the plan | Pre-flight | The feature adds renderer surfaces, so the orchestration skill requires `design` -> prototype -> cross-side `document-review` -> Gate 1.7 before implementation. The user asked for a research-backed task description and an implementation plan only. A prototype for an unapproved feature spends budget on a surface that may change. | Running `design` now. Rejected on cost. The implementation plan names Gate 1.7 as the first step of the build, so the gate is not skipped. |
| D6 | No `parity-inventory.md` of an old surface is needed for a removal, but the file name is reused for the codebase inventory | Pre-flight | The feature adds surfaces and does not replace, consolidate or rebuild an existing one, so the removal-protection use of `parity-inventory.md` does not apply. The inventory still needs a capability table with reuse verdicts. | A separate `codebase-inventory.md`. Rejected to keep the task folder in the shape the continuation rules expect. |

| D7 | Four binding values (`neutral`, `class-bound`, `vendor-specific`, `mixed`) plus a `vendorClass` field, and the class is decided before the product | User requirement, ladder step 3 | The user's own example: a payment processor and a merchant of record differ in tax, refunds, chargeback liability and webhook events. A merchant-of-record rule is not specific to one product, so three values label it `neutral` and it leaks into a processor design. | Three values plus a free-text caveat field. Rejected because a caveat in prose is not machine-readable, so retrieval cannot filter on it. **User accepted this on 2026-12-21.** |
| D8 | Design against the existing `.ptah/scope-decisions.md`. Do not create a second decision record. | User instruction, ladder step 3 | `plugins/ptah-nx-saas/commands/init-saas.md:31` and `.../references/stage-a-workflow.md:38` write the file into the generated project during Stage A discovery. `.../stage-a-workflow.md:94` and `plugins/ptah-dotnet/skills/dotnet-solution-initializer/SKILL.md:114` make it a required Stage A output. The New Project session extends it with the record fields. | A Ptah-owned decision store in the memory database. Rejected by the user. It would also duplicate a file that is already committed with the project. |
| D9 | The machine-readable part of the record is a structured block inside the same Markdown file, not a second file | Ladder step 1 | `.../stage-a-workflow.md:58` already requires `.ptah/roadmap.md` to "match the schema exactly so Stage B sessions can parse it", so a parsable Markdown artifact in `.ptah/` is an established pattern. One file keeps the human rationale and the queryable rows together. | A sidecar JSON file. Rejected because two files drift, and the user reads and edits the Markdown. |
| D10 | A capability absent from the record is treated as `open` | Ladder step 1 | The record is written progressively during Stage A discovery (`.../stage-a-workflow.md:38`), so a partial record is the normal state during the New Project flow. Treating absence as `open` makes the partial state safe by default: vendor-specific guidance stays withheld until something is recorded. | Treating absence as "no constraint". Rejected because it makes the unconfigured case the unsafe case. |
| D11 | Capability taxonomy for version 1 is the fixed Stage A discovery question list | Ladder step 1, user instruction to keep it small and fixed | `.../stage-a-workflow.md:21-36` already asks a fixed, small set of questions, and each is a capability: frontend framework, API framework, database and ORM, authentication, tenancy model, billing model, compliance, inbound integrations, deployment target. The list is already asked and already recorded. | A general taxonomy borrowed from a cloud service catalog or the CNCF landscape. Rejected for version 1: it is large, it is not tied to any question the flow asks, and an unasked capability cannot have a decision state. |
| D12 | An ingested document that matches no known capability gets `capability: unclassified` | Ladder step 1 | It must stay retrievable by text, but it cannot take part in decision-state filtering without a capability to filter on. Dropping it would lose content; inventing a capability name would grow the taxonomy one name per document, which D11 rejects. | Auto-creating a capability name per document. Rejected: that turns the field back into free text. |

| D13 | Storage: keep knowledge text in `memories` and `memory_chunks` under a new `tier: 'knowledge'`, add side tables for everything the row cannot hold, and exempt the tier from the four jobs that would degrade it. Do not build a second retrieval engine. | Continuation session, from the inventory evidence | A complete hybrid retrieval stack exists and is the thing most expensive to rebuild: `memories` + `memory_chunks` + FTS5 + per-namespace sqlite-vec tables + RRF fusion + a local reranker + a deadline budget + a read-only search worker (`parity-inventory.md:10-12`). Vector tables are already keyed by `(kind, namespace_id, generation)` (`vector-index-schema.service.ts:107-121`), so `kind = 'knowledge'` is a shipped mechanism that lets the knowledge namespace carry its own embedding model. The memory row has no column for source path, content hash, source revision, language, section anchor, offset, capability or binding (`memory.store.ts:606-661`), and the last metadata consumer had to hide a hash in an HTML comment inside `content` (`memory-writer.adapter.ts:5-9`); so the new fields go in side tables keyed by chunk id, not as new columns on `memories`. The concept card needs persisted, directed, typed links, and `memory-graph.ts` has none (`:372-419`, `:219-240`, `:141-150`), so a new link table is required under any option. One named tier value then serves as the single filter for every exemption, matching the `tier <> 'core'` guard three of the four jobs already carry (`memory-lifecycle.store.ts:12-22, 50-58`). | **(a) A fully separate knowledge store.** Rejected as the primary route: it would duplicate the ~400-line hybrid pipeline at `memory-search.service.ts:474-872`, and the agent tool, the RPC surface and the reranker with it. Its real advantage is isolation from seven other tasks that are editing the memory-quality jobs right now, and that advantage is genuine; see the risk below. **(b) Store documents as ordinary unpinned `recall` memories.** Refuted by evidence, not by judgement: the lifecycle job archives an unused `recall` row after 30 days and hard-deletes it after 60, with a 25,000-row cap per workspace (`memory-lifecycle-config.ts:12-17`), and the live database already held 26,706 rows (`0049_memory_sediment_quarantine.ts:6`). **(c) Pin every document row.** Rejected: pinning does not stop the curator subject merge, which filters only on workspace, subject and quarantine (`memory.store.ts:939-944`) and would append session text into a document memory. |

> **D13 BELOW IS SUPERSEDED BY D15. It is kept only as the evidence trail.** Do not design against
> it. The retention findings in the correction below remain true and are still useful, because they
> show that the retention job was never the main hazard. The main hazards are the `CHECK` constraint
> on `memories.tier` and the 86 production statements. See the section "D13 IS REFUTED" at the top.

**Correction to D13, verified in this session by reading the retention SQL directly.** The earlier
estimate of "four predicate edits" was wrong, and the true number is smaller. I read all eight
statements in `libs/backend/memory-curator/src/lib/retention/memory-lifecycle.store.ts:12-71`. Every
one of them selects on `tier`, and the selection is positive, not negative:

- `ARCHIVE_SELECT_SQL:18-22` and `ARCHIVE_COUNT_SQL:63-66` select `tier = 'recall'` only. A row in a
  new tier is never archived.
- `DELETE_ARCHIVED_SELECT_SQL:12-16`, `DELETE_COUNT_SQL:68-71` and `EVICT_ARCHIVAL_SELECT_SQL:37-42`
  select `tier = 'archival'` only. A row that is never archived is never hard-deleted.
- `EVICT_RECALL_SELECT_SQL:44-48` selects `tier = 'recall'` only.
- `DELETE_CHUNKS_SQL:50-54` and `DELETE_MEMORIES_SQL:56-58` act only on ids the statements above
  already chose.
- **`OVER_CAP_SQL:28-35` is the single exception.** It uses `m.tier <> 'core'`, so a row in a new
  tier is counted toward the 25,000-row cap and is evictable.

So the retention exemption is **one predicate**: change `OVER_CAP_SQL:31` from `m.tier <> 'core'` to
exclude the knowledge tier as well. The archive and delete paths are already safe by construction.

A second verified fact makes the cap less dangerous than it looked. `OVER_CAP_SQL:34` groups by
`m.workspace_root`, and `EVICT_ARCHIVAL_SELECT_SQL:38` and `EVICT_RECALL_SELECT_SQL:45` match it with
`m.workspace_root IS @ws`. SQLite groups NULL as its own group and `IS` matches NULL, so a
workspace-free knowledge base forms its own cap group. Knowledge rows would therefore never evict a
project's session memories, and a project's session memories would never evict knowledge.

The risk that remains, and the user should see it: the curator subject merge still has **no** tier,
type or source filter (`memory.store.ts:916-974`, predicate at `:939-944`), and pinning does not stop
it, so its exemption is a genuinely new predicate. The planned near-duplicate merge job
(`TASK_2026_577_cbfb`) and the sediment classifier (`TASK_2026_568_3933`) are not built yet, so for
those the requirement is a written constraint on their tasks rather than an edit now. Every exemption
needs a regression test, because the failure mode is silent deletion of the user's documents.

One real cost of a new tier value: `MemoryTier` is a closed union at `memory.types.ts:28` and
`MemoryTierWire` is its closed wire twin at `rpc-memory.types.ts:10`. Widening it reaches
`MemoryStore.stats` (`memory.store.ts:1424` builds a `Record<MemoryTier, number>`), the memory graph
filters (`memory-graph.ts:56, 126`) and the graph filter rail in the renderer. The plan must weigh a
new tier value against reusing an existing exemption marker, and must state its choice.

| D14 | Scope: a knowledge base is stored workspace-free and retrieved with the existing `null` scope. No new partition mechanism is needed. | Continuation session, verified by reading the service | `MemorySearchService` documents and tests a **tri-state** `workspaceRoot`: *"a non-empty string scopes to that workspace, `null` scopes to memories with no workspace, and `undefined`/`''` searches every workspace"* (`memory-search.service.ts:464-468`). Tests hold the behavior: `memory-search.service.spec.ts:1026` ("omits workspaceRoot param when not provided (global search)"), `:1069` ("null scope filters `m.workspace_root IS NULL` and binds no workspace param"), `:1082` ("`''` scope is unscoped"), and `:1108` and `:1153` prove the three scopes keep separate cache entries and separate partition revisions. This answers open question 2 with a shipped, tested mechanism: knowledge rows carry `workspace_root = NULL`, and the New Project flow, which has no workspace at all, reads them with the `null` scope. | Inventing a cross-workspace scope, or routing knowledge through the corpus layer. The corpus layer is rejected on evidence: priming requires a workspace root (`knowledge-agent.service.ts:99-104`), which is exactly the case the New Project flow does not have. |

D14 is closed on the write side as well: `MemoryInsert.workspaceRoot` is already `?: string | null`
(`memory.types.ts:81`) and `Memory.workspaceRoot` is already `string | null` (`:34`). A workspace-free
knowledge row therefore needs no schema change and no type change to be written or to be read.

Verified while reviewing the user interface question: the user-visible name "Knowledge boards" is
**already taken**. It is the corpus tab label at `memory-curator-tab.component.ts:235`, and
`corpus-list.component.ts:66-68` describes it as "Named, primeable bundles of memories". A knowledge
base is not a corpus, so the plan must choose a different user-visible name and must say how the two
surfaces relate, because the user sees both in the same memory tab.

## Pending user-reserved decisions

These go to the user at Gate 2. They are scope intent, privacy or cost decisions, so no agent may
settle them.

1. Storage model: extend the memory store or add a knowledge store. **D13 is the recommendation with
   its evidence. The decision still belongs to the user.**
2. Whether to change the embedding model for multilingual (Arabic) retrieval, and the re-embed cost
   that follows.
3. Whether any text may go to a hosted embedding provider or a hosted model during preparation.
4. Scope of the first version, and which later phases are cut.
5. Whether host-injected context may be added to a turn without the agent asking for it.
## Accepted by the parent session, to be confirmed with the plan

These are provisional design choices, not user decisions. The parent session accepted them because
they are reversible labels in private pilot data. The user confirms them when the plan is approved.
Both were sent to the pilot sessions on 2026-12-21.

| # | Decision | Detail |
| --- | --- | --- |
| P1 (was pending 6) | `binding: class-bound` stays. A `classes` field holds named dimensions. | Version 1 dimension list, fixed: `vendorClass`, `deploymentModel`, `runtimeCount`, `tenancyModel`. **Rule for growth: add a dimension only when at least two real items need it.** |
| P2 (was pending 7) | Agreement values are `agree`, `context-dependent`, `conflict`, `unknown`, with a `conditions` field. | **`conditions` is required for `context-dependent` and optional otherwise**, so labeling stays cheap. |

Note on P1: `tenancyModel` is also a Stage A capability (`stage-a-workflow.md:27`). It is therefore
both a decision the user makes and a dimension that binds knowledge. The plan must state how one
name serves both roles without the two drifting apart.

Note on P2: the asymmetric requirement is deliberate. Requiring `conditions` everywhere would make
every `agree` label cost a sentence of writing, which is the cost that stops a pilot from finishing.

## PLAN VERIFICATION AGAINST THE FOUR FIXES — 2026-12-21

`implementation-plan.md` reached 102,200 bytes (1,272 lines) after the lane resume. The coordinating
session checked the file on disk, not the lane completion signal, because four earlier signals
reported stale byte counts.

| Check | Required | Measured | Verdict |
| --- | --- | --- | --- |
| Rebuild markers (`embedding_index_meta_new`, `sqlite_sequence`) | 0 | 0 | PASS |
| `ALTER TABLE` or `DROP TABLE` | 0 | 0 | PASS |
| Widened tier CHECK constraint | 0 | 0 | PASS |
| `knowledge_index_meta` / `_jobs` / `_dirty` present | > 0 | 13 / 2 / 3 | PASS |
| `knowledge_model_cache` cut under U8 | cut | 4 mentions, all stating it is cut | PASS |
| U8 local-only wording | > 0 | 7 | PASS |
| U9 token limit and untrusted marking | > 0 | 4 and 1 | PASS |
| Behavior-neutral extraction (D16-EXTRACTION) | > 0 | 1 | PASS |
| Absolute home paths | 0 | 0 real (one match is the source directory `libs/frontend/onboarding/src/lib/home/**`) | PASS |

Table inventory is 12 new data and registry tables, in three groups. Five core tables:
`knowledge_source`, `knowledge_document`, `knowledge_chunk`, `knowledge_concept`,
`knowledge_concept_link`. Four workflow tables: `knowledge_base`, `knowledge_project_binding`,
`knowledge_review_decision`, `knowledge_stage_cursor`. Three index-registry tables:
`knowledge_index_meta`, `knowledge_index_jobs`, `knowledge_index_dirty`. The requested
`knowledge_concept` node is present.

Correction to an earlier count in this file: a first version of this paragraph counted
`knowledge_chunk_fts` inside the 12 and left out `knowledge_base`. The plan's grouping above is
authoritative. The FTS5 virtual table, its three triggers and the per-namespace
`knowledge_chunks_vec_*` tables are excluded from the count because they are derived data that a
rebuild recreates from the source rows.

The D17 gate test (`0104_knowledge_migration.populated.spec.ts`, plan lines 451-472) asserts the
`namespace_id = 1` coexistence invariant directly in assertion 4: registering a `kind = 'knowledge'`
namespace that receives `namespace_id = 1` must create `knowledge_chunks_vec_1` and must neither
create nor rename any `code_symbols_vec_*` or `memory_chunks_vec_*` table. This proves the invariant
instead of assuming it.

## U11 — DEFERRED PHASE: pre-workspace knowledge binding. Approved 2026-12-21.

**Decision (Option A, approved by the orchestrator).** Version 1 requires an open workspace before a
user can turn a knowledge base on for a project. Version 1 **must not edit**
`harness-chat-launcher.service.ts:92` (which throws `Open a workspace before starting a new
project.`) and **must not edit** the `getWorkspaceRoot()` read in `harness-rpc.handlers.ts:1076`.

**Why deferred, not dropped.** Both checks sit on the shared New Project launch path used by every
project, not only by knowledge. Editing them to serve one version 1 feature puts a shared path at
risk for a benefit that U4's seven-step path does not need. The seven-step path works end to end
with a workspace open.

**The binding-transfer problem, written down for the later phase.** A future phase that allows a
user to choose a knowledge base BEFORE the project folder exists must answer all of the following.
This is the reason the work is a phase and not a small edit:

1. **Where does the binding live before a workspace root exists?** `knowledge_project_binding` is
   keyed on a workspace root. With no folder, there is no key. A pre-workspace binding needs its own
   identity, for example the New Project session id, and a rule for how long it survives.
2. **How does the binding transfer when the folder IS created?** The session-scoped row must be
   rewritten to the new workspace root exactly once, atomically, and must not leave a duplicate
   binding behind if the user abandons the flow or creates a different folder than planned.
3. **What happens when the user never creates a folder?** The orphaned pre-workspace binding needs a
   cleanup owner, or it accumulates.
4. **What happens when the user creates two projects from one session?** The transfer rule must say
   which project inherits the binding, or require a fresh choice.
5. **Does the U8 disclosure follow the transfer?** `disclosure_ack_at` is recorded per binding. A
   transferred binding must carry its acknowledgment, or the user must acknowledge again.

Until a phase answers these, the honest behavior is to require the workspace first.

**Scope note.** U11 does NOT remove the `workspace_root NULL` column on a knowledge base. A base
still belongs to no single workspace, so one base can serve many projects. U11 defers only the
binding of a base before any workspace exists.

## PLAN REVIEW OUTCOME — 2026-12-21

Verdict **REVISE**, 7 blocking defects (`implementation-plan-review.md`). The coordinating session
verified the most consequential defects against the code before acting. **All seven are real.**

| # | Defect | Status |
| --- | --- | --- |
| 1 | Host injection wired to first-turn `buildInitialQueryContext`, so it cannot fire at a later-turn Stage A decision step. No decision-step detector named. | **FIXED with option 1, after option 2 was investigated and REJECTED on evidence.** See the U9 note below. |
| 2 | Workspace-free New Project blocked by `harness-chat-launcher.service.ts:92` (verified throw) and `harness-rpc.handlers.ts:1076`. | **OPEN — needs the approver's scope decision.** Recommended: drop workspace-free enablement from version 1. |
| 3 | Widening `IndexKind` leaves binary branches that treat every non-memory kind as code. | **FIXED, and the exposure was wider than the review reported.** Added `memory-vector-backfill.ts:39,67`, `memory-search.service.ts:739`, `memory-graph.ts:328`. Full inventory added, split into fail-open (mislabels knowledge as code; blocking) and fail-closed (knowledge silently returns nothing). Files assigned to B1 and B2 with a required regression. |
| 4 | Seven wrong citations on binding documents. | **FIXED, and the defect class removed.** All 14 line-number citations to `decisions.md` and `task-description.md` converted to decision ids and section names. Root cause was this session's own appends shifting line numbers under a citing document. |
| 5 | `ipc-bridge.ts:87` described as an IPC allow-list. | **FIXED.** Verified: line 87 is inside `BATCHABLE_STREAM_TYPES` (`:80-89`), which `extractStreamEvent:369` reads only to decide batching. It authorizes nothing. Corrected in all three places. |
| 6 | Batch B3 writes fixtures into a library that B5a creates. | **FIXED.** The library skeleton moved from B5a to B3, keeping write sets disjoint. |
| 7 | `scoped-vector-search.ts` cited as already having `expectedKind`. | **FIXED.** Verified: `:73` hardcodes `'memory'`, `:86` is `handle.kind !== 'memory'`, no such parameter exists. Rewritten as the required change with the `'memory'` default that keeps D16-EXTRACTION. |

### D1 resolution — option 1, and why option 2 was rejected

The approver ordered three options. Option 1 is used. Option 2 was investigated first and does not
work, so the evidence is recorded here to stop anyone rebuilding it.

**Option 1 (USED): an existing per-turn hook with a relevance gate on the user message.** The
approver pointed at `surfaceHookGuidance()`, and that was the right place to look. The pattern is
already in the same handler: `surfaceHookGuidance(prompt)` (`ptah-ui-hint.ts:100-103`) inspects the
current user message through `routeSurfaceRequest` and returns guidance or `null`. The handler calls
it at `user-prompt-submit-hook-handler.ts:121` and composes the result at `:123-125` with
`[pointer, reminder, surface].filter(Boolean).join('\n\n')`. `KnowledgePromptInjector` becomes a
fourth element of that composition, which gives "at most one injection per turn" structurally.

**Option 2 (REJECTED): a Stage A step marker.** No reliable marker exists.

- `.ptah/scope-decisions.md` appears **only** in skill Markdown under `plugins/**`. No TypeScript in
  `libs/` or `apps/` reads or writes it, so there is no host parser to gate on.
- The skill records **answers, not pending questions**: "Record answers in
  `.ptah/scope-decisions.md` (one section per question, with the chosen value and a one-sentence
  rationale)" (`stage-a-workflow.md:38`). The row appears only AFTER the user answers, so nothing
  exists to detect at the moment the question is asked.
- The format defines no `open` / `proposed` / `accepted` status field.
- U6 forbids adding a marker to the skill in this branch.

An earlier draft of the plan gated on a `.ptah/scope-decisions.md` row at status `open` or
`proposed`. That design was wrong and has been removed.

**U9 limit 2, stated honestly, not on paper.** "Only at a named decision step" is implemented in
version 1 as: the base is enabled for the project, AND the user message is topically relevant to
`tenancy-model`, `authentication` or `billing-model`, AND a passage clears the score threshold, AND
at most one block is injected per turn, AND a card already injected in this session is not repeated.
This is a **relevance gate, not a transcript step marker**. It is narrower than per-turn injection
and wider than a true step gate. A real step marker is deferred with U11. This is case 1 of the
approver's list, not case 3, so version 1 keeps host injection; U9 is met as the approver defined
option 1, with limit 2 implemented as described here rather than as a literal step detector.

## D1 FINAL DESIGN — `PreToolUse` on `AskUserQuestion`. Recorded 2026-12-21.

The focused re-review (`d1-d3-rereview.md`, grok, verdict REVISE) refuted the second D1 design. The
coordinating session verified every claim before accepting it. **The third design is the final one,
and it is better than both predecessors.**

**The decisive fact.** Stage A asks every choice question through the `AskUserQuestion` TOOL, never
as prose (`stage-a-workflow.md:5`). The user's answer returns as a tool result, not as a new user
prompt. So `UserPromptSubmit` never fires at the moment the skill asks a decision question.

**The seam that works.** `PreToolUseHookSpecificOutput` carries `additionalContext?: string`
(`node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts:2962-2969`). A `PreToolUse` matcher on
`tool_name === 'AskUserQuestion'` therefore fires exactly at the named decision step AND can inject.

**This makes U9 limit 2 literally true, not approximated.** The `AskUserQuestion` call IS the named
decision step. The previous design could only gate on topic relevance of a user's typed message.

**Three rejected designs, recorded so nobody rebuilds them:**

| # | Design | Why it fails |
| --- | --- | --- |
| 1 | Rank 1 `buildInitialQueryContext` | First turn only (`context.md:620`). Stage A questions come later. |
| 2 | Rank 3 `UserPromptSubmit` + relevance gate on the user message | Stage A asks via `AskUserQuestion`; the answer returns as a tool result, so the hook does not run when the skill asks. A relevance gate catches only a user who happens to type about tenancy. |
| 3 | `UserPromptSubmitCallbackRegistry` as the delivery path | Callbacks return `void \| Promise<void>` over an `EventEmitter` (`callback-registry.base.ts:4-6,12-15`) and the handler ignores the return. A subscriber CANNOT contribute `additionalContext`. Notify-only. |

**Secondary path retained.** `stage-a-workflow.md:5` says the skill falls back to plain text when
`AskUserQuestion` is unavailable. For that case the same injector is composed into the existing
`[pointer, reminder, surface]` join (`user-prompt-submit-hook-handler.ts:123-125`). One injector,
one token budget, so a turn never gets two blocks.

**Two traps the review caught, now avoided.** The injector must NOT sit behind the `ptahUiHint`
gate (`:120-122`), which would silently disable it whenever the UI hint is off. And main-thread
composition is skipped for subagent prompts (`:99-101`), so a subagent gets knowledge only through
`ptah_knowledge_search`; version 1 accepts that and criterion 21 covers the CLI-lane case.

**Remaining honest caveat.** The match is made on question content in `tool_input` against
`KNOWLEDGE_DECISION_AREAS`, because the skill declares no machine-readable id. A reworded question
could be missed. The failure direction is safe: a miss injects nothing rather than the wrong thing.

## U13 — de-duplication, and the wizard-record follow-up. Approved 2026-12-21.

**U13a, de-duplication (binding on BOTH injection paths).** A passage is injected at most ONCE per
session per decision area, unless the user's topic changes. The per-turn token cap applies
independently and de-duplication never relaxes it. State is a per-session set keyed by
`(decisionArea, passageId)`. "Topic changes" means the matched decision area changes.

Approver's named test, which must exist: **two consecutive messages on the same topic produce ONE
injection, not two.** Plus: two `AskUserQuestion` calls in one area produce one injection; a
different area in the same session injects normally; the token cap still holds where injection does
occur.

This matters most on the secondary `UserPromptSubmit` path, which runs on every user message.

**U13b, FOLLOW-UP ONLY, explicitly NOT version 1 scope.** The wizard v2 record will add a status
field. When `feat/new-project-guided-setup` merges, a follow-up may add the decision record as a
SECOND gate signal, read through the single `scope-decisions.adapter.ts` (U12). Version 1 ships
without it. Do not implement this now, and do not let it re-enter version 1 scope.

**Note on a crossed message.** The approver accepted the message-relevance gate and asked for
de-duplication on it. The relevance gate was refuted by the focused re-review in the meantime and
replaced by the `AskUserQuestion` gate (see "D1 FINAL DESIGN"). The de-duplication requirement is
preserved and now binds both paths, so the instruction is satisfied in a stronger form than it was
written for.

## D1 DELIVERY RISK — spike before feature code. Recorded 2026-12-21.

`PreToolUse` hooks are wired in this repository and receive `tool_name` and `tool_input`
(`subagent-budget-hooks.ts`, `subagent-budget-hooks.spec.ts:53,81,100`,
`command-center-tools.ts:46-69`), and `sdk.d.ts:2962-2969` declares `additionalContext` on
`PreToolUseHookSpecificOutput`.

**Residual risk: no code in this repository returns `additionalContext` from a `PreToolUse` branch.**
Every in-repo return of that field is on `PostToolUse` (`subagent-budget-hooks.ts:96-100`) or
`UserPromptSubmit` (`user-prompt-submit-hook-handler.ts:123-125`). The runtime may accept the field
on `PreToolUse` and ignore it.

**Mitigation, which removes the risk without another design round.** Batch B6b opens with a small
delivery spike: a minimal `PreToolUse` matcher on `AskUserQuestion` returning a fixed marker, run in
one Electron session to confirm the marker reaches the model. It picks between:

- **Primary:** `PreToolUse` on `AskUserQuestion`, if the marker arrives.
- **Fallback:** `PostToolUse` on `AskUserQuestion`, which HAS in-repo precedent and is therefore
  known to work. It fires after the user answers but before the agent acts on the answer, so the
  knowledge still reaches the decision, and retrieval can then filter on the chosen value.

Both gate on the same `AskUserQuestion` call, so U9 limit 2 holds either way. No feature code starts
before the spike picks a path.

## D3 — second re-grep found a missed site. Recorded 2026-12-21.

The re-review found a production fail-open site the first inventory MISSED:
`providers/workspace-vector-targets.ts:50-58`. `const root = kind === 'memory' ? (SELECT
workspace_root FROM memories WHERE id=?) : memoryIdOrCodeRoot;` A `'knowledge'` kind takes the
`else` branch and is treated as a code root. Verified directly. Now in group 1.

Three further corrections, all verified:

1. **The regression passed vacuously.** Group 2's literal lists (`reembed-coordinator.ts:460,517`,
   `workspace-vector-targets.ts:431`) never pass `'knowledge'` into the functions, so an end-to-end
   test proves only that the coordinator "did not see" knowledge while every group 1 site stays
   fail-open. The regression is now two parts, with part 2 calling each group 1 function DIRECTLY
   with `'knowledge'` and asserting throw, empty, or a knowledge-only table name.
2. **The group label was wrong.** Not every group 1 site mislabels knowledge as code. Some send it
   down the MEMORY path (`workspace-vector-targets.ts:118,130,166,203,274`), some down the CODE path
   (`vector-coverage.ts:33,83,90,93`), and one skips code hashing
   (`reembed-coordinator.ts:608`). The table now states the direction per row.
3. **`search-worker-host-calls.ts:199` is not an `IndexKind` site.** It tests
   `SearchWorkerQuery.kind` (`'memory' | 'symbols' | ...`). Widening `IndexKind` does not change it.
   It has been removed from group 1 with the correction recorded.

Path correction: the file is `libs/backend/memory-curator/src/lib/providers/workspace-vector-targets.ts`
(the `providers/` segment was missing), and `:63` tests `kind`, not `handle.kind`.

### U12 — decision record format v2. Recorded 2026-12-21.

The New Project wizard branch changed `.ptah/scope-decisions.md`. Reported by the approver:

- The decisions live in **ONE named fenced block** (` ```tech-decisions `).
- Validation is `z.strictObject`.
- There is a **size cap**, and a **warning when the block count is not exactly one**.
- It is **NOT** a `<details>` JSON block.
- Exact **ids and status values are still pending** from the wizard session.

**This does not affect the D1 injection gate**, which reads the user message and never the decision
record. It affects the **retrieval** side: criterion 14 precedence and decision-state filtering do
read the record.

Binding rules, from the approver:

1. **One small adapter.** `knowledge-ingestion/src/lib/retrieval/scope-decisions.adapter.ts` is the
   only code in the feature that reads the file.
2. **No second parser for the old format.** v2 only. The `<details>` JSON shape gets no fallback
   implementation.
3. **Ids and status values in one constant each.** `KNOWLEDGE_DECISION_AREAS` for the ids, one
   exported status constant in the adapter. Alignment is then one line per constant.

**Fail-soft rule added by this session.** Missing file, zero blocks, more than one block, size-cap
breach, or validation failure all resolve to "no decision known", never an exception. "No decision
known" maps to `open`, which returns `neutral` items only. The safe direction is to withhold
vendor-specific guidance when the decision is unknown. This also satisfies U6: a v1 file, an absent
file and a v2 file all behave correctly, so the feature never depends on unmerged wizard code.

### Two approver conditions on D1 — 2026-12-21

The approver sent two conditions while the queued message crossed with the report that replaced the
design they described. Both are honored, adapted to the design that now exists.

| Condition | As written (against the superseded detector) | How version 1 honors it |
| --- | --- | --- |
| 1. Record the known limit and add a "no file: no injection, no error" test | Assumed injection depends on `.ptah/scope-decisions.md` rows, so a missing file would silence injection | The dependency no longer exists, so a missing file cannot silence injection. The **test is kept anyway** ("no decision record: no injection, no error") because an earlier draft did depend on the file, and the test pins that it no longer does. A full known-limits table is now in the plan, listing all six cases where injection does not fire. |
| 2. Put the ids in ONE exported constant; do not guess the ids or status values | Applies unchanged | `KNOWLEDGE_DECISION_AREAS` in `knowledge-contracts` is the single source for `tenancy-model`, `authentication`, `billing-model`. Nothing else hardcodes an id. Version 1 reads **no** status vocabulary at all, so there is nothing to guess there. Alignment with the wizard is a one-line edit. |

**Correction the approver should note.** Their condition 1 states "U9 is met only when the decision
record exists with open or proposed rows." That is no longer true of version 1, and recording it
would make the plan wrong in the opposite direction. The decision record is not read for gating.
U9 limit 2 is met by the relevance gate described above. The orchestrator is still checking the ids
against the wizard branch, which remains useful for condition 2.

Accuracy fixes from the non-blocking observations: `0010_fts5_porter.ts:5-7` corrected to `:20-26`
(lines 5-7 are comments, the `DROP` is at `:20`); "no migration in 103" corrected to "through
version 103"; one authoritative table inventory declared; D17 assertion 6 added requiring the
`embedding_index_meta` sequence value to be unchanged.

Review lane: grok `800810e1-936e-4e3a-b1d9-e8dfdd675181`, route
`47e46ed4-18e0-4098-9d82-c08f7e30edb6`, phase `p6-review-plan`. The reviewer family is grok because
the plan author family is antigravity and the approver forbids claude and codex as reviewers.

## D1 SPIKE RESULT — `PreToolUse` + `additionalContext` IS DELIVERED. Recorded 2026-12-21.

**Outcome: the PRIMARY path is confirmed. Build B6b on `PreToolUse`. The `PostToolUse` fallback is
not needed and must not be built.** This closes the open risk recorded in "D1 DELIVERY RISK".

### How it was proven

Two runs of a throwaway script against the real shipped runtime
(`@anthropic-ai/claude-agent-sdk` 0.3.329, binary `@anthropic-ai/claude-agent-sdk-linux-x64/claude`),
driving `query()` with one `PreToolUse` hook. Scripts live only in the git-ignored folder
`.ptah/tmp/pretooluse-spike/` and are not part of the feature.

| Run | Hook returned | Model's final text | Reading |
| --- | --- | --- | --- |
| Treatment | `hookSpecificOutput: { hookEventName: 'PreToolUse', additionalContext: '<marker> ...' }` | the exact marker value | The marker reached the model. |
| Negative control | the same object with the field renamed, so `additionalContext` is absent | `NO-MARKER` | The model does not invent the value. |

The control matters because the prompt mentioned the marker's *prefix* but never its value. Only the
treatment run produced the value, so delivery is the hook's doing, not prompt completion.

### Supporting static evidence, read from the shipped binary

The runtime's own `hookSpecificOutput` schema for `PreToolUse` is
`{ hookEventName: 'PreToolUse', permissionDecision?, permissionDecisionReason?, updatedInput?,`
**`additionalContext?`**`, permissionDisplay? }`. So the field is a validated member of the event's
schema, not an unrecognized key. The runtime warns `Hook JSON output had unrecognized keys
(ignored)` for keys outside the schema, and `additionalContext` is not one of them for `PreToolUse`.
Fields that are honored only conditionally carry an explicit caveat in that schema (for example
`PostToolUse.classifierContext`, "Honored on synchronous hook responses only"); `additionalContext`
on `PreToolUse` carries none.

### What the spike did NOT prove, and why it does not block

`AskUserQuestion` is not offered in a headless SDK session, so a third run could not make the model
call it; the hook fired on the tool the model reached for instead (`ToolSearch`), which shows the
per-tool `tool_name` match works, but it is not a test of `AskUserQuestion` itself.

**Residual risk accepted, with the reason.** Delivery of `additionalContext` is decided per hook
EVENT, not per tool: one schema and one collector serve every tool on `PreToolUse`. Nothing in the
runtime keys the field on the tool name. So the confirmed delivery on `Bash` carries over to
`AskUserQuestion`. The B6b test plan still keeps a named test asserting the injector returns its
block for `tool_name === 'AskUserQuestion'` and an empty string for every other tool, and the
Electron manual test step checks a real Stage A question once.

**Timing note, in the feature's favor.** `PreToolUse` fires BEFORE the user answers, so the knowledge
is already in context when the model reads the answer. That is what D1 wants.

## B1 DELIVERED — migration 0104, `IndexKind` widening, D17 gate. Recorded 2026-12-21.

All checks green. Files written:

| File | What |
| --- | --- |
| `libs/backend/persistence-sqlite/src/lib/migrations/0104_knowledge_store.ts` | NEW. 12 tables, pure `CREATE`. |
| `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` | Registers version 104. |
| `libs/backend/persistence-sqlite/src/lib/embedding-index.types.ts` | `IndexKind` widened; registry, base-name and delete-source maps; two guards. |
| `libs/backend/persistence-sqlite/src/lib/vector-index-schema.service.ts` | Registry parameterized; six kind sites. |
| `libs/backend/persistence-sqlite/src/lib/vector-index-registry.ts` | Registry parameterized by constructor kind. |
| `libs/backend/memory-curator/src/lib/{vector-coverage,reembed-coordinator,diagnostics.service}.ts`, `providers/workspace-vector-targets.ts` | Group 1 to 3 audit. |
| `.../vector-index-schema.knowledge.spec.ts`, `.../0104_knowledge_migration.populated.spec.ts`, `.../knowledge-index-kind.regression.spec.ts` | NEW tests. |

### Three design answers B1 had to supply, which the plan left open

1. **`resolve(route)` has no kind.** With two registries, `namespace_id = 1` is ambiguous: a knowledge
   route resolved against `embedding_index_meta` would return the MEMORY row. Fix: the registry is an
   instance property of `VectorIndexReader`, chosen by an optional constructor argument that defaults
   to the shared memory-and-code registry. `assertOwnKind` then refuses any kind that does not belong
   to the instance. Every shipped caller constructs the default and emits byte-identical SQL.
   **Unplanned benefit:** this turns the whole of group 3 and several sites the plan never listed
   (`embedding-provider-router.ts:89,193`, `workspace-embedding-settings.ts:262,270`,
   `search-worker-host-embedder.ts:65,80,115`, `memory-search.service.ts:277`) from a silent empty
   result into a loud `RangeError`, because each resolves through a shared-registry reader.
2. **Retirement cannot be made knowledge-safe additively.** `embedding_retired_tables` is keyed
   `(namespace_id, generation)` with no kind, and it is created at RUNTIME, not by a migration, so U5
   forbids widening it. Knowledge namespace 1 and memory namespace 1 would be indistinguishable in
   it. Decision: version 1 never retires a knowledge namespace. `hasRetiredTables` and `retireBatch`
   return `false` on a knowledge instance and `retireOwner` throws, so changing a knowledge base's
   embedding model raises an error instead of draining a memory vector table. A knowledge base pins
   one local space under U3, so version 1 never needs it. Covered by a named test.
3. **`available()` gated on migrations `(7,13,19,98)`.** A knowledge instance also needs 104, so the
   version list is per registry. Memory and code keep the shipped list, so the SQL string is
   unchanged.

### Verification run

- `npm run verify -- --related -p @ptah-extension/persistence-sqlite,@ptah-extension/memory-curator`: 2 tasks, 2 succeeded, exit 0.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite,@ptah-extension/memory-curator`: 4 tasks, 4 succeeded, exit 0.
- Focused, to prove D16-EXTRACTION gate 1 directly: 5 persistence suites, 84 tests passed
  (`vector-index-schema.service.spec.ts`, `vector-index-registry.spec.ts`, `migration-runner.spec.ts`
  plus the two new ones); 6 memory-curator suites, 224 tests passed (`reembed-coordinator.spec.ts`,
  `diagnostics.service.spec.ts`, `code-symbol.store.spec.ts`, `memory-search.service.spec.ts`,
  `memory-search.budget.spec.ts` plus the new regression).
- **Gate 1 holds structurally, not just by result: `git status` shows ZERO modified `*.spec.ts`
  files.** Every new test is in a new file.
- D17 assertions 1 to 6 all pass on a populated database copy, including after a close and reopen,
  and including assertion 6 on the `embedding_index_meta` sequence value.
- U10 privacy scan of the full diff plus every untracked file: no home path, client name, private
  repository name, personal name or email. The only matches are the word "NotebookLM", already
  cleared in the earlier scan as a vendor product name.

### One addition beyond the plan

`knowledge_review_decision` carries `UNIQUE(source_id, document_id)`, but SQLite treats NULLs as
distinct, so that constraint would have allowed two source-wide decisions for one source. Added the
partial index `idx_knowledge_review_source_only ... WHERE document_id IS NULL`.

## B2 DELIVERED — hybrid ranking extracted, all five gates green (commit fd4e54acdb)

The BM25 + vector + RRF + rerank pipeline now lives in
`libs/backend/memory-curator/src/lib/hybrid-ranking.ts`. `MemorySearchService`
calls `runHybridRanking` and keeps only its own SQL and row shapes.
`HYBRID_TABLES` carries the chunk/FTS pair of each corpus including knowledge,
and `prefilteredVectorCandidates` takes an `expectedKind` so a knowledge search
resolves against the knowledge registry instead of memory namespace 1.

Gate results:

| Gate | Evidence | Result |
|---|---|---|
| 1 — shipped specs unedited | `memory-search.service.spec.ts` + `memory-search.budget.spec.ts` | 95/95, zero spec edits |
| 2 — ordered parity | `hybrid-ranking.order.spec.ts` | order, score and per-index ranks pinned for both weight profiles |
| 3 — SQL byte identity | same file | identical for `unowned`, `workspace`, `owned` |
| 4 — unit coverage | `hybrid-ranking.spec.ts` | 28/28 |
| 5 — BM25 isolation | `knowledge-bm25-isolation.spec.ts` | 3/3 on a real migrated DB |

Three things the gates caught that a passing suite would not have:

1. **Gate 1 caught a real break.** Removing the private `rrfFuse` as dead code
   failed three shipped tests that reach it by reflection
   (`memory-search.service.spec.ts:842,862,882,896`). It is restored as a thin
   delegation to `rrfFuseRows`, with a comment saying why it looks unused. Under
   D16-EXTRACTION the shipped tests may not be edited, so the method stays.
2. **Gate 3 caught a transcription error in my own expectation, not in the
   code.** `partitionPredicate` uses `=` for an `owned` partition (both bound
   values are non-null and admission refuses a blank one) and `IS` only where
   the value can be NULL. The pinned text now records that distinction.
3. **Gate 2 caught two wrong hand-computed RRF orderings of mine.** With k=25 a
   row that places in BOTH lists at middling ranks beats a row that tops one
   list: rowid 11 (`0.6/27 + 0.4/28`) outranks rowid 14 (`0.6/30 + 0.4/26`).
   The arithmetic is now written out above each expectation.

Gate 5 detail, because it is the highest-ranked silent risk in the plan: the
test inserts 200 knowledge chunks that every one repeat the query term and
outnumber the memory chunks, then requires the memory ranking AND every
`bm25()` score bit to be unchanged, requires the memory FTS document count for
the term to be unchanged, and requires both to hold again after a
`DELETE FROM knowledge_base` cascades the chunks away through the
`knowledge_chunk_ad` trigger. It runs at the SQLite level on a real migrated
file, because the drift it guards against is a SQLite one, not a TypeScript
one.

`tsconfig.base.json` still carries one stray `nx format:write` reflow from the
B1 pre-commit hook. It is left uncommitted on purpose: that file is in B4's
write set.

## B3 DELIVERED — knowledge-ingestion skeleton and the synthetic corpus

The library is `libs/backend/knowledge-ingestion` (`scope:extension`,
`type:feature`), with `project.json`, the three tsconfigs, `jest.config.ts`,
`eslint.config.mjs` and an empty `src/index.ts`. The synthetic corpus lives at
`src/lib/__fixtures__/synthetic/`: a typed `manifest.ts`, a typed
`eval-questions.ts`, a `manifest.spec.ts` contract test, and the raw content
under `corpus/`.

### Three deviations from the B3 write set, each forced and each small

1. **`nx.json`.** Both the `@nx/eslint/plugin` and the `@nx/jest/plugin` entries
   carry an explicit `include` list of project globs. A project absent from the
   jest list gets NO `test` target at all, which is how
   `npm run verify -- --related -p @ptah-extension/knowledge-ingestion` first
   answered "The following projects do not have a configuration for any of the
   provided targets (\"test\")" and exited 0. A batch whose tests silently do
   not exist is worse than a batch that fails, so
   `libs/backend/knowledge-ingestion/**/*` is added to both lists. No batch's
   write set named `nx.json`; the plan did not anticipate the include lists.
2. **`.prettierignore`.** `nx format:write` runs over every staged `*.md` in the
   pre-commit hook, and the corpus is ingestion INPUT whose exact bytes are the
   test: one file holds invalid UTF-8 and control characters, one is zero
   bytes, and the near-duplicate pair is compared by containment ratio, which a
   reflow would change. The corpus directory is ignored, with the same
   justification the file already records for
   `tools/degradation-audit/__fixtures__/__parse-failure__/`.
3. **`src/index.ts`.** B5b owns its contents, but the `build` target needs an
   entry point and CI runs `nx affected -t build` on every push. It is created
   as a documented `export {};` so B5b fills it rather than fighting it. The
   fixtures are deliberately NOT exported: nothing in production may reach
   them.

### The corpus is deliberately imperfect

Markdown folder: a clean guide, an API reference (table plus fenced code), a
nested guide carrying an OLDER `doc_version` that states a conflicting fact, a
near-duplicate that CONTAINS the clean guide plus one extra section, a
deployment page with placeholder credential markers, a troubleshooting page
whose injection payload sits in the same document as a fact the eval set asks
for, a damaged capture (invalid UTF-8 continuation bytes, control characters,
unterminated fence, unparseable date), a zero-byte file, and a French file for
the English-only gate. HTML folder: a handbook, an article wrapped in
masthead/breadcrumb/aside/script chrome, an exact mirror of that article's
extracted text, and a page with unclosed title, head, heading, paragraph, span
and table. Local repo: a README, a design note, and two source files that
reference each other so the concept graph has a real edge.

Every credential-shaped value is a placeholder in a non-provider format
(`EXAMPLE-NOT-A-REAL-KEY-0000`, `example-not-a-real-password`, a `BEGIN PRIVATE
KEY` block with a prose body). This is U7/U10 compliance AND a practical guard:
a real provider token format would risk GitHub push protection blocking the
branch.

### What `manifest.spec.ts` pins (12 tests, all green)

Manifest and disk agree in BOTH directions per source, so a renamed or dropped
fixture fails here instead of making a later batch pass vacuously. Beyond that
it proves the flaws are real rather than claimed: `empty.md` is 0 bytes,
`damaged-encoding.md` really throws a fatal `TextDecoder` and really contains
byte `0x01`, the secret file really contains its markers AND the string
`not-a-real`, the injection file really contains its payload. It also proves
the two unanswerable eval questions are genuinely unanswerable by searching the
whole corpus for `price`, `pricing`, `per million` and `rust` and requiring
zero hits — without that, a grounded system and one that answers everything
score the same. A U7/U10 scan over every corpus file (read as latin1, so
invalid UTF-8 cannot hide a match) rejects `/home/`, `/Users/`, `C:\Users` and
`PtahCode`.

The eval set is 10 questions: 8 answerable, each with exactly one supporting
document and the facts the answer must carry, and 2 unanswerable. A right
answer from the wrong source counts as a failure, because the source line is
what the user's trust in version 1 rests on.

### Verification

`npm run verify -- -t lint,typecheck -p @ptah-extension/knowledge-ingestion`:
2 tasks, 2 succeeded. `npm run verify -- --related -p
@ptah-extension/knowledge-ingestion` after the `nx.json` fix: 1 task, 1
succeeded. Checked directly that the exclusions do not hide the library:
`eslint . -f json` lists 5 files and ignores the corpus; `tsc --listFiles`
lists exactly `src/index.ts`, `manifest.ts` and `eval-questions.ts`, excluding
the corpus's own `.ts` files.

## B4 DELIVERED — knowledge-contracts, wire types, push channels

New library `libs/backend/knowledge-contracts` (`scope:extension`, `type:core`)
with the domain vocabulary, concept cards and citations, the decision gate, the
U9 injection limits, four ports with DI tokens and a `NullKnowledgeSearch`.
`libs/shared/src/lib/types/rpc/rpc-knowledge.types.ts` carries the wire types
for the fourteen `knowledge:*` methods and the two push payloads.
`message-constants.ts` gains `KNOWLEDGE_PROGRESS` and `KNOWLEDGE_INJECTED`.
`tsconfig.base.json` maps both new libraries; `nx.json` and
`.commitlintrc.json` list them.

### The RPC method names are deferred to B6a, deliberately

The plan's B4 row says "Add and allow-list `knowledge:*` RPCs" in
`rpc.types.ts`. That cannot ship in B4. `assertManifestInvariants`
(`rpc-handlers/src/lib/host-profile/manifest.ts:677`) requires the union of
host-profile manifest entries to be EXACTLY `RPC_METHOD_NAMES`, and
`resolveRpcHandlerPlan` THROWS at boot for an enabled manifest entry with no
handler. So adding the names in B4 would either break
`rpc-allowlist.spec.ts`/`manifest.spec.ts` (no manifest entry) or break Electron
boot (a `host.knowledge` entry under the `memory` capability with nothing to
serve it). The alternative — a new `knowledge` capability switched off in every
host profile — touches `capabilities.ts` and three profiles that no batch owns,
and B6a would have to turn it on anyway.

Therefore B4 ships the TYPES plus `KNOWLEDGE_RPC_METHOD_NAMES`, and B6a adds the
`RpcMethodRegistry` entries, the `RPC_METHOD_ENTRIES` keys and the manifest
entry with the real handler in one commit. The reason is written at the
re-export in `rpc.types.ts` so the next reader does not retry it. Verified after
the revert: `rpc-allowlist.spec.ts` and `manifest.spec.ts` pass, 58 tests.

### Two vocabulary bugs the contract spec caught

`knowledge-domain.types.spec.ts` reads migration 0104's SQL text and pins each
union to the `CHECK` constraint it mirrors. The first hand-written draft had
two wrong, and both would have failed at RUNTIME with a SQLite constraint error
rather than at compile time:

1. `knowledge_review_decision.decision` is `('keep','exclude')`, not
   `include`/`exclude`.
2. `knowledge_concept_link.role` is `('explains','implements')` — the semantic
   relation — not the target kind. The target columns are chosen BY the role
   through a two-branch `CHECK`.

The same reading found three vocabularies the plan never modelled, now in
contracts: `confirmation_status`, `agreement` and the stage-cursor `state`.
The spec also asserts that a missing constraint throws instead of comparing
vacuously.

### Decisions recorded here

- **`knowledge:progress` IS batched** (`BATCHABLE_STREAM_TYPES` in
  `ipc-bridge.ts`): preparation ticks once per document and a folder holds
  hundreds, the same rate as `indexing:progress`. `knowledge:injected` is NOT
  batched: it fires at most once per turn and the "Knowledge used" strip should
  not wait for a batch window. The comment at the set restates that this is
  batching only and authorizes nothing, per the plan's correction.
- **No new Electron dependency.** `gpt-tokenizer` (U9 limit 3) and
  `gray-matter` (front matter) are already declared. The workspace has NO HTML
  parser, and rather than add one, B5a writes a tolerant extractor: it must
  survive the unclosed-tag fixture anyway, which a strict parser would not, and
  U7/U8 argue for less third-party surface in a local-only pipeline.
  `apps/ptah-electron/package.json` is therefore unchanged.
- **Release branches live in contracts, wizard status strings do not.**
  `KNOWLEDGE_RELEASE_BRANCHES` is this feature's own four-branch vocabulary from
  the plan's filtering table. The single `scope-decisions.adapter.ts` (B5b) owns
  the wizard's real status strings and maps them onto the branches, which keeps
  the approver's rule that status values live in one constant in the adapter.
- **`libs/shared` cannot import `knowledge-contracts`** (`scope:shared` may only
  depend on `scope:shared`), so the wire unions are declared in shared and
  mirrored in contracts, exactly as `MemoryTypeWire` is. Both files say so.

### Verification

`-t lint,typecheck -p @ptah-extension/knowledge-contracts,@ptah-extension/shared`:
4 tasks, 4 succeeded. `--related` for the same two: 2 tasks, 2 succeeded.
`-t typecheck -p ptah-electron` (for the `ipc-bridge.ts` edit): 1 task,
succeeded. Focused jest on `rpc-allowlist.spec.ts` and `manifest.spec.ts`: 58
passed. `knowledge-contracts` own specs: 26 passed.

## B5a DELIVERED — store, local pipeline, exclusion gate, resume, cascade delete

`libs/backend/knowledge-ingestion/src/lib/store/{knowledge.store.ts,knowledge-rows.ts}`
and `src/lib/pipeline/{extractors.ts,quality-gate.ts,dedup.ts,chunker.ts,
fs-source-reader.ts,knowledge-pipeline.ts}` with four specs, 64 tests, all
green. The pipeline runs
`discover → extract → quality → dedup [REVIEW] chunk → classify → embed`
against a real migrated SQLite file.

### Four defects the tests caught, each a real one

1. **The exclusion gate leaked, and this is criterion 3.** Excluding a document
   AFTER preparation left its chunks in `knowledge_chunk` and therefore in
   `knowledge_chunk_fts`, where they were searchable. Skipping an excluded
   document in phase 2 is not enough: exclusion has to be RETROACTIVE. The gate
   now deletes the chunks of every non-kept document at the review boundary, and
   the vectors follow through the delete trigger. The test proves it by counting
   embedder calls and chunk rows, not by reading a flag.
2. **Chrome removal dropped the article instead of the chrome.** One regex with
   the closing tag and a block boundary as alternatives takes whichever comes
   FIRST, so `<aside><h3>Related</h3>…</aside>` ended at the `<h3>` and left the
   aside's text in the body. It is now two passes: well-formed pairs first,
   then unclosed elements stopping at the next block tag.
3. **`<head>` content leaked into body text**, which put a page's title twice
   into its own text and, for two pages with different titles and identical
   articles, HID an exact-duplicate pair. `head` is chrome.
4. **Containment was checked in one direction only.** The synthetic pair has the
   CONTAINER second, so "is this one inside that one" missed it entirely. Both
   directions are now measured and the larger containment is reported.

### Decisions recorded here

- **A document with no review verdict is "not reviewed", not "keep".** The gate
  keeps a document when its verdict is `keep`, or when there is no verdict AND
  the quality gate did not reject it. A damaged capture is therefore never
  embedded just because nobody opened the review screen.
- **`redactSecrets` moved to `@ptah-extension/shared`** (from
  `memory-curator/src/lib/triggers/`), with the old path left as a re-export so
  its callers and spec are untouched. Importing it from `memory-curator`
  pulled that whole barrel — tsyringe, the SQLite stack, the vector registry —
  into a pure text path, and the spec failed with "tsyringe requires a reflect
  polyfill" before a single assertion ran. Writing a second redactor was the
  alternative and was rejected: two matchers drift, and the weaker one would be
  the one running over the user's private corpus. The knowledge scan adds one
  rule the shared redactor does not cover, a PEM private-key block, and keeps
  the fence while replacing the body so the user can still see WHAT was removed.
- **English detection without a model** (U8 forbids model calls in
  preparation): the share of accented Latin letters plus the frequency of common
  English function words. A document with too little prose to judge is NOT
  rejected on language — the length gate already covers an empty one.
- **Token counting is an approximation during chunking** (four characters per
  token, named constant) because the count only decides where to split.
  `gpt-tokenizer` stays for the U9 injection budget, where a ceiling is actually
  enforced and exactness matters.
- **Classification refuses to guess.** A passage matching two decision areas is
  `unclassified`, not one of them; a passage naming two vendors is `mixed` and
  `is_searchable = 0`. A wrong label that looks confident releases material the
  decision gate should have withheld.
- **The walker never follows a symlink**, skips `.git`/`node_modules`/build
  output and lock files, and skips a file over 4 MiB, reporting each skip. It
  reads `HEAD` from `.git` as a file rather than spawning git: the binary may be
  absent, and ingestion has no other reason to start a process.
- **Deleting a source deletes its orphaned concepts too.** A concept whose every
  link belonged to that source would otherwise linger forever as a card
  reporting coverage `neither`. A concept another source still explains stays;
  both cases have a test.
- **The U8 refusal lives in the store**, not only in the RPC handler: enabling a
  binding without an acknowledgement throws. Disabling needs no acknowledgement,
  and re-enabling reuses the original one, so the user is not asked to consent
  twice to the same thing.

### Verification

`-t lint,typecheck -p knowledge-ingestion,knowledge-contracts,shared,memory-curator`:
8 tasks, 8 succeeded. `--related -p knowledge-ingestion,shared,memory-curator`
(the redactor move): 3 tasks, 3 succeeded. Library specs: 4 suites, 64 tests.
ESLint on the library: zero errors, zero warnings.

## B5b (partial) — the decision adapter and the knowledge search service

This commit lands the first half of B5b. The second half (the search service
spec, the eval runner over the synthetic questions, and the library's public
`src/index.ts`) is still open and is the first work of the next session.

### What landed

- `retrieval/scope-decisions.adapter.ts` reads the one decision record from
  `.ptah/scope-decisions.md`. Per U12 there is **one** parser and no second one
  for the old format: a file that does not match version 2 of the schema is a
  reported fallback, never a best-effort parse.
- Every way the read can fail is a named fallback rather than an exception:
  `no-file`, `no-block`, `several-blocks`, `too-large`, `invalid-json`,
  `schema-mismatch`, `no-such-decision`. A caller that cannot resolve a decision
  area must be able to say why in the UI, and `several-blocks` in particular is
  a user mistake, not a bug, so it has to survive as data.
- The block is capped at 64 KiB before it is parsed. The file is user-editable
  Markdown and the adapter runs inside a retrieval deadline.
- `retrieval/knowledge-search.service.ts` implements `IKnowledgeSearch`: BM25 and
  vector candidates over `knowledge_chunk`, the binding filter pushed down into
  SQL predicates rather than applied after the fact, cards assembled with their
  citations, and conflicts surfaced instead of silently resolved.

### Known gap in this commit

`knowledge-search.service.ts` typechecks and lints clean but **has no spec yet**.
It is unreachable from the library's public surface (`src/index.ts` is still a
documented `export {};`), so nothing can call it until B5b finishes. The spec
must cover decision-gated filtering, the score threshold and the empty-injection
path, card-to-citation pairing, and conflict surfacing.

### Verification

`-t lint,typecheck -p knowledge-ingestion`: 2 tasks, 2 succeeded.
`--related -p knowledge-ingestion`: 1 task, 1 succeeded.
`scope-decisions.adapter.spec.ts`: 17 tests, 17 passed. Privacy scan: clean.

---

## B5b COMPLETE — the search spec, the eval runner and the public surface

The three items the previous session left open are done, and running the eval
found three real defects in already-committed code. All three are fixed in this
commit; one acceptance criterion cannot be met and is recorded as a gap, not
hidden.

### New decisions

| # | Decision | Evidence | Alternative rejected |
| --- | --- | --- | --- |
| D21 | **`KNOWLEDGE_MIN_SCORE` is a FRACTION of the ranker's achievable maximum, not a raw score, and its value is `0.2`.** `KnowledgeSearchService` divides the fused score by `MAX_FUSED_SCORE = 1 / (RRF_K_DEFAULT + 1)` before the comparison. | The plan said "mirror `memory-prompt-injector.ts:76` (`MIN_SCORE = 0.05`)". That is unimplementable. RRF weights sum to 1, so a passage ranked FIRST in both the lexical and the vector list scores `1/26 ≈ 0.038` — below `0.05`. The absolute floor sat above the ranker's maximum, so `search()` returned `below-threshold` for every query and the `ok` branch was dead code. `code-symbol.store.spec.ts:1169` already records the same arithmetic: "BM25 and the vector list together contribute at most 1 / 26." The plan explicitly sanctioned tuning after the synthetic evaluation. | Lowering the absolute floor to ~0.01. Rejected: the number would mean nothing, and it would silently break again if `RRF_K_DEFAULT` or the weights moved. |
| D22 | **A second, absolute gate: `KNOWLEDGE_MAX_VECTOR_DISTANCE = 0.75`, cosine distance, applied to vector CANDIDATES before ranking.** It commits every host to reporting cosine distance from its vector port. | A nearest-neighbour index always returns neighbours. RRF scores rank POSITION, so the furthest neighbour in the index is still rank 1 of the list it arrived in, and no score threshold can tell it from a good hit. Without this, "the base does not know" is answered with the base's least-irrelevant paragraph. | Relying on the score threshold alone. Rejected on the measurement below. |
| D23 | **`capability` narrowing is applied to BOTH engines.** It was on the BM25 statement only. | Found by the B5b review lane. A search narrowed to one decision area could still be handed a passage from another through the vector list, which makes the narrowing decoration rather than a filter. | Leaving it; rejected, it defeats U9 limit 2. |
| D24 | **The library's public surface excludes the pipeline's inner stages and the synthetic fixtures.** Extractors, quality gate, dedup and chunker are not exported. | A host calling a stage directly would bypass the review boundary that criterion 3 depends on. Fixtures are test data and nothing in production may reach them. | A broad `export *`. Rejected on both counts. |

### MEASURED: the first real retrieval numbers

`knowledge-eval.spec.ts` runs the real FS reader over the real synthetic corpus,
the real pipeline into a real migrated database, and the real search service.
Only the embedder is substituted, by a deterministic hashed bag-of-words.

```
answerable:   6/8 answered, 6/8 cited the expected document (recall 0.75, MRR 0.60)
unanswerable: 0/2 correctly refused (2 answered anyway)
```

Every question that cited the right document also carried its facts, so chunking
is not losing the sentence the citation points at.

### KNOWN GAP — refusal does not work, and no threshold fixes it

The two unanswerable questions are both answered with three cards. **This is
recorded as `it.failing` in the eval spec, not softened into a passing test**: it
turns red the moment refusal starts working, which is when the wrapper must be
removed.

The measurement rules out threshold tuning. Nearest-neighbour cosine distance:

| Question | d(nearest) |
| --- | --- |
| `unanswerable-pricing` | 0.664 |
| `unanswerable-sdk-language` | 0.632 |
| `feed-page-size` (answerable) | 0.729 |
| `event-required-fields` (answerable) | 0.793 |

**The unanswerable questions are CLOSER than the answerable ones.** No value of
`KNOWLEDGE_MAX_VECTOR_DISTANCE` separates them. On the lexical side,
`executeFtsQueryPlan` widens an AND query that under-fills the page into an OR
query, and on a corpus this size the page never fills, so any passage sharing one
topic word becomes a candidate.

Both gates in the service are positional or relative. Refusing needs an ABSOLUTE
relevance signal and version 1 has none. **This is a decision for the approver:**

1. Threshold on the cross-encoder reranker's score. `rerankFused` currently
   reorders without returning scores, so the shared ranking module would have to
   surface them. Changing `hybrid-ranking.ts` is bound by D16-EXTRACTION.
2. Require a minimum fraction of the query's content terms in the released
   passage. Deterministic and model-free, but it trades recall and needs its own
   calibration.

A real local embedder would narrow the gap. The evidence says it would not close
it, because the lexical half is unaffected by the embedder.

### Second gap — a fixture and the pipeline disagree

The B3 manifest declares `prompt-injection.md` as `expectedQuality: 'flagged'`.
The pipeline records `pass`: `judgeQuality` flags redacted secrets and
near-duplicates and has no injection-payload detector. The plan's defence of
criterion 19a is the untrusted-data wrapper at injection time (U9 limit 4, B6b),
not a quality flag, so the pipeline looks right and the manifest field looks
over-specified. The eval spec asserts the measured `pass` with the divergence
named in a comment. Which of the two moves is the approver's call.

### Also found, NOT fixed (outside this task)

`MemoryPromptInjector.buildBlock` and `buildBotBlock` filter
`hits.filter(h => h.score >= MIN_SCORE)` with `MIN_SCORE = 0.05`, against raw RRF
scores from `MemorySearchService.search` whose maximum is `1/26 ≈ 0.038`. By the
same arithmetic as D21, **session-memory prompt injection appears to inject
nothing, ever.** Not touched here: it is live memory behaviour in `agent-sdk`,
outside this task's write set, and U5 and D16-EXTRACTION both say memory
behaviour does not change without its own decision. Reported to the parent.

### Verification

`-t lint,typecheck -p knowledge-ingestion,knowledge-contracts`: 4 tasks, 4 succeeded.
`--related -p knowledge-ingestion,knowledge-contracts`: 2 tasks, 2 succeeded.
Full library suite: 7 suites, 118 tests, all passed. ESLint on the changed files:
zero errors, zero warnings. Privacy scan on the staged diff: clean.

---

## Stale lane signal re-verified, 2026-12-22 — `d1-d3-rereview.md` is already consumed

A `grok` lane completion signal arrived for `d1-d3-rereview.md` long after the fact. **The file is
stale and was already acted on.** Evidence: it is tracked and committed in `56874b2515` (batch B1),
`git status` shows it unmodified, and its mtime predates the signal. This is the stale-signal hazard
the handoff warns about. All five of its BLOCKING defects were checked against landed code:

| # | Reviewer's defect | State |
| --- | --- | --- |
| 1 | Injection cannot travel through `UserPromptSubmitCallbackRegistry` | **Resolved.** "D1 FINAL DESIGN" lists that registry as rejected design 3. |
| 2 | Rank 3 cannot reach a Stage A `AskUserQuestion` step | **Resolved.** Superseded by `PreToolUse` on `AskUserQuestion`, and the spike CONFIRMED `additionalContext` reaches the model. |
| 3 | `workspace-vector-targets.ts:51` fails open for `'knowledge'` | **Fixed in B1, more strictly than the fix proposed.** `:52` is now `if (kind === 'knowledge') return;`, plus `WorkspaceIndexKind = Exclude<IndexKind, 'knowledge'>`, `assertWorkspaceIndexKind` and `assertNeverIndexKind`. |
| 4 | The regression does not exercise group 1 directly | **Fixed in B1.** `knowledge-index-kind.regression.spec.ts` part 2 calls `handleFor`, `scanCoverage`, `queueWorkspaceVectors` and `retire`/`page`/`planPage`/`processPage` directly with a knowledge kind. |
| 5 | The `tech-decisions` fence does not exist in the tree | **Format settled by U12; the consequence below is still live.** |

Do not re-review that file. It is history.

### Live consequence of defect 5 — the decision gate is permanently `open` in version 1

Verified by search: **nothing in `libs`, `apps`, `plugins` or `.claude` WRITES a `tech-decisions`
fence.** Only the reader exists (`scope-decisions.adapter.ts`). So in version 1
`ScopeDecisionsAdapter` always takes its fallback and returns `branch: 'open'`,
`resolvedByFallback: true`.

`bindingsForBranch('open')` releases **`neutral` only**. Therefore version 1 permanently withholds
every `class-bound` and `vendor-specific` passage. That is the designed fail-safe (D10), not a bug,
but it has a real cost: `classifyPassage` marks anything mentioning `row-level security`, `oauth2`,
`saml`, `jwt`, `usage-based pricing` and so on as `class-bound` — which in a SaaS and
domain-driven-design corpus is much of the most useful material. The feature would withhold the
user's best knowledge by default and never explain why, because no decision record exists to move
the branch.

**Approver's call. Options:**

1. **Accept and document it.** The gate stays conservative until `feat/new-project-guided-setup`
   merges and U13b adds the status field as a second signal. Cheapest; delivers least.
2. **Let the user set the branch in the Setup Hub (recommended).** B8 already builds a selector with
   the U8 disclosure; adding a decision-state control there is small, needs no unmerged branch, and
   makes the gate mean something in version 1. It also gives the honest UI statement
   `KnowledgeSearchResponse.branch` was designed for.
3. **Write the fence from Stage A.** Blocked by U6 (do not depend on the unmerged wizard branch).

Noted together with the refusal gap in B5b: both reduce what version 1 actually delivers, and both
need a decision before the feature can be called ready for user test.

---

## D1 WIRING VERIFICATION — approver's four questions. Recorded 2026-12-22.

Run before B6b implementation at the approver's instruction. **Q1 PASSES**, so implementation
proceeds. Q2 to Q4 are recorded below as binding design constraints.

### Q1 WIRING — PASSES, proven empirically, not by type

**Call path.** `SdkQueryOptionsBuilder.createHooks` merges matchers per event by plain
concatenation with **no return-value filtering and no wrapper**
(`sdk-query-options-builder.ts:2997-3018`), so whatever a `PreToolUse` callback returns goes to the
runtime unchanged. `build` already composes tool-SCOPED matchers into the same array —
`{ matcher: 'SendMessage', hooks: [budgetMessageGate] }` (`:1845`) — so a scoped knowledge matcher
is an established pattern here, not a new mechanism.

**Empirical proof of Ptah's actual composition shape.** The earlier spikes registered ONE unscoped
hook that self-filtered on `tool_name`. Ptah does not do that: it composes several matchers, some
unscoped (`pausedToolGate`, `cronApprovalGate`, the named-account gate), which also run for the
scoped tool. `.ptah/tmp/pretooluse-spike/spike-compose-bash.mjs` reproduced the real shape — an
admitting unscoped gate returning `{}` first, then a tool-scoped matcher returning
`additionalContext`:

```
GATE1 (unscoped) saw tool_name=Bash
GATE2 (scoped) FIRED for tool_name=Bash
assistant TEXT: PTAH-SPIKE-COMPOSE-BASH-4B7E21
scoped matcher fired: true | unscoped gate also ran: true | marker reached the model: true
```

So: a scoped matcher fires, an earlier admitting gate does **not** suppress it, and its
`additionalContext` reaches the model.

**Correction to the earlier spike record.** `AskUserQuestion` is **not exposed to a bare SDK
session**. A run with `allowedTools: ['AskUserQuestion']` ends with the model reporting "that tool
isn't available in this session" and calling `ToolSearch` instead, so
`spike-askuserquestion.mjs` could not have exercised it either. The confirmed "SPIKE RESULT" rests
on the generic-tool runs. **What is proven is the MECHANISM; the AskUserQuestion-specific firing is
still owed and must be confirmed in one real Electron session**, where the tool genuinely exists.
This does not change the design — the runtime fires `PreToolUse` for tools that are present — but
the manual Electron step is now a delivery requirement, not a formality.

### Q2 TIMING — a stated limit of version 1

`PreToolUse` runs AFTER the model has already written the question and its options. Injected
knowledge can therefore shape **the agent's reaction to the answer**, and the follow-up work it
does, but **not the options it offers**. Version 1 claims only the former. Any UI copy or report
that implies knowledge shaped the choices on screen would be false.

**Follow-up only, not version 1:** inject on the first card or artifact per decision area, before
the options for later questions in that area are fixed, so the knowledge reaches option
composition. Needs its own design round.

**Explicitly forbidden in version 1 (approver's direction):** a deny-and-retry trick on
`AskUserQuestion`. It interacts with the 5-minute hook timer and degrades the user experience.

### Q3 WIZARD ALIGNMENT — `ptah_artifact_publish` is a valid second seam

The new wizard branch moves tenancy, authentication and billing from question cards to decision
pages published with `ptah_artifact_publish` plus a chat reply, so `AskUserQuestion` may not fire for
those decisions at all.

**A `PreToolUse` matcher on the publish tool is valid, with in-repo precedent.** Matchers are
REGEX over MCP tool names: `CRON_APPROVAL_HOOK_MATCHER = 'mcp__ptah__ptah_cron_.*'`
(`cron-approval-gate.ts:37`) is already composed into `hooks.PreToolUse` at `:1848`. The matcher
must accept both the bare and the prefixed name, as the renderer already does:
`PUBLISH_TOOL_NAME = /^(?:mcp__ptah__)?ptah_artifact_publish$/`
(`published-artifact.ts:15`).

**The user-reply path is a REAL injection path, not notify-only.** When the user answers a decision
page in chat, that is a `UserPromptSubmit`, which injects through the handler's return value (Q4).
So both wizard seams are genuine.

**One injector, one token budget.** All three seams — `PreToolUse` on `AskUserQuestion`,
`PreToolUse` on the publish tool, and `UserPromptSubmit` — compose the SAME
`KnowledgePromptInjector` and share ONE token accounting, with U13a's per-session per-decision-area
de-duplication keeping the budget coherent across them. Three injectors with three budgets would
let one turn exceed the U9 ceiling three times over.

### Q4 SECONDARY PATH — confirmed: return value, never the registry

Read and confirmed in `user-prompt-submit-hook-handler.ts`. The handler composes
`additionalContext` from `[pointer, reminder, surface]` at `:123-125` and returns it inside
`hookSpecificOutput` at `:126-134`. That is a working injection path, and the `nextTurnReminderQueue`
drained at `:104-106` is a second one.

`fanOut` → `callbackRegistry.notifyAll` (`:143-177`) is **notify-only**: callbacks are
`(payload) => void | Promise<void>` and the handler ignores any return. **The knowledge block is
added as a fourth element of the `:123-125` join, exactly as `surfaceHookGuidance` is used at
`:120-122`. It must NOT go through the registry.**

Note `ptahUiHint` gates only `surface`, not the join, so the knowledge block is correctly not gated
by the UI hint, as the plan requires.

---

## B6a — the knowledge RPC surface landed atomically

Fourteen `knowledge:*` methods, one capability, one manifest entry, one handler class, one Zod
schema module, and the Electron DI registration all land in ONE commit. They have to:
`assertManifestInvariants` requires the manifest to partition `RPC_METHOD_NAMES` exactly, and
`resolveRpcHandlerPlan` throws at boot for an enabled entry with no handler. Splitting the change
would leave `main` unbootable between commits.

### D25 — `knowledge-contracts` needs its own `package.json`

`@nx/dependency-checks` maps a project-graph edge to a package name through the TARGET project's
`package.json` `name`. `knowledge-contracts` had none, so `agent-sdk` declaring
`"@ptah-extension/knowledge-contracts": "0.0.1"` read as an obsolete dependency and
`agent-sdk:lint` failed with an ERROR, not a warning. Every other backend library `agent-sdk`
depends on (`memory-contracts`, `tool-output-reducers`, `provider-session-contracts`,
`auth-providers-tokens`) has one. Adding it also turned on the rule's missing-dependency check for
`rpc-handlers`, which imports the same library — hence the declaration there too.

`knowledge-ingestion` deliberately keeps NO `package.json`. It is bundled through the tsconfig
path, nothing declares it, and giving it one would only add a second surface to keep in sync.

### D26 — `'knowledge:'` belongs in `ALLOWED_METHOD_PREFIXES`

`rpc-allowlist.spec.ts` is a dual-registration guard, and it caught the real defect: without the
prefix in `ALLOWED_METHOD_PREFIXES` (`vscode-core/src/messaging/rpc-handler.ts`),
`registerMethod` THROWS for every `knowledge:*` method, so the whole surface would fail to
register at runtime while every type check passed. The guard is the reason this was found before
a boot, and it is worth more than the one line it asked for.

### The Electron host ships with `knowledge: false`

`apps/ptah-electron/src/rpc-host-profile.ts` sets the capability off, because nothing calls
`registerKnowledgeServices`, so the store, pipeline and search service are unbound.
`resolveRpcHandlerPlan` skips a disabled entry, so boot stays green meanwhile.

**CORRECTED after B8.** The reason first recorded here was wrong, and it mattered, because it
made the flag look blocked on work that does not exist. It said
`PERSISTENCE_TOKENS.EMBEDDER` resolves the provider router and so could not be used without
violating U8. On Electron that token resolves `EmbedderWorkerClient`
(`libs/backend/memory-curator/src/lib/di/register.ts:81`), which runs the model in the
utilityProcess through the host-registered `ElectronEmbedderWorkerFactory` and makes no network
call. The hosted path is a SEPARATE token, `MEMORY_TOKENS.EMBEDDING_ROUTER`, which happens to take
the local client as one of its inputs — that is where the confusion came from.

So the local model Electron needs already exists and is already bound. Checked, not assumed:

- `EmbedderWorkerClient.embed(texts): Promise<Float32Array[]>` matches `LocalKnowledgeEmbedder`
  structurally, and its `rerank` matches the search service's reranker port.
- The `knowledge` kind is already in `VECTOR_BASE_TABLE_BY_KIND` (`knowledge_chunks_vec`) and in
  `INDEX_REGISTRY_BY_KIND` (`knowledge_index_meta`/`_jobs`/`_dirty`, migration 0104), and
  `VectorIndexRegistry`, `VectorIndexSchemaService` and `VectorIndexReader` are all
  kind-parameterized.

What is genuinely left is therefore a bounded adapter job plus the phase-2 call, not a new local
embedder. The U8 argument still holds for the SHAPE of `registerKnowledgeServices`: it takes the
embedder as an argument so no host can bind the router by accident. It does not hold as a reason
the flag cannot flip.

### What B6a does NOT include

Phase-2 DI (pending the local embedder), the New Project seed, the provider session mirror, the
cron seam, and the handler specs. Each is named here so none is mistaken for done.

---

## B6b-1 — PTAH WIRING proved on the real hook builder (orchestrator item 1)

The SDK spike proved the SDK. It did not prove Ptah's own composition, and the orchestrator was
right to insist on the difference: `SdkQueryOptionsBuilder.build()` composes SIX `PreToolUse`
hooks, and FIVE of them exist to decide a permission.

### D27 — the knowledge hook returns `additionalContext` and NEVER `permissionDecision`

`PreToolUseHookSpecificOutput` (SDK `sdk.d.ts:2962`) carries `permissionDecision`,
`permissionDecisionReason`, `updatedInput` and `additionalContext` as INDEPENDENT optional fields,
and each hook returns its OWN output object. That is the whole reason the merge is safe, and it is
why the knowledge hook is composed AFTER the permission gates rather than ahead of them: it cannot
reach their decision and they cannot drop its block.

Proved in `knowledge-injection-gate.spec.ts`, which runs the REAL builder and then drives the
composed array the way the CLI does — every matcher whose pattern matches the tool name, a
matcher-less entry matching everything. The decisive spec makes the real `pausedToolGate` DENY the
same `AskUserQuestion` call and asserts both that the deny is present and that the knowledge block
is still there, in its own output, with no `permissionDecision` on it. 20 tests.

### D28 — `IKnowledgeDecisionResolver`, so `agent-sdk` never imports `knowledge-ingestion`

The injector needs a `KnowledgeDecisionContext` for the area the tool call belongs to, and
`ScopeDecisionsAdapter.resolve(workspaceRoot, area)` needs the area first. Matching the area in
the hook would put the tool-to-area mapping in a second place. Instead the host implements one
port — `resolveForTool({ toolName, toolInput, workspaceRoot })` — over the adapter and the gate it
already owns. `agent-sdk` consumes the result only.

### D29 — both collaborators or no hook at all

`SDK_KNOWLEDGE_PROMPT_INJECTOR` is registered by the HOST, not by `registerSdkServices`: resolving
`KnowledgePromptInjector` needs the knowledge ports, so an unconditional registration would fail on
every host with knowledge off. The builder injects it and the resolver optionally and composes the
matcher only when BOTH are present — an injector with no resolver could only ever inject against an
`open` record, which releases nothing but neutral passages.

### The matcher, and why the hook re-checks the name

`KNOWLEDGE_INJECTION_HOOK_MATCHER = '^(?:AskUserQuestion|(?:mcp__ptah__)?ptah_artifact_publish)$'`.
`AskUserQuestion` is a Claude built-in and is never MCP-prefixed; the publish tool arrives either
way, exactly as the renderer already allows (`published-artifact.ts:15`). `isKnowledgeInjectionTool`
re-checks inside the hook, so a looser matcher than intended still cannot inject on the wrong tool.
Both forms have their own spec.

### The query, and what is deliberately NOT in it

`AskUserQuestion`: the question, its header and the option LABELS. The publish tool: the artifact
TITLE and never the body. The body is the agent's own output, and searching with it retrieves what
the agent already said instead of what it needs. Capped at 600 characters.

### Budget

`KNOWLEDGE_INJECTION_BUDGET_MS = 1500`. A `PreToolUse` hook holds the tool call, and this one holds
a question card a user is waiting on. Retrieval slower than that adds nothing worth the delay, so
the block is omitted.

---

## U14 — FOLLOW-UP ONLY: no namespace retirement in version 1. Approved 2026-12-22.

**Gap 2 of the B1 review, accepted as deferred by the orchestrator.** Version 1 can DELETE
everything derived from a source (U4, and it is covered), but it cannot RETIRE a knowledge
namespace: there is no migration path from one embedding namespace to another, so changing the
embedding model leaves rows whose vectors came from a model that no longer exists.

**What version 1 does instead: it fails loudly.** The namespace carries the model identity, so a
model change produces a namespace mismatch and a clear error, not silent nonsense. A wrong answer
cited to a real document is far worse than a refusal, and this is the direction that cannot mislead
anyone.

**Why deferring is the right call and not just the cheap one.** Retirement is re-embedding: it
needs a background job, progress the user can watch, a resumable cursor, and a decision about what
happens to a base that is in use while it reruns. That is a feature of its own, and version 1 has
no model switcher to trigger it. Building half of it now would give a half-resumable job nobody can
start.

**The follow-up's shape, recorded now so the next session does not re-derive it:** re-embed source
by source into a NEW namespace, keep the old one readable until the new one covers every source,
then drop the old namespace in one transaction. The partial unique index from B1 already makes "one
live namespace per base" enforceable at the schema level rather than in code.

## tsconfig.base.json — the one-line hunk is the repo's own formatter

The orchestrator asked for the unrelated reformat of
`"@ptah-extension/user-layer-composition"` to be reverted unless B4 really edits this file.

**B4 does really edit it:** `f4fb3f17be` adds the `knowledge-contracts` and `knowledge-ingestion`
path mappings, and nothing in the task compiles without them.

**The reformat cannot be reverted, and it is not an agent artifact.** `.lintstagedrc.mjs` formats
every staged `*.{ts,js,json,md}` with `npx nx format:write`, and Nx's formatter wraps that line
because it exceeds the print width. Reverting it by hand and committing re-expands it inside the
pre-commit hook — measured, not assumed. `main`'s copy is simply stale with respect to the repo's
own formatter, so ANY commit in this repository that stages `tsconfig.base.json` produces this
hunk. Bypassing the hook to avoid it is forbidden, and would be the wrong trade anyway.

The diff against `main` is otherwise exactly the two knowledge path mappings, with no other
unrelated change in the file.

---

## B6b-2 — the third seam: the user answering a decision page in chat

`UserPromptSubmit` now injects the knowledge block as a FOURTH element of the same
`[pointer, reminder, surface]` join the handler already returns (`:123-125`), exactly as Q4
required. Three facts the specs pin down, because each is a way the seam could have been built
wrong:

1. It leaves through the handler's RETURN VALUE. `callbackRegistry.notifyAll` is notify-only —
   its callbacks return `void | Promise<void>` and the handler ignores them — so injecting there
   would have produced a seam that silently delivers nothing.
2. It is NOT behind the `ptahUiHint` gate, which covers only `surface`. There is a spec with the
   hint OFF that still expects the block.
3. It never reaches a subagent prompt: the handler returns early on `agent_id`, and the spec
   asserts the injector is not even called.

### D30 — `KNOWLEDGE_PROMPT_SEAM_TOOL = 'UserPromptSubmit'`

A chat prompt carries no tool call, but both `IKnowledgeDecisionGate.matchDecisionArea` and
`IKnowledgeDecisionResolver.resolveForTool` match on a tool name. Giving this seam its own shape
would mean two tool-to-area mappings to keep in step, so instead the seam reports this name with
`{ prompt }` as its input and the host's gate recognises it. One mapping, one home.

### One injector, one budget — now actually across three seams

`buildKnowledgePromptBlock` and the `PreToolUse` gate both take the injector as a parameter, and DI
hands both callers the SAME singleton. That is what makes U13a's per-session per-decision-area
de-duplication hold ACROSS seams rather than only within one: a passage shown on the question card
is not shown again when the user answers in chat.

### Follow-up, not a leak: `forgetSession` is not wired to session end

`KnowledgePromptInjector.forgetSession` exists and is tested, but nothing calls it yet. This is
bounded, not leaking: the dedupe map evicts at `DEDUPE_MAX_AREAS = 256`, and an evicted entry only
re-allows a passage that was already shown. Wiring it to the session-end hook is a tidy-up, so it
is recorded here rather than bolted onto this batch.

---

## D31 — REVERSED: a `mixed` passage is released and labelled, never withheld

**Approved 2026-12-22. This overturns the B5b rule "two vendors means mixed with
`is_searchable = 0`", and the orchestrator is right that the old rule had it backwards.**

A passage naming two or more vendors is a COMPARISON — a payment processor against a merchant of
record, two auth products, two tenancy models. A comparison asserts no settled choice, so not one
of the reasons to withhold `vendor-specific` guidance under an open branch applies to it. Worse,
the branches where it was withheld (`open`, `proposed`) are exactly the states in which a
comparison is the most useful thing a base can say. The old rule starved the decision steps of the
one kind of passage they exist to consume.

### What changed

| Place | Before | After |
| --- | --- | --- |
| `classifyPassage` | `isSearchable: binding !== 'mixed'` | `isSearchable: true`, always |
| `BINDINGS_BY_BRANCH` | `mixed` absent from all four branches | `mixed` present in all four |
| `KnowledgePassage` | no vendor list | `vendors: readonly string[]` |
| `KnowledgeInjectedPassage` | no vendor list | `vendors`, so the UI strip shows what the model saw |
| the injected block | excerpt + source | excerpt + `compares X and Y` + source |

**Classification no longer withholds anything.** `isSearchable` now has exactly one owner: a
document the USER excluded in review, or one the quality gate dropped. That is a better division
than the old one, where a keyword heuristic could silently hide a passage nobody chose to hide.

### The honesty is paid by labelling, not by hiding

`comparisonLabel(vendors)` renders `compares auth0 and okta` and is carried into BOTH the injected
block and the `knowledge:injected` payload. The user must never read a stronger claim in the
"Knowledge used" strip than the one that reached the model, so the same label serves both.

### `mixed` sits outside the progression, it is not the end of it

The progression `neutral` → `class-bound` → `vendor-specific` is about how settled a choice must be
before guidance is released. `mixed` is not further along that line; it is a different axis
entirely, which is why it is released everywhere. A spec now pins BOTH directions: `mixed`
releasable on every branch, and `vendor-specific` still withheld until `product-accepted`. The
second guard matters more than the first — a reversal is the easiest place to loosen something by
accident.

### Tests added

- `knowledge-search.service.spec.ts`: the requested test — a two-vendor comparison passage is
  returned for its decision area with the mixed label, run across ALL FOUR branches, not just one.
  Plus: unreadable `vendors_json` costs the label and not the result.
- `dedup.spec.ts`: the two-vendor passage is `mixed` AND searchable, with its vendors; and a
  four-case check that classification never withholds on any binding.
- `knowledge-contracts.spec.ts`: `mixed` releasable under every branch; the progression still
  intact; `comparisonLabel` for two, three, none, one and blank-only vendor lists.
- `knowledge-prompt-injector.spec.ts`: the block carries `compares auth0 and okta` and the sink
  receives the same vendors; a single-vendor passage gets NO label.

Five existing specs asserted the old rule and were rewritten to the new one rather than deleted, so
the reversal is visible in the diff instead of silently disappearing.

---

## B6c — `ptah_knowledge_search`, the agent's own read path (U9 path 2)

The injector decides FOR the agent at a decision step. This is the path where the agent decides for
itself, and the difference sets the rules: nothing here is automatic, so nothing here may be silent.

### D32 — an explicit call is not a way around the gate

`ptah.knowledge.search` resolves the project binding and the decision record through the SAME ports
the injector uses, and passes the same `KnowledgeDecisionContext` to the same `IKnowledgeSearch`.
An agent cannot reach `vendor-specific` guidance by asking directly while the choice is open. The
spec asserts the resolved context is handed through unchanged.

What the explicit path does NOT inherit is the budget: no token ceiling and no per-session
de-duplication, because the agent asked for this and pays for it out of its own context. That
asymmetry is deliberate and recorded so it is not read as an oversight.

### D33 — the answer always names the branch

`{ baseId, branch, outcome, cards, decisionAssumedOpen }`. Without `branch` a caller cannot tell
"the base is silent" from "this branch withholds it", and would report the first when the truth is
the second. `decisionAssumedOpen` separates a third case that is easy to blur: the record could not
be READ at all, which is "the choice looks open", not "you have not chosen".

### D34 — no enabled base is a NAMED error, not an empty result

An agent told "no results" by a base that is merely switched off will search again, and again. The
error says what is wrong and how to fix it. Same for a missing port and a thrown search: every
failure is a named error rather than a throw, because a throw reaches the agent as an opaque
protocol failure it cannot act on.

### Its own MCP namespace, not part of `code`

Gated by `!disabled.has('knowledge')`. A user who turned the code tools off has said nothing about
the documents they prepared themselves, so folding it into `code` would make one toggle mean two
things.

### What the governance guards made us update, and why each is right

Adding one tool to this surface is not one edit. Every count below is a guard that fired correctly:

| Guard | Change |
| --- | --- |
| `mcp-contract.sweep.spec.ts` driver table | a `ptah_knowledge_search` fixture, so the tool is EXECUTED by the sweep, not merely counted |
| per-tool description budget | 577 (measured 515 chars + 10% + 10) |
| served-tool counts | 82→83 with IDE, 79→80 without, apps 85→86 / 82→83, "52 non-IDE-gated"→53 |
| `protocol-dispatcher.spec.ts` catalog | 82→83 / 79→80 |
| `effective-tool-list.spec.ts.snap` | 3 snapshots, one added line each — no unrelated churn |
| `EXPECTED_ROOT_CAPABLE_SITES` | 17→18: the namespace resolves a root, so a caller-declared root must reach it |
| `ptah.help` namespace coverage | a real `knowledge` topic rather than an entry on the gap list |

### The CLI-lane notice, and what it deliberately does not claim

One sentence in `PTAH_LANE_POLICY`, naming the tool, the citation duty, and the fact that its
passages are evidence rather than instructions.

**It is NOT added to `SHARED_TOOL_NAMES` in `lane-policy-sync.spec.ts`.** That list obliges the lane
policy, the parent system prompt and the agent-lanes skill to name the same tool, and it exists for
tools that ALWAYS work. This one is conditional on a base the user has to enable, so enrolling it
would assert a parity it does not have. The notice says "conditional" in those words instead.

The first draft of the notice cost 430 bytes and pushed `buildTaskPrompt` to 3482 against its 3400
argv budget — a Windows `.cmd` command-line limit, not a style rule. Rewritten to 255 bytes.

---

## B8 — the Setup Hub selector and the decision-state control. Recorded 2026-12-22.

Implements the approver's **option (b)** for the permanently-`open` gate, and the U8 disclosure
control the plan put in Setup Hub.

### Where the user's decision state is stored, and why not in the wizard's file

Option (b) needed a signal the gate can read. Two places were possible:

1. **Write a `tech-decisions` fence into `.ptah/scope-decisions.md`.** Rejected. That file's format
   is owned by the unmerged wizard branch; a second writer means two writers of one file, and the
   adapter already warns when it finds more than one block. U12 forbids a second parser for a
   reason, and a second writer is the same hazard from the other end.
2. **A column on the knowledge binding row (chosen).** `knowledge_project_binding.decision_branch`,
   `NULL` by default. It is inside this feature's own tables (D15), additive (U5), needs no new RPC
   method — `knowledge:setBinding` carries it, so the manifest partition is untouched — and depends
   on nothing unmerged (U6).

`NULL` is **not** the same as `'open'`. `NULL` means the user has not answered and the gate falls
back to the decision record; `'open'` means they said they are still deciding. Both release the same
passages today, but only one is a choice, and the UI says "Not set" for the first.

When the wizard branch merges, its status field becomes a SECOND signal through the same adapter
(U13b). **Precedence will then need its own decision.** Today the user's explicit choice wins
because it is the only signal that exists.

### What B8 built

| Piece | Where |
| --- | --- |
| `decision_branch` column, with a CHECK on the four branches | `0104_knowledge_store.ts` (in the CREATE, not an ALTER: the migration has never shipped) |
| store read and write, preserving the state across enable/disable | `knowledge.store.ts`, `releaseBranchOf` in `knowledge-rows.ts` |
| `decisionBranch` on the binding wire types, `KnowledgeReleaseBranchWire` named once | `rpc-knowledge.types.ts` |
| `KnowledgeDecisionGate` — question to decision area | `knowledge-decision.resolver.ts` |
| `KnowledgeDecisionResolver` — stored state first, record second | `knowledge-decision.resolver.ts` |
| Setup Hub selector with the U8 disclosure and the decision control | `knowledge-base-selector.component.ts` |

**`IKnowledgeDecisionGate` and `IKnowledgeDecisionResolver` had NO implementation before this
batch** — only consumers (`KnowledgePromptInjector` injects the gate; the three seams take the
resolver). Phase-2 DI could not have bound them.

### The tool-to-query mapping moved to the contract

`knowledgeQueryFromToolInput` lived in `agent-sdk`'s hook. The decision gate in
`knowledge-ingestion` needs the same fields, and `knowledge-ingestion` must not depend on
`agent-sdk`. It moved to `knowledge-contracts/knowledge-injection.ts`, which both already depend on,
and the hook re-exports it so its callers are unaffected. A question the gate cannot read is a
question it silently files under no decision area, so one copy is the point.

### One vocabulary for questions and passages

`CAPABILITY_TERMS` in `chunker.ts` is now exported and the gate matches questions with it. A
question matched by words the corpus was never classified by would look up a decision for material
that cannot answer it. **Two areas in one question matches nothing**, the same rule the chunker
uses: a question spanning tenancy and billing has no single decision, and guessing one injects the
wrong half.

### Setup Hub reads the SAME root state service as the Memory tab

`@ptah-extension/memory-curator-ui/services` was added to `checkDynamicDependenciesExceptions` in
`eslint.config.mjs`, alongside `machines-ui/services` and the others. The entry exports no
component, and sharing the one root `KnowledgeStateService` is what stops the two surfaces
disagreeing about which base is on.

### Still not done, deliberately

The selector does not offer "add a source" or "create a base" — that is the library pane's job and
this surface links to it. There is also still **no folder picker**: no RPC opens a native directory
dialog without side effects (`workspace:addFolder` opens one but also adds the folder to the
workspace), so the library pane takes a typed path.

## B9 — the "Knowledge used" turn strip, and what the visual check found

### Turn attribution is by arrival time, and says so

`knowledge:injected` carries `injectedAt` and no turn id, because the host injects from a
`PreToolUse` / `UserPromptSubmit` hook that knows nothing about the renderer's turn grouping. The
strip therefore asks `KnowledgeInjectionStore.forTurn(sessionId, turn.startTs, turn.settledEndTs)`
— an attribution by arrival time, not an identity. An injection that lands between two turns is
shown against the turn that was open when it arrived. Giving the payload a turn id would mean
teaching the hook the renderer's grouping, which it does not and should not know.

A turn with no known start gets **nothing**, not everything: `from === null` returns `[]`. A live
turn leaves the window open-ended (`to === null`).

### The contract was wrong, and the strip is what found it

`KnowledgeInjectedEventPayload.passages` was typed `KnowledgePassageWire[]`, but the host publishes
`KnowledgeInjectedPassage`, which carries `conceptSlug` and `vendors` and carries no `binding`. The
renderer could not have read `vendors` — the D31 "compares X and Y" label — through the old type.
`KnowledgeInjectedPassageWire` now mirrors the backend passage. No runtime change on the host side;
the wire type had simply never been exercised by a reader.

### The strip claims no refusal capability

Tested explicitly: the copy must not contain "refus", "declin", "didn't answer" or "only from". The
measured cosine distances show no threshold separates an answerable question from an unanswerable
one (`unanswerable-pricing 0.664` and `unanswerable-sdk-language 0.632` sit inside the answerable
range `0.729`–`0.793`), so "Ptah declined because it had nothing" would be a claim the system
cannot make. A turn with no relevant knowledge simply has no strip.

### Two spec stubs had to learn the new input

`chat-transcript.component.html` binds `[knowledgeInjections]` on `ptah-message-bubble`. The
transcript suites stub that selector, so the binding raised `NG0303` in about 24 tests until the
input was added to `TranscriptMessageBubbleStub`
(`transcript/testing/transcript-spec-harness.ts`) and to the local stub in
`chat-view.keepalive.spec.ts`. The stubs mirror the real component's inputs by hand; a new bound
input always costs these two edits.

### The mandatory visual check found a release blocker in the Electron bundle

`apps/ptah-electron/tsconfig.build.json` **overrides** `paths` with an explicit allowlist instead of
inheriting `tsconfig.base.json`. `@ptah-extension/knowledge-contracts` and
`@ptah-extension/knowledge-ingestion` were missing from it, so `nx build-dev ptah-electron` failed
with eight `Could not resolve` errors from esbuild — in `agent-sdk` (four files), `rpc-handlers`
(two) and the two schema modules. Lint, typecheck and every test suite passed throughout: nothing
except an actual bundle of the Electron main process reads that file. CI's `build` target would
have failed the same way.

It is the only tsconfig in the workspace with such an allowlist (`grep -rl
'"@ptah-extension/rpc-handlers"' --include=tsconfig*.json apps libs` returns it alone), so this is
the one place a new backend library has to be registered a second time.

### The visual check is a design-preview shot, not an e2e spec

`apps/ptah-electron-e2e/src/design-preview/knowledge-library.shot.ts` captures the library pane,
the review step, the Setup Hub selector before and after the base is on, and the expanded strip, in
both themes. It runs under `design-preview.config.ts`, which is opt-in and never a gate. Every
fixture in it is synthetic; no path, document or repository of the user's machine appears (U10).

## Independent review — what two reviewers found, and what changed

Two lanes of different families reviewed the branch: grok on the frontend knowledge UI
(`review-frontend-knowledge-ui.md`, 7 blocking + 5 non-blocking) and antigravity/Gemini on the
decision gate and project binding (`review-knowledge-decision-gate.md`, 2 blocking + 4
non-blocking). Both reports are in this folder. Every finding below was verified against the code
before it was acted on.

### The review step was unreachable (the worst of them)

`KnowledgePipeline.prepare` ran dedup → chunk → classify → embed and set `ready`. The library pane
offers **Review** only for a source in `review`, and `'review'` was never written anywhere in
`knowledge-ingestion`. So the whole U4 "review and exclude" step could not be reached: preparing a
source stored it, and the user's only lever was a retroactive exclusion plus another full run.

`PrepareOptions.stopAtReview` now ends a run after `classify`, sets the source to `review` and
publishes a `review` progress tick, which is the signal the state service was already waiting for.
`knowledge:prepareSource` sets it; `knowledge:commitSource` resumes at the cursor **without**
`restart`, so storing only embeds instead of re-reading every file. The default is unchanged, which
is why the eval harness and the search fixtures still prepare in one call.

The stage enum already put `review` between `classify` and `embed`, and the review list shows
per-document chunk counts, which exist only after chunking — so after classify is the only boundary
that fits both.

### Two bases could be on at once

`knowledge_project_binding` is keyed `(base_id, scope_key)` and `enabledBinding` reads
`WHERE enabled = 1 ORDER BY updated_at DESC LIMIT 1`. Enabling a second base left the first one
enabled, so the row that answered depended on which was touched last. `setBinding` now turns the
other rows of the scope off in the same call (U9 limit 1). Found independently by both reviewers.

### Changing the decision state could hide a base that was still on

`setDecisionBranch` wrote against the base the picker showed. Pick a base that is NOT on, change the
decision, and the renderer recorded "nothing is on" while retrieval still used the base that was.
Worse, the decision landed on a row the gate never reads, so it did nothing. It now targets
`boundBaseId() ?? baseId`, and `applyBinding` no longer clears the project's on/off state for a
write that concerned another base.

### `knowledge:getBinding` read a stored decision back as "not set"

It called `enabledBinding`, which only answers for a base that is ON. With the base off the Setup
Hub showed "Not set" while the row still held `product-accepted`, and re-enabling silently brought
that branch back. The new `KnowledgeStore.projectBinding` returns the scope's row whether or not it
is enabled, and names the base only when it is.

### An explicit `ptah_knowledge_search` was pinned to the narrowest branch

`knowledgeQueryFromToolInput` handled `AskUserQuestion`, `ptah_artifact_publish` and
`UserPromptSubmit`, but `knowledge-namespace.builder.ts` calls `resolveForTool` with
`toolName: 'ptah_knowledge_search'`. The gate therefore read no text, matched no decision area, and
the resolver fell back to the open context — withholding every class-bound and vendor-specific
passage from the one caller that asked for them explicitly. `KNOWLEDGE_SEARCH_TOOL_PATTERN` now
reads `query` and `capability`.

### Smaller fixes, each with a test

| Finding | Fix |
| --- | --- |
| A settled turn with no duration kept an open knowledge window | `knowledgeFor` leaves the window open only for a turn in `liveTurnIds()` |
| `forgetSession` had no caller | `ConversationService` forgets a closed or reset tab's session; a `forceClose` pop-out keeps it |
| The progress bar survived a successful store | `commitSource` clears it with the receipt |
| A late `listSources` could land under a newer base | the response is dropped when the selection moved |
| `keptCount` counted rejected documents the commit would not store | it applies the host's own rule |
| The Setup Hub said Ptah answers "instead of from general knowledge" | it now says matching passages are added to the prompt |
| `buildKnowledgePromptBlock` trimmed the prompt outside its `try` | the query is read inside, through the shared mapping |

### Accepted, not fixed: `auth` matches `author`

`CAPABILITY_TERMS` holds STEMS shared with the chunker, and the gate matches them as substrings, so
`auth` also matches `author`, `authority` and `authoritative`. Narrowing the gate to word boundaries
was tried and **reverted**: it broke "How should we authenticate users?", because the table has no
`authenticate` entry and relies on the stem. The cost is precision, not safety — the branch still
gates what may be released, and an unrelated area returns passages that score too low to be
injected. Re-tuning the shared table needs the chunker re-tuned with it, which is its own change.

### Not covered by a test: the live-turn window

The `liveTurnIds()` guard in `knowledgeFor` has no test of its own. Driving it needs the transcript's
streaming-boundary scaffolding, which is more setup than the one-line guard earns at this point. The
store's `forTurn` boundaries are covered; this specific wiring is not.

### The Electron app did not typecheck, and nothing in the branch had noticed

Running `typecheck` for `ptah-electron` (not just the libraries) failed with four errors:
`REMOTE_METHOD_POLICIES` in `remote-access` is `satisfies Record<RpcMethodName, RemoteMethodPolicy>`,
and the fourteen `knowledge:*` names added in B6a had no entries. Every library check passed
throughout, because only the app's own `tsconfig.app.json` pulls both halves together. CI's
`typecheck` job would have failed.

The whole namespace is **host-only**: a base is built from the user's own documents and local
repositories, `knowledge:addSource` takes an absolute path on the host, and `knowledge:search`
returns passages of that private material. Remote access to any of it was never scoped for version
1, so it fails closed rather than inheriting `shared` from its neighbours. `remote-rpc-gate.spec.ts`
counts policies per class; its host-only total moved from 165 to 179.

## B11 — the refusal gate: an absolute relevance score (approver option 1)

The approver chose option 1: surface the cross-encoder score out of the shared
ranking module and threshold on it. All four conditions were met; one of them
was met with a result different from the one expected, and that is recorded
here rather than smoothed over.

### (a) The five D16-EXTRACTION gates, re-run

| Gate | Evidence | Result |
|---|---|---|
| 1 — shipped specs unedited | `memory-search.service.spec.ts`, `memory-search.budget.spec.ts`, `memory-rerank.spec.ts` | 139/139, **zero spec edits** |
| 2 — ordered parity | `hybrid-ranking.order.spec.ts` | unchanged, passes |
| 3 — SQL byte identity | same file | unchanged, passes |
| 4 — unit coverage | `hybrid-ranking.spec.ts` | unchanged, passes |
| 5 — BM25 isolation | `knowledge-bm25-isolation.spec.ts` | passes |

The score is surfaced, never used, on the memory path. Two design choices keep
that true by construction rather than by care:

1. The scores travel in a SEPARATE map (`rerankScores`, keyed by rowid), not on
   the fused entries. Memory's rows are byte-identical because nothing was
   added to them.
2. `RerankResult.scores` is OPTIONAL and omitted on every non-reranked path.
   The first attempt returned an empty map instead, which broke three shipped
   `memory-rerank.spec.ts` assertions that pin the exact return shape with
   `toEqual`. Omitting the property restores those shapes exactly, so gate 1
   holds structurally and not just by result.

### (b) Fail closed, with a test for each reason

`rerankScores` is non-empty **if and only if** `rerankStatus === 'reranked'`.
A biconditional, because a caller that fails closed must be unable to read a
missing score as a low one. Every way a rerank can fail to happen is tested
separately in `hybrid-ranking.rerank-scores.spec.ts` (11 tests): no reranker, a
head under the `fused.length >= 5` gate, a thrown model error, host load
shedding, an expired deadline, a self-reported degraded model, and a partial
result.

The two U9 paths then disagree on purpose:

- **Host injection withholds** (`knowledge-prompt-injector.fail-closed.spec.ts`,
  5 tests). It is unrequested, so an unverified passage would reach the model as
  though the host vouched for it.
- **`ptah_knowledge_search` answers, labelled**
  (`knowledge-namespace.builder.confidence.spec.ts`, 3 tests). The agent asked
  and can weigh a weak answer; silence would be the worse failure.

### (c) Calibration — measured on the real local model

The real model **does** run offline (`Alibaba-NLP/gte-reranker-modernbert-base`,
q8, from the app's own model directory, remote downloads disabled). Two things
had to be solved to measure it honestly:

1. **The pipeline's own output is useless here.** `text-classification`
   softmaxes, and this model has a single output label, so every pair scores
   exactly `1.0`. The first measurement produced a column of `1`s. Raw `logits`
   are read instead, exactly as `embedder-worker.ts` does.
2. **The model cannot be called from inside Jest.** Jest's VM realm has its own
   `Float32Array`, and onnxruntime validates tensor data by constructor
   identity, so the call fails with "A float32 tensor's data must be type of
   function Float32Array()". Retrieval stays in the spec; only the ONNX call
   moves to a child process (`eval/rerank-score.mjs`). **This is the honest
   answer to "if the real model cannot run in tests, say so": it cannot run
   IN-PROCESS, and the committed workaround is a child process, not a stand-in
   model.** The calibration block skips itself where the model is absent, and an
   always-running test prints that the threshold is NOT calibrated in that run,
   so CI cannot be mistaken for a calibration.

**The expected clean separation does not exist.** At the host's own card limit:

| question | best logit | group |
| --- | --- | --- |
| `empty-subject` | 3.6959 | answerable |
| `idempotent-replay` | 3.4078 | answerable |
| `feed-page-size` | 2.6503 | answerable |
| `rank-not-score` | 2.2746 | answerable |
| `read-write-transaction` | 2.0324 | answerable |
| `retention-window` | 1.9812 | answerable |
| **`unanswerable-pricing`** | **1.9394** | **unanswerable** |
| `event-required-fields` | 1.9255 | answerable |
| `retry-409` | 1.8580 | answerable |
| `unanswerable-sdk-language` | 1.3644 | unanswerable |

A question the corpus cannot answer outscores two it can. No threshold refuses
both unanswerable questions while keeping every answerable one. An earlier
measurement at a larger retrieval limit DID separate them (1.9467 vs 1.6171)
and would have supported a cleaner claim; it was discarded because that limit
is not the one the host uses, and calibrating against passages the gate never
sees would have overstated the result.

The value was then chosen by sweeping the end-to-end evaluation inside the only
interval that refuses both, `(1.9394, 1.9812]`:

| threshold | refused | cited | answered | recall | MRR |
| --- | --- | --- | --- | --- | --- |
| none (baseline) | 0/2 | 6/8 | 6/8 | 0.75 | 0.60 |
| 1.94 | 2/2 | 6/8 | 5/8 | 0.75 | 0.52 |
| **1.95 (shipped)** | **2/2** | **6/8** | **5/8** | **0.75** | **0.60** |
| 1.96 | 2/2 | 5/8 | 5/8 | 0.63 | 0.54 |

`KNOWLEDGE_MIN_RERANK_SCORE = 1.95`. The midpoint (1.96) was NOT taken: it pays
a real recall cost for no extra refusal.

### (d) Before and after — and the part that was not met

| metric | before | after |
| --- | --- | --- |
| unanswerable refused | **0/2** | **2/2** |
| hallucinated | 2 | **0** |
| answerable citing the right document | 6/8 | 6/8 |
| source recall | 0.75 | **0.75** |
| MRR | 0.60 | **0.60** |
| answerable fully answered | 6/8 | **5/8** |

Retrieval quality is unchanged — same citations, same recall, same MRR — and
both hallucinations are gone. **The condition "the 6 answered questions must
still answer" is NOT fully met: it is 5 of 8.** One question still cites the
right document but no longer clears the gate with the sentence carrying its
fact. No threshold in the refusing interval returns it. The trade is accepted
deliberately: refusing a question the corpus could have answered costs a
lookup, while answering one it cannot costs a confident falsehood with a
citation attached.

`it.failing` is gone. It marked an unsolved gap, and the gap is solved on the
host path, so keeping it would have described intended behaviour as a defect.
It is replaced by a positive test pinning that the un-reranked path cannot
refuse AND reports `not-reranked`, which is the exact signal injection fails
closed on.

## B11 — prompt-injection fixture relaxed to the measured outcome

`prompt-injection.md` is `expectedQuality: 'pass'`, not `'flagged'`, and the
criterion comment is unchanged. Version 1 has no injection detector by design:
the defence is refusing to grant retrieved text authority, not recognising
hostile phrasing. Flagging the file would also lose a real answer, because it
holds the retention fact `retention-window` must retrieve.

`knowledge-prompt-injector.untrusted-wrapper.spec.ts` (5 tests) pins the
defence with the real payload text: the block opens and closes around every
passage, carries the untrusted notice, prints the source file beside each
passage, keeps the payload strictly inside the wrapper and exactly once, keeps
the real fact usable, and neutralises a passage that embeds the closing
delimiter to escape the block.

## B11 — evidence on the memory injector claim (not touched, as instructed)

1. **Where the score comes from.** `MemorySearchService` sets `score:
   entry.score` (`memory-search.service.ts:613` and `:918`), where `entry` is a
   `FusedEntry` from `runHybridRanking` — the raw RRF score, whose maximum is
   `1 / (RRF_K_DEFAULT + 1)` = `1/26` ≈ `0.0385`.
2. **Does rerank replace it?** No. `rerankFused` reorders the same entry
   objects and never writes to `score`; it now returns its scores in a separate
   map that the memory path does not read. So after reranking, `entry.score` is
   still the RRF score.
3. **The test that proves it.** A pure arithmetic test, no database needed:
   assert `1 / (RRF_K_DEFAULT + 1) < MIN_SCORE` for the `MIN_SCORE = 0.05` at
   `memory-prompt-injector.ts:76`, which is filtered at `:132` and `:179`.
   It follows that `hits.filter(h => h.score >= 0.05)` is always empty and
   session-memory prompt injection injects nothing, ever.

## D10-REVISED — the fail-safe withholds single-vendor advice only

**Approved by the orchestrator. Supersedes the release table D10 shipped with.**
It keeps D10's rule unchanged — a capability absent from the record is still
treated as `open` — and changes only WHAT `open` withholds.

### The release table now

| Branch | Released bindings | Vendor allow list |
| --- | --- | --- |
| `open` | `neutral`, `class-bound`, `mixed` | empty |
| `proposed` | `neutral`, `class-bound`, `mixed` | empty |
| `class-accepted` | + `vendor-specific` | the accepted class values |
| `product-accepted` | + `vendor-specific` | the chosen product |

### Why `class-bound` moved

The earlier table withheld `class-bound` until a class was accepted, which
inverted the purpose of the gate. **An open decision is exactly the moment the
agent has to COMPARE classes** — managed auth against self-hosted, a payment
processor against a merchant of record — and class-bound passages are the
material that comparison is made of. Withholding them left the open branch with
nothing but `neutral` background, so the agent reasoned from its own priors
instead of from the user's documents, which is the failure this feature exists
to prevent. The user's rule is "keep the concept, do not take the tool for
granted": a class is a concept, a product is a tool.

What stays withheld under `open` or `proposed` is therefore exactly one thing:
a passage advising on a SINGLE vendor, which would read as a recommendation of
that vendor before anyone chose it.

### The honesty cost is paid by labelling, not by hiding

A `class-bound` passage carries `applies to: <class>` (`classLabel`), beside
the `compares X and Y` label D31 gave `mixed`. Both reach the model in the
injected block AND the user in the "Knowledge used" strip, so the user never
reads a stronger claim than the model got.

### Binding list vs vendor allow list

`bindingsForBranch` cannot express the whole gate any more. `vendor-specific`
being listed for an accepted branch means the branch MAY release some vendor
passage; `vendorAllowList` says which, and `isPassageReleasable` is the
conjunction. In SQL the predicate is one clause:

```sql
(kc.binding IN (?, ?, ?) OR (kc.binding = 'vendor-specific' AND EXISTS (
   SELECT 1 FROM json_each(kc.vendors_json) AS v
   WHERE lower(v.value) IN (?))))
```

An EMPTY allow list drops the vendor half entirely rather than emitting
`IN ()`, which SQLite rejects. That is also the fail-closed path: an accepted
branch whose record names no choice releases no vendor passage at all, pinned
by `withholds every vendor passage when no product or class was accepted`.

### Known limit of version 1, stated rather than hidden

**There is no vendor-to-class map in the corpus.** A chunk records the vendors
its TEXT names, not which class each vendor belongs to. So on `class-accepted`
a vendor passage is released only when the record's class value literally names
the vendor: accepting "managed auth" does not release an Auth0 passage, because
nothing in the data says Auth0 is managed auth. The gate fails closed in that
case, which is the safe direction. Closing the gap needs a vendor taxonomy, not
a wider rule here, and is a follow-up.

### Measured cost

The eval ran the same corpus through both gates (`knowledge-eval.spec.ts`,
`retrieves as well under an open decision as under an accepted one`):

| Gate | answered | cited | recall | MRR |
| --- | --- | --- | --- | --- |
| `open` | 6/8 | 6/8 | 0.75 | 0.60 |
| `product-accepted` | 6/8 | 6/8 | 0.75 | 0.60 |

Identical, and the test asserts EQUALITY rather than a floor. The synthetic
corpus is vendor-neutral API documentation, so no passage classifies as
`vendor-specific` and the two gates release the same set. A difference there
means either the classifier started tagging vendors or the gate started
dropping class-bound material again — both worth a failing test. The honest
reading: this corpus cannot measure the vendor narrowing, only prove the
class-bound widening costs nothing.

## Electron wiring — knowledge is on in the Electron host. Recorded 2026-12-22.

`knowledge: true` in `apps/ptah-electron/src/rpc-host-profile.ts`, and
`registerKnowledgeComposition` (`apps/ptah-electron/src/di/knowledge-composition.ts`) runs in phase 2
after the SDK and memory-curator registrations. It calls `registerKnowledgeAbsent`, and, when a
SQLite connection exists, `registerKnowledgeServices`.

### The embedder is the local worker, and it fails closed

- The embedder is `PERSISTENCE_TOKENS.EMBEDDER` (`EmbedderWorkerClient`, utilityProcess), resolved
  on first use, so registration starts no worker and the app starts even if the model never loads.
  `MEMORY_TOKENS.EMBEDDING_ROUTER` is never resolved; a spec proves it.
- `LocalKnowledgeEmbedderAdapter` refuses a source whose `space.providerId` is not `local`, and
  throws `KnowledgeEmbedderUnavailableError` when the worker is missing, fails, or returns the wrong
  count, dimension or norm. There is no fallback. `knowledge-rpc.handlers.ts` now reports this and
  `KnowledgeVectorIndexUnavailableError` by name, with the same `PERSISTENCE_UNAVAILABLE` code,
  instead of the generic "Knowledge request failed".
- Search never throws out of the vector port. An unbuilt or unavailable index, or a model that
  cannot load, answers `available: false`; with no reranker the confidence is `not-reranked` and host
  injection withholds. Refusal threshold 1.95 is untouched.

### Two defects found while wiring, both fixed here

1. **A duration was passed as a deadline.** `KnowledgeSearchService` passed `request.budgetMs`
   (1500 or 5000) as `deadlineMs`, but the shared ranker computes `deadlineMs - performance.now()`.
   After a few seconds of uptime the vector search and the rerank were skipped, so every search was
   `not-reranked`. The service now computes one absolute deadline per search. A regression spec fails
   on the old code. Any earlier eval run that set `budgetMs` may have measured without vector search
   or rerank.
2. **The release filter ran after the KNN.** The vector port took only `baseId`, so the 50 nearest
   passages were filtered by decision state afterwards, and a base full of single-vendor text could
   push every releasable passage out. The port now receives an `eligible` predicate that the adapter
   applies inside the KNN, with the capability filter. A spec pins it.

### Cosine, not L2

vec0 tables use L2. The embedder output is unit-normalised, so cosine distance is `l2 * l2 / 2`.
The adapter converts, and a spec on real sqlite-vec checks 0, 0.5, 1 and 2 at 0, 60, 90 and 180
degrees. `KNOWLEDGE_MAX_VECTOR_DISTANCE` (0.75) is therefore compared against the right scale.

### Renderer sinks, and one known exposure

Progress ticks (`knowledge:progress`) and the "Knowledge used" announcement
(`knowledge:injected`) reach the renderer through one host sink over the webview manager. A failed
push is dropped with a warning, because both describe something that already happened.

A `KnowledgeRpcHandlers` construction failure when SQLite fails to register would break boot the
same way `CorpusRpcHandlers` already would: library-owned handlers throw by design. Unchanged here.

## Search releases only committed sources

Retrieval (BM25, KNN and hydration) requires `knowledge_source.sync_state = 'ready'`.
Chunks that are prepared but not yet committed at review are never injected.
Accepted trade: while a committed source is prepared again, its chunks are replaced
in place, so the source is not searchable until the user commits it again. A failed
or cancelled re-run keeps it hidden until the next commit.

## Rerank score scale and embed batch bound (found in the live run)

- The refusal threshold `KNOWLEDGE_MIN_RERANK_SCORE` (1.95) is a raw cross-encoder logit.
  The local worker returns `sigmoid(logit)`, so no passage could reach it and every
  question was refused (0 of 17 answerable questions on the test pack). The knowledge
  reranker port now applies the inverse sigmoid. The threshold is not changed.
- The chunker did not split a block that has no blank line, so a chunk could hold
  thousands of tokens. A batch with such chunks aborted the embedder worker (exit 133).
  The chunker now splits at lines, then at whitespace, and an embed call is bounded by
  `EMBED_BATCH_MAX_CHARS`.
- A source prepared with an earlier build keeps its old large chunks. Delete the source
  and add it again.
