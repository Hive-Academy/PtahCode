# Requirements - TASK_2026_2391_c203

## Context

Bots program `TASK_2026_2261_63e3` phase 2a. Phase 1 (`TASK_2026_2274_eb79`, PR #1433) shipped the
bot record. `memoryScope` is `{kind:'private'}` or `{kind:'workspace', workspaceRoot}`. The wire
schema has no `none` (`libs/shared/src/lib/types/rpc-bots.schemas.ts:67`), and creation defaults to
private (`:212`). A workspace root is authorized at save (`libs/backend/bots/src/lib/bot-application.service.ts:488-507`).
Hard delete stores `retain_memory` (`persistence-sqlite/src/lib/migrations/0084_bots.ts:25`) and
asks each `BotRetentionParticipant` (`bot-application.service.ts:45`). Any non-zero memory count
refuses the delete with `BOT_RETENTION_UNAVAILABLE` (`:322-345`). Both hosts register zero
participants (`register-bots-services.ts:40`; `apps/ptah-electron/src/di/register-bots-composition.ts:27`;
`libs/backend/cli-engine/src/lib/register-bots-composition.ts:30`). Phase 1 carry-forward says
2a must deliver the real memory ownership adapter before any bot writes memory (implementation-plan:130).

Memory today has only one partition, `workspace_root`. The `memories` table
(`persistence-sqlite/src/lib/migrations/0002_memory.ts:12`) and `observation_queue`
(`0016_observation_queue.ts:17`) have no owner column. A search with no root spans every workspace
(`memory-curator/src/lib/memory-search.service.ts:180-198`), and so does `listAll`
(`memory.store.ts:565-575`). The MCP `ptah_memory_search` with `global:true`
(`vscode-lm-tools/.../protocol-dispatcher.ts:3150-3177`) and the `ptah.memory.search` API without
options (`memory-namespace.builder.ts:107-135`) run without a root. A bot session that reached
these paths would read and write the same pool as every other session. Program decision 1 (user,
2026-11-18) sets private bot memory as the default and workspace memory only by explicit opt-in.
Decision 6 adds independent retain and purge of private memory on hard delete.

This phase adds the ownership boundary in storage, ports and hosts, with no bot execution and no
UI. Phase 2b starts bot sessions on top of it. The program says no bot execution surface may be
enabled before these checks pass (task-description.md:162).

## Classification

- Type: FEATURE. It adds a new capability: owner-partitioned memory and a real retention participant.
- Estimate: L. The change covers a migration, the store, search, the worker protocol, the curator,
  triggers, the observation queue, the prompt injector, the bots participant and two host
  compositions, across 6-8 projects. It has no UI.
- Priority: not defined here.

## Audit of current memory paths

E = reachable in Electron (`apps/ptah-electron/src/di/phase-2-libraries.ts:712`). C = reachable in
the CLI host: `cli-engine/src/lib/thoth/register-thoth-libraries.ts:123` registers the curator, and
if that registration fails, `:209-232` installs null fallbacks. VS Code uses null implementations
(`rpc-handlers/src/lib/host-profile/register-rpc-surface.ts:207-225`) and is out of scope.
Paths are under `libs/backend/` unless stated.

| # | Path | Kind | Today's scope | E | C |
|---|---|---|---|---|---|
| A1 | `memory-curator/src/lib/memory.store.ts:256` `insertMemoryWithChunks` (SQL :311) | single write sink | `workspace_root` = caller value or NULL | Y | Y |
| A2 | `memory-curator/src/lib/memory-curator.service.ts:258-300` PreCompact registration → `curate()` :474, insert :884 | capture from compaction | root = hook `cwd` only when the transcript read returns text (:298); no cwd, a read failure or an empty transcript → placeholder `curate({ sessionId })` with no root (:291-296) | Y | Y |
| A3 | `memory-curator/src/lib/triggers/memory-trigger.service.ts:524,529,803` session-end/stop/post-tool-use → `memory-curator/src/lib/observation-queue.store.ts` `enqueue` :337 (SQL :137); reads `drainForSession` :600, `peekForSession` :632, `countUnprocessed` :724; consume `markProcessed` :645; re-key `backfillSessionId` :688 ← `memory-trigger.service.ts:461 rekeySession` | observation capture, queue reads, consumption, re-key | root from payload; reads, consume and re-key filter by `session_id` only | Y | Y |
| A4 | `memory-curator/src/lib/triggers/memory-trigger.service.ts:604 flushSessionEnd` (drops session state and curator session at :625-629), `:646 curateSessionForTaskEnd`, `:941 tryEpisodeCurate`; boot dispatch `memory-curator/src/lib/triggers/boot-scan-runner.ts:279 options.run`, failure ledger `:307 recordFailure`, ledger retry `:411 retryFailures` → `:453 options.run` | curation of queued observations and transcripts, including restart replay and retry | root from in-memory session state, or from the boot scan / ledger entry; coalesce key `${root}::${sessionId}` (`memory-curator.service.ts:586`) | Y | Y |
| A5 | `memory-curator/src/lib/memory-writer.adapter.ts:53 upsert` (`IMemoryWriter`); callers `rpc-handlers/.../setup-rpc.handlers.ts:1884`, `memory-namespace.builder.ts:32` | direct upsert (wizard, `ptah.memory`) | candidates = `findBySubjectAndTier(subject, tier)` across every root (:55); kept when the embedded seed fingerprint equals the request's (:56-59); one match with the same hash → returns that row's id unchanged (:61-67); otherwise forgets every match (:71) and inserts with the request root (:73-89) | Y | Y |
| A6 | `memory-search.service.ts:307 search`, `:338 searchRich`, `:649 searchIndex`, `:753 timeline`, `:807 getObservations`; worker `search-worker-runtime.ts:317` | recall | named root / NULL-only / omitted = all | Y | Y |
| A7 | `agent-sdk/src/lib/helpers/memory-prompt-injector.ts:109 buildBlock` ← `sdk-query-options-builder.ts:2547`; `rpc-handlers/.../provider-session-start-options.ts:130` | per-turn recall injection | passes `cwd`; undefined cwd → all workspaces | Y | Y |
| A8 | `memory-prompt-injector.ts:176-250 buildSessionStartBlock` → `memory.store.ts:208 listSnapshot` / worker `search-worker.client.ts:223` ← `sdk-query-options-builder.ts:2479`, `provider-session-start-options.ts:127`, `apps/ptah-electron/src/di/provider-session-composition.ts:276-284` | startup snapshot | returns '' without root; cache key `[root, counts, revision]` (:193) | Y | Y |
| A9 | `memory.store.ts:428 getMergeTarget`, `:457 findMergeCandidates`, `:781 appendChunks`, `:437 findBySubjectAndTier` (no root predicate) | curator merge/consolidation | root-scoped except :437 | Y | Y |
| A10 | `retention/memory-lifecycle.service.ts:80`, `memory-retention.service.ts`; quarantine write path; restore `memory.store.ts:983 restoreQuarantined` (by ids, reason or all, plus a root) | decay/expiry/quarantine mutations | store-wide; restore by root | Y | Y |
| A11 | `rpc-handlers/src/lib/handlers/memory-rpc.handlers.ts` registration :166-183; handlers `memory:list` :310, `search` :328, `get` :365, `pin` :391, `unpin` :409, `forget` :425, `graph` :462, `stats` :501, `purgeBySubjectPattern` :592, `purgeJunk` :653, `listQuarantined` :973, `restoreQuarantined` :1026 | user management RPCs | list: omitted root = all (`memory.store.ts:573`); ID-based calls: no scope | Y | via CLI RPC surface |
| A15 | ID-based reads and mutations: `memory.store.ts:404 getById`, `:416 getActiveById`, `:614 getChunks`, `:214 getChunksAsync` → worker `search-worker.client.ts:237` → `search-worker-runtime.ts:353-354` (local fallback `:217`); `memory-search.service.ts:640` get, `:807 getObservations`; `:629 setPinned`, `:641 forget`, `:781 appendChunks` (curator :856) | direct access by a known id | none: any id in the database | Y | Y |
| A16 | Aggregates and listings: `memory.store.ts:173 graphSnapshot` (worker `search-worker.client.ts:159`, local `buildMemoryGraph`), `:883 stats`, `:920 listQuarantined`, `:225 getWriteCounter` | counts, graph, quarantine list | named root or all | Y | Y |
| A12 | `protocol-dispatcher.ts:3150` MCP `ptah_memory_search`; `memory-namespace.builder.ts:85` | agent tool recall | workspace by default; `global:true` = all | Y | Y |
| A13 | Delegated / child results | admission | No dedicated path. Searched `agent-sdk/.../sdk-subagent-completion.ts` (no memory refs) and `parentSessionId` users. A child is curated only as its own session via A2/A4 under its own cwd, or indirectly via the parent transcript. | Y | Y |
| A14 | Caches: `memory-search.service.ts:204 cacheScope`, write counters `memory.store.ts:225-248`, injector cache (:193) | cache keys | root only | Y | Y |

The owner id must flow through: session/hook payloads (A2-A4), curate input and its session key
(A4), the queue row and every queue read, consume and re-key (A3), boot-scan replay and ledger
retry (A4), the insert and direct writer (A1, A5), the worker request for search, snapshot, chunk
and graph reads (A6, A8, A15, A16), ID-based reads and mutations (A15), aggregates (A16), the
injector (A7, A8), cache keys (A14), and the bots retention participant.

## Scope

In scope:

- Owner column(s) and migration on owned memory data (memories and their chunks/FTS/vector rows
  through the parent, observation queue); repository/store filters; contract changes in
  `memory-contracts`; owner-context plumbing in `agent-sdk` and the curator; real memory
  `BotRetentionParticipant` registered in Electron and CLI compositions.
- A host-neutral way to associate a session (and a delegated child of it) with an owner context,
  exercised by fixtures; 2b will be its first production caller.

Out of scope:

- Bot execution, session start/resume, Talk to bot, delegation runtime — phase 2b.
- Any UI, including showing bot memory in the Memory panel — later phase with design.
- Schedules, catch-up, gateway dispatch — phases 3a/3b.
- Run-history retention participant (history purge) — phase 2b owns run tables.
- Knowledge-agent corpora (`corpus_memories`, `0018_corpora.ts:28`; `buildCorpusBlock` :295) —
  explicit user-built corpora, not session capture; revisit in 2b if a bot may select a corpus.
- VS Code host — no SQLite memory there (null implementations).

## Requirements

Terms: **owned row** = memory or observation row tagged with a bot owner id. **Unowned row** =
owner NULL (all rows that exist today). **Owner context** = `{ botId, memoryScope, workspaceRoot }`
supplied by the host for a session; absent for every non-bot session. **Bot provenance** = a
host-held, durable record that a session id (and any id it is re-keyed to) belongs to a bot, kept
across session teardown, restart, boot-scan replay, ledger retry and re-key. A session without bot
provenance is an ordinary session.

**Effective partition** (defined once; every bot read and write below uses it). Definition scope
(user / workspace) only decides which roots a run may use (phase 1 save rule,
`bot-application.service.ts:488-507`); it does not choose the partition. `memoryScope` does:

| `memoryScope` | Partition | Root rule (reads and writes alike) |
|---|---|---|
| `private` | owner = bot id, root = the run's canonical root | root required |
| `workspace` W | owner NULL, root = canonical W | the run's canonical root must equal W (program :74, :238) |

For a bot call (tool, `ptah.memory`, snapshot, recall, capture, ID-based access): an omitted root,
a root that does not match the rule, a NULL-only scope, or `global:true` is a typed refusal before
any read or write (program :162 "omitted roots do not widen recall"). Tool arguments never widen or
change the partition.

### 1. Ownership storage and migration

Persistence — stores an owner id on memory and queued-observation rows — so ownership survives
restart and can be filtered and purged.

1. When the migration runs on a database with existing memory and observation rows, the system
   shall add the owner field as NULL on every existing row and change no other column value
   (fixture: row-by-row comparison before/after).
2. When the migration runs, it shall run after every existing migration, leave earlier
   migrations unchanged, and the highest-version assertions shall be updated to its version
   (R6).
3. When an owned row's chunks are read via FTS or vector search, the system shall resolve the
   owner from the parent memory row, so no chunk is returned without its owner filter applied.
4. When a bot is tombstoned with memory=keep, the system shall keep the owner id on every owned
   row (never NULL), per program line 84.

### 2. Capture tagging

Curator and memory writer — tag every write made under an owner context — so private memory lands
in the owner's partition.

1. When a session has owner context, every row produced by A2, A3, A4 and A5 for that session
   shall land in its effective partition (owner and root as in the table above).
2. When the session's root breaks the root rule of its partition, the capture shall be refused
   and logged, and no row written.
3. When the curator merges into an existing memory (A9), the system shall only consider targets
   with the same owner id (NULL matches NULL) and the same root; an owned candidate never merges
   into an unowned row or another bot's row, and vice versa.
4. When a PreCompact or flush for a bot session has no cwd, or has a valid cwd but the transcript
   read fails or returns no text, the system shall not write a placeholder or rootless row; it
   shall record a deferral or refusal instead. For an ordinary session the placeholder pass
   (A2 :291-296) is unchanged.
5. When queued observations are drained, peeked, counted, marked processed or re-keyed (A3), the
   operation shall act only on rows of the caller's partition; a re-key shall leave owner tags
   unchanged and shall be refused when the source and target ids carry different bot provenance.
6. When a session has bot provenance but its owner context cannot be resolved at capture time
   (after `flushSessionEnd` teardown, process restart, boot-scan replay, ledger retry, re-key, or a
   failed lookup), the system shall defer or refuse before reading the transcript or draining
   queue rows, and shall write no row and mark no queue row processed.
7. When a session has no bot provenance, capture shall behave as today, including restart replay
   and retry.

### 2a. Direct-writer replacement (A5)

1. When `IMemoryWriter.upsert` runs under owner context, candidate lookup, the unchanged-id
   return, replacement and deletion shall consider only rows of the effective partition; it
   shall never return the id of, forget, or replace a row outside that partition. For a private
   bot that excludes every unowned row and every other owner's row. For a workspace-memory bot
   (partition = unowned rows of canonical W) that excludes every owned row and every unowned
   row of another root or of the NULL root.
2. When it runs without owner context, it shall consider only unowned rows and otherwise keep
   today's behaviour: subject + tier lookup across roots, seed-fingerprint match, hash check,
   forget-then-insert, and the `inserted` / `unchanged` / `replaced` statuses.
3. Fixture: identical subject, tier and fingerprint seeded for bot A, bot B and an ordinary row;
   for each caller, assert an unchanged upsert returns only its own id and a replacing upsert
   deletes only its own row, leaving the other two byte-identical. Repeat for workspace-memory
   bot C (partition = unowned W1) with colliding seeds owned by A in W1, unowned in W2 and
   unowned with a NULL root. Both unchanged and replacing upserts touch only the unowned W1
   row.

### 3. Search and recall filters

Storage boundary — every read and mutation path (A6-A12, A15, A16), on the worker and the local
fallback alike — authorizes against the effective partition — so no caller sees or changes
another partition, even with a known id.

1. When recall runs with owner context, the system shall return only rows of its effective
   partition: owner X and root R for private; unowned rows of W for workspace memory.
2. When recall runs without owner context (any non-bot session or RPC), the system shall return
   no owned row, for every scope including omitted root and MCP `global:true`.
3. When a bot call breaks the root rule (omitted, mismatched, NULL-only, `global:true`), the
   system shall return a typed refusal, not a search across workspaces and not a silent empty page.
4. When the search worker serves the request (A6, A8, A15, A16), the partition shall cross the
   worker protocol; cache keys (A14) and the session-start cache key shall include the owner, so
   a cached page for one owner is never served to another.
5. When a result is ranked, limited, paginated or counted, the partition filter shall apply
   before ranking, limits, offsets and aggregates, so a visible page is never short because
   hidden rows were selected first.
6. When an ID-based read (`memory:get`, chunks by id on worker and local paths, observations by
   id) names a row outside the caller's partition, the system shall return exactly the result it
   returns today for a nonexistent id (`memory:get` → `{ memory: null, chunks: [] }`).
7. When an ID-based mutation (`pin`, `unpin`, `forget`, `restoreQuarantined` by ids, curator
   `appendChunks`) names a row outside the caller's partition, the system shall return the
   result it returns today for a nonexistent id (`pin`/`unpin` → `{ success: false }`, `forget`
   → its current nonexistent-id result, restore → not counted) and leave that row unchanged.
   Authorization uses the parent memory row, so chunks, FTS and vector rows follow their parent.
8. When an aggregate or listing runs (`memory:graph`, `memory:stats`, `memory:listQuarantined`,
   write counters), it shall include only rows of the caller's partition; without owner context
   that is unowned rows under today's root semantics.

### 4. Startup snapshots

1. When the session-start block is built with owner context, it shall list only rows of the
   effective partition; for a non-bot session it shall be byte-identical to today's output for
   the same data set minus owned rows, including the '' result without a root.
2. When a bot session-start call breaks the root rule, the system shall raise the typed refusal
   before the no-root early return (`memory-prompt-injector.ts:182`) and outside the
   optional-listing fallback (`:248-252`), so the refusal reaches the host instead of becoming ''
   or a logged skip.

### 5. Compaction, curation and lifecycle

1. When compaction or idle/session-end curation runs for an owned session, the extracted
   memories shall be written per requirement 2, and merge candidates shown to the curator LLM
   shall come only from the same partition.
2. When lifecycle decay, expiry or quarantine/restore (A10) touches an owned row, it shall never
   change or clear its owner; restore shall return the row to the same owner.
3. When existing bulk maintenance runs (`memory:purgeJunk`, `memory:purgeBySubjectPattern`,
   `deleteBySubjectPrefix`), it shall not delete owned rows.

### 6. Delegated-result admission

Admission is checked against the trusted parent's effective partition (program :98 "no broader
memory"). 2a adds no delegation runtime; the host-neutral association is exercised by fixtures.

1. When a child session or delegated result is associated with a live private parent, captured
   rows shall carry the parent's owner id and root.
2. When it is associated with a live workspace-memory parent, captured rows shall be unowned with
   the parent's configured root W.
3. When a session is a known delegate (it has bot provenance as a child) and its association is
   missing or invalid, its parent bot is tombstoned or missing, or its root differs from the
   parent partition's root, admission shall be refused before any capture input is read and no
   row written.
4. When a session has no association and no bot provenance, capture shall behave as today.

### 7. Missing owner context and legacy rows

1. When a caller requests private-memory access (read, write, list, purge) without a valid owner
   id, the system shall refuse with a typed error and perform no read or write.
2. When any path runs, the system shall never assign an owner to an existing unowned row
   (no backfill, no merge-adoption, no lazy tagging on read).
3. When owner context is used at recall, at cache lookup, or at write commit (including queued
   observations drained later, boot-scan replay, and a stale context held by the other host),
   the system shall confirm that the owner bot exists and is not tombstoned in the same database
   at that moment; otherwise it shall refuse, serve no cached page, and write no row.

### 8. Retain/purge on bot delete

Bots application service — uses a real memory participant — so hard delete honours decision 6.

1. When `bots:delete` runs with memory=purge, the system shall remove only rows owned by that bot
   (memories, chunks, FTS and vector entries, queued observations) in the same transaction as the
   tombstone; the reported memory count shall equal the number of owned `memories` rows removed
   (derived chunk/FTS/vector rows and queued observations are removed but not counted; R7).
2. When memory=keep, owned rows shall remain, still owned by the tombstone id, and be unreachable
   by every read path (7.3: no live owner context can name a tombstone).
3. When the purge, the tombstone write, or any memory change of the delete fails, the system
   shall roll back all of them in one rollback boundary; no partial purge and no tombstone.
4. When the memory store is unavailable (null fallback), delete with memory=purge or keep shall be
   refused with `BOT_RETENTION_UNAVAILABLE`, not reported as zero.
5. When bot A is purged, bot B's owned rows and all unowned rows shall be unchanged (count and
   content).
