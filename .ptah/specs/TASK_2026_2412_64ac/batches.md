# Batches - TASK_2026_2412_64ac (task sources phase 0, program)

> **Migration numbers:** decisions.md row 47 overrides the numbers below: P1 uses 0091, and P4
> uses 0093/0094 (ledger version 94). Re-check origin/main before writing each migration.

Total phases: 6 (P5a, P1, P2, P3, P5b, P4) | Batches: 24 | Complete: 0/24

Sources: `implementation-plan.md` (Gate 2 approved, Revision 2), `implementation-plan-review-r2.md`
("Carry Into Implementation" notes 1-4), `decisions.md` rows 19-42 (row 38 = D24 PR order), `context.md`,
`task-description.md` (acceptance IDs). P6/K1 is done in PR #1692 and is excluded.

## How to read this file

- Each phase is its own child task, PR and worktree, branched from up-to-date `main`
  (`git fetch origin` + `git merge --ff-only origin/main` in the main checkout first, then
  `ptah_git_worktree_add` or `git worktree add -b <type>/<name> .claude-worktrees/<name> main`, then the
  `node_modules` junction). Child task ids are allocated when each phase starts; record each in the
  `context.md` program table of this task.
- `<WT>` = the root of that phase's own worktree. All file paths below are relative to `<WT>`. They were
  verified on disk in `C:\projects\PtahCode\.claude-worktrees\task-staleness-phase0` at `fbdd784391`
  (same tree as `main` for source files).
- Batch IDs are `<phase>.B<n>`. Batches inside a phase are file-disjoint. A batch's specs are listed with it.
- Size rule used: at most 6 production files per batch (specs ride with their source) and at most 2 Nx
  projects where possible. The user's limit of 4 batches per phase forces a few batches over that; each
  one says so under "Size note".
- Verification per phase, run by the coordinating agent in the phase worktree after its batches (never by a
  lane, never while a lane edits that project):
  1. `npm run verify -- --related -p <projects>`
  2. `npm run verify -- -t lint,typecheck -p <projects>`
  3. `npm run verify -- -t typecheck-templates -p ptah-extension-webview` when the phase changes an Angular
     template (P5a, P1, P2, P3, P4, P5b all do).
  Write output to `.ptah/tmp/<name>.log` and filter the file. Full gate = PR CI.
- CLI lanes run only focused checks, never `nx` or `npm run verify`:
  `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`. Lanes never run git. Put this rule,
  the CLAUDE.md memory-safe verification rules and the Electron-first rules in every lane brief.
- Electron is the priority host. Visual reviews (dark + light) run in Electron only, by the
  visual-reviewer subagent, after the renderer batch of a phase.
- Weights: estimated weight not measured in this pass (`ptah_count_tokens` not run); actual lane tokens
  `pending` for every batch.

## Plan issues

Found while checking each batch's file list against the plan and the source. Not fixed here. Each one names
the batch it affects and what the batch does until the architect or orchestrator answers.

| # | Severity | Issue | Evidence | Affects | Batch handling until resolved |
|---|---|---|---|---|---|
| PI-1 | Serious (typecheck break) | Comp 15A adds `describeWorktrees` to `ITaskFolderVisibility` as a required method, but the plan's file list names only the port, the No-op and the git service. Two spec fakes are object literals typed `ITaskFolderVisibility` with only `listBeyondWorkspace` and stop compiling: `task-writer.create-race.spec.ts:178-182` (also the partial `makeWriter({ listBeyondWorkspace })` at `:211-214`) and `task-writer.service.spec.ts:40-47`. | `task-folder-visibility.port.ts:13-25`; grep `listBeyondWorkspace` (only these two fakes outside the service and its spec) | P5a.B1 | The two specs are listed in P5a.B1 as **provisional** fixture edits (add a `describeWorktrees` stub to each fake). The architect may instead make the method optional or a separate narrow port; then drop them. Decide before P5a.B1 starts. |
| PI-2 | Moderate (contract gap) | Comp 16A's `resolveTaskRoot` calls `describeWorktrees(folder)`, but `TasksRpcHandlers` has no visibility dependency today (constructor `tasks-rpc.handlers.ts:293-314`). The plan does not name the injection. The class is built positionally in 8 spec sites (`tasks-rpc.handlers.spec.ts:306,670,873,1417,1671,2552,3113`; `tasks-rpc.views-durability.spec.ts:211`). | constructor and `new TasksRpcHandlers(` grep | P5a.B3 | P5a.B3 acceptance requires the new dependency (`TASK_FOLDER_VISIBILITY_TOKEN`) as a trailing `{ isOptional: true }` parameter, so the 8 existing sites compile unchanged and an unbound token means today's open-folder rule only. `tasks-rpc.views-durability.spec.ts` is not in the write set. Architect to confirm. |
| PI-3 | Serious (cross-phase contract) | P5b Comp 16B calls `writer.updateStatus/updateMetadata(..., { notify: false })`, but P3 Comp 8 adds `notify` only to `replaceCarrier`, `adoptFolder` and `updateMetadata`. `updateStatus` takes no options (`task-writer.service.ts:1048-1053`). Also, `updateMetadata` already has `opts.deferNotify` (`:1119,1199`), so a new `notify` flag would duplicate an existing one. | `task-writer.service.ts:1048-1053,1115-1119,1199,1214-1243` | P3.B1, P5b.B2 | Not resolved here. P3.B1 keeps the plan's list. P5b.B2 is blocked until the architect picks one: (a) P3 also adds the option to `updateStatus`; (b) P5b routes the status write through `updateMetadata(..., { status }, { deferNotify: true })`; (c) rename and reuse `deferNotify` everywhere. Recommendation: (b) or (c), with no second flag. |
| PI-4 | Minor (overlap table gaps) | Spec files that more than one phase edits are missing from the overlap table: `task-index.service.spec.ts` (P5a gate, P1 Comp 2 "restart without full scan", P2); `tasks-rpc.handlers.spec.ts` (P5a, P1, P5b); `task-writer.service.spec.ts` (P5a per PI-1, P3 Comp 8); `task-end-hook.activation.spec.ts` (P1, P2). P1 and P2 run in parallel and both edit `task-index.service.spec.ts`. | plan overlap table `:908-942`; Comp 2 and Comp 5 verification seams | P1.B1, P2.B2 | Listed under "Cross-phase file conflicts" below. Append-only new `describe` blocks, and the later PR rebases. |
| PI-5 | Minor | The overlap table gives P5b a "hygiene exclusion" edit in `git-task-folder-visibility.service.ts` / `task-folder-visibility.port.ts`. Comp 15 Part B's file list does not include those files: it describes the exclusion as a sibling-row rule. | plan `:678-679,686-689` vs overlap row `git-task-folder-visibility.service.ts` | P5b.B1 | P5b.B1 follows the component text and puts the `chore/task-hygiene-` exclusion in `sibling-task-reader.ts`. The visibility service is not in its write set. Confirm. |
| PI-6 | Minor (file lists omit specs that the verification seams name) | Comp 2 omits `task-index.store.spec.ts` and `task-index.service.spec.ts`. Comp 5 omits `task-close-out.service.spec.ts` (review-r2 note 4: `:542`). Comp 13 omits `task-end-hook.types.spec.ts` (review-r2 note 1: `:195-201`). | plan Comp 2/5/13 file lists; review-r2 notes 1, 4 | P1.B1, P2.B3, P4.B1 | Added to those batches' write sets because the plan's own seams and the approved review require them. |
| PI-7 | Minor (ordering) | Migration numbers `0089`-`0091` assume `main` stays at `0088_memory_owner`. The plan says to take the next free numbers at implementation. P1 (0089) and P4 (0090, 0091) must re-check `migrations/` on current `main`. Comp 13 text and spec vectors hard-code version 91 in the peer check. | `libs/backend/persistence-sqlite/src/lib/migrations/` (latest `0088`) | P1.B1, P4.B1 | The acceptance criteria require the version constant in `0091`'s in-lock check and its `INSERT OR IGNORE` to match the number actually used. |

