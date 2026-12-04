# Batch B3a, part 1: report

Partition core, liveness and the ownership fixture. Production files were written by the previous
developer. This part fixed one fixture defect, added the two specs and ran the focused checks.

MC = `libs/backend/memory-curator/src/lib`

## Files

- MODIFIED `MC/di/tokens.ts`: `MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE = Symbol.for('PtahMemoryOwnershipGate')`.
- CREATED `MC/memory-partition.ts`: the partition predicate, cache scopes, revision keys and queue scopes.
- CREATED `MC/memory-owner-liveness.ts`: `MemoryOwnerLiveness` and the registration gate type.
- CREATED `MC/testing/memory-ownership.fixture.ts`: real migrated SQLite fixture and seeded corpus
  (fixed in this part: the second connection now loads sqlite-vec, see Deviations).
- CREATED `MC/memory-partition.spec.ts` (75 tests).
- CREATED `MC/memory-owner-liveness.spec.ts` (12 tests).

Nothing is exported from `libs/backend/memory-curator/src/index.ts` yet. Wiring
(`MEMORY_OWNERSHIP_GATE` binding, `MemoryOwnerLiveness` registration, barrel exports) belongs to
the store/registration part.

## Exported API

### `MC/memory-partition.ts`

```ts
type RootMode = 'search' | 'exact' | 'id';
interface SqlFragment { readonly sql: string; readonly params: readonly unknown[] }

function partitionPredicate(p: MemoryPartition, mode: RootMode, alias = 'm'): SqlFragment;
function eligibleChunkRowidsSql(p: MemoryPartition, mode: RootMode): SqlFragment;

type PartitionCacheScope =
  | readonly ['unowned', 'all'] | readonly ['unowned', 'null']
  | readonly ['unowned', 'named', string] | readonly ['owned', string, string];
type CacheKeyPrincipal = readonly ['ordinary'] | readonly ['bot', string];
function partitionCacheScope(p: MemoryPartition, mode: RootMode): PartitionCacheScope;
const ORDINARY_PRINCIPAL: CacheKeyPrincipal; // ['ordinary']
function botCacheKeyPrincipal(access: AdmittedBotAccess): CacheKeyPrincipal; // ['bot', principalBotId]

const UNOWNED_ALL_REVISION_KEY = '\0all';
const UNOWNED_NULL_REVISION_KEY = '\0null';
interface PartitionRevisionKey { readonly map: 'unowned' | 'owned'; readonly key: string }
function partitionRevisionKey(scope: PartitionCacheScope): PartitionRevisionKey;
interface PartitionChange { readonly ownerBotId: string | null; readonly root: string | null }
function revisionKeyForChange(change: PartitionChange): PartitionRevisionKey;

type QueueScope =
  | { readonly kind: 'ordinary' }
  | { readonly kind: 'bot'; readonly actingBotId: string; readonly ownerBotId: string | null; readonly root: string };
const ORDINARY_QUEUE_SCOPE: QueueScope;
function queueScopeFromAccess(access: AdmittedBotAccess): QueueScope;
function queueScopePredicate(scope: QueueScope, alias = ''): SqlFragment;
```

Semantics:

- `sql` is a bare expression with no leading `AND`/`WHERE`. Placeholders are positional `?`.
  `alias = ''` leaves the columns unqualified. An alias that is not an SQL identifier throws `Error`.
- `unowned`: `owner_bot_id IS NULL` plus the root clause.
  - `search`: `undefined` or `''` means every root. `null` adds `workspace_root IS NULL`. Any other
    string adds `workspace_root IS ?`.
  - `exact`: `undefined` means every root. `null` adds `IS NULL`. Any string, including `''`, adds
    `IS ?`.
  - `id`: no root clause.
- `owned`: `owner_bot_id = ? AND workspace_root = ?`. `workspace`:
  `owner_bot_id IS NULL AND workspace_root = ?`. Both forms apply in every mode, `id` included.