6. The history participant behaviour from phase 1 (non-zero history refuses) shall be unchanged.
   2a registers no history participant; with zero history, both history choices shall give the
   same memory outcome, and a stub participant reporting non-zero history shall still refuse
   with `BOT_RETENTION_UNAVAILABLE` and change no memory row. End-to-end history deletion evidence
   belongs to 2b.
7. When a write for the bot is already queued, or a recall page for it is cached, at delete time,
   then after keep or purge commits the queued work shall create no owned row and the cache shall
   serve no page for that bot (7.3).
8. When the bot is archived (not deleted), its owned rows shall stay unchanged and owned; after
   restore they shall be recallable again under the same partition.

### 9. Host parity

1. When the Electron container and the CLI (`cli-engine`) container are composed, both shall
   resolve the same owner-aware memory port and the same memory retention participant
   implementation (fixture resolves both and asserts identity of type and behaviour on one
   shared on-disk database). The same owner-aware capture and read probe (one private capture,
   one recall, one ID-based get of a foreign id) and the delete matrix shall run through both
   compositions with identical results.
2. When CLI curator registration fails and fallbacks are installed, owned access shall be refused
   (7.1) rather than served by a null reader as success.
3. No bot execution surface (RPC, CLI command, trigger) shall be added or enabled by this phase.