No BLOCKER for P5a. PI-1 and PI-2 need a yes or no before P5a.B1 and P5a.B3 start. Each has a default
handling that this file records. PI-3 blocks only P5b.B2.

## Plan validation

Status: PASSED WITH RISKS

Assumptions:

- `GitTaskFolderVisibility` is registered for every host in `task-specs/di/register.ts:129-132`, so
  `TaskLinkResolver` and `resolveTaskRoot` can depend on `TASK_FOLDER_VISIBILITY_TOKEN` without new host
  bindings. Verified.
- `toSessionOrganizationSummary` has exactly 3 production callers (`session-rpc.handlers.ts:726`,
  `session-organization-rpc.handlers.ts:310`, `session-organization.service.ts:886`) and no spec callers.
  Verified by grep.
- `inspector-task-section.component.ts` uses an inline template (`:185`), so P5a needs `typecheck-templates`.
  Verified.
- No trigger or view references `task_end_transitions` after 0072. Reviewer verified it; P4.B1 re-greps before
  writing 0091.
- `ExecGitOptions` supports an output budget (plan Comp 4). Unverified; P2.B1 checks it.
- `task-scanner.service.ts:112-113,173-175` needs no change for `superseded_by`. Unverified; P4.B2 checks it.

| Risk | Severity | Mitigation |
|---|---|---|
| Sibling read restarts a worktree index (watcher + README) through the overlay notify back door | HIGH | P5a.B1: `isStarted` gate inside `notifyStatusOverlayChanged`; P5a.B3 spec asserts sibling `get`/`getDigest` never call `ensureStarted` and write no `README.md` |
| `TaskLinkResolver` collides when two sessions link one task from different worktrees (N2) | MEDIUM | P5a.B2: lookup keyed `(sessionWorktreePath ?? '') + '\0' + taskId`; N2 spec vector |
| Overlay-widening floods close-out (R1) / reversion storm on upgrade | HIGH | P2.B3: detector journals carrier status; store `duplicate` guard; `'overlay'` ignored by detector, activation and auto-link |
| Hygiene discard deletes user work | HIGH | P3.B3: guards 1-5, compare-and-delete `update-ref -d`, temp-repo integration spec |
| 0091 table rebuild loses rows or leaves FK off | HIGH | P4.B1: `run()` path, in-lock peer check plus `INSERT OR IGNORE` (review-r2 note 2), 3 N3 vectors |
| `withMissingTasks`/`findMissingTaskIds` fallback when resolver unbound regresses VS Code | MEDIUM | P5a.B3: review-r2 note 3 fallback `(taskId) => missingTaskIds.has(taskId) ? 'missing' : undefined` |

Edge cases (each handled in the named batch):

- `git worktree list` fails → `listed: false` → main-only, `main-worktrees-unchecked`, never `missing` (P5a.B2).
- Session worktree removed after merge → `main-worktree-removed` (P5a.B2).
- Worktree created less than 60 s ago → `refresh: true` retry in admission (P5a.B3).
- Subdirectory of a sibling or hygiene worktree requested as root → refused (P5a.B3).
- Lower-case hex IDs vs upper-case commit tokens → `evidenceForTask` normalizes (P2.B1).
- `queueCap=2` with 3 terminal rows → chunking (P3.B2).

## Cross-phase file conflicts (serialise)

Order (D24): P5a → {P1, P2, P3 in parallel; P2 and P3 renderer batches wait for P1 to merge} → P5b → P4.

