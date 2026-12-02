# Final merge review for PR #1433

Reviewed `origin/main...HEAD` at merge commit `3a3e72aaeb` (175 files, +25,834/-105), focusing on the three conflict resolutions and the bots persistence, application, RPC, and Electron and CLI composition paths. Used the earlier batch reviews and carry-forward notes for context. The worktree advanced to `1d5f168c6c` during review. The production files in scope match the requested merge commit, and the two bot specs changed as described below.

- The shared barrel retains both bots exports and main’s machine-security export. Electron Phase 4 retains the bots composition and main’s `node:os` and `node:path` imports used by SSH and machine-security wiring.
- The migration registry is strictly ascending and duplicate-free, with versions 1–79 and 81–84. Version 80 is already absent on `origin/main`. The runner iterates registered versions and tracks applied versions individually, so the existing gap does not skip 0084. The 0084 migration, its spec, the repository spec, and the platform CLI compatibility spec agree on the renumbering. No stale version-80 bots references remain in those files or the registry.
- Normal writes take the SQLite writer reservation before reading CAS or quota state. Bot snapshot, avatar claim, and revision insertion share a transaction. Delete records the tombstone and selected purges in the same transaction. Reads hide tombstones, and saves refuse reuse of a tombstoned ID.

## Findings

1. **Serious** — `libs/backend/rpc-handlers/src/lib/bots/bot-workspace-authorizer.ts:34`. Workspace bots can disappear when the same root is reopened with different spelling. Authorization accepts equivalent roots, then returns the current provider’s spelling for persistence. The CLI provider preserves supplied path casing (`libs/backend/platform-cli/src/implementations/cli-workspace-provider.ts:76`), and SQLite compares the stored root with exact equality (`libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:93` and `:104`). On Windows, a bot stored under one casing becomes unlisted, and ID-based calls return `BOT_NOT_FOUND` after reopening the same root under another casing. Staged avatars have the same scope-key mismatch. Use a stable normalized storage key for bot and avatar scopes while preserving the authorized path for filesystem access. Cover a persisted bot across two host root spellings.

2. **Moderate** — `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts:54`. The RPC rejects a create request with omitted scope before the application can apply the authorized workspace default. The create wire schema inherits required `scope` (`libs/shared/src/lib/types/rpc-bots.schemas.ts:207`), so validation returns `INVALID_PARAMS` and the `roots[0]` fallback at line 80 never takes effect. The application already handles missing scope in `libs/backend/bots/src/lib/bot-application.service.ts:207`. Let the wire schema accept omission and require a concrete authorized scope at the application boundary before saving. Add an RPC regression with an open root and an omitted scope.

3. **Moderate** — `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.ts:438`. A failed rollback can leave the shared database connection in an active transaction. The catch logs at debug and rethrows the original error while leaving the handle available. Reads through that handle can see partial bot writes or purges from an operation reported as failed, and subsequent bot writes hit the nested-transaction guard. The existing fault-injection spec manually rolls back after asserting the original error (`libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.spec.ts:523`). If cleanup fails and the transaction is still active, mark the shared connection unavailable before returning the operation failure. Extend the test to verify subsequent requests cannot use the affected handle.

4. **Moderate, fixed at the new tip** — `libs/backend/bots/src/lib/bot-retention.spec.ts:36` and `libs/backend/bots/src/lib/bot-schema-upgrades.spec.ts:36`. At `3a3e72aaeb`, both fixtures still look up migration 80 and throw `Bots migration missing` during setup. Both now select version 84 at `1d5f168c6c`.

5. **Minor** — `libs/backend/rpc-handlers/src/lib/handlers/bots-rpc.handlers.ts:61`. Lazy composition failures are translated to `PERSISTENCE_UNAVAILABLE` without any host-side diagnostic. The application factory resolves the repository, catalog, source reader, and authorization adapter together, so the same reply can hide a broken adapter binding even when SQLite is available. Log the resolution failure on the host while keeping the RPC reply sanitized.

## Verification

- Focused Jest passed for `0084_bots.spec.ts` and `sqlite-bot-repository.spec.ts` (26 tests), `bots-rpc.handlers.spec.ts` (28 tests), and `bots-host-compatibility.spec.ts` (1 test).
- At `1d5f168c6c`, focused Jest passed for the corrected `bot-retention.spec.ts` and `bot-schema-upgrades.spec.ts` (17 tests).
- The focused Electron composition spec hit Node’s JavaScript heap limit before producing a test result. Electron composition was traced statically.
- CLI composition was traced statically. The requested `jest.config.ts` path does not exist for cli-engine, which uses `jest.config.cjs`.
- No Nx or workspace-wide checks were run.

VERDICT: CHANGES_REQUESTED
