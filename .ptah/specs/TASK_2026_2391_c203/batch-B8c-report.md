# Batch B8c report - host parity harness

## Part 1

Status: NOT STARTED IN CODE. The lane stopped at the research step because the session budget monitor
asked for a handoff. `libs/backend/cli-engine/src/lib/memory-ownership-parity.spec.ts` does not exist
yet. No file was edited. Nothing was run. Below are the findings (verified in source) and the exact
remaining steps.

### Verified facts (source, worktree `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a`)

- Plan spec for the harness: `implementation-plan.md` lines 1092-1156 (the brief's line numbers 1027-1035
  point at the test-plan table; the harness text starts at 1092).
- cli-engine jest config is `libs/backend/cli-engine/jest.config.cjs`.
- CLI path DB: `registerThothLibraries` calls `resolvePtahDbPath()` (`persistence-sqlite/src/lib/db-path.ts:54`),
  which honours `process.env.PTAH_DB_PATH`. So `composeCliPath(dbPath)` must set `PTAH_DB_PATH = dbPath` before
  calling it and restore the env afterwards. It also registers `EMBEDDER_WORKER_PROCESS_FACTORY`
  (`CliEmbedderWorkerFactory`, worker file absent under src) and configures a vec path resolver
  (`register-thoth-libraries.ts:66-125`), then runs skill synthesis, task-specs (`startTaskSpecsIndex`),
  session organization, output styles, cron and gateway tracks. Mock `startTaskSpecsIndex` and
  `startSessionOrganization` as `bots-composition.spec.ts:52-73` does.
- Electron path DB: register `PERSISTENCE_TOKENS.SQLITE_DB_PATH` with `useValue: dbPath` before
  `registerPersistenceSqliteServices(container, logger)`, as `bots-composition.spec.ts:122-123` does.
- `registerMemoryCuratorServices` (`memory-curator/src/lib/di/register.ts:50-205`) re-binds
  `PERSISTENCE_TOKENS.EMBEDDER` to `EmbedderWorkerClient`. For determinism, re-register EMBEDDER on BOTH
  containers AFTER composition with a stub whose `embed` rejects (dim 384, modelId 'parity-stub',
  `dispose` resolves). `MemoryStore.embedderEmbed` (`memory.store.ts:690-705`) catches it, chunks are stored
  without vectors, search is BM25 only. Record this as a deviation: this double is bound after
  registration, because the registrar itself binds the token.
- `MemoryTriggerService` constructor (`memory-curator/src/lib/triggers/memory-trigger.service.ts:249-291`)
  needs doubles for: `TOKENS.LOGGER`, `SDK_TOKENS.SDK_SESSION_ACTIVITY_REGISTRY`,
  `SDK_SESSION_END_CALLBACK_REGISTRY`, `SDK_JSONL_READER`, `SDK_USER_PROMPT_SUBMIT_CALLBACK_REGISTRY`,
  `SDK_POST_TOOL_USE_CALLBACK_REGISTRY`, `SDK_STOP_CALLBACK_REGISTRY`, `SDK_TOOL_FAILURE_CALLBACK_REGISTRY`,
  `SDK_SESSION_END_HOOK_CALLBACK_REGISTRY`, `SDK_CURATOR_RATE_LIMIT` (needs
  `tryAcquire(key, limit) -> { allowed: true, limit, resetAt, usedThisWindow }`),
  `SDK_SESSION_START_CALLBACK_REGISTRY`, `SDK_SESSION_ID_RESOLVED_CALLBACK_REGISTRY` (all registries:
  `register(cb) -> () => void`), `PLATFORM_TOKENS.WORKSPACE_PROVIDER`, `PLATFORM_TOKENS.FILE_SYSTEM_PROVIDER`,
  `MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER`. Do not call `start()`; `stop()` is a no-op when not started.
- Transcript assumption holds: the pass reads `MEMORY_CONTRACT_TOKENS.TRANSCRIPT_READER`
  (`read(sessionId, workspaceRoot, { tailBytes })`, line 1275). Bind a stub returning a fixed JSONL text for
  A's session. A bot pass with an empty or failed transcript defers (lines 1291, 1316), so it must be non-empty.
- Settings: the trigger reads `workspace.getConfiguration(section, key, default)` (lines 1651-1855). The
  workspace double returns `true` for `MEMORY_TRIGGER_KEYS.enabled` and `MEMORY_TRIGGER_KEYS.sessionEnd.enabled`,
  else the passed default. Also needs `getWorkspaceFolders`, `getWorkspaceRoot`, `onDidChangeConfiguration`.