## Non-functional requirements

- Compatibility: non-bot sessions keep current behaviour (preserve list); migration is forward-only
  and non-destructive; existing memory specs pass unchanged except where they assert schema
  version. Checked by a before/after comparison: capture representative legacy responses
  (`memory:list` full first page, `memory:search`, `memory:stats`, `memory:graph` node/edge
  counts, `memory:listQuarantined`, the session-start block at its limit, MCP `global:true`)
  on the seed without owned rows, add owned rows, and assert byte-identical responses, counts
  and page fill.
- Security: owner id comes only from host-held owner context, never from tool arguments, prompt
  text or MCP parameters.

## Fixture plan

Bots: A (user scope, private) and B (workspace scope W1, private); C (workspace scope W1,
`memoryScope` workspace W1) and D (user scope, `memoryScope` workspace W1) for the opt-in path.
Bot D is seeded directly through the repository as a storage/port fixture. Phase 1's
`editable` validation (`libs/backend/bots/src/lib/bot-application.service.ts:216,243,488-495`)
still rejects workspace memory on a user-scope definition in the create/update RPCs. 2a does not
change that save path. Phase 2b changes it, with canonical-root authorization, before D can run
(decision R7).
Two workspaces W1, W2. Seed: unowned rows in W1, W2 and NULL root; A-owned in W1, W2; B-owned in
W1; one quarantined row per partition; colliding direct-writer seeds (2a.3).

