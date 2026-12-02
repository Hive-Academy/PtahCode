# v2.0.0 release merge: feat/bots-phase-1 into main

Child session "v2 PR #1433 bots phase 1" merged `origin/main` (bed9462089, 280 commits ahead)
into the PR branch in worktree `chore-bots-phase-1-v2-sync`. Merge commit: `3a3e72aaeb`.

## Conflicts and resolutions

1. **Migration number collision — `libs/backend/persistence-sqlite/.../migrations/index.ts`**
   - The PR's bots migration had already been renumbered once (to `0080_bots`) in an earlier
     sync with main. Main has since added migrations `0081_cron_run_terminal_detail`,
     `0082_cron_job_budget`, `0083_review_queue_resteer`, so `0080` collided again.
   - Resolution: renamed `0080_bots.ts` / `0080_bots.spec.ts` -> `0084_bots.ts` / `0084_bots.spec.ts`
     (git mv), updated the in-file header comment, and renumbered every internal reference:
     - `index.ts`: import `sql0084Bots`, registry entry `{ version: 84, name: '0084_bots', sql: sql0084Bots }`
       appended after `0083_review_queue_resteer` (ascending order preserved).
     - `0084_bots.spec.ts`: `describe` title, `version`/`name` assertions, and all `openAt(N)`
       calls — `openAt(79)` (pre-bots state) -> `openAt(83)`, `openAt(80)` (post-bots state) -> `openAt(84)`.
     - `libs/backend/persistence-sqlite/src/lib/bots/sqlite-bot-repository.spec.ts`: import path
       `../migrations/0080_bots` -> `../migrations/0084_bots`.
     - `libs/backend/platform-cli/src/bots-host-compatibility.spec.ts`: file path read via
       `readFileSync` updated from `0080_bots.ts` to `0084_bots.ts`.
   - Verified no remaining `0080_bots` / `sql0080Bots` references repo-wide after the rename.

2. **`libs/shared/src/index.ts`** — additive export conflict (PR added `rpc-bots.types` /
   `rpc-bots.schemas`, main added `rpc/machine-security-profile`). Resolution: kept both export
   lines, no reordering needed elsewhere.

3. **`apps/ptah-electron/src/di/phase-4-handlers.ts`** — additive import conflict (PR added
   `registerBotsComposition`, main added `node:os`/`node:path` for the new machine-security /
   SSH-trust wiring lower in the same file). Resolution: kept both import groups; confirmed
   `registerBotsComposition(container, logger)` call site and the `homedir`/`join`/`resolve`
   usages at ~line 245+ both still resolve correctly.

## Clean auto-merges sanity-checked (no conflict markers, verified by hand)

- `apps/ptah-electron/src/di/expected-resolvable.ts` — all bots DI tokens
  (`BOTS_RPC_HANDLERS`, `BOT_REPOSITORY`, `BOT_APPLICATION`, `BOT_SOURCE_READER`, `BOT_CATALOG`,
  `BOT_WORKSPACE_AUTHORIZATION`) present.
- `apps/ptah-electron/src/di/phase-2-libraries.ts`, `libs/backend/cli-engine/src/lib/container.ts`
  — `registerBotsComposition(...)` call sites intact.
- `libs/backend/rpc-handlers/src/index.ts` — `registerBotAdapters`, `BotsRpcHandlers`,
  `BotApplicationResolver` exports intact.
- `libs/backend/vscode-core/src/messaging/rpc-handler.ts` — `'bots:'` RPC method-prefix
  allowlist entry intact (confirmed by `bots-prefix.spec.ts`).
- `apps/ptah-extension-webview/src/app/app.routes.ts` — `bots` route still immediately precedes
  `machines` (an existing spec asserts this ordering); route guarded by `electronOnlySurface`.

## Changed-project scope for inner-loop verification

`git diff --name-only origin/main...HEAD` (post-merge) touches only the PR's own projects, not
main's unrelated 280 commits:
`ptah-electron`, `ptah-electron-e2e`, `ptah-extension-webview`, `@ptah-extension/bots`,
`@ptah-extension/cli-engine`, `@ptah-extension/persistence-sqlite`, `@ptah-extension/platform-cli`,
`@ptah-extension/rpc-handlers`, `@ptah-extension/vscode-core`, `@ptah-extension/bots-ui`,
`@ptah-extension/chat`, `@ptah-extension/ui`, `@ptah-extension/shared`.