- A blank bot id or root on `owned`/`workspace` throws `MemoryOwnershipError`:
  `OWNER_CONTEXT_MISSING` for the id and `ROOT_RULE_VIOLATION` for the root. The same holds for
  `partitionCacheScope`.
- `eligibleChunkRowidsSql` returns
  `SELECT mc.rowid FROM memory_chunks mc JOIN memories m ON m.id = mc.memory_id WHERE m.quarantined_at IS NULL AND <pred>`.
- `workspace(W)` has the same cache scope and revision key as unowned `W`, `['unowned','named',W]`
  (F7). An unowned `id` read maps to `['unowned','all']`.
- Owned revision key: `JSON.stringify([botId, root])` in map `owned`. Unowned keys are the root
  string, `UNOWNED_NULL_REVISION_KEY` for NULL, or `UNOWNED_ALL_REVISION_KEY` for the aggregate.
  `revisionKeyForChange` returns only the per-root key. The caller bumps the unowned aggregate once
  per call. The revision maps and `getPartitionRevision` belong in `memory.store.ts`.
- Queue predicates:
  - `ordinary`: `owner_bot_id IS NULL AND acting_bot_id IS NULL`.
  - `bot`: `acting_bot_id = ? AND owner_bot_id IS ? AND workspace_root = ?`. A blank actor or root
    throws.
- `queueScopeFromAccess`: the actor is the principal and the owner is the partition owner. A
  workspace partition has a `null` owner.

### `MC/memory-owner-liveness.ts`

```ts
interface MemoryOwnershipGate { registrationComplete: boolean }
type MemoryOwnershipConnection = Pick<SqliteConnectionService, 'isOpen' | 'unavailable'>;

@injectable()
class MemoryOwnerLiveness implements IMemoryOwnerLiveness {
  constructor(
    @inject(PERSISTENCE_TOKENS.BOT_REPOSITORY) bots: BotLivenessReader,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION) connection: MemoryOwnershipConnection,
    @inject(MEMORY_TOKENS.MEMORY_OWNERSHIP_GATE) gate: MemoryOwnershipGate,
  );
  isLive(botId: string): boolean;   // blank -> false (no query); else findLiveById(botId) !== null
  assertAvailable(): void;          // MemoryOwnershipError('MEMORY_UNAVAILABLE') unless
                                    // gate.registrationComplete && isOpen && unavailable === null
}
```

### `MC/testing/memory-ownership.fixture.ts`

```ts
function createMemoryOwnershipFixture(options: { readonly logger: Logger; readonly prefix?: string }): Promise<MemoryOwnershipFixture>;

interface MemoryOwnershipFixture {
  readonly dbPath: string;
  readonly connection: SqliteConnectionService;   // real, openAndMigrate() (0088 included)
  readonly db: SqliteDatabase;                    // === connection.db
  readonly gate: MemoryOwnershipGate;             // { registrationComplete: true }
  readonly liveness: MemoryOwnerLiveness;         // real, over SqliteBotRepository
  readonly association: FixtureBotSessionAssociation; // SQL-backed IBotSessionAssociation; rekeyCalls[]
  seedBot(id: string, scope?: FixtureBotScope): void;  // default { kind: 'user' }
  seedMemory(input: SeedMemoryInput): string;
  seedChunk(input: SeedChunkInput): string;       // sets `owned` from the parent row
  seedQueueRow(input: SeedQueueRowInput): number; // returns queue row id
  seedOwnershipCorpus(): OwnershipCorpus;         // once per fixture
  secondConnection(): DatabaseSync;               // node:sqlite, lazy, sqlite-vec loaded when the store has it
  tombstoneOnSecondConnection(botId: string, retention: 'keep' | 'purge'): void;
  close(): void;                                  // closes both connections, removes the temp dir
}
type FixtureBotScope = { kind: 'user' } | { kind: 'workspace'; workspaceRoot: string };
interface SeedMemoryInput { id; ownerBotId?; workspaceRoot?; tier?; kind?; subject?; content?; sessionId?; pinned?; hits?; quarantineReason? }
interface SeedChunkInput { id; memoryId; text; ord? }
interface SeedQueueRowInput { sessionId; workspaceRoot?; ownerBotId?; actingBotId?; kind?; processed?; capturedAt? }
type CorpusGroup = 'aW1' | 'aW2' | 'cW1' | 'ordinary';
interface OwnershipCorpus {
  memories: { aW1; aW1Quarantined; aW2; cW1; cW1Quarantined; ordinaryW2; ordinaryNullRoot; ordinaryEmptyRoot }; // ids 'mem-<key>'
  chunks: Record<keyof memories, string>;   // ids 'chunk-<key>', text contains FIXTURE_SHARED_TERM
  mixedSessionId: string;                   // every queue row shares it
  queue: Record<CorpusGroup, readonly [number, number]>; // interleaved ordinary, aW1, cW1, aW2 (x2)
  partitions: { aW1; aW2; cW1 /* workspace(W1) */; ordinaryAll /* unowned undefined */ };
  queueScopes: Record<CorpusGroup, QueueScope>;
}
const FIXTURE_BOT_A = '00000000-0000-4000-8000-00000000000a';
const FIXTURE_BOT_C = '00000000-0000-4000-8000-00000000000c'; // workspace-scope bot at W1
const FIXTURE_ROOT_W1 = '/fixture/w1', FIXTURE_ROOT_W2 = '/fixture/w2';
const FIXTURE_SHARED_TERM = 'ownershipfixture', FIXTURE_QUARANTINE_REASON = 'fixture-reason';
const FIXTURE_NOW = 1_700_000_000_000;
```