| Probe | A@W1 | A@W2 | B@W1 | C@W1 / D@W1 | non-bot@W1 | non-bot omitted root / global | no owner but private requested |
|---|---|---|---|---|---|---|---|
| recall/search, ranked + limited | A∩W1 | A∩W2 | B∩W1 | unowned∩W1 | unowned∩W1 | unowned, all roots | refusal |
| startup snapshot | A∩W1 | A∩W2 | B∩W1 | unowned∩W1 | today's minus owned | '' (no root) | refusal |
| capture | A,W1 | A,W2 | B,W1 | unowned W1 | unowned | unchanged | refusal |
| compaction merge targets | A∩W1 | A∩W2 | B∩W1 | unowned∩W1 | unowned∩W1 | n/a | refusal |
| get / chunks (worker and local) of a foreign id | not-found | not-found | not-found | not-found | not-found | not-found | refusal |
| pin / unpin / forget / restore / appendChunks of a foreign id | no change | no change | no change | no change | no change | no change | refusal |
| graph / stats / listQuarantined | A∩W1 | A∩W2 | B∩W1 | unowned∩W1 | today's minus owned | today's minus owned | refusal |

Bot root-rule probes (tools, snapshot, recall, capture): A or B with root omitted, NULL-only or
`global:true` → refusal; C or D at W2 → refusal; B at W2 → refusal.

