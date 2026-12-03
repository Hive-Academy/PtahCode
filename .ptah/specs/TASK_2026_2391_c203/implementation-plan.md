# Implementation Plan - TASK_2026_2391_c203 (bots phase 2a, part A: design)

## Inputs and constraints

- Requirements used: `task-description.md` (reqs 1-9, 2a, R1-R8, audit A1-A16), `decisions.md` D1-D6,
  `context.md`, both review files. Paths below are under `libs/backend/` unless stated.
- Corrections applied: none. Design handoff: none (backend only, no UI).
- Missing decision-critical input: none. Canonical-root normalisation is an assumption (P12).
- Dependency rules (verified, `eslint.config.mjs:288-405`): `bots` = `type:data-access` (may import
  only data-access/util); `memory-curator`, `agent-sdk` = `type:feature`; `memory-contracts` =
  `type:core` (core/util only); `persistence-sqlite`, `platform-core`, `shared` = `type:util`.
  Hence: bots must not import memory-contracts or memory-curator; memory-curator may import bots and
  persistence-sqlite; platform-core (`IMemoryWriter`) cannot import memory-contracts.

## 1. Contracts

### 1.1 memory-contracts: `src/lib/memory-owner.ts` (CREATE, exported from `src/index.ts`)

```ts
import type { BotMemoryScope } from '@ptah-extension/shared'; // rpc-bots.types.ts:17 (util: allowed)

/** Host-held only. Never parsed from tool args, RPC params or hook payloads. */
export interface MemoryOwnerContext {
  readonly botId: string;
  readonly memoryScope: BotMemoryScope;   // {kind:'private'} | {kind:'workspace'; workspaceRoot}
  readonly workspaceRoot: string;         // canonical root of the run (required)
}
export type MemoryPartition =
  | { readonly kind: 'unowned'; readonly root: string | null | undefined } // today's semantics
  | { readonly kind: 'owned'; readonly ownerBotId: string; readonly root: string }
  // Round 3 F6: an admitted workspace-memory bot (C/D). Unowned rows at exactly `root` in EVERY
  // RootMode, 'id' included. Only `resolveMemoryPartition` with a bot context produces it.
  | { readonly kind: 'workspace'; readonly root: string };
export type MemoryOwnershipErrorCode =
  | 'OWNER_CONTEXT_MISSING' | 'ROOT_RULE_VIOLATION' | 'OWNER_NOT_LIVE'
  | 'PROVENANCE_UNRESOLVED' | 'DELEGATE_ADMISSION_REFUSED' | 'MEMORY_UNAVAILABLE';
export class MemoryOwnershipError extends Error {
  constructor(readonly code: MemoryOwnershipErrorCode, message: string);
}
/** Pure. private -> owned(botId, ctx.workspaceRoot); workspace W -> workspace(W) and
 *  requires canonical(ctx.workspaceRoot) === canonical(W); empty/missing root -> ROOT_RULE_VIOLATION.
 *  undefined ctx -> unowned(rootArg) (non-bot caller, today's semantics minus owned rows). */
export function resolveMemoryPartition(
  ctx: MemoryOwnerContext | undefined, rootArg?: string | null,
): MemoryPartition;

export interface IMemoryOwnerLiveness { isLive(botId: string): boolean } // sync, same DB
export interface BotSessionProvenance {
  readonly sessionId: string; readonly botId: string;
  readonly workspaceRoot: string; readonly parentSessionId: string | null;
}
export interface IBotSessionProvenance {
  get(sessionId: string): BotSessionProvenance | null;
  /** Throws PROVENANCE_UNRESOLVED when from/to carry different bots. */
  rekey(fromSessionId: string, toSessionId: string): void;
}
/** Capture-time resolution: none = ordinary session (today's behaviour). */
export type CaptureOwnerResolution =
  | { readonly kind: 'none' }
  // Round 3 F5: carries the admitted access (partition AND principalBotId), not a bare context,
  // so C/D keep their liveness principal through curate (3.1 Liveness, Capture).
  | { readonly kind: 'bot'; readonly access: AdmittedBotAccess };
export interface IMemoryOwnerResolver {
  /** Throws MemoryOwnershipError (PROVENANCE_UNRESOLVED | OWNER_NOT_LIVE |
   *  DELEGATE_ADMISSION_REFUSED | ROOT_RULE_VIOLATION); never returns 'none' for a session
   *  that has a provenance row. */
  resolveForSession(sessionId: string, cwd: string | null): CaptureOwnerResolution;
}
export interface IOwnedMemoryWriter { // A5 owner-aware upsert (P5)
  upsertOwned(req: MemoryWriteRequest, owner: MemoryOwnerContext): Promise<MemoryWriteResult>;
}
```

Tokens added to `MEMORY_CONTRACT_TOKENS` (`memory-contracts/src/lib/tokens.ts:1-11`, Symbol.for):
`MEMORY_OWNER_LIVENESS`, `BOT_SESSION_ASSOCIATION`, `MEMORY_OWNER_RESOLVER`, `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION` (F2/F3, 3.1).
`MemoryWriteRequest`/`MemoryWriteResult` are imported from platform-core
(`platform-core/src/interfaces/memory-writer.interface.ts:10`; util, allowed from core).

### 1.2 Port changes (non-breaking trailing optional parameter)

- Superseded by 3.1 (F2) and round 3 F7: `IMemoryReader`, `IMemoryLister` and
  `IMemoryUsageRecorder` (`memory-reader.port.ts:31-49`, `memory-usage-recorder.port.ts:9-11`)
  keep their current signatures with no trailing `owner?`; they always mean the unowned
  partition. Bot reads, revision and usage go through `IBotMemoryAccess` only.
- Null implementations (`null-implementations.ts`): when `owner` is defined, throw
  `MemoryOwnershipError('MEMORY_UNAVAILABLE')` (req 9.2); without owner, unchanged.
- `ISqliteSearchWorker` (`search-worker.port.ts:33-55`): every memory method (searchMemory,
  listMemories, graphMemories, getChunks) keeps its current positional arguments and gains a
  trailing optional `partition?: MemoryPartition` (round 3 F10, seam S4). Absent → the runtime
  applies `unowned(<positional root>)` in that method's today mode ('search', 'exact', 'exact',
  'id'), i.e. today's semantics minus owned rows. Present → the partition is authoritative and the
  positional root is ignored (callers pass the partition root there). Protocol schemas
  `search-worker.protocol.ts:68,93,101,108` gain an optional zod `partition` discriminated union
  (`unowned` | `owned` | `workspace`); `'chunks'` carries it too (A15).
- `MemoryStore` / `MemorySearchService` public methods take `partition: MemoryPartition` (or
  the admitted access at `IBotMemoryAccess`, 3.1) instead of raw root, so no call site can skip the filter.

### 1.3 Bots and persistence ports

- `persistence-sqlite/src/lib/bots/bot-repository.ts` gains a narrow interface
  `BotLivenessReader { findLiveById(id: string): StoredBot | null }` (any scope,
  `deleted_at IS NULL`), implemented by `SqliteBotRepository`. `BotRepository` (`:61`) gains only
  `delete(id, scope, expectedRevision, retention, inTransaction?: readonly BotDeleteHook[])`
  with `type BotDeleteHook = (botId: string, retention: BotRetention) => void`
  run synchronously inside `atomic()` (`sqlite-bot-repository.ts:248-291, 452-480`).
  `BotDeleteResult` (`:36`) is unchanged; the application captures `memoryRemoved` in its hook
  closure (seam S1, Batches), so no typed `BotRepository` fake changes. Update the doc comment at `:55-60`
  ("never claims to purge external assets") to say hooks run inside the transaction.
- `bots/src/lib/bot-application.service.ts:45-52` `BotRetentionParticipant` becomes:

```ts
export interface BotRetentionParticipant {
  inspect(bot: BotRecord): { memory: number; history: number; activeWork: boolean; supported: boolean };
  /** Present only on a participant that owns bot memory transactionally. */
  readonly ownsMemory?: true;
  applyInTransaction?(botId: string, retention: BotRetention): { memoryRemoved: number };
}
```

  `BOTS_TOKENS.RETENTION_PARTICIPANT` (`bot-ports.ts:103-108`) is added; `register-bots-services.ts:40`
  falls back to `c.isRegistered(token) ? c.resolveAll(token) : []` when `deps.retentionParticipants`
  is absent (lazy, inside the existing factory).
- Typed refusals: memory paths throw `MemoryOwnershipError`; RPC-facing bot delete keeps
  `BotDomainError('BOT_RETENTION_UNAVAILABLE')`. Hidden ids return today's not-found shapes (R8).

## 2. Storage

### 2.1 Migration `0088_memory_owner` (persistence-sqlite, CREATE + register in `migrations/index.ts` after `:565`)

```sql
ALTER TABLE memories ADD COLUMN owner_bot_id TEXT NULL;
ALTER TABLE observation_queue ADD COLUMN owner_bot_id TEXT NULL;
CREATE INDEX idx_memories_owner_root ON memories(owner_bot_id, workspace_root)
  WHERE owner_bot_id IS NOT NULL;
CREATE INDEX idx_obs_queue_owner ON observation_queue(owner_bot_id, session_id)
  WHERE owner_bot_id IS NOT NULL;
CREATE TABLE bot_session_provenance (
  session_id TEXT PRIMARY KEY, bot_id TEXT NOT NULL, workspace_root TEXT NOT NULL,
  parent_session_id TEXT NULL, created_at INTEGER NOT NULL);
CREATE INDEX idx_bot_session_provenance_bot ON bot_session_provenance(bot_id);
-- Round 3 F1: owner-isolated lexical index. Owned chunk text never enters memory_chunks_fts.
-- Round 4 F1: durable routing metadata. Index membership is never inferred from FTS contents.
ALTER TABLE memory_chunks ADD COLUMN owned INTEGER NOT NULL DEFAULT 0 CHECK (owned IN (0, 1));
CREATE TRIGGER memory_chunks_owned_consistent BEFORE INSERT ON memory_chunks
  WHEN new.owned IS NOT ((SELECT owner_bot_id FROM memories WHERE id = new.memory_id) IS NOT NULL)
  BEGIN SELECT RAISE(ABORT, 'memory_chunks.owned must match the parent owner'); END;
CREATE VIRTUAL TABLE memory_chunks_owned_fts USING fts5(text, tokenize='porter unicode61');
CREATE TRIGGER memories_owner_immutable BEFORE UPDATE OF owner_bot_id ON memories
  WHEN old.owner_bot_id IS NOT new.owner_bot_id
  BEGIN SELECT RAISE(ABORT, 'memories.owner_bot_id is immutable'); END;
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
```

- No FK to `bots`: tombstones keep the id (req 1.4, 8.2); a FK `ON DELETE SET NULL` would violate it.
- Chunks/vec get no owner column: owner resolves through the parent join (req 1.3). Purge cascades via
  `memory_chunks` FK `ON DELETE CASCADE` (`0002_memory.ts:39`), the rewritten `memory_chunks_ad`
  above and `memory_chunks_vec_ad` (`0019_memory_chunks_vec_cleanup.ts:16`), `foreign_keys = ON`
  (`sqlite-connection.service.ts:107`).
- Owner-isolated FTS (round 3 F1). Verified current shape: `memory_chunks_fts` is an
  external-content FTS5 table over `memory_chunks` (`0010_fts5_porter.ts:20-29`, columns
  `chunk_id UNINDEXED, text`), maintained by `memory_chunks_ai/_ad/_au` (`0002_memory.ts:53-62`),
  which 0010 keeps by name (`0010_fts5_porter.ts:10-14`); 0017 adds only `memory_concepts_fts` and
  `memories_concepts_ad` (`0017_memory_schema_v2.ts:36-43`); 0019 adds only the vec trigger. 0088
  replaces the three chunk triggers with the bodies above (same names, so 0019 and every
  `DROP TRIGGER` elsewhere stay valid) and adds `memory_chunks_owned_fts`, a regular (not
  external-content) FTS5 table holding owned chunk text keyed by the chunk rowid.
  - Routing: the AI/AU triggers read the parent's `owner_bot_id`; the parent always exists at chunk
    insert (FK, `0002_memory.ts:39`). The AD trigger cannot read the parent under a cascade (the
    parent is already gone), so it routes by membership in `memory_chunks_owned_fts` (rowid
    lookup), and the external-content `'delete'` is issued only for a rowid that the unowned index
    holds. Trigger statements run in body order, so the membership test precedes the owned delete.
  - Immutability: `memories_owner_immutable` makes routing stable for a row's lifetime; lifecycle,
    compaction and re-key never write `owner_bot_id` (3, 3.1), and the insert path sets it once.
  - Existing data: every pre-0088 row is unowned, so `memory_chunks_fts` content, `_docsize`,
    `_data` and therefore every unowned BM25 statistic is byte-identical after the migration; the
    owned table starts empty; no backfill and no `('rebuild')`
    (`[[project_fts5_external_content_column_mismatch]]`, `memory.store.ts:1053`).
  - Statistics: unowned BM25 (document count, average length, term frequency) is computed over
    unowned chunks only, exactly as today; owned rows can never move an unowned rank, score,
    `LIMIT` page or RRF fusion. Owned BM25 is computed over all owned chunks of all bots: another
    bot's rows can shift an owned score or order but never visibility, because the partition
    predicate filters before `LIMIT` (risk K6, accepted).
  - Migration spec additions: trigger routing (owned insert lands only in the owned table, unowned
    only in the shared one), cascade purge leaves both `_docsize` tables consistent, an
    `UPDATE memory_chunks SET text` round-trips in the right table, the owner-update trigger aborts,
    and a pre-0088 fixture keeps `memory_chunks_fts_docsize`/`_data` byte-identical.
- Compatibility: additive nullable columns, existing rows NULL (req 1.1); `Migration` has no down
  (`migrations/index.ts:120`). Downgrade (corrected, F8): an older build refuses to open a DB whose
  ledger is ahead of its bundle (`migration-runner.ts:88-98`, "Refusing to downgrade"), so a pre-0088
  binary never reads owned rows; it fails to open the DB instead. The user must upgrade or restore
  an older DB file. Recovery is documented in risk K3; no down migration is added.
- Specs: new `0088_memory_owner.spec.ts` modelled on the 0087 spec. It asserts row-by-row
  before/after equality and, with the real `MIGRATIONS` registry (`migrations/index.ts`), that the
  entry after version 87 is 88 named `0088_memory_owner`, that 88 is the last entry, and that a
  ledger at 87 migrates to 88 through `SqliteMigrationRunner`. A runner-level case seeds a ledger
  at 88 and runs a registry truncated at 87, and expects the downgrade refusal. Highest-version specs already read
  `MIGRATIONS[MIGRATIONS.length-1].version` (`migration-runner.spec.ts:629`,
  `sqlite-connection.service.spec.ts:66`); no literal to bump. Coordinator rechecks 0088 is still free
  before integration (R6).

### 2.2 Single partition predicate

CREATE `memory-curator/src/lib/memory-partition.ts`:

```ts
/** How the unowned partition reads its root. Each API keeps today's rule (F6). */
export type RootMode =
  | 'search' // searchRich/search: undefined|'' -> all roots; null -> IS NULL; s -> IS s
             //   (memory-search.service.ts:188-199; searchIndex :1003,1056 is the same minus null)
  | 'exact'  // list/stats/listQuarantined/graph: undefined -> all; null -> IS NULL;
             //   any string INCLUDING '' -> IS s (memory.store.ts:521-525, 883-889, 926-930;
             //   memory-graph.ts:157-162)
  | 'id';    // ID reads/mutations: no root clause for `unowned` (today's id-only lookup)
export function partitionPredicate(p: MemoryPartition, mode: RootMode, alias = 'm'):
  { readonly sql: string; readonly params: readonly unknown[] };
// unowned:   `${alias}.owner_bot_id IS NULL` + the root clause of `mode` ('id' adds none)
// owned:     `${alias}.owner_bot_id = ? AND ${alias}.workspace_root = ?` (mode ignored; the
//            root rule already refused omitted/''/null/global for a bot, so '' never reaches here)
// workspace: `${alias}.owner_bot_id IS NULL AND ${alias}.workspace_root = ?` (mode ignored,
//            'id' INCLUDED; round 3 F6), so a C/D ID call never reaches W2 or NULL-root rows
/** Rowid set of eligible chunks, for the vec0 pre-filter (F1). */
export function eligibleChunkRowidsSql(p: MemoryPartition, mode: RootMode):
  { readonly sql: string; readonly params: readonly unknown[] };
// `SELECT mc.rowid FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id
//   WHERE m.quarantined_at IS NULL AND <partitionPredicate(p, mode)>`
export type PartitionCacheScope =
  | readonly ['unowned', 'all'] | readonly ['unowned', 'null']
  | readonly ['unowned', 'named', string] | readonly ['owned', string, string];
