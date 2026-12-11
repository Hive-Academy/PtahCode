# TASK_2026_2420_ca52 — removed worktree task links

## Root cause and changes

- `libs/backend/task-specs/src/lib/task-link-resolver.ts` trusted positive hits from a cached worktree scan. The shared host resolver now confirms worktree targets with one fresh listing per page and discards unconfirmed paths when git fails.
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts` now forwards successful removal notices to the organization cache and schedules the existing debounced session list reload. A path scopes invalidation; a name-only notice revalidates worktree links across sessions.
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts` suppresses affected loaded row objects and clears affected fetched summaries and overrides. Reads started before removal cannot republish their old results.
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts` rebinds its computed link after organization refresh, including after LRU eviction. Background worktree polls, visibility changes and reselection revalidate the link before reading the digest or preview, including when removal happened outside the app.

## Regression coverage

- `libs/backend/task-specs/src/lib/task-link-resolver.spec.ts` covers a positive cached sibling disappearing from a fresh git listing.
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` exercises path and name notices and ignores failed removals and creations.
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts` checks immediate stale row suppression followed by replacement.
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts` exercises Re-check with 65 intervening sessions and a poll after an unannounced removal.

## Focused verification

- `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/task-link-resolver.spec.ts` — passed (37 tests).
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts` — first run 193 passed and one excerpt encoding failure, corrected for rerun.
- `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` — passed.

The R1 revision completed the focused chat type check and linted all changed TypeScript files. See [review-fixes-r1.md](review-fixes-r1.md) for the six follow-up fixes, exact commands, final suite results, and lint warnings.