Capture provenance probes: A's session after `flushSessionEnd` teardown, after a restart with
queued rows and a boot-scan replay, on a ledger retry, after a re-key, and with a failed context
lookup → deferral/refusal, no transcript read, no queue row consumed, no row written. A@W1 with
valid cwd and an empty transcript → no placeholder row. Ordinary session with valid cwd and an
empty transcript → today's placeholder pass.

Delegate probes (host-neutral association, no runtime): child of A@W1 → A,W1; child of C@W1 →
unowned W1; known delegate with missing association, invalid association, tombstoned parent,
missing parent, or child at W2 under an A@W1 parent → refused, no row; unrelated ordinary
session → today's behaviour.

Delete matrix (2a): A with memory keep/purge, each with history keep and history purge (zero
history, no history participant) → identical memory outcome per memory choice; stub history
participant with non-zero history → `BOT_RETENTION_UNAVAILABLE`, no memory change. Assert A
`memories` rows gone/kept and the reported count, chunk/FTS/vec rows and queued rows gone/kept, B
and unowned rows unchanged, rollback of memory and tombstone on injected failure, refusal under
null fallback. Run with an already queued A write and a warm A cache (8.7). Archive A → rows
unchanged; restore → recallable. Run the matrix and one capture/read probe once with the Electron
composition and once with the CLI composition against the same database file; with CLI fallbacks
installed, owned access and delete are refused. End-to-end history deletion is 2b evidence.