| File | Phases | Rule |
|---|---|---|
| `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ `.spec.ts`) | P5a, P1, P5b | serial P5a → P1 → P5b |
| `libs/backend/task-specs/src/lib/task-index.service.ts` | P5a, P2 | serial P5a → P2 |
| `libs/backend/task-specs/src/lib/task-index.service.spec.ts` | P5a, P1, P2 | P5a first; P1 and P2 append-only and the later PR rebases (PI-4) |
| `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts`, `task-folder-visibility.port.ts` | P5a (P5b only if PI-5 says so) | P5a first |
| `libs/backend/task-specs/src/lib/task-writer.service.spec.ts` | P5a (PI-1), P3 | serial P5a → P3 |
| `libs/backend/task-specs/src/lib/di/register.ts`, `di/tokens.ts`, `src/index.ts` | P5a, P2, P3, P5b | append-only; rebase in merge order |
| `apps/ptah-electron/src/di/expected-resolvable.ts` | P5a, P1, P3 | one entry each; rebase |
| `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` (+ spec) | P1, P2, P3, P5b, P4 | serial P1 → (P2, P3 either order) → P5b → P4 |
| `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts` (+ spec) | P1, P3, P4 | serial P1 → P3 → P4 |
| `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` (+ spec) | P2, P5b, P4 | serial P2 → P5b → P4 |
| `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` | P1, P2, P5b | append-only; rebase |
| `libs/shared/src/lib/types/rpc.types.ts` | P1, P2, P3, P4 | append-only in `tasks:*` blocks; rebase |
| `libs/shared/src/lib/types/task-spec.types.ts` | P1, P2, P4, P5b | append-only fields; rebase |
| `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts`, `handlers/index.ts` | P2, P3 | one entry each; rebase |
| `libs/backend/task-specs/src/lib/task-frontmatter.ts`, `task-index.store.ts` (+ specs) | P1, P4 | serial P1 → P4 |
| `libs/backend/persistence-sqlite/src/lib/migrations/index.ts` | P1, P4 | serial; next free numbers (PI-7) |
| `libs/backend/task-end-hook/src/lib/di/register.ts` (+ spec) | P1, P2 | serial P1 → P2 (they run in parallel: whichever merges second rebases) |
| `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (+ spec) | P1, P2 | as above |
| `task-end-transition-detector.ts`, `sqlite-task-end.store.ts` (+ specs) | P2, P4 | serial P2 → P4 |
| `libs/backend/task-specs/src/lib/task-doctor.service.ts` (+ spec) | P3, P4 | serial P3 → P4 |
| `libs/backend/task-specs/src/lib/task-writer.service.ts` | P3 (P5b depends on PI-3) | P3 before P5b |
| `task-hygiene-git.port.ts`, `task-hygiene-git.adapter.ts`, `task-hygiene-batch.service.ts`, `tasks-hygiene-rpc.handlers.ts`, `rpc-tasks-hygiene.types.ts` | P3, P4 | serial P3 → P4 |
| `libs/backend/session-organization/src/lib/session-organization.service.ts` | P5a | P5a only |
| `libs/backend/session-organization/src/lib/session-auto-link.service.ts` | P2 | P2 only |

Parallel P1/P2/P3 note: they share only append-only files (`rpc.types.ts`, `task-spec.types.ts`, DI
index/tokens/register, `expected-resolvable.ts`, `manifest.ts`) plus the P1↔P2 pair above. Do not run a
project's verify in one worktree while a lane edits the same project in another. The shared Nx cache
makes this safe, but memory does not.

## Executor and review policy (all phases)

- Recommended executor per batch is a capability, not a vendor. The orchestrator resolves live lanes with
  `ptah_agent_list` / `ptah_route_decide` at spawn time.
- Fallback order: other family same capability → same family other provider/model → subagent.
- Review: one code-logic review per phase on the combined diff, by a reviewer of a different family than
  the implementer. Add a style review where the phase adds new public API: P5a (`TaskLinkResolver`,
  `describeWorktrees`, `TaskLinkLookup`), P2, P3, P4. Add a visual review (Electron, dark + light) for every
  phase with a renderer batch.

---

# Phase P5a — S1 session inspector resolution (ships first)

- Child task: allocate at start (FEATURE or BUGFIX; user-reported S1). Branch `fix/session-task-resolution`
  (suggested). Depends on nothing.
- Components: 15A (`describeWorktrees`), 16A (read-only `resolveTaskRoot` for 5 per-task reads, `isStarted`
  gate), 18 (S1 `TaskLinkResolver`, `session:list` + `session:getOrganization`, renderer reader).
- Acceptance: 0f-S1.1-S1.7, 0f.3 for reads.
- Nx projects: `@ptah-extension/shared`, `@ptah-extension/task-specs`, `@ptah-extension/session-organization`,
  `@ptah-extension/rpc-handlers`, `@ptah-extension/chat`, `ptah-electron`.
  - `npm run verify -- --related -p @ptah-extension/shared,@ptah-extension/task-specs,@ptah-extension/session-organization,@ptah-extension/rpc-handlers,@ptah-extension/chat,ptah-electron`
  - `npm run verify -- -t lint,typecheck -p @ptah-extension/shared,@ptah-extension/task-specs,@ptah-extension/session-organization,@ptah-extension/rpc-handlers,@ptah-extension/chat,ptah-electron`
  - `npm run verify -- -t typecheck-templates -p ptah-extension-webview` (inspector template)
- Phase review: code-logic + style (new public API) + visual (Electron, inspector TASK section, dark + light,
  a session whose task exists only in its worktree).
- Batch order: B1 → (B2 ∥ B4) → B3. B4 needs only the B1 shared types; B3 needs B1 and B2.

## Batch P5a.B1: visibility + index gate + shared link types — PENDING (next; set IN_PROGRESS when the P5a worktree exists)

- Shape: contract
- Estimated weight (tokens): not measured | Actual weight: pending
- Write set:
  - `libs/shared/src/lib/types/session-organization.types.ts` — `SessionTaskLinkResolution`
    (`resolvedFrom: 'worktree'|'main'|'main-worktree-removed'|'main-worktrees-unchecked'; root; branch: string|null; searchedWorktrees: number`),
    `SessionTaskLinkSummary.resolution?`, `TaskLinkLookup` type (pure types, no imports)
  - `libs/backend/task-specs/src/lib/task-folder-visibility.port.ts` — `describeWorktrees` on the port, No-op
    returns `{ listed: false, worktrees: [] }`, `WorktreeTaskFolders` type
  - `libs/backend/task-specs/src/lib/git-task-folder-visibility.service.ts` (+ `git-task-folder-visibility.service.spec.ts`)
    — worktree-half-only scan, per-root cache with `VISIBILITY_CACHE_TTL_MS`, shared in-flight promise,
    `refresh: true` bypass, `listed: false` + degradation code `task-visibility.worktree-list-failed`;
    `listBeyondWorkspace` behaviour unchanged
  - `libs/backend/task-specs/src/lib/task-index.service.ts` (+ `task-index.service.spec.ts`) — `isStarted(root)`;
    `notifyStatusOverlayChanged` returns before `fireChange` when `!isStarted(root)`. The signature stays
    `taskId?: string` because P2 widens it.
  - PROVISIONAL (PI-1): `libs/backend/task-specs/src/lib/task-writer.create-race.spec.ts`,
    `libs/backend/task-specs/src/lib/task-writer.service.spec.ts`. Add a `describeWorktrees` stub to the
    fakes. Fixture-only.