- `MemoryCuratorService` (`memory-curator.service.ts:206-241`) also needs
  `MEMORY_CONTRACT_TOKENS.COMPACTION_CALLBACK_REGISTRY` (`register(cb) -> () => void`),
  `MEMORY_TOKENS.CURATOR_LLM` (= `Symbol.for('PtahCuratorLlm')`), `PLATFORM_TOKENS.TRACER`
  (`startSpan(name, opts, fn) => fn()`). `TOKENS.BACKGROUND_WORK_GOVERNOR` is optional.
- `ICuratorLLM` (`memory-contracts/src/lib/curator-llm.port.ts:137-158`): `extract` returns
  `{ status: 'extracted', drafts: [{ kind: 'fact', subject, content, salienceHint }] }`; `resolve(drafts)` returns
  `drafts.map(d => ({ ...d, mergeTargetId: null }))`.
- `curateSessionForTaskEnd(sessionId, root)` never rejects; outcome union `TaskEndCurateOutcome`
  (exported from `@ptah-extension/memory-curator`); expect `{ kind: 'ran', counts: { created: 1, ... } }`.
- Admission (`memory-curator/src/lib/bot-memory-admission.ts`): workspace-scope bot with
  `runRoot !== scope.workspaceRoot` throws `ROOT_RULE_VIOLATION` (case 4: B at W2). Request shape
  `{ botId, runRoot, requested: { root } }`.
- `IBotSessionAssociation.registerRoot({ sessionId, botId, workspaceRoot })`;
  `IBotMemoryAccess` methods in `memory-contracts/src/lib/memory-owner.ts:266-324`.
- Owner token -> class map: `batch-B8a-report.md` "Token -> implementation map" (six tokens).
- Unchecked: `SqliteBotRepository.save(input: BotDefinition, expectedRevision: number | null)` and
  `delete(...)` (`persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:170,261`) argument shapes and the
  `BotDefinition` fields (`scope`, `memoryScope`). Read them, or copy a builder from
  `sqlite-bot-repository.spec.ts` / `libs/backend/bots/**/bot-application.service.spec.ts`. Deleting A with
  purge in the stale-host case should go through `BOTS_TOKENS.APPLICATION` delete if cheap, else through the
  repository `delete` with the memory retention participant (check its options).

### Remaining steps

1. Read `sqlite-bot-repository.ts:170-310` and the `BotDefinition` type; write a `botDefinition(id, scope,
   memoryScope)` helper.
2. Write the spec with top-of-file helpers: `bindDoubles(c, dir)`, `composeElectronPath(dbPath)`,
   `composeCliPath(dbPath)`, `teardown(c)` (trigger `stop()`, `ObservationQueueStore.flushAll()`,
   `SqliteConnectionService.close()`, `await c.dispose()`), `restoreShared()` (rm shared/-wal/-shm,
   `copyFileSync`), `normalise(value)` (replace ULIDs and epoch-ms numbers), `admit(c, botId, root)`.
3. `beforeAll`: seed `pristine.db` through an Electron-path container; `afterAll` rmSync with retries.
4. Cases: implementation-type parity; scenario 1-3 per host with `toEqual` of normalised results; case 4;
   stale host. Placeholders (comments) for delete matrix, rollback, archive/restore, CLI fallback case 6.
5. Run the three focused checks from the brief; write results here.

## Part 1b

Status: NOT STARTED IN CODE (second lane also stopped by the budget monitor after research). The spec does not
exist; nothing was run. New verified facts and the exact next steps are in the handoff record
`C:/projects/PtahCode/.claude-worktrees/chore-bots-phase-1-v2-sync-53c95c22dc00/.ptah/subagent-handoffs/toolu_01RL3T4zooBkHQGCxJJv9fGD.md`.
Key corrections to Part 1:

- `ObservationQueueStore.flushAll()` is private; teardown must call the public `flush()` (`observation-queue.store.ts:498`).
- `CURATOR_LLM` is not bound by `registerMemoryCuratorServices` or `registerCuratorAuthServices`, so its double can be bound
  before registration on both paths (only EMBEDDER needs the after-registration override).
- Bot builder to copy: `memory-curator/src/lib/retention/memory-bot-retention.participant.spec.ts:489-510` (`BotDefinitionV2`);
  `SqliteBotRepository.save(def, null)` is synchronous and requires `revision: 1`;
  `delete(id, scope, expectedRevision, retention, inTransactionHooks?)`.

Recommendation: the next lane should write the spec first and iterate on jest errors instead of further reading.

## Part 1c

Status: WRITTEN AND PASSING (priorities 1-3 of the c1 brief).

File: `libs/backend/cli-engine/src/lib/memory-ownership-parity.spec.ts`.

