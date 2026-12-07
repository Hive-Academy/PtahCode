# Implementation notes - TASK_2026_2414_0b2e (P5a B1-B3)

Program spec (read-only): `.claude-worktrees/task-staleness-phase0/.ptah/specs/TASK_2026_2412_64ac/`
(`batches.md` P5a, `implementation-plan.md` Comp 15A/16A/18, D16-D18, N1/N2/N4, review-r2 notes 3-4,
`decisions.md` rows 45-46). Worktree `fix/task-folder-not-found-s1` from `main` 757616f39e.
B4 (renderer, `libs/frontend/chat`) is not part of this work.

## B1 - visibility, index gate, shared link types

Files:

- `libs/shared/src/lib/types/session-organization.types.ts`: `SessionTaskLinkResolvedFrom`,
  `SessionTaskLinkResolution`, `SessionTaskLinkSummary.resolution?`, `TaskLinkLookup` (types only).
- `libs/backend/task-specs/src/lib/task-folder-visibility.port.ts`: `describeWorktrees` is required on
  `ITaskFolderVisibility` (PI-1, decision 45). New types `DescribeWorktreesOptions`,
  `WorktreeTaskFolderEntry`, `WorktreeTaskFolders`. The no-op returns `{ listed: false, worktrees: [] }`.
- `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts` (+ spec): `describeWorktrees` runs
  only `git worktree list --porcelain` and reads each other worktree's `.ptah/specs`. It never runs `fetch` or
  `ls-tree`. It has its own per-root cache (`VISIBILITY_CACHE_TTL_MS`) and a shared in-flight promise.
  `refresh: true` skips the cache once and stores the new answer. A failed list returns `listed: false` and
  reports `task-visibility.worktree-list-failed`. The worktree discovery is now one private helper,
  `worktreeListOutput`, which both `listBeyondWorkspace` and `describeWorktrees` use. `listBeyondWorkspace`
  behaves as before, and its existing specs pass unchanged.
- `libs/backend/task-specs/src/lib/task-index.service.ts` (+ spec): new `isStarted(root)`.
  `notifyStatusOverlayChanged` returns before `fireChange` when the root is not started. The signature is
  still `taskId?: string`.
- PI-1 fixtures: `task-writer.create-race.spec.ts` and `task-writer.service.spec.ts` get a
  `describeWorktrees` stub.
- `libs/backend/task-specs/src/index.ts`: exports the new port types (the port file belongs to B1; the
  barrel edit is shared with B2).

## B2 - TaskLinkResolver + DI

Files:

- CREATED `libs/backend/task-specs/src/lib/task-link-resolver.ts` (+ `task-link-resolver.spec.ts`):
  `resolve(workspaceRoot, links: ReadonlyArray<TaskLinkRequest>): Promise<TaskLinkLookup>`. Each call makes
  one `index.list` and one `describeWorktrees`, and makes neither when there are no links. Results are keyed
  by `(sessionWorktreePath ?? '') + '\0' + taskId`. Hygiene worktrees (`chore/task-hygiene-`) are never
  candidates. An excluded folder in the open root counts as present. The resolver never throws.
- `libs/backend/task-specs/src/lib/di/tokens.ts`: `TASK_LINK_RESOLVER = Symbol.for('TaskSpecsTaskLinkResolver')`.
- `libs/backend/task-specs/src/lib/di/register.ts`: singleton registration.
- `libs/backend/task-specs/src/index.ts`: exports `TaskLinkResolver` and `TaskLinkRequest`.
- `apps/ptah-electron/src/di/expected-resolvable.ts`: `['TASK_LINK_RESOLVER', TASK_SPECS_TOKENS.TASK_LINK_RESOLVER]`.

## B3 - session handlers + read-only sibling admission

Files:

- `libs/backend/session-organization/src/lib/session-organization.service.ts` (+ spec):
  `toSessionOrganizationSummary(stored, childCount, taskLinks?: TaskLinkLookup)`. A `'missing'` answer sets
  `missing: true`. A resolution answer sets `resolution`. No answer, or no lookup at all, gives
  `missing: false` with no resolution. The service's own call now omits the third argument.