- Read set: `git-task-folder-visibility.service.ts:60,103-123,232-288,430-471,475-560,564`;
  `task-index.service.ts:61-67,159,207-285,402-407`; `libs/shared/src/lib/utils/git.utils.ts:32-97`;
  `session-organization.types.ts:100-140`; plan Comp 15 (`:666-689`), Comp 16 (`:710-724,737-738`), Comp 18
  (`:765-777`).
- Projects: `@ptah-extension/shared`, `@ptah-extension/task-specs`.
- Acceptance: S1.6 groundwork (`listed: false` path); never touches `git fetch`/`ls-tree` (spec asserts no
  such exec call); notify on an unstarted root fires no event and starts nothing, on a started root it fires
  once (index spec).
- Recommended executor: CLI lane (backend TypeScript, git-exec fakes) or backend-developer subagent. Lane
  verify: `npx jest --config libs/backend/task-specs/jest.config.ts --runInBand --coverage=false --runTestsByPath <the 4 specs>`;
  `npx tsc --noEmit --project libs/backend/task-specs/tsconfig.lib.json` and `libs/shared/tsconfig.lib.json`
  (orchestrator confirms the tsconfig names); `npx eslint <changed files>`.
- Parallel-safe: no (B2, B3, B4 depend on it). Execution mode: sequential (one executor).
- Subagent reason: N/A. Review family: different from implementer.
- Depends on: none.

## Batch P5a.B2: TaskLinkResolver + DI — PENDING

- Shape: logic
- Write set:
  - CREATE `libs/backend/task-specs/src/lib/task-link-resolver.ts` (+ `task-link-resolver.spec.ts`)
  - `libs/backend/task-specs/src/lib/di/tokens.ts` — `TASK_LINK_RESOLVER: Symbol.for('TaskSpecsTaskLinkResolver')`
  - `libs/backend/task-specs/src/lib/di/register.ts` — singleton binding
  - `libs/backend/task-specs/src/index.ts` — export resolver and token
  - `apps/ptah-electron/src/di/expected-resolvable.ts` — `['TASK_LINK_RESOLVER', TASK_SPECS_TOKENS.TASK_LINK_RESOLVER]`
    (pattern `:96-97`)
- Read set: plan Comp 18 (`:765-818`); `session-rpc.handlers.ts:826-859` and
  `session-organization-rpc.handlers.ts:380-410` (logic being replaced, including the excluded-folder rule);
  B1 types.