- Helpers: `baseContainer()` (doubles bound before registration), `bindLateDoubles(c)`, `composeElectronPath(dbPath)`
  (SQLITE_DB_PATH -> registerPersistenceSqliteServices -> registerMemoryCuratorServices -> registerBotsServices),
  `composeCliPath(dbPath)` (PTAH_DB_PATH set and restored -> registerThothLibraries -> registerBotsServices), both then
  `SqliteConnectionService.openAndMigrate()`; `teardown(c)`, `restoreShared()`, `normalise()`.
- Seeding: `pristine.db` through an Electron-path container; bots A (user/private), B (workspace W1/private),
  C (workspace W1/workspace W1) via `SqliteBotRepository.save(def, null)`; `BOT_SESSION_ASSOCIATION.registerRoot` for
  sessions of A and B; WAL checkpoint before copy.
- Test 1: owner-token implementation types (resolver, access, admission, session association, liveness, retention
  participants) equal on both hosts; MEMORY_OWNER_RESOLVER instanceof MemoryOwnerResolver on both.
- Test 2: per host, `curateSessionForTaskEnd(sessionA, W1)` -> outcome `ran`, `created: 1`; one `memories` row with
  `owner_bot_id = A`; `BOT_MEMORY_ACCESS.search(accessA@W1, 'zebra')` returns it; `getById(accessB@W1, id)` -> null;
  normalised Electron and CLI results `toEqual`.

Checks (focused, worktree root):
- jest `--runTestsByPath .../memory-ownership-parity.spec.ts`: 2 passed, 2 total (`.ptah/tmp/b8c1c-jest2.log`).
- `tsc --noEmit -p libs/backend/cli-engine/tsconfig.spec.json`: exit 0, 0 errors.
- `eslint` on the spec: exit 0, no findings. Prettier applied.

Deviations:
- EMBEDDER (rejecting stub) and TRANSCRIPT_READER doubles are bound after registration, because the registrars bind
  those tokens themselves.