- `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` (+ spec): `session:list` calls the new
  `resolveTaskLinks`. `TASK_LINK_RESOLVER` is injected `{ isOptional: true }` as the trailing constructor
  parameter. When the resolver is unbound, the old `findMissingTaskIds` set is adapted as
  `(taskId) => (missing.has(taskId) ? 'missing' : undefined)` (review-r2 note 3).
- `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts` (+ spec):
  `withMissingTasks` uses the resolver and passes `summary.worktreePath`. When the resolver is unbound it falls
  back to the old index rule. The `new Set()` argument in `session:getOrganization` is gone. The resolver is a
  trailing optional injection.
- `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ spec): new
  `async resolveTaskRoot(requested): Promise<{ root, scope: 'open' | 'sibling', openRoot }>`, used only by
  `tasks:get`, `getDigest`, `getArtifact`, `readFolderMarkdown` and `listFolderEntries`. The admission rule:
  1. A request that is absent, or that `isAuthorizedWorkspace` accepts, follows today's `resolveRoot` path.
  2. Otherwise the handler runs `realpath` on the request and on each registered worktree of each open folder
     (`describeWorktrees(folder)`). It compares the results by exact equality: `path.normalize`, lower-cased
     on win32.
  3. On a miss it retries once with `{ refresh: true }`.
  4. Hygiene worktrees are skipped.
  5. A match returns the registered path (`normalizeWorkspaceRoot(worktree.path)`) as `root` and the admitting
     folder as `openRoot` (note 4). A sibling-scope read skips `index.ensureStarted`.

  All other methods keep `resolveRoot`. The visibility port (`TASK_FOLDER_VISIBILITY_TOKEN`) is a trailing
  `{ isOptional: true }` parameter (PI-2, decision 45), so all 8 positional `new TasksRpcHandlers(` sites
  compile unchanged. Without the port, only the open folder is admitted.

## Deviations and decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| When git no longer lists the session's worktree and the open root has the folder, the resolver answers `main-worktree-removed` before it searches the other worktrees. | Plan order everywhere (session worktree, then other worktrees, then main) / main first for a removed session worktree | Under the plan's order, the plan's own N2 vector (same `taskId`; removed worktree gives `main-worktree-removed`, live worktree gives `worktree`, in one call) cannot hold: the live worktree would answer the removed session too. S1.5 says a merged task whose worktree was removed resolves from the main checkout. The plan order still applies when the session worktree is listed, when there is no session worktree, and when main lacks the folder (spec: "a removed session worktree still resolves from another worktree when main lacks the folder"). | yes |
| A link that no worktree holds, when the open root's index cannot be read or `git worktree list` failed, gets `undefined` (`missing: false`, no resolution), not `'missing'`. | `'missing'` / `undefined` | S1.6 ("shall not mark a task missing because of that failure alone"). The handlers' existing rule is that an unreadable index marks nothing missing. | yes |
| `resolution.branch` is `null` for `main`, `main-worktree-removed` and `main-worktrees-unchecked`. | null / an extra git call for the open root's branch | `describeWorktrees` leaves out the caller's own worktree (Comp 15A). One call per page is the cost budget. | yes |
| `describeWorktrees` leaves bare entries out of `worktrees`. | include / exclude | A bare repository has no working tree and so no `.ptah/specs`. | yes |
| The new spec cases for `resolveTaskRoot` use real temporary directories, because the handler uses `node:fs/promises` `realpath`. | inject a file-system port / use node `realpath` | The plan names `fs.realpath`. The precedent is `tasks-namespace.builder.ts:929-937` and `file-link-root-policy.ts` (`node:fs/promises`). A new injection would add a second constructor dependency that the plan does not ask for. | yes |
| "Write no README.md" for sibling `get`/`getDigest` is asserted as "never calls `ensureStarted`". | spy / real index on a fake fs | The specs README is written only from `ensureStarted` → `performStart` (`task-index.service.ts`). The index spec asserts that a notify on an unstarted root makes no writes and creates no watcher. | yes |

Source facts that the plan did not state:

- `notifyStatusOverlayChanged` fires `reason: 'write'` today, not `'overlay'`. It was left as it is (P2 owns
  that change).
- The organization handler's mutation results come from the service, which now passes no lookup. The
  handler's `withMissingTasks` therefore strips any stale `resolution` before it applies the lookup.

## Verification (worktree `C:\projects\PtahCode\.claude-worktrees\task-folder-s1`)

Logs are in `.ptah/tmp/` of this worktree. The test counts come from the `--output-style=static` replay of
the same Nx run (a cache hit).

| Batch | Command | Result |
|---|---|---|
| B1 | `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/task-specs` (`p5a-b1-related.log`) | PASS. shared 7/7 suites, 371/371 tests. task-specs 11/11 suites, 310/310 tests |
| B1 | `npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/task-specs` (`p5a-b1-lint.log`) | PASS. 0 errors. Warnings are pre-existing (`max-lines` on `task-index.service.ts`, among others) |
| B2 | `npm run verify -- --related -p @ptah-extension/task-specs,ptah-electron` (`p5a-b2-related.log`) | task-specs PASS: 14/14 suites, 348/348 tests. ptah-electron 4 suites passed, 47 tests passed. `container.smoke.spec.ts` and `provider-session-composition.spec.ts` failed to run: the Jest worker ran out of its ~2 GB heap (JS heap OOM; no assertion failed) |
| B2 | the 2 OOM suites again, alone: `NODE_OPTIONS=--max-old-space-size=6144 node scripts/verify.mjs --exec --task p5a-b2-electron-di -- npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath <2 specs>` (`p5a-b2-electron-di.log`) | PASS. 2/2 suites, 122/122 tests |
| B2 | `npm run verify -- -t lint,typecheck -p @ptah-extension/task-specs,ptah-electron` (`p5a-b2-lint.log`) | lint PASS for both. task-specs typecheck PASS. ptah-electron typecheck: tsc ran out of heap at the default ~2 GB |
| B2 | `NODE_OPTIONS=--max-old-space-size=6144 npm run verify -- -t typecheck -p ptah-electron` (`p5a-b2-electron-typecheck.log`) | PASS |
| B3 | `npm run verify -- --related -p @ptah-extension/session-organization,@ptah-extension/rpc-handlers` (`p5a-b3-related.log`) | rpc-handlers PASS: 14/14 suites, 728/728 tests. session-organization first run: 1 suite failed to compile (a new spec fixture lacked `autoEvidence`). After the fix, `p5a-b3-related-so.log`: PASS, 6/6 suites, 192/192 tests |
| B3 | `NODE_OPTIONS=--max-old-space-size=6144 npm run verify -- -t lint,typecheck -p @ptah-extension/session-organization,@ptah-extension/rpc-handlers` (`p5a-b3-lint.log`) | PASS. 0 errors. Warnings are pre-existing (`max-lines`, `preserve-caught-error`) |
| B3 | `NODE_OPTIONS=--max-old-space-size=6144 npm run verify -- -t lint,typecheck -p ptah-electron` (`p5a-b3-electron-lint.log`) | PASS |
| B3 | Electron DI suites again (`p5a-b3-electron-di.log`) | PASS. 2/2 suites, 122/122 tests |
| all | `tools/di-lint/check-injects.ts`, run under the verify lock (`p5a-dilint.log`) | PASS. 2337 `@inject` sites resolve |
| all | `tools/degradation-audit/check-degradation.ts`, run under the verify lock (`p5a-degradation.log`) | PASS. 0 unsuppressed sites |

Not run here: `typecheck-templates` (B4 owns the template change), build, e2e and Electron launch (excluded by
the brief).

## B4 - inspector reader + TASK section (renderer)

Files (all in `libs/frontend/chat/src/lib/components/organisms/session-inspector/`):

- `session-task-reader.ts`: `TaskLink.workspaceRoot = lead.resolution?.root ?? tab workspace`. Every task
  read uses it: `tasks:getDigest`, the preview (`tasks:getArtifact` / `tasks:readFolderMarkdown`), the
  open check and the editor path (`<root>/.ptah/specs/<id>/<file>`), the fallback `tasks:listFolderEntries`,
  and the `tasks:changed` root filter (S1.1, S1.3). `TaskSectionData.lead` is now `TaskSectionLead`
  `{ taskId, missing, resolution }`; `missing` is the host's answer only. A null digest gives
  `status: 'unknown'` but no longer sets `missing: true`. `sameLink` compares the resolution, and `state`
  takes `lead` from the current link, so a resolution change that keeps the root
  (`main` -> `main-worktree-removed`) shows without waiting for the re-read.
- `inspector-task-section.component.ts`: exported pure helpers `taskSourceLine(resolution)` and
  `taskAbsence(lead)`; a muted source line under the title (design §3.5) and a two-line absence block.
- Specs: `session-task-reader.spec.ts` (new block "resolved task root", 6 cases; two existing expectations
  updated), `inspector-task-section.component.spec.ts` (new block "task source", 9 cases).

Behaviour per case:

| Lead from host | Read root | Line under the title | Absence copy (digest null) |
|---|---|---|---|
| `worktree` | `resolution.root` | `GitBranch` + "From worktree" + branch (folder name when detached), tooltip = worktree path | "Task folder could not be read" / "It was found in worktree {branch}, and may have been moved or deleted since." |
| `main` | `resolution.root` | none | "Task folder could not be read" / "It was found in the main checkout, ..." |
| `main-worktree-removed` | `resolution.root` (main) | "Worktree removed · read from the main checkout", tooltip "The session's worktree was removed after merge." | as `main` |
| `main-worktrees-unchecked` | `resolution.root` (main) | "From the main checkout · worktrees not checked", tooltip "git worktree list failed; only the main checkout was checked." | as `main` |
| `missing: true` | tab workspace | none | "Task folder not found in this checkout or any worktree" / "The folder may have been deleted or renamed." |
| unresolved (no resolution, `missing: false`) | tab workspace | none | "Task folder not found in this checkout" / "Worktrees were not checked, so the folder may be in a worktree." |

### B4 decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| The missing copy has no worktree count and no n = 0 variant. | Design §3.5 count rows / one generic line | `SessionTaskLinkSummary.resolution` is absent when `missing` is true (B1 type, resolver `results.set(key, 'missing')`), so the renderer never sees `searchedWorktrees` for a missing link. A failed list never yields `missing` (B1-B3 deviation 2), so the "list failed" missing row maps to the unresolved copy. Adding the count needs a shared-type change outside B4. | yes |
| An unresolved link reads from the tab workspace, not from the session's `worktreePath`. | tab workspace (batches.md B4) / session worktree | `batches.md` P5a.B4 names `?? tab workspace`. The sibling admission needs a registered worktree, which the host could not confirm for an unresolved link. | yes |
| A null digest at a resolved root is worded "could not be read", not "not found". | reuse missing copy / separate copy | Only the host may call a folder missing (S1.4); a resolved folder that reads empty moved after resolution. | yes |

### B4 verification (worktree `C:\projects\PtahCode\.claude-worktrees\task-folder-s1`)

- `npm run verify -- --related -p @ptah-extension/chat` (`.ptah/tmp/p5a-b4-related.log`): 1 Nx task
  succeeded; 3 suites, 112 tests passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` (`.ptah/tmp/p5a-b4-lint.log`): 2 tasks
  succeeded. Remaining warning in the changed files: `max-lines` on `inspector-task-section.component.ts`
  (1440 lines; it was already over 700 before B4).
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (`.ptah/tmp/p5a-b4-templates.log`):
  1 task succeeded.
- Not run: Electron visual review (batches.md assigns it to the visual-reviewer after B3).

## Review fixes (code-review-backend.md, commit e31d8d4c0c follow-up)

| Finding | Change | Spec |
|---|---|---|
| 1 stale-cache "missing" | `TaskLinkResolver.resolve` decides all links against the cached `describeWorktrees`; when any link comes out `missing`, it calls `describeWorktrees(root, { refresh: true })` once per call and re-decides only those links. A refreshed list that fails (`listed: false`) leaves the cached answer. A page costs at most two listings. | `task-link-resolver.spec.ts`: refresh resolves a new folder, no refresh when nothing is missing, failed refresh keeps `missing`, 20-link page = 2 listings. |
| 2 `pathKey` canonicalisation | New `libs/backend/task-specs/src/lib/canonical-path.ts` (`canonicalPath`, `pathIdentity`, exported from the barrel). The admission path in `tasks-rpc.handlers.ts` now imports `canonicalPath` instead of its local copy. The resolver keys every path by `canonicalPath(p) ?? pathIdentity(p)`, memoised per `resolve()` call (at most one `realpath` per distinct path). | Spellings: trailing slash (all hosts); backslashes, case, mixed (win32); a junction/symlink session path resolves to the live worktree instead of `main-worktree-removed`. |
| 3 failed-start push window | Doc comment on `TaskIndexService.notifyStatusOverlayChanged` names the exception. No behaviour change. | none |
| 4 local catch | `session-organization-rpc.handlers.ts` `withMissingTasks` and `session-rpc.handlers.ts` `resolveTaskLinks` catch a resolver throw, log a warning and use `() => undefined` (no link claimed missing, no resolution). | One spec in each handler spec file. |
| 6a/6b admission | `tasks-rpc.handlers.spec.ts`: win32 case variant (upper case, `/` separators) is admitted with the registered spelling (`it.skip` off win32: a case-sensitive file system has no variant); a junction (win32) or dir symlink to the sibling is admitted with the registered spelling, returning early when the host cannot create a link (the repo's `'junction' : 'dir'` pattern). | as described |

Spec adjustment: `session-organization-rpc.handlers.spec.ts` "S1: a mutation result resolves..." now expects two listings, the second `{ refresh: true }`, because TASK_1 is missing there.

Decision: the shared helper lives in `task-specs` (not `platform-core`) because it does I/O and `platform-core`'s `utils` are documented as no-I/O; `rpc-handlers` already imports `task-specs`. The admission identity changed from `path.normalize(realpath)` to `normalizeWorkspaceRoot(realpath)` (plus win32 lower-case); both sides of the comparison use the same function, so the admission rule is unchanged. Reversible.

### Review-fix verification (worktree `C:\projects\PtahCode\.claude-worktrees\task-folder-s1`)

- `npm run verify -- --related -p @ptah-extension/task-specs,@ptah-extension/rpc-handlers`
  (`.ptah/tmp/p5a-fix-related.log`): 2 tasks succeeded. rpc-handlers 14 suites / 732 tests passed;
  task-specs 14 suites / 356 tests passed. (First run failed on a spec type error, fixed.)
- `npm run verify -- -t lint,typecheck -p @ptah-extension/task-specs,@ptah-extension/rpc-handlers`
  (`.ptah/tmp/p5a-fix-lint.log`): 4 tasks succeeded.

## Renderer review fixes (code-review-renderer.md, commit 3eed589897 follow-up)

Files: `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
(+ spec), `.../inspector-task-section.component.ts` (+ spec),
`libs/frontend/chat/src/lib/services/file-link-router.service.ts` (+ spec), and one optional
field in `libs/frontend/core/src/lib/tokens/file-link-opener.token.ts`.

1. Serious 1, opener root. `FileLinkOpenRequest` had no `workspaceRoot` (the review's line 64 is
   the router's private `LinkContext`), so the core token gains an optional `workspaceRoot`.
   `FileLinkRouterService.open` uses it over the DOM-resolved tab root for both the Electron dock
   and VS Code `file:open`. `handleMarkdownFileLink` now copies `path/line/column` field by field,
   so an agent-authored markdown link can never choose a root. `openDocument` passes
   `workspaceRoot: root` (the resolved root).
   Backend rule (Electron): the dock reads through `file:viewContent`
   (`file-view-rpc.handlers.ts:111`) -> `FileLinkRootPolicy.resolveForView`
   (`file-link-root-policy.ts:300-315`), whose roots are the open workspace folders plus their
   `git worktree list` entries (`listWorktrees`, `file-link-root-policy.ts:506-511`, UNC dropped).
   The `workspaceRoot` hint is admitted when it lies inside that set, widened to worktrees on a
   miss (`workspace-file-path.ts:355-372`); lexical and realpath containment then widen the same
   way (`workspace-file-path.ts:383-410`). So a registered folder's worktree root is admitted,
   wherever it lives on disk; a worktree of an unregistered repo is refused (`root-not-open`).
   Specs: reader `toHaveBeenCalledWith({ path, workspaceRoot: WORKTREE, origin })`; router
   "uses a caller-resolved root over the tab root", "sends the caller root to file:open",
   "never lets a markdown link target choose the root".
2. Serious 2, live refresh. No watcher (D18). While the lead is resolved from a `worktree`, the
   reader re-reads the digest every `WORKTREE_REFRESH_MS` (30 s, skipped while
   `document.visibilityState === 'hidden'`), when the bound tab is selected again
   (`activeTabId` false -> true for the same tab), and on `visibilitychange` to visible. The
   interval lives in an `effect` with `onCleanup`, so it is cleared when the resolution leaves
   `worktree`, when the link changes, and on destroy; the listener is removed on destroy. These
   re-reads are `background`: the held state stays on screen (no loading flash). Main-checkout
   reads keep `tasks:changed` only. The component had no refresh hook beyond the link effect,
   `retry()` and `tasks:changed`, so these are new. Specs: period re-read keeps `ready`; period
   stops on leaving `worktree` and on destroy; re-select; visibility; none of the three for a
   `main` resolution.
3. Moderate, separators. `taskDocumentPath(root, taskId, file)` joins with `\` when the root
   uses only backslashes, else `/`, after trimming trailing separators. Specs: helper cases and an
   open under `D:\wt\feature` that yields `D:\wt\feature\.ptah\specs\TASK_A\context.md`.
4. Moderate, stale read. Spec "ignores the old root's digest when it resolves after the root
   changed": the held old-root response resolves after the root switch and is dropped; the
   state stays loading until the new root's read lands.
5. Moderate, a11y. The source `<p>` keeps its look. A sibling `task-source-detail` line holds
   the full detail (`Worktree path: <root>`, or the main-checkout explanation), referenced by
   `aria-describedby`. It is `sr-only`; for a worktree the source line is focusable
   (`tabindex="0"`, the section's focus ring) and `peer-focus-visible:not-sr-only` shows the
   path, truncated, under it while focused. Specs for both cases.
6. Minor. `sameResolution` no longer compares `searchedWorktrees` (not shown, not read-relevant).
   Spec: changing only the count issues no digest read.

### Decisions

- Optional `workspaceRoot` on the core `FileLinkOpenRequest` (options: field on the port, or a
  DOM `data-ptah-link-root` marker on the button). The port field is explicit and testable; the
  marker path is reserved for previewed documents. Reversible.
- All three refresh triggers run only for `worktree` reads, not just the timer: main-checkout
  reads already get `tasks:changed`, so re-reading them on every tab switch is wasted RPC.
  Reversible.

### Renderer review-fix verification (worktree `C:\projects\PtahCode\.claude-worktrees\task-folder-s1`)

- `npm run verify -- --related -p @ptah-extension/chat` (`.ptah/tmp/p5a-b4-fix-related.log`):
  1 task succeeded, 24 suites / 702 tests passed. (First run: 4 failures, three old
  `open` expectations without `workspaceRoot` and a backslash spec whose root normalised to the
  same link; fixed.)
- Focused: the three touched specs (`.ptah/tmp/p5a-b4-fix-focused.log`): 3 suites / 115 tests
  passed.
- `npm run verify -- -t lint,typecheck -p @ptah-extension/chat` (`.ptah/tmp/p5a-b4-fix-lint.log`):
  2 tasks succeeded.
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview`
  (`.ptah/tmp/p5a-b4-fix-templates.log`): 1 task succeeded.
- Not run: lint/typecheck of `@ptah-extension/core` (one optional interface field added).