- Contract: `resolve(workspaceRoot, links: ReadonlyArray<{ taskId; sessionWorktreePath: string | null }>): Promise<TaskLinkLookup>`.
  One `index.list(workspaceRoot)` + one `describeWorktrees(workspaceRoot)` per call. Candidates: session
  worktree if listed → other listed worktrees → main. `folderNames` only (no extra fs, no index start on
  worktree roots). `chore/task-hygiene-` branches are not candidates. Excluded folders count as present
  (today's rule).
- Projects: `@ptah-extension/task-specs`, `ptah-electron`.
- Acceptance: S1.1, S1.2, S1.4, S1.5, S1.6 (resolver spec vectors); N2 vector (same `taskId`, two
  `sessionWorktreePath`s → `main-worktree-removed` and `worktree`); one `describeWorktrees` and one `index.list`
  for a 20-link page.
- Recommended executor: CLI lane (backend logic) or backend-developer subagent.
- Parallel-safe: yes with P5a.B4 (disjoint files and projects). Execution mode: sequential within the batch.
- Depends on: P5a.B1.

## Batch P5a.B3: session handlers + read-only sibling admission — PENDING

- Shape: logic
- Write set:
  - `libs/backend/session-organization/src/lib/session-organization.service.ts` (+ `.spec.ts`) —
    `toSessionOrganizationSummary` 3rd arg → optional `taskLinks?: TaskLinkLookup`; `:886` omits it
  - `libs/backend/rpc-handlers/src/lib/handlers/session-rpc.handlers.ts` (+ `session-rpc.handlers.spec.ts`) —
    `findMissingTaskIds` replaced by resolver; `TASK_LINK_RESOLVER` injected `{ isOptional: true }` as a
    trailing parameter
  - `libs/backend/rpc-handlers/src/lib/handlers/session-organization-rpc.handlers.ts`
    (+ `session-organization-rpc.handlers.spec.ts`) — `withMissingTasks` uses resolver (passes
    `summary.worktreePath`); `:313` drops the `new Set()` arg
  - `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ `tasks-rpc.handlers.spec.ts`) —
    `async resolveTaskRoot(requested) → { root, scope, openRoot }` for `get`, `getDigest`, `getArtifact`,
    `readFolderMarkdown`, `listFolderEntries` only; sibling scope skips `index.ensureStarted`; visibility
    injected as a trailing optional parameter (PI-2)
- Read set: plan Comp 16 (`:691-743`), Comp 18 (`:778-818`); `tasks-rpc.handlers.ts:268-320,1466-1481`;
  `tasks-namespace.builder.ts:973-994` (realpath/win32 rule to copy); `session-rpc.handlers.ts:660-735,820-860`;
  `session-organization-rpc.handlers.ts:130-145,205-215,300-320,376-410`; `session-organization.service.ts:170-202,880-890`.
- Carry-ins (review-r2): note 3 — when `TASK_LINK_RESOLVER` is unbound, `session-rpc.handlers.ts` keeps the
  `Set` path adapted as `(taskId) => (missingTaskIds.has(taskId) ? 'missing' : undefined)`. Omit the
  `new Set()` at `session-organization-rpc.handlers.ts:313`. Note 4 (P5a) — the sibling match returns
  `openRoot` as the signature requires.
- Projects: `@ptah-extension/session-organization`, `@ptah-extension/rpc-handlers`.
- Size note: 4 production files (+4 specs), 2 projects: within the cap.
- Acceptance: S1.1, S1.4 via `session:list` (page row whose task lives only in the session worktree → not
  `missing`, `resolution.resolvedFrom === 'worktree'`); the same through `session:getOrganization`; 0f.3 reads:
  registered worktree outside the open folder admitted for the 5 reads and returns the registered path;
  `tasks:board`, `sweepFinished`, `bulkUpdateStatus`, `create`, `reindex` refuse it; sibling subdirectory
  refused; unregistered path refused; refresh retry admits a fresh worktree; `listed: false` → today's rule;
  sibling `get`/`getDigest` never call `ensureStarted` (spy) and write no `README.md`; hygiene worktree
  refused. The 8 existing positional `new TasksRpcHandlers(` sites compile unchanged.
- Recommended executor: backend-developer subagent, or a CLI lane with a large context (4 large files:
  `session-rpc.handlers.ts` is 2340 lines, `tasks-rpc.handlers.spec.ts` 4040 lines). Two lanes in parallel
  are safe only as session-side files (first 3 pairs) vs `tasks-rpc.handlers.ts` pair: file-disjoint, same
  project, so verify after both finish.
- Parallel-safe: internally yes (session pair vs tasks-rpc pair). Execution mode: sequential by default.
- Depends on: P5a.B1, P5a.B2.

## Batch P5a.B4: inspector reader + TASK section (renderer) — PENDING

- Shape: logic (UI)
- Write set:
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/session-task-reader.ts`
    (+ `session-task-reader.spec.ts`) — `TaskLink.workspaceRoot = lead.resolution?.root ?? tab workspace`
    for digest, artifact, readFolderMarkdown, listFolderEntries and the open-document path; `tasks:changed`
    filter compares the resolved root
  - `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts`
    (+ `inspector-task-section.component.spec.ts`) — inspector line per design §3.5, copy per `resolvedFrom`
- Read set: `session-task-reader.ts:164-183,287-357,419-423,480-486`; `design-spec.md` §3.5 and §9 (inspector
  `resolvedFrom` fields); B1 shared types.
- Projects: `@ptah-extension/chat` (+ `ptah-extension-webview` typecheck-templates).
- Acceptance: S1.1, S1.3 (preview/open read the root that resolved the digest), S1.5 copy, S1.7 renderer
  part; component spec copy per state.
- Recommended executor: frontend-developer subagent or CLI lane (Angular signals). Lane verify:
  `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath <2 specs>`.
  Orchestrator runs `typecheck-templates`. Visual review: visual-reviewer subagent in Electron (dark + light)
  after P5a.B3. Subagent reason for the visual step: rendered Electron screenshots need an interactive app
  that a lane cannot drive.
- Parallel-safe: yes with P5a.B2. Depends on: P5a.B1.

---

# Phase P1 — 0a UI and index hygiene

- Starts after P5a merges. Parallel with P2, P3. Components 1, 2, 3. Acceptance: 0a.1-0a.7.
- Nx projects: `@ptah-extension/shared`, `@ptah-extension/task-specs`, `@ptah-extension/persistence-sqlite`,
  `@ptah-extension/task-end-hook`, `@ptah-extension/rpc-handlers`, `@ptah-extension/tasks-ui`, `ptah-electron`
  (+ `typecheck-templates -p ptah-extension-webview`).
- Phase review: code-logic + visual (drawer skip counters, dark + light).

## Batch P1.B1: claim lift + excluded persistence — PENDING

- Shape: logic | Write set: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0089_task_specs_excluded.ts`
  (+ spec; number per PI-7); `libs/backend/persistence-sqlite/src/lib/migrations/index.ts`;
  `libs/backend/task-specs/src/lib/task-index.store.ts` (+ `task-index.store.spec.ts`, PI-6);
  `libs/backend/task-specs/src/lib/task-frontmatter.ts` (+ spec); `libs/shared/src/lib/types/task-spec.types.ts`
  (`claim`); `libs/backend/task-specs/src/lib/task-index.service.spec.ts` (restart without full scan only, PI-4/PI-6).
- Projects: `@ptah-extension/persistence-sqlite`, `@ptah-extension/task-specs`, `@ptah-extension/shared`
  (size note: 3 projects, shared change is one additive field).
- Acceptance: 0a.5, 0a.6. Executor: CLI lane (backend) or backend-developer. Depends on: none.

## Batch P1.B2: PR-scan status holder — PENDING

- Shape: logic | Write set: CREATE `libs/backend/task-end-hook/src/lib/close-out/pr-reconcile-scan-status.ts`
  (+ spec); `libs/backend/task-end-hook/src/lib/di/tokens.ts`, `di/register.ts`, `src/index.ts`;
  `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (+ spec);
  `apps/ptah-electron/src/di/expected-resolvable.ts`.
- Projects: `@ptah-extension/task-end-hook`, `ptah-electron`.
- Acceptance: 0a.7 (backend). Executor: CLI lane or backend-developer. Parallel-safe with P1.B1.

## Batch P1.B3: `tasks:rows` + `tasks:prScanStatus` RPC — PENDING

- Shape: contract | Write set: `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts`;
  `libs/shared/src/lib/types/rpc.types.ts` (`RpcMethods` + runtime allowlist);
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ spec; `METHODS`, mirrored
  `Symbol.for('PtahTaskEndPrScanStatus')` optional inject as trailing param);
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.schema.ts`.
- Projects: `@ptah-extension/shared`, `@ptah-extension/rpc-handlers`.
- Acceptance: 0a.1 handler, 0a.7 handler (unbound → `{ lastScanAt: null, skipped: null }`); `rpc-surface.spec.ts`
  green. Executor: CLI lane or backend-developer. Depends on: P1.B1 (type), P1.B2 (token name only).

## Batch P1.B4: renderer delta refresh + drawer counters — PENDING

- Shape: logic (UI) | Write set: `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` (+ spec);
  `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts` (+ spec);
  `libs/frontend/tasks-ui/src/lib/task-presentation.ts` (`taskPrSkipReasonLabel`).
- Projects: `@ptah-extension/tasks-ui` (+ templates).
- Acceptance: 0a.1-0a.4 (named push → only `tasks:rows`; 21 names → `tasks:board`; missing removes; new adds;
  bulk-run guard), 0a.7 drawer ("never scanned", zeros). Executor: frontend-developer subagent or CLI lane;
  visual review subagent. Depends on: P1.B3.

---

# Phase P2 — 0b + 0d git merged evidence (read-only)

- Starts after P5a merges, parallel with P1 and P3. **P2.B4 renderer part waits for P1 to merge** (store).
  Components 4, 5, 6. Acceptance: 0b.1-0b.8, 0d.1-0d.8.
- Nx projects: `@ptah-extension/task-specs`, `@ptah-extension/skill-synthesis`, `@ptah-extension/shared`,
  `@ptah-extension/task-end-hook`, `@ptah-extension/session-organization`, `@ptah-extension/rpc-handlers`,
  `@ptah-extension/tasks-ui`, `ptah-electron` (+ templates). Also confirm `cli-engine` still compiles after
  the `TaskStatusOverlay` change: `-t typecheck -p @ptah-extension/cli-engine` (plan `:932-933`; the
  orchestrator confirms the project name).
- Phase review: code-logic (detector/store semantics, R1) + style (new exports) + visual (merged (git) badge).

## Batch P2.B1: GitMergedEvidenceService — PENDING

- Shape: logic | Write set: CREATE `libs/backend/task-specs/src/lib/git-evidence/git-evidence-classifier.ts`
  (+ spec), `git-merged-evidence.service.ts` (+ spec), `git-merged-evidence.integration.spec.ts`;
  MODIFY `libs/backend/task-specs/src/lib/di/tokens.ts`, `di/register.ts`, `src/index.ts`,
  `git-task-folder-visibility.service.ts` (header comment `:1-3` only);
  `libs/backend/skill-synthesis/src/lib/completion/resolve-completion.spec.ts` (git-only → `pending`, 0d.7;
  spec only).
- Projects: `@ptah-extension/task-specs`, `@ptah-extension/skill-synthesis` (spec only).
- Acceptance: 0b.1, 0b.2, 0b.4, 0b.7 (git status identical before/after), 0d.2, 0d.7, 0d.8 (typed errors);
  F7 mixed-case vector. Verify assumption: `ExecGitOptions` output budget.
- Executor: backend-developer or CLI lane; senior-tester for the temp-repo integration spec.

## Batch P2.B2: overlay union + effective status — PENDING

- Shape: contract | Write set: `libs/backend/task-specs/src/lib/task-status-overlay.ts` (+ spec);
  `task-index.service.ts` (+ spec: `mergeKnowledge`, `'overlay'` reason, `taskIds?: readonly string[]`);
  `task-digest/task-digest.service.ts` (+ spec); `task-sweep.service.ts` (+ spec, `if (task.mergedEvidence) continue;`);
  `libs/shared/src/lib/types/task-spec.types.ts` (`mergedEvidence?`);
  `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` (`'overlay'` reason).
- Projects: `@ptah-extension/task-specs`, `@ptah-extension/shared`.
- Acceptance: 0d.1, 0d.3-0d.6; carrier bytes unchanged; weak/indeterminate not `done`.
- Executor: backend-developer. Depends on: P2.B1.

## Batch P2.B3: task-end-hook + `'overlay'` subscribers — PENDING

- Shape: logic | Write set: `libs/backend/task-end-hook/src/lib/di/register.ts` (+ spec; `gitEvidence`, no-id
  notify); `trigger/task-end-transition-detector.ts` (+ spec; carrier journal, early return on `'overlay'`);
  `persistence/sqlite-task-end.store.ts` (+ spec; upgrade reversion `duplicate` guard, both vectors);
  `close-out/task-close-out.service.ts` (+ `task-close-out.service.spec.ts:542`, review-r2 note 4, PI-6);
  `apps/ptah-electron/src/activation/task-end-hook.activation.ts` (+ spec; ignore `'overlay'` at `:187`);
  `libs/backend/session-organization/src/lib/session-auto-link.service.ts` (+ spec; ignore `'overlay'` at `:332`).
- Projects: `@ptah-extension/task-end-hook`, `ptah-electron`, `@ptah-extension/session-organization`
  (size note: 6 production files, 3 projects).
- Acceptance: 0d.3 (no close-out flood), D4/D21 vectors, N1 subscriber specs.
- Executor: backend-developer subagent (store/detector semantics are the highest-risk part of P2).
  Depends on: P2.B2.

## Batch P2.B4: reconcile report RPC + badge + store routing — PENDING

- Shape: contract + UI | Write set: CREATE `libs/backend/rpc-handlers/src/lib/handlers/tasks-evidence-rpc.handlers.ts`
  (+ spec), `libs/shared/src/lib/types/rpc/rpc-tasks-evidence.types.ts`; MODIFY
  `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` (`tasksEvidence`), `handlers/index.ts`,
  `libs/shared/src/lib/types/rpc.types.ts`; `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts`
  (+ spec); `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` (+ spec; `'overlay'` 1..20 ids →
  `tasks:rows`, **after P1 merges**).
- Projects: `@ptah-extension/rpc-handlers`, `@ptah-extension/shared`, `@ptah-extension/tasks-ui`
  (size note: 7 production files, 3 projects; split the RPC half and the renderer half into two executors
  if a lane runs it).
- Acceptance: 0b.3, 0b.5, 0b.6, 0d.1 badge; handler never calls `ensureStarted` or the writer.
- Executor: backend-developer (RPC) + frontend-developer (card/store), sequential. Depends on: P2.B2; P1 merged.

---

# Phase P3 — 0c doctor batch + X1 + hygiene delivery

- Starts after P5a merges, parallel with P1/P2. **P3.B4 waits for P1 to merge.** Components 7, 8, 9, 10.
  Acceptance: 0c.1-0c.7, X1.1-X1.4.
- Nx projects: `@ptah-extension/task-specs`, `@ptah-extension/shared`, `@ptah-extension/rpc-handlers`,
  `@ptah-extension/vscode-core`, `ptah-electron`, `@ptah-extension/tasks-ui` (+ templates).
- Phase review: code-logic (destructive git paths: highest scrutiny) + style + visual (doctor batch dialog,
  all states, dark + light). Manual scratch-clone check (plan `:929-930`).

## Batch P3.B1: hygiene port + doctor repairs + writer options — PENDING

- Shape: contract | Write set: CREATE `libs/backend/task-specs/src/lib/hygiene/task-hygiene-git.port.ts`
  (interface, token, `UnavailableTaskHygieneGitPort`; `describeBatch` returns `subject` + `trailers`; no
  `latestHygieneTrailer` yet); MODIFY `task-doctor.service.ts` (+ spec; `planCarrierRepairs`, nine §1.3
  fixtures, `DoctorAction` untouched); `task-writer.service.ts` (+ spec; `replaceCarrier`, `notify` option —
  see PI-3).
- Projects: `@ptah-extension/task-specs`. Acceptance: 0c.1-0c.3, 0c.5, 0c.6.
- Executor: backend-developer or CLI lane. Depends on: none.

## Batch P3.B2: TaskHygieneBatchService + RPC — PENDING

- Shape: logic | Write set: CREATE `libs/backend/task-specs/src/lib/hygiene/task-hygiene-batch.service.ts`
  (+ spec), `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts`,
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` (+ spec); MODIFY
  `libs/backend/task-specs/src/lib/di/tokens.ts`, `di/register.ts` (service + null port binding), `src/index.ts`,
  `libs/backend/rpc-handlers/src/lib/host-profile/manifest.ts` (`tasksHygiene`), `handlers/index.ts`,
  `libs/shared/src/lib/types/rpc.types.ts`.
- Projects: `@ptah-extension/task-specs`, `@ptah-extension/shared`, `@ptah-extension/rpc-handlers`
  (size note: 9 production files, 3 projects; most are registration one-liners).
- Carry-in (review-r2 note 4, P3): the service checks `describeBatch` `subject` + `trailers` (adapter reads
  `git log -1 --format=%B <commitSha>`). This matches the port signature, not the older Comp 7 bullet `:424-425`.
- Acceptance: 0c.4 (as amended), 0c.7, X1.1-X1.4 (`queueCap=2` + 3 terminal rows; `hookEnabled=false` → 0);
  empty apply and commit failure → `abortPrepared` only.
- Executor: backend-developer subagent. Depends on: P3.B1.

## Batch P3.B3: Electron adapter + managed-worktree start point — PENDING

- Shape: logic | Write set: `libs/backend/vscode-core/src/utils/worktree-node-modules.ts` (+ spec; optional
  `{ startPoint }`); CREATE `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` (+ spec with fake runner,
  + temp-repo integration spec); MODIFY `apps/ptah-electron/src/di/task-end-hook-composition.ts` (bind),
  `apps/ptah-electron/src/di/expected-resolvable.ts`.
- Projects: `@ptah-extension/vscode-core`, `ptah-electron`.
- Acceptance: guards 1-5 each refuse independently; `update-ref -d` carries the old sha; unknown token
  refused; push without `-u` → `DISCARD_REFUSED`; main checkout `git status` unchanged; existing
  `addManagedWorktree` callers unchanged.
- Executor: backend-developer subagent + senior-tester for the integration spec. Subagent reason: destructive
  git paths need temp-repo runs, and the implementer must not work in parallel with a lane on the same file.
  Depends on: P3.B1 (port), P3.B2 (token for expected-resolvable).

## Batch P3.B4: doctor batch dialog (renderer) — PENDING

- Shape: logic (UI) | Write set: `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts`
  (+ spec; `TaskDoctorBatchDialogComponent` beside `TaskSweepDialogComponent` in the same file);
  `task-board-header.component.ts` (+ spec); `services/tasks-store.service.ts` (+ spec).
- Projects: `@ptah-extension/tasks-ui` (+ templates). Acceptance: 0c.1 UI, 0c.4 undo + "View changes" inline
  diff, X1 sentence, focus trap, Escape while applying. Keyboard: toggling a row or group checkbox keeps
  focus on that checkbox and Tab advances from it (the static `prototype/index.html` re-renders the stage
  and drops focus; do not copy that). Repair checkboxes get `aria-describedby`; counts keep `num tabular-nums`.
- Executor: frontend-developer subagent; visual-reviewer. Depends on: P3.B2 types; **P1 merged**.

---

# Phase P5b — 0f sibling rows, write routing, D15 guard

- Starts after P1, P2, P3 merge. Components 15B, 16B, 17. Acceptance: 0f.1-0f.7.
- Nx projects: `@ptah-extension/task-specs`, `@ptah-extension/shared`, `@ptah-extension/rpc-handlers`,
  `@ptah-extension/vscode-lm-tools`, `@ptah-extension/tasks-ui` (+ templates).
- Phase review: code-logic (trust boundary on writes) + visual (sibling rows, sibling copies badge).

## Batch P5b.B1: SiblingTaskReader — PENDING

- Shape: logic | Write set: CREATE `libs/backend/task-specs/src/lib/sibling-task-reader.ts` (+ spec;
  bounded concurrency 8; `chore/task-hygiene-` excluded here, PI-5); MODIFY `task-specs/di/tokens.ts`,
  `di/register.ts`, `src/index.ts`; `libs/shared/src/lib/types/task-spec.types.ts` (`worktree?`,
  `siblingCopies?`); `libs/shared/src/lib/types/rpc/rpc-tasks.types.ts` (`TasksBoardResult.siblings`).
- Projects: `@ptah-extension/task-specs`, `@ptah-extension/shared`. Acceptance: 0f.1, 0f.2, 0f.4, 0f.5.
- Executor: CLI lane or backend-developer. Depends on: none within P5b.

## Batch P5b.B2: board siblings + routed writes — PENDING (blocked by PI-3)

- Shape: logic | Write set: `libs/backend/rpc-handlers/src/lib/handlers/tasks-rpc.handlers.ts` (+ spec;
  `board` adds `siblings`; `updateStatus`/`updateMetadata` through `resolveTaskRoot`, no-notify write,
  `describeWorktrees(openRoot, { refresh: true })`, broadcast for `openRoot`).
- Projects: `@ptah-extension/rpc-handlers`. Acceptance: 0f.3 writes, 0f.6 (siblings never in index).
- Executor: backend-developer. Depends on: P5b.B1; PI-3 answer.

## Batch P5b.B3: D15 default-root guard — PENDING

- Shape: logic | Write set: `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/tasks-namespace.builder.ts`
  (+ spec); `libs/backend/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts` (+ spec).
- Projects: `@ptah-extension/vscode-lm-tools`. Acceptance: 0f.7 (`WORKTREE_REQUIRED` with `code` forwarded
  for create and update; reads unaffected; store unbound → inactive).
- Executor: CLI lane (bounded, two files). Parallel-safe with P5b.B1/B2.

## Batch P5b.B4: renderer sibling rows — PENDING

- Shape: logic (UI) | Write set: `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` (+ spec);
  `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` (+ spec).
- Projects: `@ptah-extension/tasks-ui` (+ templates). Acceptance: 0f.1-0f.3 UI; bulk actions skip sibling
  rows ("not attempted").
- Executor: frontend-developer; visual-reviewer. Depends on: P5b.B1 types.

---

# Phase P4 — 0e retirement queue (last)

- Starts after P2, P3 and P5b merge. Components 11, 12, 13, 14. Acceptance: 0e.1-0e.12.
- Nx projects: `@ptah-extension/persistence-sqlite`, `@ptah-extension/shared`, `@ptah-extension/task-specs`,
  `@ptah-extension/skill-synthesis`, `@ptah-extension/task-end-hook`, `@ptah-extension/rpc-handlers`,
  `ptah-electron`, `@ptah-extension/tasks-ui` (+ templates).
- Phase review: code-logic (0091 rebuild, harvest guard) + style + visual (archived filter/card, retirement
  groups). Manual scratch-clone check.

## Batch P4.B1: schema + shared contracts — PENDING

- Shape: contract | Write set: CREATE `libs/backend/persistence-sqlite/src/lib/migrations/0090_task_specs_superseded_by.ts`
  (+ spec), `0091_task_end_retired_reason.ts` (+ spec: 3 N3 vectors); MODIFY `migrations/index.ts`;
  `libs/shared/src/lib/types/task-end-hook.types.ts` (+ `task-end-hook.types.spec.ts`);
  `libs/shared/src/lib/types/task-spec.types.ts` (`supersededBy`, `archived`);
  `libs/shared/src/lib/types/task-filter.ts` (+ spec; `showArchived`, fast-path rule);
  `libs/shared/src/lib/types/task-filter.schemas.ts` (+ spec; `showArchived: z.boolean().default(false)`
  so saved views and wire callers without it still parse);
  `libs/shared/src/lib/types/rpc/rpc-tasks-hygiene.types.ts` + `rpc.types.ts` (`tasks:hygieneRestore`).
- Carry-ins: review-r2 note 1 (`'retired'` in `TASK_END_NO_RUN_REASONS`, a `TASK_END_REASON_MESSAGES` sentence,
  `otherReasons` in the types spec `:195-201`); note 2 (`INSERT OR IGNORE INTO schema_migrations` inside
  0091's `BEGIN IMMEDIATE` before `COMMIT`); PI-7 version numbers.
- Projects: `@ptah-extension/persistence-sqlite`, `@ptah-extension/shared` (size note: 8 production files).
- Executor: backend-developer subagent. Depends on: none.

## Batch P4.B2: carrier model + hygiene restore backend — PENDING

- Shape: logic | Write set: `libs/backend/task-specs/src/lib/task-frontmatter.ts` (+ spec), `task-index.store.ts`
  (+ spec), `task-doctor.service.ts` (+ spec), `hygiene/task-hygiene-batch.service.ts` (+ spec; retirement rows,
  restore), `hygiene/task-hygiene-git.port.ts` (`latestHygieneTrailer` + null object);
  `libs/backend/rpc-handlers/src/lib/handlers/tasks-hygiene-rpc.handlers.ts` (+ spec);
  `apps/ptah-electron/src/di/task-hygiene-git.adapter.ts` (+ spec: trailer parse, no match → null).
- Projects: `@ptah-extension/task-specs`, `@ptah-extension/rpc-handlers`, `ptah-electron`
  (size note: 7 production files, 3 projects).
- Acceptance: 0e.1-0e.5, 0e.7-0e.11. Verify assumption: scanner `knownFolders` needs no change.
- Executor: backend-developer subagent. Depends on: P4.B1.

## Batch P4.B3: harvest guard + close-out suppression — PENDING

- Shape: logic | Write set: `libs/backend/skill-synthesis/src/lib/spec-extractor.ts` (+ spec),
  `spec-harvester.service.ts` (+ spec; `skipped-retired → not-completed`);
  `libs/backend/task-end-hook/src/lib/persistence/sqlite-task-end.store.ts` (+ spec), `task-end-store.interface.ts`,
  `task-end-row.mapper.ts`; `trigger/task-end-transition-detector.ts` (+ spec).
- Projects: `@ptah-extension/skill-synthesis`, `@ptah-extension/task-end-hook`.
- Acceptance: 0e.6, X1 retired suppression. Run `ptah_lsp_references` over `TaskEndNoRunReason` label maps.
- Executor: CLI lane or backend-developer. Parallel-safe with P4.B2. Depends on: P4.B1.

## Batch P4.B4: renderer archived filter, card, retirement groups — PENDING

- Shape: logic (UI) | Write set: `libs/frontend/tasks-ui/src/lib/components/filter/task-filter-bar.component.ts`
  (+ spec), `board/task-card.component.ts` (+ spec), `task-maintenance-dialog.component.ts` (+ spec),
  `services/tasks-store.service.ts` (+ spec; counts and `filteredEmpty` exclude archived while
  `showArchived` is off), `services/task-views.service.ts` (+ spec; `showArchived` comparator).
- Projects: `@ptah-extension/tasks-ui` (+ templates). Acceptance: 0e.8, 0e.9 UI, 0e.12; filter vectors (F10).
- Executor: frontend-developer subagent; visual-reviewer. Depends on: P4.B1, P4.B2.

---

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Specs ride with their source for the 6-file cap. Batches over the cap carry a "Size note" instead of a 5th batch. | strict 6 files incl. specs / pairs | User limit of 1-4 batches per phase | yes |
| All batches stay PENDING. P5a.B1 is marked "next" and goes IN_PROGRESS when its child worktree exists. | mark P5a.B1 IN_PROGRESS now | No P5a worktree or executor exists yet; marking it IN_PROGRESS would misreport state | yes |
| PI-1 fixture specs included provisionally in P5a.B1; PI-2 handled as a trailing optional injection in acceptance criteria | omit / include | Typecheck would fail otherwise; flagged, not silently fixed | yes |
| P5b.B2 blocked on PI-3 instead of picking a writer API | pick (b) / block | Cross-phase writer contract belongs to the architect | yes |
