# TASK_2026_2420_ca52 · review fixes R1

## Findings and regression coverage

| Review finding | Change | Regression coverage |
| --- | --- | --- |
| Serious 1 · stale session lists | The removal notice fences pending full-list, workspace-switch and pagination replies. The loader stamps each workspace snapshot with the generation of the page it contains. It clears affected visible organizations immediately and reloads stale snapshots on return. | Session loader tests deliver a pre-removal reply late and switch back to an inactive cached workspace after removal. The organization cache test covers the interval before the replacement lookup completes. |
| Serious 2 · stale tab fallback | The reader keeps task identity and display metadata when the target becomes unavailable. It allows the legacy tab fallback only for an open workspace folder and withholds an unconfirmed prior worktree. | Reader tests exercise missing and unresolved results with the tab rooted at the removed worktree, including Re-check and direct actions. |
| Serious 3 · unchecked file operations | The inspector sets `requireRegisteredTaskRoot` on its digest, fallback listing, preview and document checks. The task RPC handler enforces exact canonical open-folder identity or fresh Git registration at dispatch, including nested worktrees. Other callers retain their existing admission behavior. | Reader tests cover mount, Retry, preview, Open and removal between organization lookup and digest dispatch. Host tests exercise all five guarded RPCs, stale and failed listings, and legacy admission. |
| Moderate 1 · retained evicted views | LRU eviction clears the retired entry's fetched summary and explicit override. A late result also checks entry identity before it can publish. | The cache test retains a fetched view across 64 new session IDs and a removal notice. The reader Re-check test also covers 65 intervening sessions. |
| Moderate 2 · automatic recovery | A previously resolved worktree that becomes unresolved or `main-worktrees-unchecked` retains a retry schedule. The reader withholds the unconfirmed root and retries at 60 seconds. A confirmed non-worktree result stops the timer. | Two reader regressions recover from an inconclusive listing on a later poll without user action or an organization push. |
| Moderate 3 · removal fan-out | A notice gives affected cache entries a common generation. Only observed entries request a fresh resolution. The organization RPC forwards that token, and overlapping listings share one scan for the same repository and generation. A later removal starts a separate scan. Repeated background triggers on a reader share the outstanding validation. | Cache tests observe two of three invalidated entries after a name-only notice. Visibility tests exercise eight concurrent requests and overlapping generations. An RPC test checks token forwarding. |

## Files

**List invalidation and eviction (Serious 1, Moderate 1 and 3)**

- `libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-message-handler.service.ts`
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts`
- `libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts`
- `libs/frontend/chat/src/lib/services/chat.store.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts`
- `libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts`

**Inspector targets, actions and retry (Serious 2 and 3, Moderate 2 and 3)**

- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts`
- `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`

**Host read boundary (Serious 3)**

- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts`
- `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts`

**Resolution and scan sharing (Moderate 3)**

- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts`
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts`
- `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts`
- `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts`
- `libs/backend/task-specs/src/lib/task-folder-visibility.port.ts`
- `libs/backend/task-specs/src/lib/task-link-resolver.spec.ts`
- `libs/backend/task-specs/src/lib/task-link-resolver.ts`
- `libs/shared/src/lib/types/rpc/rpc-session.types.ts`

## Focused verification

The checks ran sequentially from the worktree root with `$env:NODE_OPTIONS='--max-old-space-size=6144'`.

**First cache and loader run**

```powershell
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts
```

Exit 1. 253 passed, two skipped. A new loader test referenced a helper scoped to a different describe block. Moved the test helper into shared scope.

**Chat regressions**

```powershell
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts
```

Exit 0. All four suites passed, with 348 tests passed and two skipped.

**Task resolver and Git visibility**

```powershell
npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/task-specs/src/lib/task-link-resolver.spec.ts
```

Exit 0. Both suites passed, 95 tests.

**Task and session organization handlers**

```powershell
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts
```

Exit 1. 417 passed. The bulk-status control test exceeded its existing five-second timeout. The session organization suite passed.

**tsc-chat**

```powershell
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
```

Exit 0. No compiler errors.

**tsc-task-specs**

```powershell
npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json
```

Exit 0. No compiler errors.

**tsc-rpc-handlers**

```powershell
npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json
```

Exit 0. No compiler errors.

**tsc-shared**

```powershell
npx tsc --noEmit --project libs/shared/tsconfig.lib.json
```

Exit 0. No compiler errors.

**All changed TypeScript files**

```powershell
npx eslint libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.schema.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.spec.ts libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts libs/backend/task-specs/src/lib/task-folder-visibility.port.ts libs/backend/task-specs/src/lib/task-link-resolver.spec.ts libs/backend/task-specs/src/lib/task-link-resolver.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts libs/frontend/chat/src/lib/services/chat-message-handler.service.spec.ts libs/frontend/chat/src/lib/services/chat-message-handler.service.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.service.spec.ts libs/frontend/chat/src/lib/services/chat-store/session-loader.service.ts libs/frontend/chat/src/lib/services/chat.store.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.spec.ts libs/frontend/chat/src/lib/services/session-organization/session-organization-cache.store.ts libs/shared/src/lib/types/rpc/rpc-session.types.ts libs/shared/src/lib/types/rpc/rpc-tasks.types.ts
```

Exit 0. No errors and 15 warnings (file length, non-null assertions and an empty method).

**Task handler retry**

```powershell
npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.spec.ts
```

Exit 0. All 339 tests passed, including the previously timed-out control. The test timeout and code were unchanged for this rerun.

**Final inspector tests**

```powershell
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts
```

Exit 0. All 95 tests passed, including automatic retry after an invalidated list row temporarily disappears.

**Final chat type check**

```powershell
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
```

Exit 0. No compiler errors.

**Final inspector lint**

```powershell
npx eslint libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.spec.ts
```

Exit 0. No errors and one file-length warning.

The supplemental `ptah_get_diagnostics` request for the 22 changed TypeScript files exceeded the tool’s 1 GB memory limit. The four project-level `tsc --noEmit` commands above completed with a 6 GB heap.

## Outcome

All six findings have fixes and regression coverage. Across the eight focused suites, 862 distinct tests passed and two were skipped. The task handler retry and final inspector run are included in that count once each. Verification was headless and covered the RPC and Angular behavior. There are no outstanding review fixes.