The ordinary queue rows have root W1. The `ordinary` group in the corpus maps to
`ORDINARY_QUEUE_SCOPE`. To archive a bot in a spec, set `archived_at` and `enabled = 0` because
the bots CHECK requires both.

## Checks

All checks ran from the worktree root. No nx and no verify were used.

| Check | Result |
| --- | --- |
| `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath MC/memory-partition.spec.ts MC/memory-owner-liveness.spec.ts` | 2 suites, 87 tests passed (`.ptah/tmp/b3a1-jest.log`) |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` | exit 0 |
| `npx eslint` on the six files | exit 0, no output |
| `npx prettier --check` on the six files | clean after `--write` on 3 files (formatting only) |

The partition spec runs every predicate as SQL against the migrated fixture database, not only as
string comparisons:

- the unowned row sets for each mode and each root (`undefined`, `''`, `null`, W1);
- owned and workspace in all three modes;
- the vec0 pre-filter chunk sets;
- each queue scope over the interleaved mixed session.

## Fixture placement (step 3)

- `src/index.ts` does not export `testing/`, and no production module imports the fixture.
- `tsconfig.lib.json` includes `src/**/*.ts`, so it compiles the fixture. That compile passes:
  `types: ["node"]` covers `node:sqlite`, and `sqlite-vec` ships `index.d.ts`.
- No exclude pattern or rename was needed. If the team wants the fixture out of the lib compile
  later, the smallest change is to rename it to `memory-ownership.test-support.ts`, which
  `tsconfig.lib.json` already excludes. That is not done here.

## Deviations

- **Second connection is `node:sqlite` (`DatabaseSync`), not `better-sqlite3`.** The repository has
  no typings for `better-sqlite3`; it only loads it through `require`. The 0088 migration spec
  already uses `node:sqlite` the same way. The tombstone is committed on a separate handle, so the
  liveness specs show that the store connection sees a write it did not make.
- **Fixture fix:** a `purge` tombstone failed with `no such module: vec0`. Deleting `memories` fires
  the vec0 shadow-table triggers, and the second connection had not loaded the extension.
  `secondConnection()` now opens with `{ allowExtension: true }` and calls
  `loadExtension(getLoadablePath())` from `sqlite-vec`, but only when
  `connection.vecExtensionLoaded` is true.
- The liveness spec archives a bot with `enabled = 0` because of the bots CHECK constraint.