export function partitionCacheScope(p: MemoryPartition, mode: RootMode): PartitionCacheScope;
// replaces cacheScope :202-208; a structured tuple, JSON-encoded into the key (no string concat)
// `workspace(W)` reads the data revision of `['unowned','named',W]` (same rows). This tuple is
// the DATA-REVISION scope only; the caller identity is a separate key field (round 3 F7):
export type CacheKeyPrincipal = readonly ['ordinary'] | readonly ['bot', string /* principalBotId */];
// ordinary path → ['ordinary']; IBotMemoryAccess → ['bot', access.principalBotId]. So C and D at
// workspace(W1) share the revision scope with ordinary W1 but never a cache key.
```

`sql` is always non-empty (owner clause), is AND-ed inside the WHERE of the innermost SELECT before
ORDER BY/LIMIT/OFFSET/COUNT/GROUP BY (req 3.5). Queue SQL uses the same helper with alias `q`.
`searchScopePredicate` and `cacheScope` are deleted, not kept as shims. Timeline
(`memory-search.service.ts:766`) first resolves `req.workspaceRoot ?? anchor.workspace_root`,
where the anchor read at `:760` is itself partition-filtered ('id'), then applies 'exact'. The
spec `MC/memory-partition.spec.ts` asserts each mode against today's helper outputs for
`undefined`, `null`, `''` and `'W1'`, so `''` stays "all" for 'search' and stays literal for
'exact'.

**Workspace-memory ID access (round 3 F6).** The 'id' mode is root-free only for `unowned`, the
ordinary path, whose ID semantics stay byte-identical. An admitted C/D call carries `workspace(W1)`
(3.1 Admission), and every ID site applies `partitionPredicate(p, 'id')`, which for that kind emits
`owner_bot_id IS NULL AND workspace_root = ?`. The sites are worker `'chunks'`
(`search-worker-runtime.ts:353-354`) and local `getChunks` (`memory.store.ts:617`), `getById`/
`getActiveById` (`:406,418`), setPinned (`:633`), forget (`:643`), both recordUse statements
(`:742,750`), the appendChunks eligibility check and parent UPDATE (`:789,816`),
restoreQuarantined (`:1012`), `lookupPartition` (`:1108`), the merge-target lookup used by
capture (`getMergeTarget`, `memory-curator.service.ts:977`), the timeline anchor
(`memory-search.service.ts:761`) and the getObservations parent-memory lookup
(`memory-search.service.ts:812-821`). The queue peek then runs only for sessions of the parents
that this lookup returned, under the admitted `QueueScope`. A miss gives today's not-found shape:
`null`, `[]`, `changes===0`, or a silent no-op for recordUse. Probes (isolation spec): C@W1 with
a known unowned W2 id, a known unowned NULL-root id and a missing id, on each site above, worker
and local, yields not-found and changes no row or counter. The same W2 and NULL-root ids through
the ordinary path (`unowned`, no root) still resolve exactly as today (compat spec).

### 2.3 SQL sites covered (all non-test `memories`/`observation_queue` statements; implementer re-greps
`FROM memories|UPDATE memories|INTO memories|JOIN memories|observation_queue|FROM memory_chunks|JOIN memory_chunks|memory_chunks_vec|memory_chunks_fts|memory_concepts`
plus dynamic table SQL (`FROM \$\{`, `safeCount`, `safeVecCount`, `count(db,`), and the count must
match. Doc-comment hits (curator-activity-log.ts:305,372, episode-tracker.ts:152,
memory-trigger.service.ts:1125, observation-queue.store.ts:657,671, memory-graph.ts:28) are not SQL.
Insert-internal statements of an already-partitioned write (memory.store.ts:327,331,335 and
801,809,813, which address a chunk of the row checked in the same transaction) inherit that check.)

Corrections (F6, verified in the worktree): the chunk read is `memory.store.ts:617` (`getChunks`;
633/643 are setPinned/forget); `:816` is the appendChunks parent UPDATE (an ID mutation, not an
aggregate); `memory-graph.ts:252-253` and `corpus.store.ts:314` are real reads; the public counts in
`diagnostics.service.ts:66-89,174` (→ `memory:diagnostics`, `memory-rpc.handlers.ts:699-720`) and
`control/indexing-control.service.ts:459` (→ `indexing-rpc.handlers.ts:64` `memoryChunkCount`)
were missing. `recordUse` (`memory.store.ts:742,750`) had no root or owner clause at all.

| File (memory-curator/src/lib) | Sites (line) | Treatment |
|---|---|---|
| memory.store.ts insert | 311 | writes `owner_bot_id` from partition; never from caller text |
| memory.store.ts ID reads | 406, 418 (getById/getActiveById), 617 (getChunks: becomes `JOIN memories m ON m.id = memory_chunks.memory_id WHERE memory_id = ? AND <pred 'id'>`) | 'id' predicate; miss = today's null / `[]` |
| memory.store.ts merge/subject | 431, 440, 478 (getMergeTarget/findBySubjectAndTier/findMergeCandidates) | predicate replaces `workspace_root IS ?`; :440 gains it (A9) |
| memory.store.ts listings | 535, 539 (list, 'exact'), 586, 598 (listAll, 'exact') | predicate before LIMIT and in COUNT |
| memory.store.ts ID mutations | 633 setPinned, 643 forget, 742/750 recordUse, 789 + 816 appendChunks (eligibility check and parent UPDATE), 1012 restoreQuarantined, 1108 lookupWorkspaceRoot | 'id' predicate in WHERE; `changes===0` = today's not-found; recordUse silently skips ids outside the partition (port promises no throw) |
| memory.store.ts bulk maintenance | 662, 712, 713 (deleteBySubjectPrefix/purgeBySubjectPattern) | fixed `owner_bot_id IS NULL` (req 5.3) |
| memory.store.ts aggregates | 893, 904 (stats, 'exact'), 941, 947 (listQuarantined, 'exact'), 1042 | predicate in WHERE/COUNT/GROUP BY |
| memory.store.ts rebuildIndex | 1065-1082 | index maintenance only, no result leaves the store. Round 3 F1: the FTS step (`:1068-1071`) rebuilds both lexical tables by owner: `'delete-all'` on `memory_chunks_fts` then reinsert `SELECT mc.rowid, mc.id, mc.text FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id WHERE m.owner_bot_id IS NULL`; `DELETE FROM memory_chunks_owned_fts` then reinsert the `IS NOT NULL` complement. Round 4 F1: both lexical rebuilds run in ONE `db.transaction`; today `:1066-1071` runs them outside a transaction. The reinserts select by `mc.owned` (0 or 1) instead of joining the parent. A failed refill rolls both tables back to their prior contents. Delete routing uses `old.owned`. The insert path sets it from the partition, and `memory_chunks_owned_consistent` enforces it. Because `owner_bot_id` is immutable, `owned` never goes stale. Legacy chunks backfill to `owned = 0` through the column default. Specs (B2/B3a): a purge whose owned FTS entry is absent leaves `memory_chunks_fts` untouched; a refill failure injected mid-rebuild leaves both lexical tables as they were; an insert with a mismatched `owned` aborts. The vec step stays partition-agnostic |
| memory-search.service.ts | 480 (bm25, 'search'; round 3 F1: an owned or workspace(W) partition selects its FTS table, 3 Lexical ranking), 543/547 + 559 (vector, 'search'), 761 (timeline anchor, 'id'), 772, 784 (timeline, 'exact' on resolved root), 818 (getObservations, 'id'), 849 (queue peek: see F4, pending part 2), 944, 972 (searchIndex filter, 'search'), 1009 (bm25ByMemory, 'search', same FTS-table selection), 1058/1063 + 1074 (vector byMemory, 'search') | predicate before LIMIT; both vector paths use the vec0 pre-filter of 3 (Search), never a capped post-filter |
| memory-graph.ts | 180, 186 ('exact') | predicate on node selection; edges are built only from the selected node ids |
| memory-graph.ts | 252-253 (chunk embeddings) | no predicate needed: `ids` are the node ids returned by the filtered select at :184-190 in the same synchronous call (`:244-246`); spec asserts a foreign chunk vector is never read (owned row sharing a session/subject with a W1 node) |
| diagnostics.service.ts | 66-89 (`safeCount`/`safeVecCount` → `count()` :174) | public counts `memories`, `memory_chunks`, `memory_chunks_vec` become unowned-only via parent join (`owner_bot_id IS NULL`; vec through `memory_chunks_vec_rowids.rowid = mc.rowid`); `memory_chunks_fts` stays a plain `memory_chunks_fts_docsize` count, which after 0088 holds unowned chunks only (round 3 F1). The coherence check (:91-115) keeps raw internal totals, which never leave the service; only `coherent` and mismatch names do. Round 3 F1: the FTS pair becomes unowned chunks vs `memory_chunks_fts_docsize` plus owned chunks vs `memory_chunks_owned_fts_docsize`, both under the existing mismatch name `memory_chunks/memory_chunks_fts` (no shared type change, `rpc-curator-diagnostics.types.ts:145`). `code_symbols*` unchanged |
| control/indexing-control.service.ts | 459 | `memoryChunkCount` = unowned chunks via parent join |
| observation-queue.store.ts | 136 (insert), 146 drain, 151 peek, 156 mark, 158 backfill, 160 count | owner column written; reads/marks AND `owner_bot_id IS ?` |
| retention/memory-lifecycle.store.ts | 12-68 (10 statements) | decay/expiry operate on all rows but never SET owner/root; restore keeps owner (req 5.2) |
| retention/observation-retention.store.ts | 46, 49, 55, 65, 79, 83 | age-based cleanup stays global; never SET owner |
| knowledge-agents/corpus-suggestion.service.ts | 206, 334 | fixed `owner_bot_id IS NULL` |
| knowledge-agents/corpus.store.ts | 314 | real join (`corpus_memories cm JOIN memories m`): add fixed `AND m.owner_bot_id IS NULL` (corpora are unowned-only) |

Internal totals that stay unfiltered, by design: `rebuildIndex`, retention/lifecycle/observation
retention statements above, and the diagnostics coherence totals. None returns a count or row to an
RPC, MCP or prompt caller. A foreign-row count fixture (B3a/B3b/B6 specs) adds owned rows and asserts that
`memory:diagnostics` counts, `indexing:status.memoryChunkCount`, `memory:stats`, `memory:list.total`
and `listQuarantined.total` are unchanged.

## 3. Per-path design

- **Capture/provenance (A2-A4, req 2, 6).** Every capture entry (PreCompact registration
  `memory-curator.service.ts:258-300`, trigger `enqueue`, `flushSessionEnd` `memory-trigger.service.ts:600`,
  `curateSessionForTaskEnd :624`, `tryEpisodeCurate :941`, boot-scan `options.run`
  `boot-scan-runner.ts:279` and `retryFailures :405`) calls `IMemoryOwnerResolver.resolveForSession`
  first, before reading the transcript or draining the queue. Resolver (memory-curator
  `memory-owner-resolver.ts`): provenance row via `IBotSessionProvenance.get`; none → `{kind:'none'}`
  (today, req 2.7); row → `BotRepository.findLiveById` (null → `OWNER_NOT_LIVE`), build context from
  the stored `memoryScope` and the provenance `workspaceRoot`, check `cwd` canonical-equal to it
  (else `ROOT_RULE_VIOLATION`), then `resolveMemoryPartition`. A refusal is logged and the pass
  returns a deferred outcome: no placeholder (req 2.4), no row, no `processed_at`. `CurateInput`
  gains `access?: AdmittedBotAccess` (round 3 F5; partition and `principalBotId` together, see 3.1
  Liveness, Capture); absent = ordinary, `unowned(workspaceRoot)`. The curator `coalesceKey`
  (`:471`, `:582`) includes the partition. Because
  provenance is durable and re-resolved on each pass, restart, boot replay and ledger retry recover
  the owner instead of falling back to unowned (fail-closed). Re-key: `observation-queue` backfill
  (`:158`) runs with `IBotSessionProvenance.rekey` in one transaction; owner tags unchanged; differing
  provenance refuses (req 2.5).
- **Delegated admission (req 6).** A provenance row with `parent_session_id` resolves through the
  parent: parent row missing/tombstoned/root differs → `DELEGATE_ADMISSION_REFUSED` before any input
  is read. Private parent → owned(parent bot, root); workspace parent → workspace(W). Host-neutral,
  exercised by seeded provenance rows only (no delegation runtime in 2a).
- **Search (A6, A12, req 3).** `MemorySearchService.search/searchRich/searchIndex/timeline/
  getObservations` take an internal partition (bot callers reach them only through
  `IBotMemoryAccess`, 3.1, which passes the admitted access); liveness check, then `resolveMemoryPartition` (bot with omitted/
  NULL/mismatched root or `global:true` → `ROOT_RULE_VIOLATION`, req 3.3). MCP `global:true` and
  `ptah.memory` API pass no owner → unowned partition.
  **Vector pre-filter (F1).** Today both paths cap before filtering: `scopedVectorCandidates`
  materialises the global top 2,048 and filters after (`scoped-vector-search.ts:9,46-66`), and the
  omitted-root branches run a bare KNN then filter (`memory-search.service.ts:546-549,1062-1065`).
  Both are replaced for memory by a new `prefilteredVectorCandidates(connection, embedding, limit,
  eligible: {sql, params})` in `MC/scoped-vector-search.ts`:
  `SELECT rowid, distance FROM memory_chunks_vec WHERE embedding MATCH ? AND k = ? AND rowid IN
  (<eligibleChunkRowidsSql(p, mode)>) ORDER BY distance`, with `k = clamp(limit, 1, 100)`.
  Verified on the pinned `sqlite-vec` 0.1.9 (`package.json:143`) with better-sqlite3: vec0 pushes a
  `rowid IN (subquery)` constraint into the KNN (`EXPLAIN QUERY PLAN` idxStr `{___}___[___`,
  `LIST SUBQUERY`), and with 4,000 closer non-eligible vectors `k = 5` returned exactly the 5
  nearest eligible rows. Correctness: the eligible set is evaluated before the KNN heap is filled,
  so the result is the exact top-k of eligible rows; no cap, no widening, no recall loss. vec0 KNN
  was already a full scan (`scoped-vector-search.ts:18-20`), so cost is that scan plus one indexed
  subquery. The rowid post-join (`:554-563`, `:1071-1078`) keeps the same predicate as defence in
  depth against a row changed between the two statements. Every memory branch (rich and index,
  named/null/omitted root, owned) uses it; `scopedVectorCandidates` and its 2,048 cap stay only for
  `code_symbols_vec` (`code-symbol.store.ts:1569`, not partitioned). The `onCapped` callback and
  `partial` flag stay for code symbols; memory paths never set them. Assumption (check at B3a start):
  the Electron-bundled sqlite-vec is the same 0.1.9 build; the B3a spec runs the pre-filter against
  the real extension and fails if vec0 ignores the constraint.
  **Lexical ranking (round 3 F1: owner-isolated).** Both FTS paths filter before LIMIT
  (`memory-search.service.ts:470-485` `searchFts`, `:1001-1018` bm25-by-memory) and both apply a
  rank-dependent `LIMIT`, whose ranks feed RRF (`:614-630`). FTS5 `bm25()` uses table-wide
  statistics, so a shared table would let owned rows move unowned pages. 0088 (2.1) therefore
  keeps owned chunk text out of `memory_chunks_fts`: the table an ordinary (`unowned`) request
  scores against holds exactly the rows it held before 2a, and ordinary SQL is unchanged except
  for the partition predicate, which is a no-op on that table (every row in it is unowned). Both
  FTS methods take the table name from a closed two-value map keyed by partition kind, never from
  caller text: `unowned` and `workspace(W)` → `memory_chunks_fts` (workspace memory reads unowned
  rows at W, 2.2); `owned(bot, root)` → `memory_chunks_owned_fts`, joined `mc.rowid = fts.rowid`
  → `memories m` with the owned predicate (`m.owner_bot_id = ? AND m.workspace_root = ?`) and
  `ACTIVE_MEMORY` before `ORDER BY bm25(memory_chunks_owned_fts) LIMIT ?`; `chunk_id` comes from
  `mc.id` (the owned table has no `chunk_id` column). The MATCH plan (`buildFtsQueryPlan`) and the
  MATERIALIZED CTE shape of the by-memory path are reused unchanged. Result: ordinary BM25 ranks,
  raw scores, LIMIT pages and RRF output are identical to today for any query, single- or
  multi-term, with any number of owned rows present. Accepted limitation (K6): owned scores use
  statistics over all bots' owned rows, so bot B's rows can shift A's owned scores and order; they
  cannot expose a foreign row (requirement 3 visibility stays exact). Because the lexical branch applies a rank-dependent LIMIT, B's rows can also change WHICH of A's own eligible rows fill a limited page. The user accepted this on 2026-12-03 (decisions.md D9); owned-path specs assert visibility and partition membership, not a fixed owned hit set. Rejected: one FTS
  table per bot (dynamic DDL per bot, unbounded schema) and BM25 recomputed in SQL from
  `fts5vocab` (reimplements the ranker, slow on large corpora).
- **Snapshot (A8, req 4).** `MemoryPromptInjector.buildSessionStartBlock` and `buildBlock`
  (`memory-prompt-injector.ts:105,176`) keep their ordinary signatures; the bot entries
  `buildBotSessionStartBlock`/`buildBotBlock` (3.1) take the admitted access, and admission runs
  before the no-root return (`:182`) and outside the optional-listing catch, so the refusal propagates.
  Session-start cache key (`:191`) carries the principal and `partitionCacheScope` (Cache keys below).
- **Compaction/curation (A9, req 5).** Merge candidates and targets use the partition predicate;
  `findBySubjectAndTier` gains it. Lifecycle never writes `owner_bot_id`.
- **ID-based reads/mutations (A15).** Store methods take a partition; outside → today's not-found
  shape (R8). Worker `'chunks'` dispatch (`search-worker-runtime.ts:353-354`) and the local fallback
  both call `getChunks(id, partition)`. RPC handlers (`memory-rpc.handlers.ts`) pass no owner, so they
  see only unowned rows (R3).
- **Direct writer (A5, req 2a).** `MemoryWriterAdapter.upsert` (`memory-writer.adapter.ts:53-89`)
  becomes `upsertIn(partition, req)`; `upsert(req)` = unowned partition (subject+tier across roots,
  owner IS NULL); new `upsertOwned(req, owner)` resolves the partition, requires
  `req.workspaceRoot` canonical-equal to the partition root, then runs the same
  lookup/hash/forget/insert restricted to it. `forget` is called with the partition.
- **Liveness and cache key (req 7.3, 8.7).** `IMemoryOwnerLiveness` impl in memory-curator wraps
  `BotRepository.findLiveById`. Checked at: recall entry before cache lookup, snapshot, worker
  dispatch, every capture pass, and inside the write transaction of `insertMemoryWithChunks` /
  queue `enqueue` (sync check on the same connection, so a commit after the tombstone writes
  nothing).
- **Cache keys and revisions (F7, A14).** Today `writeCounts` is one map keyed by root, where `''`
  is both the null-root key and the aggregate (`memory.store.ts:225-253`); `getRevision()` returns
  `''` (`:557-558`); search keys read `getWriteCounter(root || '')` (`memory-search.service.ts:274,289`).
  New store state: two maps, `unownedCounts: Map<string, number>` (keys: `'\0all'` aggregate,
  `'\0null'` null root, or the root string, so `''` and NULL no longer collide) and
  `ownedCounts: Map<string, number>` keyed `JSON.stringify([botId, root])`. API:
  `getPartitionRevision(p: MemoryPartition, mode: RootMode): number` (unowned 'all' → aggregate;
  null → `'\0null'`; named → root; owned → that pair) and
  `markPartitionsChanged(changes: Iterable<{ ownerBotId: string | null; root: string | null }>)`.
  Bump rules: each unowned change bumps its root key once and the aggregate once per call (today's
  rule, `:235-244`); each owned change bumps only its `[botId, root]` key and never the unowned
  aggregate, so a bot write leaves every unowned cache, list and counter untouched. Callers:
  insert (`:375`) and appendChunks (`:860`) bump the partition they wrote; setPinned/forget/
  restoreQuarantined read `{owner_bot_id, workspace_root}` via the 'id'-filtered
  `lookupWorkspaceRoot` (renamed `lookupPartition`, `:1106-1111`); recordUse (`:739-763`) selects
  `owner_bot_id, workspace_root` for restored rows; lifecycle (`memory-lifecycle.service.ts:208`)
  collects `{owner, root}` pairs from the rows it touched; bulk maintenance bumps unowned only; the
  purge hook returns the purged `[botId, root]` pairs and the participant calls
  `markPartitionsChanged` after commit (an in-transaction bump would survive a rollback).
  Cache keys (round 3 F7): each key keeps its full current projection and adds two separate
  fields, the caller principal (`CacheKeyPrincipal`, 2.2) and the data-revision scope
  (`partitionCacheScope` + `getPartitionRevision`). `makeCacheKey` (`memory-search.service.ts:268-282`)
  becomes `JSON.stringify([principal, partitionCacheScope(p, mode), getPartitionRevision(p, mode),
  normalizedQuery, limit])`. `makeIndexCacheKey` (`:288-304`) becomes
  `JSON.stringify([principal, partitionCacheScope(p, mode), getPartitionRevision(p, mode), {q, k, t,
  c, f, d}])` with the existing projection object unchanged (query, topK clamp, sorted type,
  concepts, files, date range), so two requests that differ in any filter never share a page.
  The ordinary path passes `['ordinary']`, so its keys differ from today only by the added
  principal and the new scope tuple, and its hit/miss pattern is unchanged. C and D (both
  `workspace(W1)`) and ordinary W1 read the same revision but carry three different principals,
  so none shares a key (req 3.4). Revision for the session-start snapshot: the ordinary
  `IMemoryLister.getRevision?()` keeps its signature and returns the unowned aggregate; the bot
  path calls `IBotMemoryAccess.getRevision(access)` (3.1), which returns
  `getPartitionRevision(access.partition, 'exact')`. The injector session-start key (`:193`)
  becomes `JSON.stringify([principal, partitionCacheScope, observationCount, corpusCount, corpora,
  revision])`; `buildBotSessionStartBlock` re-reads the revision through the access port before
  serving a cached block.
- **Usage recorder (round 3 F7, matches 3.1 and B1/B4).** `IMemoryUsageRecorder.recordUse(memoryIds)`
  (`memory-contracts/src/lib/memory-usage-recorder.port.ts:9-11`) keeps its current signature;
  no owner parameter is added. Ordinary callers (`mem-rpc.handlers.ts:156`,
  `memory-rpc.handlers.ts:376`, `memory-namespace.builder.ts:234`, and the injector's ordinary
  `buildBlock` at `memory-prompt-injector.ts:140`) run the store's `recordUse(ids,
  unowned-'id')`, so an owned id is a silent no-op (the port promises no throw).
  `NullMemoryUsageRecorder` (`null-implementations.ts:28-29`) is unchanged. Bot usage goes only
  through `IBotMemoryAccess.recordUse(access, ids)` (3.1), called by `buildBotBlock` with the
  same access it searched with; it runs the store's `recordUse(ids, access.partition)` with the
  'id' predicate on both statements (`memory.store.ts:742-756`) and the liveness guard of 3.1.
- **Purge/keep (req 8).** `MemoryBotRetentionParticipant` (memory-curator) implements
  `BotRetentionParticipant` with `ownsMemory: true`: `inspect` counts owned `memories` rows,
  `activeWork` = false in 2a (no executor; queued rows are purged or made inert by P9); `supported` =
  store available. `applyInTransaction(botId, retention)`: purge → `DELETE FROM memories WHERE
  owner_bot_id = ?` (count = `changes`, R7) and `DELETE FROM observation_queue WHERE owner_bot_id = ?`;
  keep → no-op, 0. Round 3 F4: `owner_bot_id` is the only purge selector, for memories and queue
  alike. Unowned queue rows (`owner_bot_id IS NULL`) are never deleted, including workspace-memory
  rows whose `acting_bot_id` is the deleted bot (`task-description.md:256-267`: only owned rows are
  removed, unowned rows unchanged); after the tombstone they stay unprocessed and inert, because
  every later pass for that session resolves to `OWNER_NOT_LIVE` and defers. `acting_bot_id` is read
  only by the liveness guards (flush, mark, re-key; 3.1), never by a purge. `BotApplicationService.delete` (`:318-367`): refuses `BOT_RETENTION_UNAVAILABLE`
  unless exactly one participant has `ownsMemory` and `supported`; a non-memory participant keeps the
  phase 1 rule (non-zero memory/history refuses, req 8.6); passes the memory participant's
  `applyInTransaction` as a `BotDeleteHook`; reports `removed.memory = memoryRemoved`. A throw in the
  hook rolls back tombstone and purge together (`atomic()` `:452-480`, req 8.3). Archive/restore
  never touch memory (req 8.8).
  **Vec-degraded purge (F8).** Vec can be deferred or unavailable while trigger
  `memory_chunks_vec_ad` (`0019_memory_chunks_vec_cleanup.ts:16`) is installed
  (`sqlite-connection.service.ts:196-206`). Then any `memory_chunks` delete fails inside the
  trigger. The purge hook reuses the existing guard `MemoryLifecycleStore.canDelete()`
  (`retention/memory-lifecycle.store.ts:151-162`: vec loaded → allowed; trigger absent → allowed;
  else `vec-unavailable`). It calls the guard as the first statement inside the shared transaction,
  on the same connection, and only when owned rows exist for a purge. When the guard refuses, it throws
  `MemoryOwnershipError('MEMORY_UNAVAILABLE')`. `atomic()` rolls back the tombstone, and
  `BotApplicationService.delete` maps the error to `BotDomainError('BOT_RETENTION_UNAVAILABLE')`.
  A trigger error raised mid-purge rolls back the same way. Keep, and purge with zero owned rows,
  never touch chunks, so they succeed when vec is degraded. Cleanup on the allowed path: chunks
  through the FK cascade (`0002_memory.ts:39`), owned FTS rows through the 0088 `memory_chunks_ad`, which deletes from `memory_chunks_owned_fts` by rowid and issues no external-content `'delete'` against `memory_chunks_fts` for an owned rowid (2.1, round 3 F1),
  concepts through the trigger at `0017_memory_schema_v2.ts:42-43`, and vec through
  `memory_chunks_vec_ad`. On a fresh vec-deferred DB the trigger is not installed (0019 is
  `requiresVec`), so purge is allowed and the vec rows do not exist.

### 3.1 Gate 2 part 2: entry paths, provenance, queue scope, liveness (F2-F5)

**Entry paths (F2).** Two host-only paths. Neither is reachable from RPC, MCP or tool arguments.
- Ordinary: today's methods and ports with their optional arguments unchanged. No owner means the
  unowned partition. The trailing `owner?` of 1.2 is removed again from `IMemoryReader`,
  `IMemoryLister` and `IMemoryUsageRecorder`, so an absent owner can no longer mean "bot call
  without context".
- Bot-required: a new memory-contracts port `IBotMemoryAccess` (token `BOT_MEMORY_ACCESS`,
  implemented in `MC/bot-memory-access.ts`). Every method takes `access: AdmittedBotAccess` as its
  first, required argument. Read: `search`, `searchIndex`, `timeline`, `getObservations`. List:
  `listSnapshot`, `listAll`, `getRevision`. ID: `getById`, `getChunks`. Mutation: `setPinned`,
  `forget`, `restoreQuarantined`, `appendChunks`, `recordUse`. Write: `upsertOwned`, which replaces
  `IOwnedMemoryWriter` of 1.1. Purge: `BotRetentionParticipant.applyInTransaction(botId, ...)`,
  reachable only from `BotApplicationService.delete`. Each method first runs
  `assertAdmitted(access)`. It throws `OWNER_CONTEXT_MISSING` on `undefined`, a non-object, a
  missing brand or an empty `botId`, before any statement or worker call. The purge hook refuses an
  empty `botId` the same way.
- Admission: `IBotMemoryAdmission.admit({ botId, runRoot, requested: { root?: string | null;
  global?: boolean } }): AdmittedBotAccess` (memory-contracts port, impl `MC/bot-memory-admission.ts`).
  It reads the stored bot through `BotRepository.findLiveById` (`StoredBot.definition`,
  `bot-repository.ts:9-13`); a missing or tombstoned bot gives `OWNER_NOT_LIVE`, and a null
  definition gives `OWNER_CONTEXT_MISSING`. It then takes the definition scope and `memoryScope`
  from the stored definition, never from the caller (`BotScopeSchema`/`BotMemoryScopeSchema`,
  `shared/.../rpc-bots.schemas.ts:63-69`). The definition scope gates `runRoot`: for a workspace
  definition, `runRoot` must equal its `workspaceRoot`, so B (workspace scope W1) at W2 is refused
  with `ROOT_RULE_VIOLATION`. A user definition allows any canonical root. The `requested` flags are
  checked next: `global: true`, an omitted root, `null`, or a root different from `runRoot` is
  `ROOT_RULE_VIOLATION`. Last, `resolveMemoryPartition` runs. The frozen result is
  `{ brand, principalBotId, partition, runRoot }`. `principalBotId` is the liveness principal and is
  kept separate from `partition` (F5). For C/D (workspace memory), `partition` is `workspace(W1)`
  (round 3 F6: unowned rows at exactly W1 in every mode, ID access included, 2.2) while
  `principalBotId` stays C or D. `MemoryOwnerContext` of 1.1 becomes the internal input of
  `resolveMemoryPartition` only.
- 2a production callers: none. Only specs and the capture resolver (3.1 Provenance) call `admit`,
  and no RPC, CLI command or tool reaches it (9.3).
- Probe mapping: missing or invalid access on every `IBotMemoryAccess` method, and an empty purge
  `botId` → `MC/bot-memory-access.spec.ts` (B3b) and the participant spec (B7). Root-rule probes
  (omitted, NULL-only, `global:true`, C/D at W2, B at W2, A with W2 ≠ run root) →
  `MC/bot-memory-admission.spec.ts` (B3b); the pure table stays in `memory-owner.spec.ts` (B1).
  Snapshot and recall probes → injector spec (B4). Capture probes → resolver and trigger specs
  (B5). Write probes → writer spec (B6).

**Provenance association (F3).** Host-only port `IBotSessionAssociation` (memory-contracts, token
`BOT_SESSION_ASSOCIATION`, impl `MC/sqlite-bot-session-provenance.ts`). It replaces
`IBotSessionProvenance` of 1.1.
- `registerRoot({ sessionId, botId, workspaceRoot })`;
  `registerChild({ sessionId, parentSessionId, workspaceRoot })` copies `bot_id` from the parent
  row; `markUnresolved({ sessionId, role, reason })` records a known bot or delegate whose owner or
  parent is unknown; `rekey(from, to)`; `get(sessionId)`.
- 0088 table, replacing the 2.1 definition: `bot_session_provenance(session_id PK, role TEXT NOT
  NULL CHECK(role IN ('root','child')), state TEXT NOT NULL CHECK(state IN
  ('active','aliased','refused')), bot_id TEXT NULL, workspace_root TEXT NULL, parent_session_id
  TEXT NULL, alias_of TEXT NULL, refusal_reason TEXT NULL, created_at, updated_at)`, with
  `CHECK(role = 'root' OR parent_session_id IS NOT NULL OR state = 'refused')`. A child with no
  association is never stored as a root.
- Rules. An identical re-registration is a no-op. A conflicting registration (different bot, root,
  role or parent for an existing id) throws `PROVENANCE_UNRESOLVED` and durably sets that row to
  `refused`. A missing parent at `registerChild` stores a `refused` child row and throws
  `DELEGATE_ADMISSION_REFUSED`. `rekey(from, to)` runs in one `BEGIN IMMEDIATE` transaction with
  the queue re-key (F4). The target row is created or must match, otherwise the result is
  `PROVENANCE_UNRESOLVED` and nothing changes. `from` becomes `state='aliased', alias_of=to`, and
  existing aliases of `from` are repointed to `to`, so lookup is always one hop. `get` of an aliased
  id returns the target's provenance with `viaAlias: from`, so a replay of the old id stays owned
  and never becomes ordinary. A `refused` row resolves to a refusal on every later pass.
- Resolver (`MC/memory-owner-resolver.ts`). A `get` that throws gives `MEMORY_UNAVAILABLE`, never
  `none`. `none` is returned only when the lookup succeeded and found no row. For a child, the
  parent row must be `active`, its bot live, and the same root; otherwise the result is
  `DELEGATE_ADMISSION_REFUSED`. Then `admit(...)` runs with the provenance root as `runRoot`. All
  of this happens before any transcript read or queue access.
- Guard points. Live pass `runCuratePass`: resolution runs before the transcript read at
  `triggers/memory-trigger.service.ts:1182` and before `drainForSession` at `:1196`. The drain
  then receives the resolved `QueueScope`. Boot and retry: the shared callback resolves after the
  network back-off gate and before `rateLimiter.tryAcquire` (`:1377-1383`), so a refused bot
  spends no slot. That comes before its transcript read at `:1410`. `boot-scan-runner.ts:279`
  (first run) and `:453` (retry) both invoke that callback. The runner stays owner-agnostic
  because the skills pipeline shares it.
- Deferral, not consumption, on the bot path: refusal, lookup error, transcript `read-failed`
  (`:1185-1193`), or a transcript that is empty after trim. The live pass returns `{ exit:
  'failed', reason: null, observations: 'kept', transcript }` (`CuratePassExit`, `:99-116`) with no
  drain, no `markProcessed` (`:1258`), no placeholder and no row. The boot callback returns
  `'failed'` without calling `curate`, so the failure ledger retries it, and returns `'stalled'` at
  no point, so one bot cannot stop the scan (`BootScanItemOutcome`, `boot-scan-runner.ts:31`).
  Ordinary sessions keep today's read-failed and empty behaviour.

**Queue scope (F4).** `type QueueScope = { kind: 'ordinary' } | { kind: 'bot'; actingBotId;
ownerBotId: string | null; root: string }`, derived from `AdmittedBotAccess` (`ownerBotId` = the
partition owner, NULL for workspace memory).
- 0088 adds `observation_queue.acting_bot_id TEXT NULL` plus the partial index
  `idx_obs_queue_actor(acting_bot_id, session_id) WHERE acting_bot_id IS NOT NULL`. `enqueue`
  takes `scope` and binds both `owner_bot_id` and `acting_bot_id`, so a workspace-memory row keeps
  its trusted actor even though its owner is NULL.
- The predicate `queueScopePredicate(scope)` sits in `memory-partition.ts`. For ordinary scope it
  is `owner_bot_id IS NULL AND acting_bot_id IS NULL` (session-only, as today); for bot scope it is
  `acting_bot_id = ? AND owner_bot_id IS ? AND workspace_root = ?`. It is AND-ed before
  ORDER/LIMIT in `DRAIN_SQL`, `PEEK_SQL`, `COUNT_UNPROCESSED_SQL` (`observation-queue.store.ts:
  144-160`) and into `MARK_PROCESSED_SQL` (`id = ? AND <pred>`) and `BACKFILL_SQL`. New signatures:
  `drainForSession(sessionId, limit, scope)`, `peekForSession(sessionId, limit, scope)`,
  `countUnprocessed(sessionId, scope)`, `markProcessed(ids, scope)`, `enqueue(row, scope)`.
- Commit-time guard: `enqueue` only buffers (`:337-370`). `flushBatch` (`:421-450`) runs
  `liveness.isLive(actingBotId)` per distinct actor inside the `db.transaction` callback, on the
  same connection, before each insert. A denied entry is skipped and counted, then logged once per
  batch. It is not re-queued, does not throw, and does not affect other entries, so the batch still
  commits.
- Re-key: `backfillSessionId` (`:688-711`) already calls `flushAll()` first, which handles pending
  work, and then opens `BEGIN IMMEDIATE`. Inside that one transaction it calls the association's
  `rekeyInTransaction(from, to)` and then the scoped `BACKFILL_SQL`. If `from` has a bot row, only
  rows that match its scope move. Any non-matching unprocessed row under `from` gives
  `PROVENANCE_UNRESOLVED` and a rollback. The trigger's rekey handler (`memory-trigger.service.ts:516`)
  logs the refusal.
- Peek caller: `getObservations` (`memory-search.service.ts:844-852`) passes `{ kind: 'ordinary' }`
  on the ordinary path. `IBotMemoryAccess.getObservations` passes the admitted scope. Ownership (F10, seam
  S3): B3a owns `observation-queue.store.ts` and every queue signature (trailing `scope`, default
  ordinary); B3b owns the `getObservations` caller; B5 owns the trigger and curator callers.

**Liveness (F5).** The principal is always `access.principalBotId`, never derived from the
partition. Check points:
- Cache access: `searchRich` and `searchIndex` check before `cache.get` and `indexCache.get`
  (`memory-search.service.ts:378,674`) and before the singleflight join (`:345-351`). The injector
  session-start path calls `getRevision(access)`, which checks liveness, before
  `sessionStartCache.run` (`memory-prompt-injector.ts:183-195`). A 2 s `PromptReadCache` hit
  (`prompt-read-cache.ts:9-10`) is therefore always preceded by a live check.
- Async results: every `IBotMemoryAccess` method re-checks after its last `await`, before it
  returns. That covers the worker reply (`searchWorker.searchMemory`, `:344`), rerank
  (`rerankFused`, `:417-420`) and the vector await (`:398`). `searchRichInner` and the
  `searchIndex` builder re-check before `cache.set` (`:447`) and `indexCache.set` (`:743`). A
  failed re-check throws `OWNER_NOT_LIVE` and caches nothing. The worker keeps no liveness (P10);
  the main thread gates its reply.
- Writes: `insertMemoryWithChunks` and `appendChunks` take `principalBotId`. `appendChunks`
  re-checks inside its transaction next to `isEligible()` (`memory.store.ts:817-820`), after the
  embedding await (`:797-799`). Owned upsert first does its async preparation (hash, embedding)
  outside, then runs one `db.transaction`: liveness → `findBySubjectAndTier` in the partition →
  fingerprint/hash match → delete matches → insert row and chunks with the precomputed embeddings.
  That replaces the separate `forget` and `insert` calls of `memory-writer.adapter.ts:55-89` for
  the owned path. The store gains `upsertInPartitionTx(partition, principalBotId, prepared)`. A
  tombstone committed before the transaction writes nothing and throws `OWNER_NOT_LIVE`.
- Capture (round 3 F5). The resolver returns `{ kind: 'bot', access }` (1.1). Both trigger paths
  pass that same `access` into `curate`: the live pass `runCuratePass`
  (`memory-trigger.service.ts:1201`) and the shared boot/retry callback (`:1424`). Neither rebuilds
  a context from the partition, so C/D keep `principalBotId` = C/D although their partition is
  `workspace(W1)`. `MemoryCuratorService.curate` forwards it to every store call it makes:
  `getMergeTarget(candidateIds, access.partition)` (`memory-curator.service.ts:977`),
  `appendChunks(target, chunks, opts, { partition, principalBotId })` (`:856`) and
  `insertMemoryWithChunks(row, chunks, { partition, principalBotId })` (`:884`). The store
  parameters are trailing optional (S2, B3a); absent = ordinary, no liveness check. A refusal at
  commit throws `OWNER_NOT_LIVE`. `curate` stops its record loop on the first refusal and rethrows.
  The trigger treats it as a deferral (3.1 Deferral): no `markProcessed` (`:1258`), no
  placeholder, and the boot callback returns `'failed'`. Records committed before the tombstone
  stay; they were written while the principal was live. Nothing commits after it.
- Remaining bot mutations (round 3 F5). Each runs `liveness.isLive(principalBotId)` as the first
  statement inside its own `db.transaction`, on the store connection, and throws `OWNER_NOT_LIVE`
  with zero changes when it fails: setPinned, forget, restoreQuarantined (single and by reason),
  recordUse (both statements of `:742-756` in one transaction), `markProcessed(ids, scope)` for a
  bot scope (checks `scope.actingBotId`; its per-id UPDATEs (`MARK_PROCESSED_SQL`,
  `observation-queue.store.ts:156,645`) become one transaction; a refusal marks nothing and the
  trigger leaves the rows unprocessed), and the bot re-key (`rekeyInTransaction` checks the `from`
  bot inside the existing `BEGIN IMMEDIATE`). The checks already specified are insert, append, owned
  upsert and `flushBatch`. Revision bumps run after commit only. Ordinary calls (no principal, ordinary
  scope) run no check and keep today's behaviour. The guard lives in B3a store methods, the callers
  in B3b (access) and B5 (curator, trigger).
- Injector fallbacks: `buildBlock`'s catch (`memory-prompt-injector.ts:150-160`), the revision
  catch (`:185-193`) and the listing catch (`:241-251`) rethrow `err instanceof
  MemoryOwnershipError` before their warn-and-return-'' fallback. The bot entries are new
  `buildBotBlock(query, access)` and `buildBotSessionStartBlock(access, ...)`; the ordinary
  methods keep their signatures and output.
- Specs (second connection): open a second `better-sqlite3` connection on the same temp DB file
  and tombstone the bot there, then assert, on the first connection: (a) a worker reply resolved
  after the tombstone is refused and not cached; (b) a rerank resolved after it is refused; (c) a
  warm session-start block is not served; (d) an `appendChunks` and an owned upsert that pass the
  embedding await before the tombstone commit write nothing; (e) a buffered `enqueue` flushed after
  the tombstone inserts no row while a co-batched ordinary row commits. The two-connection
  buffered-queue case also runs after a keep delete and after a purge delete.

## 4. Host wiring

- memory-curator: CREATE `src/lib/di/register-memory-ownership.ts` exporting
  `registerMemoryOwnershipServices(container)`; registers liveness, provenance store
  (`SqliteBotSessionProvenance`), resolver, `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION` (owned upsert via the same `MemoryWriterAdapter`
  instance) and `BOTS_TOKENS.RETENTION_PARTICIPANT` → `MemoryBotRetentionParticipant`. Called at the
  end of `registerMemoryCuratorServices` (`di/register.ts`), so Electron (`phase-2-libraries.ts:712`)
  and CLI (`register-thoth-libraries.ts:123`) get identical bindings.
- Partial registration (F9). Verified: the shared registrar binds `MEMORY_WRITER`,
  `MEMORY_READER`, `MEMORY_LISTER` and `MEMORY_USAGE_RECORDER` at `di/register.ts:90-109`, long
  before the ownership call at its end. The CLI wraps the whole block in a catch
  (`register-thoth-libraries.ts:109-133`) and `ensureMemoryContractFallbacks` (`:209-239`) fills
  only tokens that are absent, so a throw after `:101-106` leaves real reader/lister bindings and
  any owner bindings made so far. Owner services are therefore gated, not trusted by presence:
  - Gate. `registerMemoryCuratorServices` registers `MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE` as a
    mutable `{ registrationComplete: false }` value as its first statement and sets it `true` as
    its last statement, after `registerMemoryOwnershipServices`. `MemoryOwnerLiveness.assertAvailable()`
    (B3a) throws `MemoryOwnershipError('MEMORY_UNAVAILABLE')` unless the gate is complete,
    `SqliteConnectionService.isOpen` (`sqlite-connection.service.ts:469`) is true and
    `unavailable` (`:396`) is `null`.
  - Refusal. The resolver, `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION` and the owned upsert call
    `assertAvailable()` before any I/O. The resolver maps it to a deferral, never `none`, so a bot
    session is never captured as ordinary. `MemoryBotRetentionParticipant.inspect` reports
    `supported: false` while unavailable, so delete refuses `BOT_RETENTION_UNAVAILABLE`.
  - CLI fallback. `register-memory-ownership.ts` also exports `isMemoryOwnershipComplete(container)`
    (gate registered and complete) and `registerUnavailableMemoryOwnership(container)`. After the
    catch, `ensureMemoryContractFallbacks` calls the second when the first is false. It registers
    `NullBotMemoryAccess`, an unavailable admission and resolver that throw `MEMORY_UNAVAILABLE`,
    and `UnavailableMemoryRetentionParticipant` (`inspect.supported=false`, `ownsMemory: true`)
    over the six owner tokens whether or not they are already bound. tsyringe resolves the last
    registration (verified: `node_modules/tsyringe/dist/cjs/registry-base.js:14-17`), and
    `resolveAll` of the participant token then holds the gated real participant (unsupported) and
    the unavailable one, which both refuse. Ordinary reader/lister fallbacks keep today's
    fill-absent rule (req 9.2 refusal is on owned access only).
  - Electron has no fallback branch; if `registerMemoryCuratorServices` throws, bootstrap fails
    (`phase-2-libraries.ts:712`). Specs: B8 (Accept, Test plan map).
- Bots compositions (`apps/ptah-electron/src/di/register-bots-composition.ts:27`,
  `cli-engine/src/lib/register-bots-composition.ts:30`) need no change: `registerBotsServices`
  resolves participants lazily from the token. `apps/ptah-electron/src/di/expected-resolvable.ts:80-85`
  adds `MEMORY_OWNER_LIVENESS`, `BOT_SESSION_ASSOCIATION`, `MEMORY_OWNER_RESOLVER`,
  `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION`, `BOT_RETENTION_PARTICIPANT`. No RPC, CLI command or trigger is added (9.3).

## 5. Decisions and risks

| # | Decision | Rejected | Evidence | Reversible |
|---|---|---|---|---|
| P1 | Owner contracts live in memory-contracts; bots never imports them | types in bots or shared | bots is data-access, contracts core (eslint :393-404) | Yes |
| P2 | Owner columns on `memories` and `observation_queue` only; partial indexes | column on chunks/FTS/vec | cascade + triggers (0002, 0019:16) | Yes (additive) |
| P3 | Durable `bot_session_provenance` table, re-resolved per capture pass | in-memory session map | state dropped at `memory-trigger.service.ts:618-621`; boot replay `boot-scan-runner.ts:279` | Yes |
| P4 | One `partitionPredicate` replacing `searchScopePredicate`; never empty | per-site ad hoc filters | ~70 sites (2.3); post-limit filter at `memory-search.service.ts:546-549` | Yes |
| P5 | Owned upsert is a new memory-contracts port `IOwnedMemoryWriter`; `IMemoryWriter` unchanged and unowned-only | owner param on `IMemoryWriter` | platform-core is util and cannot import core contracts | Yes |
| P6 | Purge runs as a `BotDeleteHook` inside `SqliteBotRepository.atomic()` on the shared connection | separate memory transaction; SQL in bot repository | R4; `sqlite-bot-repository.ts:93,452`; keeps memory SQL beside the partition helper | Yes |
| P7 | Delete requires one supported memory-owning participant, else `BOT_RETENTION_UNAVAILABLE` | zero participants = zero memory | req 8.4 fail-closed; changes phase 1 delete specs that use `[]` | Yes |
| P8 | Liveness = `findLiveById` (not tombstoned); archived bots stay live for storage | archived = not live | req 8.8 | Yes |
| P9 | Liveness rechecked inside write transactions and before cache reads | check only at session start | req 7.3, 8.7 | No (policy) |
| P10 | Worker protocol carries `MemoryPartition`, not owner context; liveness checked on main thread | liveness in worker | worker holds a separate read connection; main-thread check precedes dispatch | Yes |
| P11 | RPC `memory:*` handlers stay unowned and hide owned rows | owner-aware RPC | R3; no UI in 2a | Yes |
| P12 | Corrected (verified): there is no pure normaliser at `:488-507`. Phase 1 canonicalises through the private `BotApplicationService.authorize` (`bot-application.service.ts:415-423`), which delegates to the injected async `BotWorkspaceAuthorizationPort.authorize` (`:57`). Stored `memoryScope.workspaceRoot` is therefore already canonical at save (`:495-507`). `resolveMemoryPartition` and the resolver stay sync and compare already-canonical roots by strict string equality. A non-canonical spelling is refused, never widened. 2a fixtures seed canonical roots. In 2b, the host writes provenance through the same port | new normaliser in memory-contracts | `bot-application.service.ts:57,415-423,486-509` | Yes |

Risks:
- K1 Memory vector search now runs the vec0 pre-filter (exact, no cap). The cost is the same full
  KNN scan plus an eligible-rowid subquery. Watch the `slow query` log (`memory-search.service.ts:550`).
- K6 (round 3 F1) Owned BM25 statistics are shared among all bots' owned rows in
  `memory_chunks_owned_fts`, so bot B's rows can shift A's owned scores, order and the selection of A's own rows on a limited page. Accepted by the user 2026-12-03 (D9):
  visibility stays exact (partition predicate before `LIMIT`) and no owned row can move an
  unowned rank, score, page or RRF result. Unowned rows of other workspaces still share
  `memory_chunks_fts` statistics with W1, exactly as today (not a 2a change).
- K2 Site drift: a new `memories` SQL added on main after this snapshot bypasses the helper; the
  re-grep count in 2.3 is the guard.
- K3 Downgrade: a pre-0088 binary refuses to open a DB that has migration 88 applied
  (`migration-runner.ts:93-98`). Recovery is to upgrade or restore an older DB file. Owned rows are
  never shown by an older build.
- K4 Migration number collision on merge (R6).
- K5 Phase 1 delete specs relying on zero participants must be updated to register a stub memory
  participant (P7).

## Batches

Paths are under `libs/backend/` unless they start with `apps/`. `MC` = `memory-curator/src/lib`.
Every batch: `Required Skills: none`. Verify runs only the two scoped commands named in the batch
(`npm run verify -- --related -p ...`, then `npm run verify -- -t lint,typecheck -p ...`); never
workspace-wide, build, serve or e2e. CLI lanes run only focused `npx jest --runTestsByPath`,
`npx tsc --noEmit --project` and `npx eslint` on their files.

**Ownership rule (F10).** Every file below has exactly one owning batch, including specs, typed
fakes and test fixtures. No batch edits a file that another batch owns. The previous "ripple rule"
(B3 editing call sites in B5/B6 files, B6 editing `memory.store.ts`) is withdrawn. Three
compile-safe seams make single ownership possible:
- S1 (B2, repository). `findLiveById` is declared on a new narrow interface `BotLivenessReader`
  in `bot-repository.ts`, which `SqliteBotRepository` implements; memory-curator resolves
  `PERSISTENCE_TOKENS.BOT_REPOSITORY` (`persistence-sqlite/src/lib/di/register.ts:43-46`) typed as
  that interface. `BotRepository` (`bot-repository.ts:61-82`) gains only the trailing optional
  `inTransaction?: readonly BotDeleteHook[]` on `delete`. `BotDeleteResult` is unchanged: the hook
  returns `void`, and `BotApplicationService.delete` captures `memoryRemoved` from the participant
  call inside its own hook closure. So no typed fake changes in B2: `RepositoryFake`
  (`bots/src/lib/bot-application.service.spec.ts:30`), the literal at
  `bots/src/lib/bot-application.skills.spec.ts:9`, `fakeRepository` (`register-bots-services.spec.ts:40-46`)
  and `jest.Mocked<BotRepository>` (`rpc-handlers/src/lib/handlers/bots-rpc.handlers.spec.ts:53-89`)
  compile unchanged. This refines 1.3 (same method, narrower port).
- S2 (B3a/B3b, stores and search). Existing public `MemoryStore`, `ObservationQueueStore`,
  `MemorySearchService` and `MemoryWriterAdapter` signatures stay source-compatible (the F2
  ordinary path, 3.1). Partition, scope and principal inputs arrive as new methods or as trailing
  optional parameters. Their absence means today's unowned or ordinary semantics and never an
  owned partition, so a missed caller fails closed for owned data. B3a/B3b therefore edit no file
  of B5 or B6. 1.2's "public methods take `partition`" applies to the internal and bot paths only.
- S3 (B3a, queue). The whole queue seam is in B3a: `QueueScope`, `queueScopePredicate`, the five
  scoped signatures with a trailing `scope` that defaults to `{ kind: 'ordinary' }`, `flushBatch`
  actor liveness, and `backfillSessionId` calling `IBotSessionAssociation.rekeyInTransaction`
  through the B1 port (optional inject; absent → today's backfill). B5 supplies the association
  implementation and every caller. This replaces the 3.1 "B3 peek / B5 other queue signatures" split.
- S4 (B3a, worker). B3a owns `search-worker.port.ts`, `search-worker.protocol.ts` and
  `search-worker.client.ts` (+ `search-worker.client.spec.ts`): an additive trailing optional
  `partition?` that the `memory.store.ts` callers (:179, :210, :216) forward. B3b owns
  `search-worker-runtime.ts` (+spec), which consumes it, and the `memory-search.service.ts:344`
  caller. Until B3b the runtime ignores the field, and no caller passes an owned or workspace
  partition before B3b, so the boundary fails closed and compiles at each batch.

**Order (acyclic).** B1 ∥ B2 → B3a (B1, B2) → B3b (B3a). B4 (B1) runs in parallel with B2-B3b.
B5 (B3b), B6 (B3a, B3b) and B7 (B2, B3a) are file-disjoint and may be implemented in parallel,
but their `npm run verify` runs are serial in the order B5 → B6 → B7 (shared project
memory-curator; B7 also rpc-handlers, shared with B3b). B3a and B3b verify serially too.
B8 depends on B4, B5, B6 and B7. No batch exceeds 12 production files (count in brackets).

**B1 - Owner contracts.** Projects: memory-contracts. Depends: none. [6 production]
- Write: CREATE `memory-contracts/src/lib/memory-owner.ts`, `memory-owner.spec.ts`; MODIFY
  `memory-contracts/src/lib/tokens.ts`, `src/index.ts`, `src/lib/memory-reader.port.ts`,
  `src/lib/memory-usage-recorder.port.ts` (doc only; F2 removed the trailing `owner?`, so the
  signatures are unchanged), `src/lib/null-implementations.ts`; CREATE-or-MODIFY
  `src/lib/null-implementations.spec.ts`.
- Not in any write set: `vscode-lm-tools/.../memory-namespace.builder.ts:234` compiles unchanged
  because the recorder signature does not change. A change there is a plan defect to report.
- Read: plan 1.1-1.2, 3.1; `memory-reader.port.ts:31-49`; `tokens.ts:1-11`;
  `platform-core/src/interfaces/memory-writer.interface.ts:1-58`; `shared/.../rpc-bots.types.ts:10-30`.
- Reqs: root-rule table, 7.1, 9.2 (null refusal).
- Accept: `resolveMemoryPartition` table cases pass, including empty or missing root →
  `ROOT_RULE_VIOLATION` and workspace W ≠ run root → refusal. `memory-owner.ts` declares
  `AdmittedBotAccess`, `IBotMemoryAccess`, `IBotMemoryAdmission`, `IBotSessionAssociation` and the
  tokens `BOT_MEMORY_ACCESS`, `BOT_MEMORY_ADMISSION`, `BOT_SESSION_ASSOCIATION`,
  `MEMORY_OWNER_RESOLVER` (they replace `BOT_SESSION_PROVENANCE` and `OWNED_MEMORY_WRITER`).
  `NullBotMemoryAccess` throws `MEMORY_UNAVAILABLE` on every method, and `undefined` access throws
  `OWNER_CONTEXT_MISSING` first.
- Verify: `npm run verify -- --related -p @ptah-extension/memory-contracts`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-contracts`.

**B2 - Migration 0088 and bot repository hooks.** Projects: persistence-sqlite. Depends: none. [4 production]
- Write: CREATE `persistence-sqlite/src/lib/migrations/0088_memory_owner.ts`, `0088_memory_owner.spec.ts`;
  MODIFY `migrations/index.ts` (0088 also carries the F1 round 3 FTS DDL; no extra file), `bots/bot-repository.ts` (S1), `bots/sqlite-bot-repository.ts`,
  `bots/sqlite-bot-repository.spec.ts`, `persistence-sqlite/src/lib/migration-runner.spec.ts`.
- Read: plan 1.3, 2.1, 3.1 (F3 table, F4 queue column); `migrations/index.ts:110-130,540-570`;
  `0087_task_close_out_learning(.spec).ts`; `sqlite-bot-repository.ts:80-100,240-295,445-485`;
  `bot-repository.ts:30-82`; `0002_memory.ts:37-62`, `0010_fts5_porter.ts:1-30`,
  `0019_memory_chunks_vec_cleanup.ts:1-20` (trigger names kept).
- Reqs: 1.1, 1.2, 1.4, 8.2, 8.3 (hook inside `atomic()`), 3 (lexical isolation, F1 round 3).
- Accept: legacy rows get NULL owner and keep all other columns (row-by-row). With the real
  `MIGRATIONS` registry, 88 (`0088_memory_owner`) follows 87, is the last entry, and a ledger at 87
  migrates to 88. A ledger at 88 against a registry truncated at 87 hits the downgrade refusal
  (`migration-runner.ts:93-98`). 0088 creates the F3 `bot_session_provenance` shape and
  `observation_queue.acting_bot_id` with `idx_obs_queue_actor`; the CHECK rejects a non-refused
  child row with no parent. `findLiveById` ignores tombstones and returns archived bots. Hooks run
  inside the transaction; a hook throw rolls back the tombstone, and a failure of the tombstone
  write after a successful hook rolls back the hook's statements. Coordinator rechecks that 0088
  is still free (K4). Round 3 F1: 0088 also creates `memory_chunks_owned_fts`, the
  `memories_owner_immutable` trigger and the rewritten `memory_chunks_ai/_ad/_au` (2.1); the 0088
  spec proves owned chunks land only in the owned table and unowned only in `memory_chunks_fts`,
  a cascade delete of an owned and of an unowned parent leaves both `_docsize` tables equal to
  their chunk sets, an `UPDATE memory_chunks SET text` stays in its table, an owner update aborts,
  and `memory_chunks_fts_docsize`/`_data` of a pre-0088 fixture are byte-identical after migrating.
- Verify: `npm run verify -- --related -p @ptah-extension/persistence-sqlite`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/persistence-sqlite`.

**B3a - Partition core, liveness and stores.** Projects: memory-curator. Depends: B1, B2. [11 production]
- Write: CREATE `MC/memory-partition.ts` (+spec), `MC/memory-owner-liveness.ts` (+spec; also the
  F9 availability gate, section 4), `MC/testing/memory-ownership.fixture.ts`. MODIFY
  `MC/di/tokens.ts` (`MEMORY_OWNERSHIP_GATE`; Assumption: `MEMORY_TOKENS` is declared there, the
  implementer confirms and whichever file declares it is this file), `MC/memory.store.ts` (partition
  methods, revision maps, `upsertInPartitionTx`, bulk-purge `owner_bot_id IS NULL` filters,
  owner-split `rebuildIndex` FTS step of 2.3, F1 round 3),
  `MC/observation-queue.store.ts` (S3), `MC/scoped-vector-search.ts` (`prefilteredVectorCandidates`),
  `MC/memory-graph.ts`, `MC/search-worker.port.ts`, `MC/search-worker.protocol.ts`,
  `MC/search-worker.client.ts` (S4), and
  the specs `MC/memory.store.spec.ts` (including the bulk-purge cases formerly claimed by B6),
  `MC/observation-queue.store.spec.ts`, `MC/scoped-vector-search.spec.ts`, `MC/memory-graph.spec.ts`
  (create if absent), `MC/search-worker.client.spec.ts`.
- Read: plan 2.2-2.3, 3 (Cache keys, Usage recorder), 3.1 (Queue scope, Liveness);
  `memory.store.ts:220-320,400-660,780-1110`; `observation-queue.store.ts:130-165,337-450,688-711`.
- Reqs: 1.3, 3.x (store layer), 7.1, 7.3, A6-A12, A14, A15, R8.
- Accept: every listed store site uses `partitionPredicate` before LIMIT, COUNT or GROUP BY with
  the per-API `RootMode`; `searchScopePredicate`/`cacheScope` are deleted. Existing public
  signatures compile unchanged (S2). Foreign ids give `changes===0`; `recordUse` on a foreign id
  changes nothing. Restore by reason and restore-all touch only the caller's partition; the
  ordinary restore-all leaves owned quarantined rows quarantined. Bulk purges skip owned rows.
  Queue: mixed-owner, mixed-root fixture (A@W1, A@W2, C@W1 with NULL owner, ordinary) for drain,
  peek, count, mark and backfill, LIMIT after the predicate; `flushBatch` drops a tombstoned
  actor's entry while a co-batched ordinary row commits (second connection, case (e) after keep);
  a conflicting re-key through a fake association rolls back both tables. `upsertInPartitionTx`
  re-checks liveness in its transaction, and so do `setPinned`, `forget`, `restoreQuarantined`,
  `recordUse` and bot-scope `markProcessed` (F5 round 3). Partition `workspace(W)` keeps the exact
  root in every mode including `id` (F6 round 3). Liveness `assertAvailable()` refuses with
  `MEMORY_UNAVAILABLE` while the gate is incomplete or the connection is not open (F9).
  `rebuildIndex` leaves owned text only in `memory_chunks_owned_fts` and unowned only in
  `memory_chunks_fts` (F1 round 3). Ordinary `recordUse(ids)` on an owned id changes nothing;
  `getPartitionRevision` for `workspace(W1)` equals the unowned W1 revision (F7 round 3).
- Verify: `npm run verify -- --related -p @ptah-extension/memory-curator`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator`.

**B3b - Search, bot access, owned writer and read surface.** Projects: memory-curator,
rpc-handlers. Depends: B3a. [9 production]
- Write: CREATE `MC/bot-memory-access.ts` (+spec), `MC/bot-memory-admission.ts` (+spec),
  `MC/memory-ownership.compat.spec.ts`, `MC/memory-ownership.isolation.spec.ts`. MODIFY
  `MC/memory-search.service.ts`, `MC/search-worker-runtime.ts` (consumes S4),
  `MC/diagnostics.service.ts`, `MC/control/indexing-control.service.ts`, `MC/memory-writer.adapter.ts`
  (unowned-only `upsert`, `upsertOwned` over `upsertInPartitionTx`; moved here from B6 because
  `IBotMemoryAccess.upsertOwned` delegates to it), and their specs
  (`memory-search.service.spec.ts`, `search-worker-runtime.spec.ts`, `diagnostics.service.spec.ts`,
  `control/indexing-control.service.spec.ts`,
  `memory-writer.adapter.spec.ts`). rpc-handlers: `rpc-handlers/src/lib/handlers/memory-rpc.handlers.spec.ts`
  (RPC shape compat); `memory-rpc.handlers.ts` and `mem-rpc.handlers.ts` are owned here and are
  expected unchanged under S2.
- Read: plan 2.1 (owned FTS), 2.2 (`CacheKeyPrincipal`), 3 (Search, Lexical ranking, Cache keys, ID-based), 3.1 (Entry paths, Liveness); `memory-search.service.ts:180-210,
  340-450,470-560,660-760,840-860,940-1080`; `memory-writer.adapter.ts:40-95`;
  `search-worker-runtime.ts:340-360`.
- Reqs: 3.x, 2a.1-2a.3, 5.2, 5.3, 7.1, 7.3, A6-A12, A16, R3, R8; preserve items 1, 2 and 5.
- Accept: every memory vector branch uses `prefilteredVectorCandidates`; with more than 2,048
  better-scoring foreign chunks the worker and local paths fill the page. Every `IBotMemoryAccess`
  method refuses missing or invalid access with `OWNER_CONTEXT_MISSING` before I/O (zero statements,
  zero worker calls). `admit` covers the root-rule probes, including B at W2. `getObservations` of a
  known foreign session (registered to A, read by B@W1 and by the ordinary path) returns nothing.
  Writer: `upsert` acts only on unowned rows; `upsertOwned` of identical content returns exactly
  `{ status: 'unchanged', id }` with the same id and no write, changed content returns
  `{ status: 'replaced', id }` with a new id, and other partitions' rows are byte-identical
  (`memory-writer.interface.ts:20-23,58`); the 2a.3 collision set (A, B, ordinary; C vs A@W1,
  unowned W2, NULL root). Second-connection specs (a), (b), (d, append and upsert).
  Lexical (F1 round 3): `searchFts` and the bm25-by-memory path select `memory_chunks_owned_fts`
  only for an owned partition, from a closed map; the compat spec's exact BM25 case passes.
  Diagnostics: `memory_chunks_fts` count and `coherent` are unchanged by owned rows, and a
  missing owned FTS row reports the existing mismatch name. Cache keys (F7 round 3): the index
  key keeps the full `{q,k,t,c,f,d}` projection (two requests differing only in type, concepts,
  files or dates miss each other), and C@W1, D@W1 and ordinary W1 with identical query, filter and
  limit produce three distinct keys over one shared revision.
- Verify: `npm run verify -- --related -p @ptah-extension/memory-curator,@ptah-extension/rpc-handlers`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator,@ptah-extension/rpc-handlers`.

**B4 - Startup snapshot and per-turn recall.** Projects: agent-sdk. Depends: B1. Parallel with
B2-B3b. [1 production]
- Write: MODIFY `agent-sdk/src/lib/helpers/memory-prompt-injector.ts`, `memory-prompt-injector.spec.ts`.
- Read: plan 3 (Snapshot), 3.1 (Liveness, injector fallbacks); `memory-prompt-injector.ts:100-260`.
- Reqs: 4.1, 4.2; preserve item 3.
- Accept: `buildBotBlock(query, access)` (per-turn recall) and `buildBotSessionStartBlock(access, ...)`
  over `IBotMemoryAccess` (optional inject; absent → `MEMORY_UNAVAILABLE`). Each refuses `undefined`
  access before I/O. Per-turn recall for A@W1 returns only A@W1 hits, records usage through
  `IBotMemoryAccess.recordUse(access, ids)` with the same access (never through
  `IMemoryUsageRecorder`, whose signature is unchanged), and an A@W1 → B@W1 → A@W1 alternation gives no cross-owner cache hit. The three
  fallback catches (`:150-160`, `:185-193`, `:241-251`) rethrow `MemoryOwnershipError`. A warm
  block for a bot tombstoned from a second connection is not served (spec (c)). The session-start
  key carries `['bot', principalBotId]`, so C and D at W1 and the ordinary W1 block never share a
  cached block (F7 round 3). The ordinary methods' output is byte-identical to today's, including
  '' when no root is given.
- Verify: `npm run verify -- --related -p @ptah-extension/agent-sdk`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/agent-sdk`.

**B5 - Capture, provenance, delegated admission.** Projects: memory-curator. Depends: B3b. [6 production]
- Write: CREATE `MC/sqlite-bot-session-provenance.ts` (+spec), `MC/memory-owner-resolver.ts` (+spec,
  including the delegate probes); MODIFY `MC/memory-curator.service.ts` (`CurateInput` is declared
  there, `:137`; verified), `MC/triggers/memory-trigger.service.ts`, `MC/triggers/boot-scan-runner.ts`,
  `MC/curator-llm/merge-candidate-collector.ts`, and their specs (`memory-curator.service.spec.ts`,
  `triggers/memory-trigger.service.spec.ts`, `triggers/boot-scan-runner.spec.ts`,
  `curator-llm/merge-candidate-collector.spec.ts`).
- Read: plan 3 (Capture/provenance, Delegated admission), 3.1 (Provenance, Queue scope);
  `memory-curator.service.ts:137-150,250-300,460-480`; `memory-trigger.service.ts:510-520,590-630,
  930-950,1180-1260,1377-1410`; `boot-scan-runner.ts:270-290,400-460`.
- Reqs: 2.x, 5.1, 6.x, 7.2, 7.3 (enqueue callers, boot replay), A2-A4, A9.
- Accept: both trigger paths (live `memory-trigger.service.ts:1201` and boot/retry `:1424`) pass
  the admitted `access` (including `principalBotId`) into `curate`, then append and insert (F5).
  Every capture entry resolves the owner before it reads a transcript or drains the queue,
  and passes the resolved `QueueScope` to the B3a queue methods (drain, count, mark, enqueue,
  backfill callers at `memory-trigger.service.ts:516,1196,1258`). A refusal, a lookup error or an
  incomplete gate defers: no placeholder, no row, no `processed_at`; the resolver never returns
  `none` on error. Provenance spec: identical re-registration, conflict (durable `refused`),
  missing parent, `markUnresolved`, rekey old→new with alias collapse, lookup throw. Re-key and
  provenance move in one transaction. Merge candidates come from the same partition. Ordinary
  sessions keep today's placeholder pass.
- Verify: `npm run verify -- --related -p @ptah-extension/memory-curator`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator` (after B3b's, before
  B6's; never concurrently).

**B6 - Unowned-only maintenance.** Projects: memory-curator. Depends: B3a, B3b. [6 production]
- Write: MODIFY `MC/retention/memory-lifecycle.store.ts`, `MC/retention/memory-lifecycle.service.ts`,
  `MC/retention/observation-retention.store.ts`, `MC/knowledge-agents/corpus-suggestion.service.ts`,
  `MC/knowledge-agents/corpus.store.ts`, `MC/knowledge-agents/knowledge-agent.service.ts`, and
  their specs (`memory-lifecycle.store.spec.ts` create if absent, `memory-lifecycle.service.spec.ts`,
  `observation-retention.store.spec.ts`, `corpus-suggestion.service.spec.ts`, `corpus.store.spec.ts`,
  `knowledge-agent.service.spec.ts`).
- Read: plan 2.3 (retention and corpus rows), 3 (Cache keys: lifecycle bumps).
- Reqs: 5.2, 5.3; preserve items 6 and 7 (corpus).
- Accept: lifecycle never sets owner or root, and restore keeps the owner. Lifecycle bumps only
  touched `{owner, root}` pairs through `markPartitionsChanged`. Lifecycle-store bulk purges,
  observation retention and the corpus join (`corpus.store.ts:314`) use a fixed
  `owner_bot_id IS NULL` filter. `canDelete()` (`memory-lifecycle.store.ts:151-162`) is unchanged
  (B7 reads it).
- Verify: as for B5 (after B5's runs, before B7's).

**B7 - Retention participant and purge.** Projects: memory-curator, bots, rpc-handlers.
Depends: B2, B3a. [5 production]
- Write: CREATE `MC/retention/memory-bot-retention.participant.ts` (+spec, delete matrix),
  `MC/retention/unavailable-memory-retention.participant.ts` (+spec); MODIFY
  `bots/src/lib/bot-application.service.ts`, `bot-ports.ts`, `register-bots-services.ts`.
  Ordered ripple specs owned here (the P7 refusal makes a delete with `[]` participants refuse):
  `bots/src/lib/bot-application.service.spec.ts` (`:175`, `:311`, `:590`), `bots/src/lib/bot-retention.spec.ts`
  (`:98-100`, deletes at `:180,247,276`), `bots/src/lib/register-bots-services.spec.ts`,
  `rpc-handlers/src/lib/handlers/bots-rpc.handlers.spec.ts` (`:128`, `bots:delete` at `:239,551,613`).
  Owned here and expected unchanged (they construct the service but never delete):
  `bots/src/lib/bot-application.skills.spec.ts:35-40`, `bots/src/lib/bot-schema-upgrades.spec.ts:98-100`,
  `platform-cli/src/bots-host-compatibility.spec.ts:135-137`. If typecheck shows otherwise, the fix
  stays in B7 and `@ptah-extension/platform-cli` joins both verify commands.
- Read: plan 1.3, 3 (Purge/keep, Vec-degraded purge); `bot-application.service.ts:40-75,318-367`;
  `bot-ports.ts:95-110`; `register-bots-services.ts:25-50`; `memory-lifecycle.store.ts:151-162`.
- Reqs: 8.1-8.8, 9.2 (delete refusal); preserve item 9.
- Accept: delete refuses `BOT_RETENTION_UNAVAILABLE` unless exactly one supported memory-owning
  participant is registered; the participant reports `supported=false` while the F9 gate is
  incomplete. Purge removes owned memories with chunk, FTS, concepts and vec rows and queue rows by `owner_bot_id` only, in the tombstone transaction; unowned queue rows, including
  (owner NULL, actor = deleted C), stay. Selector fixture: queue rows (owner, actor) = (A,A),
  (A,NULL), (NULL,C), (NULL,NULL), (B,B); purge A removes exactly (A,A) and (A,NULL); purge C
  removes none. The purge, and bumps only purged `[botId, root]` counters
  after commit. Keep removes nothing; archive/restore leave rows unchanged. No-owner purge: an
  empty or blank `botId` throws `OWNER_CONTEXT_MISSING` before any statement. Rollback in both
  directions: (1) the hook throws after its first delete → tombstone and every memory row
  unchanged, no counter bump; (2) the tombstone step fails after the hook succeeded (injected
  revision conflict) → purged rows are back, no counter bump. Vec-degraded cases per 3 (Purge).
- Verify: `npm run verify -- --related -p @ptah-extension/memory-curator,@ptah-extension/bots,@ptah-extension/rpc-handlers`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator,@ptah-extension/bots,@ptah-extension/rpc-handlers`
  (after B6's runs).

**B8 - Host wiring, availability gate, parity.** Projects: memory-curator, cli-engine, ptah-electron.
Depends: B4, B5, B6, B7. [4 production]
- Write: CREATE `MC/di/register-memory-ownership.ts`,
  `apps/ptah-electron/src/di/memory-ownership-composition.spec.ts`,
  `cli-engine/src/lib/memory-ownership-parity.spec.ts`. MODIFY `MC/di/register.ts`,
  `MC/di/register.spec.ts`, `memory-curator/src/index.ts`,
  `cli-engine/src/lib/thoth/register-thoth-libraries.ts`,
  `cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts`,
  `apps/ptah-electron/src/di/expected-resolvable.ts`.
- Read: plan 4; `MC/di/register.ts:64-130`; `phase-2-libraries.ts:555-560,700-720`;
  `register-thoth-libraries.ts:59-135,209-240`; `expected-resolvable.ts:75-90`;
  `cli-engine/src/lib/bots-composition.spec.ts:250-345` (temp dir and teardown);
  `apps/ptah-electron/src/di/bots-composition.spec.ts`; `sqlite-connection.service.ts:396,469,573`.
- Reqs: 9.1-9.3.
- Accept: both containers resolve the same implementation types for the owner tokens.
  `container.smoke.spec.ts` passes. Partial registration (section 4): with a throw injected after
  `MEMORY_READER`/`MEMORY_LISTER` are bound (`register.ts:101-106`) and before the gate completes,
  Electron's `registerMemoryCuratorServices` throws; in CLI, `registerThothLibraries` does not
  throw, the surviving real reader/lister keep today's unowned behaviour, and resolver, access,
  admission and owned upsert throw `MEMORY_UNAVAILABLE`, and delete refuses
  `BOT_RETENTION_UNAVAILABLE`. Parity harness per the Test plan. No RPC method, CLI command or
  trigger is added: `rpc-surface.spec.ts` and the allowlist specs pass unchanged.
- Verify: `npm run verify -- --related -p @ptah-extension/memory-curator,@ptah-extension/cli-engine,ptah-electron`;
  `npm run verify -- -t lint,typecheck -p @ptah-extension/memory-curator,@ptah-extension/cli-engine,ptah-electron`.

## Test plan

Shared seed: `MC/testing/memory-ownership.fixture.ts` (B3a) builds bots A-D through
`SqliteBotRepository` (D seeded directly, R7), workspaces W1 and W2, and the fixture-plan rows: unowned
rows in W1, W2 and the NULL root; A in W1 and W2; B in W1; one quarantined row per partition; and
colliding writer seeds. It also writes provenance rows. The memory-curator specs reuse it.
Host specs (B8) seed through the public ports instead, because they cannot import lib internals.

| Item (task-description) | Spec file | Batch |
|---|---|---|
| Migration fixture: legacy rows → NULL owner, other columns identical; ordering after 0087 | `persistence-sqlite/.../migrations/0088_memory_owner.spec.ts` | B2 |
| `findLiveById`, delete hook in tx, rollback on hook throw | `persistence-sqlite/.../bots/sqlite-bot-repository.spec.ts` | B2 |
| Partition table and root-rule probes (omitted, NULL-only, `global:true`, C/D/B at W2) | `memory-contracts/src/lib/memory-owner.spec.ts`; `MC/memory-partition.spec.ts` | B1, B3a, B3b |
| Null implementations refuse owned access (9.2) | `memory-contracts/src/lib/null-implementations.spec.ts` | B1 |
| Matrix rows recall/search, get/chunks (worker + local), pin/unpin/forget/restore/appendChunks, graph/stats/listQuarantined: A@W1, A@W2, B@W1, C/D@W1, non-bot, no-owner-private | `MC/memory-ownership.isolation.spec.ts` (two bots × two workspaces) | B3a, B3b |
| Liveness: tombstoned owner, warm cache serves nothing (7.3, 8.7) | `MC/memory-owner-liveness.spec.ts`; isolation spec | B3a, B3b |
| Worker protocol carries partition; `'chunks'` dispatch | `MC/search-worker.client.spec.ts` (B3a, S4 forwarding), `MC/search-worker-runtime.spec.ts` (B3b) | B3a, B3b |
| F6 round 3: workspace-memory bot C (partition `workspace(W1)`) on every ID site, worker and local (get, chunks, observations parent lookup, pin, forget, restore, recordUse): a W2 id, a NULL-root id and a missing id give the ordinary unavailable result and change nothing; ordinary ID calls are byte-identical to today | `MC/memory-ownership.isolation.spec.ts`, `MC/memory-ownership.compat.spec.ts`, `memory-contracts/src/lib/memory-owner.spec.ts` (workspace(W) mapping) | B1, B3a, B3b |
| F5 round 3: second connection tombstones C while a workspace-memory capture awaits the LLM, on the live and boot paths: memories and chunks byte-identical, queue `processed_at` unchanged, outcome deferred. A tombstone between `curate` and `markProcessed` marks nothing. Store guards for pin/forget/restore/recordUse/markProcessed refuse after a tombstone | `MC/memory.store.spec.ts`, `MC/observation-queue.store.spec.ts` (B3a); `MC/triggers/memory-trigger.service.spec.ts`, `MC/memory-curator.service.spec.ts` (B5) | B3a, B5 |
| F4 round 3: purge selector fixture (A,A), (A,NULL), (NULL,C), (NULL,NULL), (B,B); purge A removes (A,A) and (A,NULL) only; purge C removes none | `MC/retention/memory-bot-retention.participant.spec.ts` | B7 |
| F1 page fill: real sqlite-vec, 2,100 foreign chunks closer to the query than 10 eligible ones (cases: B@W1 vs A@W1; A@W2 vs A@W1; owned rows vs unowned omitted-root and `global:true`; W2 vs W1 named). `searchRich` and `searchIndex`, worker and local paths, return a full page of eligible hits in exact distance order. `prefilteredVectorCandidates` unit case. Lexical (F1 round 3, exact): an unowned corpus with competing unequal-length chunks around the candidate boundary (`limit` and `limit+1` hits), single- and multi-term queries; after many owned rows sharing the query terms are added, `searchRich`, `searchIndex` and `search` output (ids, order, ranks, exposed scores, RRF) and the raw bm25 rows of both FTS paths are byte-identical to the pre-owned run. Owned recall for A@W1 returns only A@W1 hits; B's owned rows may change A's scores but not A's hit set (K6) | `MC/scoped-vector-search.spec.ts`, `MC/memory-ownership.isolation.spec.ts`, `MC/memory-ownership.compat.spec.ts`, `MC/search-worker-runtime.spec.ts` | B3a, B3b |
| F6 root modes: `undefined`/`null`/`''`/`'W1'` per mode equal today's output for list, stats, listQuarantined, graph (`''` literal) and search/searchIndex (`''` = all). Foreign-row counts: diagnostics, `indexing:status.memoryChunkCount`, stats, list/quarantine totals are unchanged after owned rows are added. Graph never reads an owned chunk vector. Corpus join skips owned rows | `MC/memory-partition.spec.ts`, `MC/memory-ownership.compat.spec.ts`, `MC/diagnostics.service.spec.ts`, `MC/control/indexing-control.service.spec.ts`, `MC/knowledge-agents/corpus.store.spec.ts` | B3a, B6 |
| A7/A14 alternation: identical query, root and limit for A@W1 then B@W1 then A@W1 (recall, searchIndex, session-start snapshot) gives no cross-owner cache hit. An A write invalidates only A@W1 entries. B's page, unowned pages, unowned counters and `getRevision()` without an owner stay stable. An unowned W1 write bumps W1 and the aggregate, not `[A,W1]`. A null-root write no longer bumps the named `''` key. `IBotMemoryAccess.recordUse` with A's access on B's id changes nothing; ordinary `recordUse(ids)` on an owned id changes nothing. C@W1, D@W1 and ordinary W1 never share a recall, index or session-start key; index requests differing only in type/concepts/files/dates never share a key (F7 round 3) | `MC/memory-ownership.isolation.spec.ts` (store and search), `agent-sdk/.../memory-prompt-injector.spec.ts` (snapshot and bot recordUse through the access port) | B3a, B3b, B4 |
| Lifecycle and purge counter bumps: a lifecycle pass bumps only touched `{owner, root}` pairs; a purge bumps `[botId, root]` after commit and nothing on rollback | `MC/retention/memory-lifecycle.service.spec.ts`; participant spec | B6, B7 |
| Migration 87→88 with the real registry; downgrade refusal | `0088_memory_owner.spec.ts`, `migration-runner.spec.ts` | B2 |
| Vec-degraded purge: vec unavailable with the trigger installed → `BOT_RETENTION_UNAVAILABLE`, tombstone and rows unchanged. Keep, or purge with zero owned rows, succeeds there. Fresh vec-deferred DB → purge succeeds. Vec loaded → chunk, owned FTS (`memory_chunks_owned_fts_docsize`; `memory_chunks_fts_docsize` byte-identical), concepts (`memory_concepts_fts`) and vec rowids for the bot are gone, B's and unowned rows stay | `MC/retention/memory-bot-retention.participant.spec.ts` | B7 |
| Before/after compatibility: `memory:list` first page, `memory:search`, `memory:stats`, `memory:graph` counts, `listQuarantined`, MCP `global:true`, byte-identical after owned rows added | `MC/memory-ownership.compat.spec.ts`; RPC shapes in `rpc-handlers/.../memory-rpc.handlers.spec.ts` | B3a, B3b |
| Snapshot matrix row and session-start compat at its limit; '' without root; refusal before `:182` | `agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts` | B4 |
| Capture matrix row; provenance probes (teardown, restart + boot replay, ledger retry, re-key, failed lookup); empty transcript with and without an owner | `MC/memory-owner-resolver.spec.ts`, `MC/sqlite-bot-session-provenance.spec.ts`, `MC/triggers/memory-trigger.service.spec.ts`, `MC/triggers/boot-scan-runner.spec.ts`, `MC/memory-curator.service.spec.ts` (B5); queue scope and re-key rollback `MC/observation-queue.store.spec.ts` (B3a) | B5, B3a |
| Compaction merge-targets matrix row | `MC/curator-llm/merge-candidate-collector.spec.ts` | B5 |
| Delegate probes (child of A@W1, child of C@W1, missing/invalid association, tombstoned or missing parent, child at W2, unrelated session) | `MC/memory-owner-resolver.spec.ts` | B5 |
| Direct-writer collisions 2a.3 (A, B, ordinary; C vs A@W1, unowned W2, NULL root) | `MC/memory-writer.adapter.spec.ts` | B3b |
| Lifecycle never changes owner; restore keeps owner; bulk purges skip owned rows | `MC/retention/memory-lifecycle.store.spec.ts` (create if absent, B6), `MC/memory.store.spec.ts` (purge cases, B3a) | B6, B3a |
| Delete matrix: memory keep/purge × history keep/purge, non-zero history stub → refusal, chunk/FTS/vec/queue rows, B and unowned unchanged, injected-failure rollback, queued A write + warm cache, archive/restore | `MC/retention/memory-bot-retention.participant.spec.ts` (real `SqliteBotRepository` + `BotApplicationService`) | B7 |
| Zero or unsupported participant → `BOT_RETENTION_UNAVAILABLE`; phase 1 rules kept | `bots/src/lib/bot-application.service.spec.ts`, `register-bots-services.spec.ts` | B7 |
| Host parity (F9 round 3): same implementation types for the owner tokens; private capture through `curateSessionForTaskEnd`, recall, foreign-ID get and the full delete matrix run through both compositions on one shared fixture DB path, pristine file restored before every case, identical normalised results; stale host on a second connection | `apps/ptah-electron/src/di/memory-ownership-composition.spec.ts`, `cli-engine/src/lib/memory-ownership-parity.spec.ts` | B8 |
| CLI fallback refuses owned access and delete (9.2); no new surface (9.3) | `cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts`; existing `rpc-surface.spec.ts`, `container.smoke.spec.ts` | B8 |

Preserve list coverage. Items 1-2 (unowned search scope, per-API roots, unscoped ID calls) →
compat and isolation specs (B3a, B3b). Item 3 (session-start) → injector spec (B4). Item 4 (PreCompact
placeholder) → `memory-curator.service.spec.ts` (B5). Item 5 (direct writer) → writer spec (B3b).
Item 6 (quarantine, lifecycle, merge, boot scan, triggers, coalescing) → existing specs pass
unchanged in B3a, B3b, B5 and B6. Item 7 (RPC shapes, corpus) → `memory-rpc.handlers.spec.ts`
(B3b) and corpus specs (B6). Item 8 (CLI null fallback, VS Code nulls) → null-implementations
spec (B1) and thoth spec (B8). Item 9 (phase 1 bots) → `bot-application.service.spec.ts` (B7).

Requirement, audit and fixture map (F10). Fixture bots: A private (user scope), B workspace
definition W1 with private memory, C workspace memory W1, D seeded directly (R7; its production
save path stays in 2b, `task-description.md:305-311`).

| Case | Source | Fixture | Batch | Spec |
|---|---|---|---|---|
| B at W2 refused (`ROOT_RULE_VIOLATION`) | req 3.3, F2 | B, run root W2 | B1, B3b | `memory-contracts/src/lib/memory-owner.spec.ts`; `MC/bot-memory-admission.spec.ts` |
| Private write without context: `undefined` or unbranded access → `OWNER_CONTEXT_MISSING`, zero statements | F2 | A, no access | B3b | `MC/bot-memory-access.spec.ts`; `MC/memory-writer.adapter.spec.ts` |
| Private purge without context: empty or blank `botId` → `OWNER_CONTEXT_MISSING` before any statement | F2, req 8 | A | B7 | `MC/retention/memory-bot-retention.participant.spec.ts` |
| Known foreign observations: a session registered to A is invisible to B@W1 and to the ordinary path | A6, F4 | A session + queue rows | B3a, B3b | `MC/observation-queue.store.spec.ts` (peek); `MC/memory-ownership.isolation.spec.ts` (`getObservations`) |
| Restore by reason and restore-all isolation | req 3, A10 | one quarantined row per partition | B3a, B3b | `MC/memory.store.spec.ts`; `MC/memory-ownership.isolation.spec.ts` |
| Bulk purges skip owned rows | 5.3 | owned + unowned stale rows | B3a, B6 | `MC/memory.store.spec.ts`; `MC/retention/memory-lifecycle.store.spec.ts` |
| B4 per-turn recall: partitioned hits, refusal before I/O, `recordUse` with the same access, alternation | 4.1, A7, A14 | A@W1, B@W1 | B4 | `agent-sdk/src/lib/helpers/memory-prompt-injector.spec.ts` |
| Owned upsert exact results: identical → `unchanged` + same id; changed → `replaced` + new id; foreign rows byte-identical (was B6) | 2a.1-2a.3 | colliding writer seeds | B3b | `MC/memory-writer.adapter.spec.ts` |
| No-owner purge and rollback both directions (hook throw; tombstone failure after hook) | 8.3 | A rows + queue rows | B2, B7 | `persistence-sqlite/.../bots/sqlite-bot-repository.spec.ts`; participant spec |
| Partial registration after initial bindings | F9, 9.2 | throw after `register.ts:101-106` | B8 | `MC/di/register.spec.ts`; `cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts` |
| Gate and connection availability | F9 | gate incomplete; closed connection | B3a | `MC/memory-owner-liveness.spec.ts` |
| Host parity and stale host | F9, 9.1 | pristine fixture DB file | B8 | `cli-engine/src/lib/memory-ownership-parity.spec.ts` |

Host parity harness (F9, B8): `cli-engine/src/lib/memory-ownership-parity.spec.ts`. The two hosts
cannot import each other (`eslint.config.mjs:324-337`: `scope:electron` and `scope:cli` both
allow only shared, own scope and extension), so one spec composes both registration paths through
the shared registrars: the Electron path calls `registerPersistenceSqliteServices` then
`registerMemoryCuratorServices` without a catch, as `phase-2-libraries.ts:559,712` do; the CLI
path calls `registerThothLibraries` (`register-thoth-libraries.ts:123,129-135`). Both then call
`registerBotsServices`. `apps/ptah-electron/src/di/memory-ownership-composition.spec.ts`
separately proves that the real Electron phase-2 container resolves the same implementation types.
- Fixture (F9 round 3): `beforeAll` builds one pristine DB file `pristine.db` in an
  `mkdtempSync(os.tmpdir())` folder through public ports only: `PERSISTENCE_TOKENS.BOT_REPOSITORY`
  `save` for A, B, C; `BOT_SESSION_ASSOCIATION` `registerRoot` for A's and B's sessions;
  `BOT_MEMORY_ADMISSION.admit` + `BOT_MEMORY_ACCESS.upsertOwned` for B's owned rows;
  `PLATFORM_TOKENS.MEMORY_WRITER.upsert` for unowned rows; queued observation rows for A's session
  through the trigger's public `enqueue` path. D is inserted with direct SQL. The seeding container
  is torn down (below) before the pristine file is used. There is ONE shared fixture path,
  `shared.db`, in the same folder; both compositions open that same path.
- Restore between cases: before every case (and between the two hosts within a case) all
  containers on `shared.db` are torn down (below), `shared.db`, `-wal` and `-shm` are removed, and
  `copyFileSync(pristine.db, shared.db)` restores the pristine state. A case never reuses a state
  another case or host mutated.
- Composition paths: `composeElectronPath(dbPath)` and `composeCliPath(dbPath)` as above. Both bind
  the same deterministic test doubles before registration: a stub `CURATOR_LLM`
  (`Symbol.for('PtahCuratorLlm')`, `memory-contracts/src/lib/tokens.ts:6`) returning a fixed
  extraction, settings with memory and session-end curation enabled, and a fixture transcript for
  A's session. Assumption (check at B8 start): the transcript source that
  `MemoryTriggerService.curateSessionForTaskEnd` (`memory-trigger.service.ts:646`) reads is a
  container token both paths can override identically; if not, the harness writes the transcript
  file at the path that source reads.
- Cases, each run once per host on a freshly restored `shared.db`, results normalised (ids,
  timestamps) and compared with `toEqual` between hosts:
  Round 4 F9: cases 1-3 form ONE scenario per host: capture, then recall, then foreign-ID get, all on the
  same restored DB with no restore in between. Every delete-matrix cell starts from the restored DB
  and creates A's owned memory through case 1's capture entry, plus a second queued A observation
  and a warm A recall. It asserts that A's `memories`, chunk, owned FTS, vec and queue rows and the
  cache entry exist BEFORE it invokes delete.
  1. Private capture: `MEMORY_TRIGGER_SERVICE.curateSessionForTaskEnd(sessionA, W1)` (the capture
     entry: provenance → resolver → admitted access → curate → owned insert), never a direct
     upsert. Assert the outcome and that the new rows have `owner_bot_id = A`, root W1.
  2. Recall: `BOT_MEMORY_ACCESS.search(accessA@W1, q)` after case 1's capture in the same
     restored DB returns the captured row and none of B's or unowned rows.
  3. Foreign-ID get: `BOT_MEMORY_ACCESS.getById(accessB@W1, <A's id>)` and `getChunks` give the
     ordinary not-found shape; the ordinary reader also does not see A's id.
  4. B at W2 admission refused (`ROOT_RULE_VIOLATION`); owned upsert unchanged/replaced.
  5. Delete matrix (`task-description.md:339-347`), one restored DB per cell: memory keep/purge ×
     history keep/purge with zero history; stub history participant with non-zero history →
     `BOT_RETENTION_UNAVAILABLE` and no memory change; each cell with an already queued A
     observation and a warm A recall cache; assert A's `memories`, chunk, owned FTS, vec and queue
     rows gone/kept and the reported count, B's and unowned rows byte-identical, then recall for A
     refused. Injected-failure rollback (hook throw) leaves tombstone and rows unchanged. Archive A
     → rows unchanged; restore → recallable.
  6. CLI fallback composition (curator registration forced to fail): owned access, capture and
     delete refuse; compared against the expected refusal, not against Electron.
- Stale host (kept): the Electron-path container stays open on a restored `shared.db`; a second
  CLI container on the same path (a second SQLite connection) deletes A with purge. The first
  container's access for A then throws `OWNER_NOT_LIVE` on recall and owned upsert and caches
  nothing.

Teardown (every container in the harness and in both composition specs), mirroring
`cli-engine/src/lib/bots-composition.spec.ts:294-343`:
1. Await pending writers: `ObservationQueueStore.flushAll()`, any in-flight curate promise and the
   trigger service `stop()`; no case starts the next restore before this resolves.
2. Close SQLite: `SqliteConnectionService.close()` (`sqlite-connection.service.ts:573`, idempotent).
3. `await container.dispose()`.
4. `rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })`.
An open handle on Windows otherwise fails `rmSync` (EBUSY) or leaks the folder.

## Gate 2 responses

- F1 (fixed): memory vector search pre-filters eligible chunk rowids inside the vec0 KNN
  (`rowid IN (subquery)`, verified on sqlite-vec 0.1.9). The result is the exact top-k with no cap
  and no post-filter, on all rich and index branches, including omitted-root and global
  unowned search. BM25 stability is bounded (K6; superseded by F1 round 3: exact for unowned). The >2,048-foreign page-fill specs are added (3 Search, 2.2, B3, Test plan).
- F2 (fixed): there are two host-only paths. The ordinary path keeps today's optional-argument
  ports, with `owner?` removed. The bot-required path is the `IBotMemoryAccess` port, whose
  `AdmittedBotAccess` argument is required and branded. It covers read, list, ID access, mutation
  and write, and the purge hook refuses a missing or invalid owner before I/O. `admit` validates
  the definition scope, memory mode and run root from the stored bot, plus the requested
  root/global flags, so B at W2 is refused. No production caller exists in 2a. The probes are
  mapped to B1, B3, B4, B5, B6 and B7 specs (3.1).
- F3 (fixed): the host-only `IBotSessionAssociation` stores root/child role, active/aliased/
  refused state and aliases. Old ids stay aliases, conflicts become durable refusals, and a lookup
  error never yields `none`. Guards sit at `memory-trigger.service.ts:1182,1196,1410`, with the
  boot callback shared by `boot-scan-runner.ts:279,453`. A failed or empty transcript defers the
  bot pass without consuming it. Specs are in B2 and B5 (3.1).
- F4 (fixed): the `QueueScope` predicate applies to drain, peek, count, mark and re-key before
  LIMIT. `acting_bot_id` keeps the actor on workspace-memory rows. `flushBatch` checks liveness in
  its transaction and drops denied entries without failing the batch. The provenance and queue
  re-key share one transaction after `flushAll`. The queue batch split here is superseded by F10 seam S3 (all queue signatures in B3a). The peek was assigned to B3 and the other queue
  signatures to B5. Mixed fixtures and the two-connection test are added (3.1).
- F5 (fixed): liveness on the separate `principalBotId` is checked at cache access, after the
  worker, rerank and vector awaits, before `cache.set`, inside the append transaction, and in a
  single owned-upsert transaction. Injector catches rethrow `MemoryOwnershipError`.
  Second-connection tombstone specs (a)-(e) are added to B3, B4, B5 and B6 (3.1).
- F6 (fixed): the inventory is corrected (617, 816, graph 252-253, corpus 314, diagnostics,
  indexing 459, recordUse, dynamic SQL in the re-grep). `partitionPredicate` takes a per-API
  `RootMode`, which keeps each API's `''` semantics. Public counts are unowned-only; internal
  totals are listed (2.2, 2.3, B3, B6, Test plan).
- F7 (fixed; recorder signature superseded by F7 round 3 below): the usage recorder gains a trailing `owner?` with its call sites. Cache keys are
  structured. Unowned and owned revision maps have exact bump rules for writes, lifecycle and
  purge, and the snapshot uses an owner-aware revision. A7/A14 alternation specs are added
  (3 Cache keys / Usage recorder, B1, B3, B4, B6, B7).
- F8 (fixed): the plan states the real downgrade refusal and adds the 87→88 real-registry and
  runner refusal specs. In-transaction `canDelete()` gives a typed refusal and rollback for a
  vec-unavailable DB with an installed trigger. FTS, concepts and vec cleanup specs are added
  (2.1, 3 Purge, K3, B2, B7).
- F9 (fixed): owner services are gated on complete registration and availability through
  `MEMORY_OWNERSHIP_GATE` and `MemoryOwnerLiveness.assertAvailable()` (open connection, no
  `unavailable`). The resolver defers and never returns `none`, access/admission/owned upsert
  refuse, and the participant is unsupported after a partial failure. The CLI overrides all six
  owner tokens with unavailable bindings when the gate is incomplete (verified registrar order
  `di/register.ts:90-109`, CLI catch `register-thoth-libraries.ts:129-135`, fill-absent
  `:209-233`). A throw after the initial bindings is tested in `register.spec.ts` and
  `register-thoth-libraries.spec.ts`. The parity harness `cli-engine/src/lib/memory-ownership-parity.spec.ts`
  (superseded by F9 round 3: one shared fixture path restored per case) composes both registration paths on copies of one pristine fixture DB seeded through public
  ports, reseeds after destructive cases, compares the same operation results, and opens a
  second connection for the stale host. Teardown awaits writers, calls
  `SqliteConnectionService.close()` (`:573`) and disposes the container before `rmSync`
  (4, B3a, B8, Test plan).
- F10 (fixed): references to B3 in F1-F8 above mean B3a (stores, queue, vector pre-filter) or
  B3b (search, access, admission, writer) as listed in Batches. Every file has one owning batch. Seams S1 (narrow `BotLivenessReader`, void hook,
  unchanged `BotDeleteResult`), S2 (source-compatible store and search signatures) and S3 (whole
  queue seam in B3a) remove the ripple edits, and the reverse ripple of `upsertInPartitionTx` and
  the bulk-purge store cases now belong to B3a. B3 is split into B3a (10 production files) and
  B3b (10); the writer moves to B3b. B7 owns the P7 ripple specs, including
  `bot-retention.spec.ts` and `bots-rpc.handlers.spec.ts`, and the unchanged constructors at
  `bot-application.skills.spec.ts:35-40`. `CurateInput` is verified at
  `memory-curator.service.ts:137`. B5 → B6 → B7 verify runs are serial. The Test plan map covers
  B at W2, private write/purge without context, known foreign observations, restore isolation,
  B4 per-turn recall, exact `unchanged`/`replaced` results, no-owner purge and both rollback
  directions; D stays directly seeded. Batches: B1, B2, B3a, B3b, B4, B5, B6, B7, B8.
- F6 (round 3): new `workspace(W)` partition keeps the exact root in every root mode including `id`; applied at every worker and local ID site, usage recording and observation parent lookup (2.2); W2, NULL-root and missing-id probes in the Test plan; ordinary ID semantics unchanged.
- F5 (round 3): the capture resolver returns the admitted access with `principalBotId`; both trigger paths pass it through `curate` to merge lookup, append and insert; same-transaction liveness guards for setPinned, forget, restoreQuarantined, recordUse, bot-scope markProcessed and re-key (3.1); second-connection tombstone specs added (B3a, B5).
- F4 (round 3): `owner_bot_id` is the single purge selector for memories and queue (3, B7 accept); unowned queue rows survive; `acting_bot_id` only feeds liveness guards; selector-separating fixture added.
- F10 (round 3): seam S4 is an additive optional worker `partition?`; B3a owns port, protocol and client (11 production files), B3b owns the runtime plus diagnostics and indexing-control (9). Each file has one owner, and each batch boundary compiles.
- F1 (round 3): owner-isolated lexical scoring. 0088 adds `memory_chunks_owned_fts` and rewrites
  `memory_chunks_ai/_ad/_au` to route by parent owner (delete routed by owned-table membership,
  since the parent is gone under cascade) plus an owner-immutability trigger. Unowned FTS
  content and statistics are byte-identical, so ordinary BM25 ranks, scores, LIMIT pages and RRF
  are exact; owned search queries the owned table under the owner+root predicate. Cross-bot owned
  IDF influence is accepted (K6, scores only). `rebuildIndex` and diagnostics are owner-split;
  compat spec is now exact for multi-term and unequal-length hits at the candidate boundary
  (2.1, 2.3, 3 Lexical ranking, purge cleanup, B2, B3a, B3b, Test plan).
- F7 (round 3): cache keys keep the full index projection (`memory-search.service.ts:288-304`) and
  add a `CacheKeyPrincipal` field separate from the data-revision scope, so C, D and ordinary W1
  never share a key. `IMemoryUsageRecorder.recordUse(ids)` and the ordinary reader/lister keep
  their signatures; bot recall, revision and usage go only through `IBotMemoryAccess`
  (1.2, 2.2, 3 Cache keys / Usage recorder, B3a, B3b, B4, Test plan).
- F9 (round 3): the parity harness runs private capture through `curateSessionForTaskEnd`, recall,
  foreign-ID get, admission and the full delete matrix through both compositions on one shared
  `shared.db` path, restoring it from `pristine.db` before every case and host; the stale-host
  case is kept; teardown awaits writers, calls `SqliteConnectionService.close()` and disposes
  containers before `rmSync` (Test plan).
