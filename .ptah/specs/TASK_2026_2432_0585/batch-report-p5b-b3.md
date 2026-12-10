# Batch report: P5b.B3 (D15 default-root guard, 0f.7)

Status: DONE. All three verification commands are green.

## Files changed

| File | Change |
| --- | --- |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts` | New optional dep `getSessionWorktree?: (callerSessionId: string \| undefined) => string \| null`. New helpers `canonicalPath` (the realpath + normalize + win32 lower-case shape, pulled out of `ready`'s `canonical`) and `requiredWorktreeFor`. `ready()` takes a third arg `mutation?: { callerSessionId }`. When `worktreePath` is absent, `mutation` is set and the dep is bound, `ready()` returns `{ ok:false, code:'WORKTREE_REQUIRED', error:"This session works in <p>. Pass worktreePath: '<p>'." }` if the session's worktree resolves on disk to a canonical path that differs from the workspace root. Only `create` and `update` pass `mutation`. `update` now forwards `context.code` (`...(context.code ? { code } : {})`). `create` already forwarded `code`. |
| `.../namespace-builders/tasks-namespace.builder.spec.ts` | New `describe('default-root guard (D15, 0f.7)')` with 8 tests. They use real temp directories so realpath runs for real. Added `fs` and `path` imports. |
| `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` | Binds `getSessionWorktree` to the new private `resolveCallerWorktreePath()`. It uses `resolveCallerLiveSessionId()` and falls back to the raw caller id. It then calls `taskSessionStore.getOrganization(normalizeWorkspaceRoot(resolveSessionWorkspaceRoot()), id)?.worktreePath ?? null` and returns `null` if the store throws (debug-logged). If the store is unbound it returns `null`. |
| `.../ptah-api-builder.service.spec.ts` | New nested `describe('getSessionWorktree binding (D15, 0f.7)')` with 4 tests, inside the existing `tasks.onTaskCreated wiring` describe. |

## Acceptance → test names

| 0f.7 clause | Test(s) |
| --- | --- |
| create without worktreePath while linked to another worktree → `WORKTREE_REQUIRED`, code forwarded | `refuses create without worktreePath when the session is linked to another worktree` |
| update likewise, code forwarded | `refuses update without worktreePath and forwards the WORKTREE_REQUIRED code` |
| Caller id absent or a tab id is resolved | `consults the lookup even without a caller id so the binding can resolve it`; service: `reads the caller canonical session row under the normalized session root` |
| Explicit worktreePath is not blocked | `lets create and update through when worktreePath is given explicitly` |
| Session in the root → no guard | `stays inactive when the linked worktree is the workspace root itself` |
| Reads unaffected | `leaves reads unaffected` (list, get, check; the lookup is never called) |
| Store unbound → inactive | `stays inactive when the session has no linked worktree, the store is unbound, or the lookup throws`; service: `returns null when the store is unbound (VS Code / CLI)`, `returns null when the session has no worktree row`, `returns null instead of throwing when the store fails` |
| Stale link | `stays inactive when the linked worktree no longer exists on disk` |

## Verification

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath <builder spec> <api-builder spec>` | 2 suites passed, 196/196 tests passed (151.8 s) |
| `NODE_OPTIONS=--max-old-space-size=6144 npx tsc --noEmit --project libs/backend/vscode-lm-tools/tsconfig.lib.json` | exit 0, no errors |
| `npx eslint <4 changed files>` | 0 errors, 2 warnings. Both are `max-lines` on the two source files, which were already over 700 lines before this batch. |

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| `TaskMutationResult.code` stays `string`. It was not narrowed to a union with `'WORKTREE_REQUIRED'`. | Narrow to a union, as the plan text suggests / keep `string` | The current source has `code?: string` (not a union with `'INVALID_ARGS'` as the plan assumed). Writer codes such as `TASK_CONFLICT` and `TASK_CREATE_TIMEOUT` flow through it, so narrowing would be a breaking type change outside this batch. `ReadyResult` already had `code?: string`. | Yes |
| The dep takes `callerSessionId: string \| undefined` and is called even when the id is absent. | Plan's `(sessionId: string)`, called only with an id / optional id, resolved in the binding | Plan F13.2 says to resolve an absent or tab id via `resolveCallerLiveSessionId()`, which lives in the service. `execute_code` → `ptah.tasks.create()` passes no id, but the MCP request context still holds the caller. | Yes |
| The live-resolved id wins, then the raw caller id. | Raw first / live first | The store is keyed by canonical SDK ids (same as `linkTaskForCaller`). A tab id simply misses, which returns `null` and leaves the guard inactive. | Yes |
| Store root is `normalizeWorkspaceRoot(resolveSessionWorkspaceRoot())`. | `getWorkspaceRoot()` raw / normalized session root | This is the same call shape as `linkTaskForCaller` and its existing spec expectations. | Yes |
| If the session's worktree (or the root) cannot be realpath'd, the guard is inactive. | Block / stand down | A worktree that no longer exists cannot receive the write, and telling the agent to pass that path would fail the registered-worktree check anyway. A failing store also stands down (an advisory guard must not block writes). | Yes |
| The guard runs inside the create readiness deadline as a `realpath` timed step, and only when the dep is bound. | Outside the deadline / inside | This keeps a slow realpath attributable on timeout. It records no step on hosts without the dep, so existing readiness traces are unchanged. | Yes |

## Open items

- `tasks-namespace.builder.readiness.spec.ts` was not run because it is not in the allowed command list. Its harness passes no `getSessionWorktree`, so the new branch is skipped there. A team-leader run of that spec would confirm this.
- I made no other changes. The changes already in the worktree under task-specs, shared and rpc-handlers come from another batch and are untouched.