Compatibility comparison: see the Compatibility requirement. Migration fixture: pre-migration DB
with legacy rows → all NULL owner after, other columns identical.

## Decisions

| # | Decision | Options | Evidence | Reversible |
|---|---|---|---|---|
| R1 | Owned rows keep their capture root; private reads filter owner AND root, so a user-scope bot's private memory does not cross workspaces in 2a. | per-root; bot-wide across roots | Program :162 "preserve ownership and workspace filters", "omitted roots do not widen recall" | Yes — rows keep both tags |
| R2 | The partition follows `memoryScope`, not definition scope: private bots do not read unowned memory; workspace-memory bots (any definition scope) read/write only unowned rows of W, with a canonical root match on reads and writes. | private+shared; private only | Decision 1 (program :250); program :74, :238 canonical root match | Yes |
| R7 | The production save path for a user-scope bot with workspace memory stays as phase 1 left it (rejected). 2a proves the storage/port partition with a directly seeded bot D; phase 2b allows the save with canonical-root authorization. | change in 2a; defer to 2b | Round-2 review; `bot-application.service.ts:488-495`; program :74 permits the case; 2a has no execution, so nothing can run D yet | Yes |
| R3 | Owned rows are hidden from all existing non-bot reads and bulk maintenance. | hide; show in RPCs | Isolation acceptance; no UI in 2a | Yes (later UI phase) |
| R4 | Purge and keep run in one SQLite transaction with the tombstone; liveness is rechecked at read, cache and write commit (7.3) so stale work cannot outlive the commit. | atomic + liveness; best effort | Bots repo and memory store share `PERSISTENCE_TOKENS.SQLITE_CONNECTION` (`sqlite-bot-repository.ts:93`, `memory.store.ts:164`); write counters are per root (`memory.store.ts:225-248`); phase 1 forbids cross-store best-effort deletion | No (policy) |
| R5 | A bot call that breaks the root rule is a typed refusal, not empty. | refusal; empty | Program :162; empty would mask wiring bugs | Yes |
| R6 | Migration ordering is an integration check. The registry ends at version 87 at this snapshot (`migrations/index.ts:570`); the coordinator rechecks the next free number before integration. | — | Phase 1 renumbered 0080→0084 after a main merge | Yes |
| R7 | The reported memory count is owned `memories` rows removed; derived and queued rows are not counted. | parents only; all rows | `BotRetentionParticipant.inspect` returns one `memory` number (`bot-application.service.ts:45-52`) | Yes |
| R8 | A hidden id returns the same result as a nonexistent id, not a new error. | not-found; typed error | Preserves `memory:*` response shapes (A11) and does not reveal that the id exists | Yes |

