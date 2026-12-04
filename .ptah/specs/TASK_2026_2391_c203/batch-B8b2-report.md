# Batch B8b2 report - Electron host composition of memory ownership

Worktree: `C:/projects/PtahCode/.claude-worktrees/bots-phase-2a` (branch `feat/bots-phase-2a`).

## Files

- MODIFIED `apps/ptah-electron/src/di/expected-resolvable.ts`: imports `MEMORY_CONTRACT_TOKENS` from
  `@ptah-extension/memory-contracts`; adds six `EXPECTED_RESOLVABLE_TOKENS` entries
  (`MEMORY_OWNER_LIVENESS`, `BOT_SESSION_ASSOCIATION`, `MEMORY_OWNER_RESOLVER`, `BOT_MEMORY_ACCESS`,
  `BOT_MEMORY_ADMISSION`, `BOT_RETENTION_PARTICIPANT`). The census is only read with `.some`/`.find`
  (no generic `resolve` loop), so the multi token needs no special handling; a comment marks it `resolveAll`.
- CREATED `apps/ptah-electron/src/di/memory-ownership-composition.spec.ts` (3 tests): phase-2 order
  (`registerPersistenceSqliteServices` then `registerMemoryCuratorServices`, no catch) on a temp-dir DB
  path; gate complete; each owner token resolves to its real type (resolver bound and a
  `MemoryOwnerResolver`); `resolveAll(RETENTION_PARTICIPANT)` = exactly one `MemoryBotRetentionParticipant`;
  census lists the six names/tokens. Teardown: `SqliteConnectionService.close()`, `await c.dispose()`,
  `rmSync(dir, {recursive, force, maxRetries: 5, retryDelay: 100})`. No writers are resolved, so no flush.

## Decisions / blocker

- **Electron DOES catch memory-curator failures (plan section 4 line 704 and brief are stale).**
  `apps/ptah-electron/src/di/phase-2-libraries.ts:484-747`: `registerPersistenceSqliteServices` (559)
  and `registerMemoryCuratorServices` (712) sit in one `try` whose `catch` (740-747) logs
  `Memory curator registration skipped (non-fatal)` and continues. A throw inside the curator registrar
  therefore leaves the gate incomplete and owner bindings partial with NO unavailable fallback; if the
  throw precedes the resolver binding, `MEMORY_OWNER_RESOLVER` is unbound and bot transcripts would be
  captured as ordinary memory. The requested test "forced throw -> Electron registration throws" would
  fail against source, so it is NOT written. Fix needs `phase-2-libraries.ts` (outside this batch).
  Options: (1, recommended) after the catch at 747, mirror the CLI:
  `if (!isMemoryOwnershipComplete(container)) registerUnavailableMemoryOwnership(container);` keeps
  desktop boot non-fatal and fails closed; (2) rethrow memory-curator failures only (separate try around
  line 712) - fatal boot on a curator bug; (3) rethrow the whole block - also makes DB path/persistence
  failures fatal, a behaviour regression. After the choice, add the forced-throw case to the new spec.

## Verification (worktree root; logs `.ptah/tmp/b8b2-*.log`)

- `npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath ...`
  (one suite per run with `NODE_OPTIONS=--max-old-space-size=4096`; a combined run hit heap OOM):
  - `memory-ownership-composition.spec.ts`: 3 passed.
  - `container.smoke.spec.ts`: 72 passed. `rpc-surface.spec.ts`: 20 passed. `surface-composition.spec.ts`: 14 passed.
  - `bots-composition.spec.ts`: 8 passed, 3 FAILED, pre-existing on this branch, not caused by B8b2: tests
    loop `Object.values(BOTS_TOKENS)` with `c.resolve`, which now includes the multi token
    `RETENTION_PARTICIPANT` (`libs/backend/bots/src/lib/bot-ports.ts:109`) that this spec never binds
    ("Attempted to resolve unregistered dependency token: Symbol(PtahBotRetentionParticipant)").
    Fix: exclude that token from the loops (or check it with `resolveAll`/`isRegistered`).
  - `wizard-seed.integration.spec.ts`: 4 FAILED, pre-existing: its hand-written `SCHEMA_NO_VEC` lacks the
    branch's new `owner_bot_id` column (`SqliteError: no such column: owner_bot_id`). Fix: add the
    ownership columns to that fixture schema.
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.spec.json`: exit 0 (needs 8 GB heap; 4 GB default OOMs).
- `npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json` (the `typecheck` target): exit 0.
- `npx eslint` on the two touched files: exit 0, no findings.
