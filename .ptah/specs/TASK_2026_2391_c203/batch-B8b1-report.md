# Batch B8b1 report - CLI host wiring and memory ownership fallback

Worktree: `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a` (branch `feat/bots-phase-2a`).

## Files

- MODIFIED `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.ts`. It imports
  `isMemoryOwnershipComplete` and `registerUnavailableMemoryOwnership` from `@ptah-extension/memory-curator`.
  At the end of `ensureMemoryContractFallbacks`, which runs after the Track 1 catch, it calls
  `registerUnavailableMemoryOwnership(container)` and logs a warning when the gate is incomplete. The
  reader, lister, usage-recorder and symbol-sink fallbacks still fill only absent tokens, as before. Other CLI
  registration is unchanged.
- MODIFIED `libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts`. Adds 4 cases in
  `registerThothLibraries — bot-private memory ownership`:
  - (a) Full registration: `isMemoryOwnershipComplete` is true, `MEMORY_OWNER_RESOLVER` is a
    `MemoryOwnerResolver`, `BOT_MEMORY_ACCESS` is not `NullBotMemoryAccess`, and the participant is bound.
  - (b) `register` throws once at `MEMORY_TOKENS.CORPUS_STORE`, after `MEMORY_READER` and `MEMORY_LISTER` are
    bound. `registerThothLibraries` does not throw. The real reader (`MemorySearchService`) and lister remain
    bound and are not the Null implementations. The resolver, admission and access refuse with
    `MemoryOwnershipError` `MEMORY_UNAVAILABLE` (`search` and `upsertOwned` reject). Every
    `resolveAll(RETENTION_PARTICIPANT)` participant has `ownsMemory=true` and `supported=false`. The warning is
    logged.
  - (b2) `register` throws once at `BOTS_TOKENS.RETENTION_PARTICIPANT`, so the real resolver, access and
    admission are already bound. The fallback overrides them and the same refusals hold.
  - (c) `registerMemoryCuratorServices` throws before it binds anything. `MEMORY_READER` is
    `NullMemoryReader`, and the same refusals hold.
- CREATED this report.

## Decisions

- The fallback call goes at the end of `ensureMemoryContractFallbacks`, as plan section 4 says ("After the
  catch, `ensureMemoryContractFallbacks` calls the second"). It is not a separate call site in
  `registerThothLibraries`. The effect is the same, and the change can be reversed.
- `registerUnavailableMemoryOwnership` has no try/catch around it. It only registers values and classes, and
  `check-degradation` ratchets on new catches.

## Verification (worktree root; logs `.ptah/tmp/b8b1-*.log`)

- `npx jest --config libs/backend/cli-engine/jest.config.cjs --runInBand --coverage=false --runTestsByPath libs/backend/cli-engine/src/lib/thoth/register-thoth-libraries.spec.ts`:
  14 passed of 14 (10 existing, 4 new).
- `npx jest --config libs/backend/cli-engine/jest.config.cjs ... --runTestsByPath libs/backend/cli-engine/src/lib/bots-composition.spec.ts`:
  7 passed, 1 failed. This failure already exists without this batch (see below).
- `npx jest --config libs/backend/platform-cli/jest.config.ts ... --runTestsByPath libs/backend/platform-cli/src/bots-host-compatibility.spec.ts`:
  1 passed of 1.
- `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json`: exit 0. `tsconfig.spec.json`: exit 0.
- `npx eslint` on the two touched files: exit 0, no findings.
- The jest config for cli-engine is `jest.config.cjs`, not `.ts`.

## Out of scope / for later batches

- `bots-composition.spec.ts` › "resolves all bot tokens and catalog prerequisites with RPC disabled" fails with
  `Attempted to resolve unregistered dependency token: Symbol(PtahBotRetentionParticipant)`. The test calls
  `container.resolve` for every value of `Object.values(BOTS_TOKENS)`. It calls only `registerBotsComposition`,
  never `registerThothLibraries`. Commit `c8d59f984c` added `RETENTION_PARTICIPANT` to `BOTS_TOKENS`, and the
  token is multi-registration and optional (`registerBotsServices` checks `isRegistered` first). So this failure
  is not caused by this batch. Suggested fix, in that spec: leave `RETENTION_PARTICIPANT` out of the
  `resolve` loop, or assert it with `isRegistered`. Not changed here, because the file is outside B8b1 ownership.
- I did not add the delete-refusal assertion (`BOT_RETENTION_UNAVAILABLE` through `registerBotsServices`). It is
  not cheap here: `BotApplicationService` needs a seeded `BOT_REPOSITORY` record, a source reader, a catalog and
  workspace authorization. I left it for `memory-ownership-parity.spec.ts`. The participant refusal it depends
  on (`supported=false` for every participant) is covered above.
- No dynamic `import('@ptah-extension/...')` was added. The existing `typeof import(...)` type annotations in
  the spec are type-only.