## Preserve list (non-bot sessions)

- Search scope semantics for unowned rows: named root / NULL-only / omitted = all
  (`memory-search.service.ts:180-198`), including MCP `global:true` and `ptah.memory.search`
  global fallback.
- Each ordinary API keeps its own root semantics: `memory:list` omitted root = all
  (`memory.store.ts:573`), `listQuarantined` undefined vs NULL root (`:920`), `stats` and `graph`
  as today; ID-based calls stay unscoped among unowned rows.
- Session-start block returns '' without a root; content and limits for a root unchanged
  (`memory-prompt-injector.ts:182`, `:238-245`).
- PreCompact with no cwd, or with an empty transcript, still runs the placeholder pass for
  ordinary sessions (A2).
- Direct writer: subject + tier lookup across roots, seed-fingerprint match, hash check,
  forget-then-insert and statuses (A5), within unowned rows.
- Quarantine hiding (`ACTIVE_MEMORY`), lifecycle decay/expiry, merge rules, boot scan, idle/
  session-end/task-end triggers and coalescing.
- All `memory:*` RPC request/response shapes; corpus behaviour.
- CLI null-fallback registration for non-bot use; VS Code null implementations.
- Phase 1 bots behaviour: archive/restore, revisions, avatar retention, history participant rule.