- Teardown calls public `ObservationQueueStore.flush()`, not the private `flushAll()`.
- Extra inert doubles: `SDK_TOKENS.SDK_SESSION_LIFECYCLE_MANAGER` and `SDK_MODEL_SERVICE` (KnowledgeAgentService is
  in the trigger's dependency graph); the connection must be opened explicitly with `openAndMigrate()`.
- Teardown resolves the trigger and queue (no singleton-only resolution check), so it constructs them when a test did
  not; harmless with the doubles above.

Not written (listed in the spec header): case 4 (B at W2 -> ROOT_RULE_VIOLATION), stale host, delete matrix, rollback,
archive/restore, CLI fallback case 6.

Production defects found: none.

## Part 2a

Status: WRITTEN AND PASSING. Only `libs/backend/cli-engine/src/lib/memory-ownership-parity.spec.ts` was edited.

Tests added (5 total in the spec, all passing):

- Case 4: B (workspace scope W1) admitted at W2 fails with `MemoryOwnershipError` `ROOT_RULE_VIOLATION` on both
  hosts; B's owned `memories` rows are `[]` before and after; the two hosts' results compare `toEqual`.
- Stale host: Electron container on restored `shared.db` captures A's fact, admits A, warms recall (1 hit). A second
  CLI-path container on the same file deletes A through `BOTS_TOKENS.APPLICATION.delete({ id, expectedRevision: 1,
  retention: { memory: 'purge', history: 'keep' } })` (application path chosen: it runs inspect + the memory
  participant's `applyInTransaction` hook exactly as production does). Result `removed.memory === 1`. The Electron
  container's `BOT_MEMORY_ACCESS` for the pre-delete admitted handle then refuses `search` and `upsertOwned` with
  `OWNER_NOT_LIVE`, and A has no owned rows afterwards (nothing written).
- Case 6, CLI fallback: `composeCliPath(shared, MEMORY_TOKENS.CORPUS_STORE)` makes `container.register` throw once
  for `CORPUS_STORE` (the `failOnceAt` technique from `register-thoth-libraries.spec.ts`). `registerThothLibraries`
  does not throw. `search`, `upsertOwned` (on a `createAdmittedBotAccess` handle), `resolveForSession` and `admit`
  refuse `MEMORY_UNAVAILABLE`; the resolver is not `MemoryOwnerResolver`; bot delete through the application
  service refuses `BOT_RETENTION_UNAVAILABLE` and A stays live (`findLiveById`). Compared against the expected
  refusal, not Electron.

Harness changes: `baseContainer` binds inert `BOTS_TOKENS.SOURCE_READER`, `CATALOG`, `WORKSPACE_AUTHORIZATION`
(delete reads only the repository and retention participants for a user-scope bot); `composeCliPath` takes an
optional `failCuratorAt` token and asserts `registerThothLibraries` does not throw; helpers `failOnceAt`, `codeOf`,
`ownedRows`, `ownedWrite`. Header comment updated (remaining: delete matrix, rollback, archive/restore).

Checks (focused, worktree root):
- jest `--runTestsByPath .../memory-ownership-parity.spec.ts`: 5 passed, 5 total (`.ptah/tmp/b8c2a-jest.log`,
  rerun `.ptah/tmp/b8c2a-jest2.log`).
- `tsc --noEmit -p libs/backend/cli-engine/tsconfig.spec.json`: first run exit 2 with 2 errors in
  `memory-curator/src/lib/memory.store.ts` (`RebuildChunkSnapshot`, `publishRebuiltVectors`), a file another lane
  was editing at the time; rerun exit 0, 0 errors (`.ptah/tmp/b8c2a-tsc2.log`).
- `eslint` on the spec: exit 0. Prettier applied.

Deviations: none from the brief. The stale-host case asserts "caches nothing" as "no owned rows written"; it does not
inspect the recall cache directly.

Production defects found: none.

## Part 2b

Status: WRITTEN AND PASSING. Only `libs/backend/cli-engine/src/lib/memory-ownership-parity.spec.ts` was edited.

Tests added (7; 12 total in the spec, all passing):

- Delete matrix, `it.each` over memory keep/purge x history keep/purge (zero history), each cell run on a freshly
  restored `shared.db` once per host and compared `toEqual` between hosts. Cell setup (`prepareCell`): A's memory
  through `curateSessionForTaskEnd(SESSION_A)`, plus B's owned and one unowned memory (sessions B and an
  unassociated session) so the "others unchanged" check is not vacuous; a second queued A observation (bot scope
  A/A/W1) plus a B and an ordinary queue row, flushed; warm A recall (1 hit). Before delete: A has 1 `memories`
  row, >0 chunks, owned FTS rows equal to its chunk count (`memory_chunks_owned_fts`, by chunk rowid), 1 queue
  row. After: purge -> all four gone and `removed.memory === 1`; keep -> unchanged and `removed.memory === 0`;
  B's and unowned rows (memories `SELECT *`, chunks, ordinary FTS matches, other owned FTS rows, queue `SELECT *`)
  JSON-identical before/after; A not live; recall on the pre-delete handle -> `OWNER_NOT_LIVE`.
  Vec: sqlite-vec loads here; `memory_chunks_vec` has 0 rows before and after (the disabled embedder writes no
  vectors), so vec deletion is probed, not exercised.
- History participant: an extra `RETENTION_PARTICIPANT` reporting `history: 3` -> delete refuses
  `BOT_RETENTION_UNAVAILABLE` (the code `bot-retention.spec.ts` uses); A's rows unchanged, A live, recall 1 hit.
  Both hosts, compared.
- Rollback: `MemoryBotRetentionParticipant.prototype.applyInTransaction` spied to run the real purge (it reports
  `memoryRemoved: 1` on both hosts) and then throw -> delete refuses `BOT_RETENTION_UNAVAILABLE`, A stays live (no
  tombstone), A's rows and others' rows unchanged, recall 1 hit. Both hosts, compared.
- Archive/restore through `BOTS_TOKENS.APPLICATION`: archive keeps A's rows; restore (revision from the archive
  result) -> fresh admission recalls `[FACT_SUBJECT]`. Both hosts, compared.

Header comment updated: nothing remaining; vec probe noted.

Checks (focused, worktree root):
- jest `--runTestsByPath .../memory-ownership-parity.spec.ts`: 12 passed, 12 total (`.ptah/tmp/b8c2b-jest3.log`).
- `tsc --noEmit -p libs/backend/cli-engine/tsconfig.spec.json`: exit 0 (`.ptah/tmp/b8c2b-tsc.log`).
- `eslint` on the spec: exit 0 (`.ptah/tmp/b8c2b-eslint.log`). Prettier applied.

Deviations:
- The "warm cache entry" is evidenced as a warm recall (1 hit) before delete; the recall cache is not read directly
  (same as Part 2a).
- The ordinary `memory_chunks_fts` is external-content over `memory_chunks` (declared `chunk_id` column the content
  table lacks), so selecting its columns fails with `no such column: T.chunk_id`; the snapshot reads its `MATCH
  'zebra'` rowids instead.
- `removed.history` was observed as 1 for memory+history purge (the bot's revision row); per-cell values are compared
  between hosts, not asserted.

Production defects found: none.
