# PR #1697 review fixes (P5a, S1)

Source: `.ptah/tmp/rc-1697.txt` (8 inline comments, CodeRabbit + the PtahCode review bot) and the
PtahCode summary in `.ptah/tmp/ic-1697.txt`. Each finding was checked against the current code
before any change.

| # | Finding | Verdict | Change or reason | Spec added |
| - | ------- | ------- | ---------------- | ---------- |
| 1 | `tasks-rpc.handlers.ts:1535`: a nested worktree is admitted as `open`, so the read warms an index there | Fixed | `resolveTaskRoot` returns `open` only for an open folder itself (`pathIdentity` equality, new `isOpenFolder`). Otherwise the registered-worktree lookup runs first and returns `sibling`, which is index-free. Only after that does the lexical "inside an open folder" fallback apply, and it keeps `open` for ordinary subdirectories. A nested path is checked against the cached list only; the link resolver has already refreshed that list before it names a worktree. A path outside every open folder still gets one refresh retry. | `tasks-rpc.handlers.spec.ts`: "reads a registered worktree nested inside the open folder index-free"; "keeps an ordinary subdirectory of the open folder on the open path" |
| 2 | `git-task-folder-visibility.service.ts:369`: a failed `.ptah/specs` read becomes `[]`, which the resolver treats as `missing` | Fixed | Added an optional `unreadable?: true` field to `WorktreeTaskFolderEntry`. Added `readSpecsDir`, which returns `null` on a failed read. `describeWorktrees` marks that worktree `unreadable`. Allocation (`scanSpecsDir` → `[]`) keeps its best-effort behaviour. `TaskLinkResolver` does not answer `missing` when any candidate worktree is unreadable, so that answer stays unknown. | Visibility spec: unreadable flag asserted; a missing specs dir is not flagged. Resolver spec: "does not call a link missing when a worktree specs directory was unreadable" |
| 3 | `git-task-folder-visibility.service.ts:373`: an older scan can overwrite a newer refresh in the cache | Fixed | Each scan gets a per-root generation (`worktreeScanCount`). `publishWorktrees` writes the cache only when no newer generation has already published (`worktreePublished`). This covers both the listed and the failed-listing writes. | Visibility spec: "keeps a completed refresh when an older overlapping scan finishes later" |
| 4 | `task-index.service.ts:232`: a failed warm-up un-latches `started`, which then suppresses overlay notifications | Fixed | `notifyStatusOverlayChanged` now gates on whether the root's state exists ("ever started"), not on the `started` latch. A root that was never started still fires nothing, so sibling reads stay index-free. | `task-index.service.spec.ts`: "still fires for a root whose warm-up failed to write the index" |
| 5 | `task-link-resolver.ts:151`: another worktree's copy shadows the open root when the session ran in the open root | Fixed | When `sessionKey === openKey` and the open root's index holds the task, the resolver returns the open root (`main`, or `main-worktrees-unchecked` when git could not list worktrees) before it searches other worktrees. The own-first order for sessions in sibling worktrees is unchanged. | Resolver spec: "resolves to the open root when it is the session worktree and holds the task" |
| 6 | `inspector-task-section.component.ts:239`: "Worktrees were not checked" is wrong when the index read failed | Fixed (wording) | An unresolved, not-missing link can come from a failed index read (worktrees searched), a failed worktree listing (worktrees not searched) or an unreadable worktree (from #2). The summary does not carry which one, so the copy now claims none of them: headline "Task folder could not be located", detail "The search of this checkout and its worktrees did not complete, so the folder may still exist." This is a TS function change only; no template changed. | `inspector-task-section.component.spec.ts`: "does not claim an unresolved folder was or was not searched anywhere" (replaces the old copy assertion) |
| 7 | `session-task-reader.ts:311`: worktree refreshes leave stale document previews | Fixed | New `refreshWorktreeRead()` runs on the 30 s period, on re-selection and on visibility. It drops this task's `previewCache` entries, reloads the open preview in place, and re-reads the digest. This matches the `tasks:changed` path. `previewDocument` now delegates to a private `loadPreview(file, background)`; a background reload keeps the shown excerpt until the new one arrives. | `session-task-reader.spec.ts`: "reloads the open preview and drops cached previews on a worktree refresh" |
| 8 | Removed worktree root stays cached for the task link (Major, heavy lift; `session-task-reader.ts:305-312`, `570-583`, `session-organization-cache.store.ts:118-143`) | Confirmed, deferred (no code change) | The defect is real. The reader keeps sending the removed root, and nothing routes `git:worktreeChanged` to `SessionOrganizationCache`. A fix needs design choices this pass should not make alone. (a) Removal is broadcast from at least three host sources (`git-rpc.handlers.ts`, `cli-agent-runtime/sdk-callbacks.ts`, `ptah-api-builder.service.ts`), with different payloads (`name` vs `path`). (b) The cache prefers the loaded `session:list` row, so re-reading `session:getOrganization` alone does not move a listed session; the list itself would have to reload. (c) The reader cannot tell "root no longer registered" from a transient failure, because `rpcCall` drops the error code (`UNAUTHORIZED_WORKSPACE`). Recommended follow-up: have the chat layer handle `git:worktreeChanged` `removed` by invalidating the organization entries and session-list rows whose lead resolution names that root, and add a host-side re-resolve. This needs its own task and a spec at each of the three layers. | None |

## Security check: sibling admission (PtahCode summary, high risk)

Confirmed bounded; no tightening needed beyond #1.

- The admission covers only the five per-task reads (`get`, `getDigest`, `getArtifact`,
  `readFolderMarkdown`, `listFolderEntries`). Every list, bulk and write method still uses
  `resolveRoot`, which accepts open folders only. Existing specs cover the refusal of
  `board`/`sweepFinished`/`bulkUpdateStatus`/`create`/`reindex`.
- A `sibling` match must be an exact `realpath` equality with a path that `git worktree list`
  registers for an open folder's repository. A subdirectory of a sibling, an unregistered
  path, a non-existent path and a `chore/task-hygiene-*` worktree are all refused. The
  returned `root` is the registered spelling, not the caller's.
- Sibling reads are read-only. No `ensureStarted` runs, so there is no watcher, rebuild or
  README write. The reads go through `ContainedTaskFolder` (the same containment as for
  open roots), and `TaskDigestService` only lists and reads. Fix #1 extends this to nested
  worktrees, which before this change reached `ensureStarted` through the lexical path.

## Verification

- `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath .../tasks-rpc.handlers.spec.ts`: 300 passed.
- Same config with `session-rpc.handlers.spec.ts`, `session-organization-rpc.handlers.spec.ts`: 253 passed.
- `npx jest --config libs/backend/task-specs/jest.config.ts ... git-task-folder-visibility.service.spec.ts task-link-resolver.spec.ts`: 74 passed. `task-index.service.spec.ts`: 100 passed.
- `npx jest --config libs/frontend/chat/jest.config.ts ... session-task-reader.spec.ts inspector-task-section.component.spec.ts`: 90 passed.
- `npx tsc --noEmit` on `tsconfig.lib.json` and `tsconfig.spec.json` of task-specs and rpc-handlers, and on `tsconfig.lib.json` of chat: exit 0. The chat `tsconfig.spec.json` reports 393 errors, all in files or lines this pass did not touch (for example `resize-handle.component.spec.ts`, `agent-card-truncation.spec.ts`, and `session-task-reader.spec.ts:550`, which predates this pass).
- `npx eslint <13 changed files>`: 0 errors. The 4 warnings were already there (`max-lines` on three large files, one non-null assertion at `task-index.service.spec.ts:111`).
- No Angular template changed, so `typecheck-templates` is not needed for this pass.
- Inner loop after the host restart: `npm run verify -- --related -p task-specs,rpc-handlers,chat`:
  3 of 3 tasks succeeded. The earlier rpc-handlers "failure" was a run cut off by the restart.
- `npm run verify -- -t lint,typecheck -p task-specs,rpc-handlers,chat,ptah-electron` (6 GB heap):
  8 of 8 tasks succeeded. `typecheck-templates -p ptah-extension-webview`: succeeded.
