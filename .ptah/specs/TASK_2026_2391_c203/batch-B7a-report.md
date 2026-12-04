
## Unavailable participant

Added `libs/backend/memory-curator/src/lib/retention/unavailable-memory-retention.participant.spec.ts`
(6 tests, only file touched). Covers: `ownsMemory === true`; `inspect` always
`{memory:0, history:0, activeWork:false, supported:false}`; `applyInTransaction` throws
`MemoryOwnershipError` `MEMORY_UNAVAILABLE` (keep and purge); and real `BotApplicationService` over real
SQLite (migration 84) with only this participant registered: `delete` refuses
`BOT_RETENTION_UNAVAILABLE` for memory keep and purge, `repository.delete` is never called, the `bots`
table is byte-identical and the bot is still readable.

Verification (worktree root, logs `.ptah/tmp/b7a2-*.log`):
- jest (runInBand, no coverage): 1 suite, 6 passed, 0 failed. The spec needs `import 'reflect-metadata'`
  first (importing `@ptah-extension/bots` pulls in tsyringe via persistence-sqlite).
- eslint on the participant and the spec: clean; `@nx/enforce-module-boundaries` accepts
  memory-curator -> `@ptah-extension/bots`.
- `tsc --noEmit -p tsconfig.lib.json`: exit 0 (spec files are excluded from the lib config).

## Memory participant

Files: `libs/backend/memory-curator/src/lib/retention/memory-bot-retention.participant.ts`, spec `memory-bot-retention.participant.spec.ts`.

### Signatures
- `@injectable() class MemoryBotRetentionParticipant implements BotRetentionParticipant`, `ownsMemory = true`.
- `inspect(bot: BotRecord): { memory; history: 0; activeWork: false; supported }` (`supported:false` when the gate throws MEMORY_UNAVAILABLE; other errors rethrown; blank id -> OWNER_CONTEXT_MISSING).
- `applyInTransaction(botId, retention): BotRetentionApplied` (keep -> `{memoryRemoved:0}`; purge -> deletes by `owner_bot_id` only, returns `afterCommit` bumping `[botId, root]` counters).
- Ctor deps (DI): `MEMORY_CONTRACT_TOKENS.MEMORY_OWNER_LIVENESS`, `PERSISTENCE_TOKENS.SQLITE_CONNECTION`, `MEMORY_TOKENS.MEMORY_LIFECYCLE_STORE`, `MEMORY_TOKENS.MEMORY_STORE`.

### DI notes for B8
- Register `MemoryBotRetentionParticipant` under `BOTS_TOKENS.RETENTION_PARTICIPANT` on Electron (gate complete); register `UnavailableMemoryRetentionParticipant` instead on hosts without the complete gate (CLI).
- memory-curator now imports types from `@ptah-extension/bots`; bots does not import memory-curator (no cycle). eslint on the participant and spec passes (no module-boundary error).

### Deviations
- Purge refuses `MEMORY_UNAVAILABLE` outside a transaction (non-atomic with tombstone otherwise).
- Defect fixed in the participant: purge for a bot owning no memory skipped nothing and ran `DELETE FROM memories`, which fails with `no such module: vec0` when vec is not loaded (trigger preparation). Now the memories DELETE is skipped when no owned roots exist, so keep/zero-owned purge succeed in vec-degraded mode.

### Results
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath .../memory-bot-retention.participant.spec.ts`: 29 passed, 0 failed (log `.ptah/tmp/b7a1-jest.log`).
- `npx eslint` participant + spec: clean.
- Not run here: `unavailable-memory-retention.participant.spec.ts` (sibling), tsc.
