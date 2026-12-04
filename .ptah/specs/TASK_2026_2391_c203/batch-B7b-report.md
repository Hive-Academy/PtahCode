# Batch B7 part b (bots side) - report

Worktree: `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a` (feat/bots-phase-2a). No git actions taken.

## Participant port (B7a implements this in memory-curator)

Exported from `@ptah-extension/bots` (`libs/backend/bots/src/lib/bot-application.service.ts`):

```ts
export interface BotRetentionApplied {
  readonly memoryRemoved: number;           // safe non-negative integer, else delete refuses
  /** Runs once, only after the delete transaction committed. Never on rollback. */
  readonly afterCommit?: () => void;
}

export interface BotRetentionParticipant {
  inspect(bot: BotRecord): { memory: number; history: number; activeWork: boolean; supported: boolean };
  /** Present only on a participant that owns bot memory transactionally. */
  readonly ownsMemory?: true;
  applyInTransaction?(botId: string, retention: BotRetention): BotRetentionApplied;
}
```

`BotRetention` is from `@ptah-extension/shared` (`{ memory: 'keep'|'purge'; history: 'keep'|'purge' }`).

Registration token: `BOTS_TOKENS.RETENTION_PARTICIPANT = Symbol.for('PtahBotRetentionParticipant')`
(`libs/backend/bots/src/lib/bot-ports.ts`). Multi-registration; `registerBotsServices` resolves it
lazily inside the application factory: `deps.retentionParticipants ??
(c.isRegistered(token, true) ? c.resolveAll(token) : [])`. Bots compositions need no change.

## Delete contract (`BotApplicationService.delete`)

1. Every participant's `inspect(current)` runs before any write. A throw → `BOT_RETENTION_UNAVAILABLE`
   ("Bot retention ownership could not be inspected."); `activeWork` → `BOT_ACTIVE_WORK`;
   `!supported` or `history !== 0` → `BOT_RETENTION_UNAVAILABLE`.
2. A participant without `ownsMemory` keeps the phase 1 rule: `memory !== 0` → refuse.
3. Fail closed (P7): refuse `BOT_RETENTION_UNAVAILABLE` unless exactly one participant has
   `ownsMemory === true`, reports `supported`, and has a callable `applyInTransaction`. Zero
   participants, two memory owners, or any memory owner reporting `supported=false` (e.g. gate
   incomplete, or the CLI `UnavailableMemoryRetentionParticipant` registered next to the real one)
   all refuse before `repository.delete` is called.
4. The memory owner's `applyInTransaction(botId, retention)` is passed as the single
   `BotDeleteHook` to `BotRepository.delete(..., [hook])`. It runs synchronously inside
   `SqliteBotRepository.atomic()` (BEGIN IMMEDIATE), on the shared connection, after the revision
   check and before the history purge and tombstone UPDATE. It is called for keep too; the owner
   returns `{ memoryRemoved: 0 }` and must remove nothing on keep. It must not open its own
   transaction and must throw (not return) on refusal, e.g. the vec-degraded `canDelete()` guard or
   an empty `botId` (`OWNER_CONTEXT_MISSING`).
5. Any throw from `applyInTransaction` (including `MemoryOwnershipError`) is logged at debug by
   error name only and rethrown as `BotDomainError('BOT_RETENTION_UNAVAILABLE')`; the repository
   rolls back tombstone and purge together. A tombstone failure after a successful hook (revision
   conflict) rolls back the purge too and surfaces as `BOT_REVISION_CONFLICT`.
6. `afterCommit` (counter bumps for purged `[botId, root]` partitions) runs only after
   `repository.delete` returned, i.e. after COMMIT. A throw there is logged and swallowed (the delete
   is already committed; justified in code).
7. `removed.memory = applied.memoryRemoved` (0 when keep). Archive/restore never call participants.

## Files

- MODIFIED `libs/backend/bots/src/lib/bot-application.service.ts` - port above, fail-closed owner
  selection, hook wiring, post-commit step.
- MODIFIED `libs/backend/bots/src/lib/bot-ports.ts` - `BOTS_TOKENS.RETENTION_PARTICIPANT`.
- MODIFIED `libs/backend/bots/src/lib/register-bots-services.ts` - lazy `resolveAll` fallback.
- MODIFIED `libs/backend/bots/src/lib/bot-application.service.spec.ts` - fake repository runs hooks;
  default setup registers a supported memory owner; new refusal cases (zero, unsupported, two owners);
  purge count and owner-failure mapping.
- MODIFIED `libs/backend/bots/src/lib/bot-retention.spec.ts` - real SQLite: memory owner over a
  stand-in `fake_memory` table on the same connection; keep/purge matrix (owned rows only, unowned
  and other-bot rows stay, `afterCommit` only on purge); seven fail-closed refusal cases; rollback
  both directions (hook throws after first delete; injected revision conflict after hook); post-commit
  throw keeps the committed delete; archive/restore leave rows unchanged.
- MODIFIED `libs/backend/bots/src/lib/register-bots-services.spec.ts` - lazy token resolution, no
  registration → refusal, registered owner runs inside delete, supported+unsupported owners → refusal.
- MODIFIED `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.spec.ts` - default memory
  owner; repository fake runs hooks; new `bots:delete` refusal with `[]` participants.

Unchanged as expected: `bot-application.skills.spec.ts`, `bot-schema-upgrades.spec.ts`,
`platform-cli/src/bots-host-compatibility.spec.ts` (all typecheck and pass/compile clean).

## Verification (worktree root, logs in `.ptah/tmp/b7b-*.log`)

- `npx tsc --noEmit --project libs/backend/bots/tsconfig.lib.json` → exit 0
- `npx tsc --noEmit --project libs/backend/bots/tsconfig.spec.json` → exit 0
- `npx tsc --noEmit --project libs/backend/platform-cli/tsconfig.spec.json` → exit 0, 0 errors
- `npx jest --config libs/backend/bots/jest.config.ts --runInBand --coverage=false --runTestsByPath`
  (service, retention, register, skills, schema-upgrades specs) → 72 passed, 72 total
- `npx jest --config libs/backend/rpc-handlers/jest.config.ts ... bots-rpc.handlers.spec.ts` → 31 passed
- `npx eslint <7 changed files>` → exit 0; `npx prettier --write` applied (format only).
- Not run (by instruction): `npm run verify`, nx targets, memory-curator.

## Decisions / deviations

- D-B7b-1 (deviation from plan 1.3 signature): `applyInTransaction` returns `BotRetentionApplied`
  `{ memoryRemoved; afterCommit? }` instead of `{ memoryRemoved }`. Reason: the acceptance requires
  counter bumps only after commit, and only the application knows when the transaction committed.
  The optional callback carries the purged partitions in the participant's closure. Additive and
  reversible; a participant returning only `{ memoryRemoved }` still conforms.
- D-B7b-2: hook failures are mapped inside bots without importing memory-contracts (P1): any throw
  becomes `BOT_RETENTION_UNAVAILABLE`. Repository-level errors (revision conflict) keep their codes.
- D-B7b-3: a memory owner reporting `history !== 0` refuses (plan delete matrix "non-zero history
  stub → refusal").
- D-B7b-4: the hook is invoked for keep as well; the participant must no-op.

## Notes for B7a

- `memory-curator` (type:feature) does not import `@ptah-extension/bots` yet; it will need the
  dependency for `BotRetentionParticipant` and `BOTS_TOKENS` (check `@nx/enforce-module-boundaries`
  allows feature → data-access).
- `apps/ptah-electron/src/di/expected-resolvable.ts` addition for the participant token is outside
  this part (plan 4 / B8).