## Stakeholders

| Stakeholder | Need | How they judge it |
|---|---|---|
| User with bots | Bot memory is private and deletable per bot | Delete matrix fixtures; no leak in isolation matrix |
| Non-bot user | Nothing changes | Preserve-list specs pass unchanged |
| Phase 2b implementer | A port that takes owner context and refuses misuse | 2b starts sessions without touching storage |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| A read or mutation path is missed (e.g. `findBySubjectAndTier` :437, worker `chunks` :354, `timeline`) and leaks or changes owned rows | MEDIUM | HIGH | Architect enumerates every `memories` and `observation_queue` statement; tester adds a spec per audit row A3-A16 with a known foreign id |
| Bot provenance is lost across teardown or restart and replay writes an unowned row | MEDIUM | HIGH | Requirement 2.6; tester runs the provenance probes |
| Cache serves one owner's page to another | MEDIUM | HIGH | Requirement 3.4; fixture alternates owners on identical query |
| Migration collides with main | MEDIUM | LOW | Coordinator rechecks version after every main merge (R6) |
| Purge misses vector/FTS rows | LOW | MEDIUM | Delete fixture counts FTS and vec rows before/after |

## Open questions

- Should a user-scope bot later recall its private memory across workspaces (R1 alternative)?
  Non-blocking; user decides before 2b ships Talk to bot.
- Should the Memory panel show bot-owned rows (R3)? Non-blocking; belongs to a UI phase.
- Program :74 lets a run declare it needs no workspace. Should such a private run get memory
  (for example an owner-only partition with no root), or run without memory? 2a refuses an
  omitted root; non-blocking, user decides before 2b starts such runs.

## Review responses

Response to `task-description-review.md` (REVISE, 9 findings). All accepted; none disputed.

1. Added bot provenance (Terms), 2.4 (no placeholder for a bot with empty transcript), 2.5 (queue
   reads, consume, re-key scoped), 2.6-2.7 (fail closed before reading inputs; ordinary sessions
   unchanged), A2/A3/A4 rows, and restart/replay/retry/re-key/empty-transcript probes.
2. Added A15 (ID-based reads and mutations, worker chunk dispatch and local fallback) and A16
   (graph, stats, quarantine listing, counters); split A10 and A11; requirements 3.6-3.8 with
   not-found results for hidden ids (R8); foreign-id fixture rows.
3. Corrected A5 to the subject/tier lookup and fingerprint match; added section 2a with the
   partition rule, the unowned-only legacy behaviour and colliding-seed fixtures.
4. Defined effective partition once (Terms table) separate from definition scope; root rule for
   omitted, mismatched, NULL-only and `global:true` on every bot call; 4.2 refuses before the
   injector early return and fallback; R1/R2/R5 cite program :74, :162, :238; bot D added.
5. Rewrote section 6 against the parent's effective partition (private and workspace-memory),
   with refusal for a known delegate's missing/invalid association, tombstone, missing parent
   or root mismatch; delegate probes added.
6. Added 7.3 (liveness at recall, cache and write commit, including queued work and the other
   host), 8.3 (one rollback boundary), 8.7 (queued write and warm cache), R4 and R7 (count).
7. Delete matrix now asserts memory outcomes under both history choices with the existing
   refusal for non-zero history; 2b owns end-to-end history evidence; archive added (8.8); 9.1
   runs the capture/read probe through both hosts; CLI fallback refusal kept.
8. Compatibility requirement now names a before/after comparison of pages, counts, graph,
   quarantine list and snapshot limit; 3.5 applies the partition before ranking, limits and
   aggregates; preserve list states each API's root semantics and the direct-writer identity.
9. Audit paths are repository-relative with dispatch and retry lines; A2 corrected; 1.2 and R6
   make the migration number an integration check against version 87 at this snapshot.

## Handoff

- Next specialist: software-architect.
- Why: the shape of owner-context propagation across hooks, worker protocol and two hosts is the
  open question; no external unknowns.
