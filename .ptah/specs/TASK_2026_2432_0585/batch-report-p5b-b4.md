# Batch report — P5b.B4 (renderer sibling rows)

Task: TASK_2026_2412_64ac phase 0 P5b, batch P5b.B4. Executor: frontend-developer (CLI lane).
Status: implemented, focused checks green. Screenshots in Electron are still to do (coordinator).

Skill: `angular-frontend-patterns` and `ui-ux-designer` are **not listed** in this host's skill catalogue, so neither was loaded. The work follows the existing patterns in `task-card.component.ts`, `task-card-badges.component.ts` and `tasks-store.service.ts`, plus design-spec §3.4.

## Files changed

| File | Change |
|---|---|
| `libs/frontend/tasks-ui/src/lib/services/tasks-store.service.ts` | `toSlice` merges `TasksBoardResult.siblings` (optional; missing = no siblings) into each row's status column after the open rows. Rows without a usable `worktree.path` or valid status are dropped (`isRoutableSiblingRow`), and an id the open root already holds stays the open row. New `siblingTaskIds` computed. `taskWorktree(id)` / `taskRootParam(id)` send a sibling row's per-task calls to `worktree.path`: `tasks:get` and the folder-store reads (`loadTaskDetail`), `tasks:updateMetadata` (status, metadata, labels, relations) and `openArtifact`'s absolute path. `openWorktree` holds the open task's worktree (set on open, and from a sibling write result's `task.worktree`) so it survives a refetch that drops the row; cleared in `closeTask`. `mergeRows` + `withSiblingIdentity`: a `tasks:rows` delta (open root only) keeps a sibling row it reports missing, keeps `siblingCopies` on an open row it re-reads, and turns a sibling row that now answers from the open root into an open row whose `siblingCopies` lists that worktree. `runBulk` writes only non-sibling ids; sibling ids get no outcome, so `settleBulk` puts them in `untouched` ("not attempted"), and they stay selected. `BulkProgress.total` counts only the writable ids. Doc comments on `BulkUntouched`, `BulkSummary.attempted/untouched` and `settleBulk` updated. |
| `.../services/tasks-store.service.spec.ts` | New describe `TasksStore — sibling worktree rows` (15 tests). |
| `libs/frontend/tasks-ui/src/lib/components/board/task-card.component.ts` | New worktree row under the meta badges: a **Worktree** badge (`GitBranch` + branch, or the folder name for a detached HEAD; `max-w-full`, `.ptah-badge-text` truncates) and an **"also in N worktree(s)"** badge (`Copy` icon; count in `tabular-nums`). Both use `ptahBadge tone="neutral" size="xs" appearance="outline"`, `role="note"`, and a `title` that is also the `aria-label`, worded as in design-spec §3.4 (every copy listed, `; `-separated). On a sibling card, the "not attempted" outcome title now says the task lives in another worktree instead of "cancelled first". |
| `.../components/board/task-card.component.spec.ts` | New top-level describe `TaskCardComponent — sibling worktree markers` (7 tests). |

No other files were touched. `git diff --stat` also lists backend/shared files from earlier batches (B1/B2/B3). I did not make those changes and left them as they were.

## Acceptance → test names

| Criterion | Test(s) |
|---|---|
| 0f.1 sibling-only task shows a row with worktree path + branch | store: `0f.1: puts a sibling row in its status column with its worktree`, `reads a payload without siblings (older host) as no siblings`, `drops a sibling row that has no usable worktree path`; card: `0f.1: a sibling row shows its branch with the worktree path and routing in its accessible name`, `0f.1: a detached sibling worktree is named by its folder` |
| 0f.2 one row (open copy) + sibling-copy indicator saying where | store: `0f.2: keeps the open row when a sibling repeats its id, with its siblingCopies`; card: `0f.2: an open row with one sibling copy says "also in 1 worktree" and names it`, `0f.2: several copies are counted and every one is listed`, `renders no worktree row for an ordinary open-root card` |
| 0f.3 open / edit / status act on the sibling worktree | store: `0f.3: opens a sibling row from its worktree`, `0f.3: a sibling row status change sends the worktree root` (plan :754), `0f.3: an open row status change still sends the open root`, `0f.3: the open sibling task re-reads from its worktree after a write even when the refetched board lost its row`, `0f.3: opens a sibling artifact under the worktree path`; card: `0f.3: the status menu on a sibling card keeps all items and emits the change` |
| Sibling identity kept until refetch | store: `keeps a sibling row that an open-root delta reports missing`, `keeps siblingCopies on an open row a delta re-reads without them`, `a full refetch replaces the sibling facts` |
| Bulk actions skip sibling rows ("not attempted") | store: `writes only open rows and reports sibling rows as not attempted`, `issues no bulk write when only sibling rows are selected`; card: `bulk skip: a sibling card left by a bulk run says "not attempted" and why` |

## Verification

| Command | Result |
|---|---|
| `npx jest --config libs/frontend/tasks-ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/tasks-ui/src/lib/services/tasks-store.service.spec.ts libs/frontend/tasks-ui/src/lib/components/board/task-card.component.spec.ts` | PASS 2/2 suites, 319/319 tests (22 new). Earlier runs failed: (1) my card block was nested in a describe whose `render` has a different signature, so I moved it to its own top-level describe; (2) after a PowerShell rewrite broke the spec's UTF-8, I restored the encoding; (3) a real bug: `taskWorktree(undefined)` crashed on a null `openWorktree`, now fixed. All three were green on the final run. |
| `npx tsc --noEmit --project libs/frontend/tasks-ui/tsconfig.lib.json` (NODE_OPTIONS=--max-old-space-size=6144) | exit 0 |
| `npx eslint <4 changed files>` | 0 errors, 2 warnings. Both are `max-lines` and both files were already over 700 lines (card 1073, store 1676 counted). |
| `npx prettier --check <4 files>` → `--write` on 2 | formatted; jest re-run afterwards |

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Skipped sibling rows go into the existing `untouched` group (card badge "not attempted", stay selected) instead of a new outcome type | new outcome / reuse `untouched` | design-spec :166-167 "say so in the existing outcome badge ('not attempted')"; summary copy "never attempted… still selected" already fits | yes |
| Worktree badges go in their own `flex flex-wrap gap-1` row right under `<ptah-task-card-badges>`, not inside that component | edit badges component / row in card | `task-card-badges.component.ts` is outside the write set; the same classes keep the look | yes (could move into the meta row later) |
| Worktree badge title uses the absolute worktree path, not a relative one | relative / absolute | the card has no open-root input; the "also in" copy in the design-spec already uses `{path}` | yes |
| A detached-HEAD worktree (`branch: null`) is labelled by its folder name, and the title says "(detached HEAD)" | blank / folder name | `TaskWorktreeRef.branch: string \| null` | yes |
| Count uses `tabular-nums` only; no `num` class | add `num` / omit | no `num` utility exists in the renderer (only in `apps/ptah-electron/src/assets/preparing-workspace.css`) | yes |
| Sibling rows are validated at the board boundary (non-empty `worktree.path`, valid status), otherwise dropped | trust / validate | a row with no path would send its writes to the open root, which 0f.3 forbids; the store already validates (`withRelationArrays`, `readExcludedFolders`) | yes |
| A sibling id the open root already holds is dropped from `siblings` | keep both / open wins | 0f.2 "one row (the open-root copy)"; the host already de-dupes, this is defence in depth | yes |
| The open task keeps its worktree (`openWorktree`) when a refetched board lacks its row; a board row always wins | board-only / board + open fallback | the B2 write result carries `worktree` "to keep sibling identity until the board refetch" (B1/B2 Decisions) | yes |
| A delta that re-reads a sibling folder from the open root turns the row into an open row and lists the worktree in `siblingCopies` | drop copy / keep copy | the worktree still holds its folder; the next full fetch puts the host's answer back | yes |
| A bulk run with only sibling rows selected still writes a summary and does its one board reload | skip reload / keep the single-reload rule | `reconcileAfterBulk` also covers missed pushes; that contract is unchanged | yes |

## Open items

- The bulk summary panel (`task-bulk-summary.component.ts`, outside the write set) shows skipped sibling rows under "N task(s) were never attempted…" without giving the worktree reason. The card badge's title does give it. A follow-up could add a reason to `BulkUntouched` and a sentence in the summary.
- Visual check in Electron (sibling card, "also in" badge, the not-attempted badge on a sibling card, truncation at the 240px lane) is still to do. Screenshots are left to the coordinator, as briefed.
- Bulk-bar counts (`selectionCount`, the confirm threshold) still count sibling rows that are selected. The summary separates them (`requested` vs `attempted`).
