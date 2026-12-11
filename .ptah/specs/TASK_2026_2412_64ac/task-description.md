# Requirements - TASK_2026_2412_64ac

## Context

The task registry (`.ptah/specs`, git-tracked, about 4,470 files on 2026-12-06) has accumulated stale open work. The audit
(`TASK_2026_2411_9a3b/research-stale-audit.md` §2.2, §3.1) found 90 `in_review`/`in_progress` carriers
whose ID is cited by implementation commits on `main` (merged-but-not-done), 25 indeterminate, 96 with no
evidence, and roughly 67 superseded backlog tasks (CI ~40-95). Causes (audit §4.5): the PR reconciler only
sees `in_progress|in_review|done` tasks with a session link carrying `worktreePath` + `branch`
(`task-pr-reconcile-scan.ts:93-107`, defect D3); the merged-set behind the `done` overlay
(`task-status-overlay.ts:8-12`) is per-machine SQLite (`sqlite-task-end.store.ts:279-283`); backlog has no
retirement path; the audit's §1.3 table lists 10 non-canonical carriers. Re-checked in this worktree
(first bytes and `status:` line of each §1.3 `task.md`): 9 fail `frontmatterValid` today — 8 have no
frontmatter at all (one of them, `TASK_2026_1179_d13`, also starts with a BOM; `TASK_2026_MCP_AUTH_REJECT`
carries `status: in-review` only in its body) and `TASK_2026_893_6b26` has `status: completed`. The tenth,
`TASK_2026_314`, starts with a BOM but parses, because `parseTaskFile` strips a leading BOM
(`task-frontmatter.ts:246-248`).

The UI drifts too: the renderer ignores `folderNames` in `tasks:changed` and refetches the whole board
(`tasks-store.service.ts:2622-2642`, D10); `claim` is not indexed and excluded names are lost on restart
(D11); tasks in sibling worktrees never appear on the board (D1); a tool call without `worktreePath` writes
into the open workspace root even when its session is linked to a different worktree
(`tasks-namespace.builder.ts:922-926`, `:1189-1198`, D15). D8 (pushes dropped during a bulk run) needs no
work: `handleMessage` drops them and sets `missedPush` (`tasks-store.service.ts:1188-1191`), the run's
`reconcileAfterBulk` always awaits a full `loadBoard()` (`:2202-2214`) and uses `missedPush` only to refresh
the open detail (`:2216-2228`), and a surface that mounts fetches the board itself. The chat session
inspector's TASK section reports "Task folder not found" for tasks that live in their worktree (S1, §0f),
and the Kanban columns have fixed widths that leave the board partly empty (K1, §K1).

The user accepted all report recommendations on 2026-12-06 (U1-U10, `context.md`). This task is roadmap
phase 0: provider-free fixes. The constraint that shapes it: carriers are never rewritten for merge state
(U3, `TASK_2026_959_daca`), and nothing is deleted (U9).

## Classification

- Type: FEATURE. New behaviour (git-ID reconcile, retirement, sibling rows), not only defect repair.
- Estimate: L as a whole (six sub-scopes across `task-specs`, `task-end-hook`, `skill-synthesis`,
  `tasks-ui`, shared types, Electron wiring); each sub-scope alone is S or M (report roadmap rows 0a-0f).
- Priority: not defined here.
- Child P6 (K1) is a BUGFIX of estimate S: one layout defect in the board column component.

## Goals and non-goals

Goals:

1. Staleness: merged work shows as `done` on every clone; superseded backlog can be retired in reviewed batches.
2. Cross-worktree drift: tasks in sibling worktrees are visible; tools cannot silently write to the wrong checkout.
3. UI freshness: the board reflects changes by row, not by full refetch; the session inspector resolves
   tasks that live in a worktree; the Kanban board uses its full width.

Non-goals (out of scope):

- `TaskSource` port, any provider connector, tracker overlay store, `external:` frontmatter field
  (roadmap phases 1-4, U4/U5/U6/U8/U10).
- Folder deletion of any kind, including sweep extension to backlog (U9; audit option E).
- Writing `status: done` (or any merge-derived status) into carriers (U3; reverses `TASK_2026_959_daca`).
- A new `superseded` status enum value (U7 picks relation + `cancelled` + guard first).
- Moving folders into an archive directory (U2/H: archive by in-carrier tag only in this phase).
- Cross-worktree merged index B2 and instant cross-worktree sync (roadmap phase 5).
- Allocator change for duplicate sequence numbers (D7): sibling rows make it visible; fixing it is a separate task.
- VS Code host parity: Electron first; VS Code must keep compiling and must not regress.

## Requirements

### 0a. UI and index hygiene (fixes D10, D11, D3 visibility)

Requirement: the Electron board updates by changed row and keeps index facts across restarts.

1. When a `tasks:changed` push names `folderNames`, the renderer shall refresh only those rows and shall
   not issue a full `tasks:board` request (checkable by RPC spy in a store spec).
2. When a `tasks:changed` push has no `folderNames`, or names more folders than a threshold the architect
   sets, the renderer shall fall back to one full board fetch.
3. When a named folder no longer exists, the renderer shall remove its row; when it is new, add it.
4. Withdrawn in revision 1. The behaviour it asked for already exists (see Context, D8), and no residual
   gap was found. The number is kept so that 0a.5-0a.7 keep their references. Regression guard only: the
   delta refresh of 0a.1-0a.3 shall keep today's bulk-run handling — a push during a bulk run sets
   `missedPush` and triggers no row or board fetch until `reconcileAfterBulk` runs (existing store spec
   stays green).
5. When a carrier has a `claim` value, `list`/`getDetail` shall return it after an incremental update,
   after a full reindex, and after an app restart.
6. When the app restarts without a full scan, the excluded-folders drawer shall list the same folder names
   and reasons it listed before the restart.
7. When the PR reconcile scan skips tasks, the counts per reason (`invalid-frontmatter`,
   `ineligible-status`, `no-session-link`, `no-branch`) shall be visible to the user in the tasks UI,
   with the time of the last scan.

### 0b. ID-based git reconcile, read-only report (fixes D3, audit §2, §4.2)

Requirement: the host finds merged work by task ID in `main`'s commit history, without `gh` and without a
session link, and reports it without writing anything.

1. When the reconcile report runs, it shall classify every non-terminal task (`backlog`, `in_progress`,
   `in_review`, `blocked`) as `merged` (≥1 implementation commit cites the ID), `indeterminate` (only
   status-sync/docs commits cite it) or `no-evidence`, using the audit's classification rules (§2.1).
   The architect shall copy the status-sync/docs vs implementation subject patterns from
   `research-stale-audit.md` §2.1 into `implementation-plan.md`, because that document is not yet on `main`.
2. ID matching shall be case-insensitive with a right-boundary check: `TASK_2026_1161` shall not match
   commits citing `TASK_2026_1161_9efb`.
3. Each `merged`/`indeterminate` entry shall list the evidence: commit short hash, date, subject.
4. The base branch shall be the repository's configured default branch, not a hard-coded `main` (D4).
5. When `gh` is missing or unauthenticated, the report shall still complete (git-only).
6. When git is unavailable or the root is not a repository, the report shall return a typed error and no
   partial result shown as complete.
7. Running the report shall create no file changes: `git status` is identical before and after, and no
   close-out run is created.
8. On this repository, the report's `merged` count for the audit population shall be reproducible
   (fixture-based test with known commits; the live 90/25/96 figures are a manual cross-check only).

### 0c. Doctor normalize and adopt, previewed batch (audit §1.3, option F)

Requirement: the doctor repairs every carrier its plan flags as non-canonical (today the audit §1.3 set:
10 folders, 9 of which fail `frontmatterValid`; see Context) and proposes adoptions for carrier-less
folders, as one previewed, confirmed, reversible batch.

1. When the doctor plans, it shall list each non-canonical carrier with its defect and the exact proposed
   carrier text (BOM stripped; `in-review` → `in_review`; `completed` → `done`; body `**Status:**` lifted
   into frontmatter; missing status → `backlog` marked `status_inferred`).
2. When the doctor plans adoptions, each proposed carrier shall show the inferred status and the evidence
   for it; inferred statuses shall be marked `status_inferred`.
3. When the user has not confirmed, no file shall change.
4. When the user confirms all or a selected subset, only the selected folders shall change, and the batch
   shall be revertible through the existing doctor journal (`task-doctor.service.ts:189-205`).
5. Folder names shall never be renamed, including non-`TASK_` names such as `mcp-handshake-fixes`.
6. After apply, every repaired carrier shall pass `frontmatterValid`.
7. The batch shall obey the bulk-safety rule (requirement X1).

### 0d. Portable git-derived merged evidence (option G; fixes D2 per-machine gap, audit §4.1)

Requirement: merged state is derived from git, so any clone or worktree at the same `main` commit shows the
same `done` tasks, without carrier edits and without a new tracked file on main.

1. When a task has `merged` evidence from 0b, the board, `ptah_task_get` and `ptah_task_list` shall show
   its effective status as `done` on any machine, including one with an empty close-out store.
2. Two clones at the same default-branch commit shall compute the same merged set (deterministic test on a
   fixture repository).
3. The carrier `task.md` shall be byte-identical before and after (U3); `git status` shall show no change.
4. `indeterminate` and `no-evidence` tasks shall not be shown as `done` by this mechanism.
5. The effective-status mapping shall keep today's scope (`in_progress`/`in_review` → `done`) unless the
   architect documents a reason to widen it; backlog remains handled by 0e.
6. Git-derived evidence shall not make any folder eligible for the retention sweep that is not eligible
   today (D12; U9).
7. Harvest shall treat git-derived merged evidence like a close-out merged record, or not at all; the
   architect states which, and a test proves the chosen behaviour.
8. When git history cannot be read, the overlay shall fall back to today's close-out-store set and the UI
   shall not show an error row per task.

### 0e. Retirement queue (U1, U2, U7, U9; audit §3, §5)

Requirement: the doctor proposes retirement candidates; the user confirms batches; retired tasks carry
`superseded_by`, status `cancelled`, an archive tag, and never produce false harvest failures.

1. When the queue is built, candidates shall come from 0b `merged` evidence on backlog tasks, the doctor's
   `status_contradicted_by_artifacts` finding, and age (age only orders the queue; it never retires).
2. Each candidate shall show its reason, evidence, and the proposed `superseded_by` target if one exists.
3. When the user has not confirmed, no carrier shall change. Confirmation is per batch with per-item
   deselection.
4. When a batch is confirmed, each selected carrier shall get `status: cancelled`, a `superseded_by`
   relation (optional when there is no successor) and the archive tag; no other field except the
   writer's automatic `updated` timestamp (`task-writer.service.ts:1323-1326`), and no body text, shall
   change.
5. When `superseded_by` names a task that does not exist, the doctor shall report it the same way it
   reports `dangling_relation` today.
6. When the spec harvester processes a task carrying `superseded_by` or the retirement mark, it shall not
   call `reconcileTaskEvents` with `succeeded: false` and shall not write a `failed` grade
   (today `spec-harvester.service.ts:363` maps `cancelled` → `failed`). A task cancelled without the
   mark keeps today's behaviour.
7. Archived tasks shall stay in place under `.ptah/specs/<ID>/`, shall not appear in the excluded-folders
   list, and shall be hidden from the default board view with a filter to show them.
8. Relations (`relates_to`, `duplicates`, `depends_on`, `parent`) pointing at an archived task shall not
   raise any `dangling_*` finding.
9. Unarchive and unretire shall be possible per task and restore the prior status (journal or explicit
   action).
10. No folder shall be deleted or moved by any 0e action (U9).
11. 0e applies to merged-but-not-done carriers only as an opt-in batch; U1 keeps the overlay as the default.
12. The batch shall obey requirement X1.

### 0f. Sibling-worktree visibility and default-root guard (fixes D1, D15; B3)

Requirement: the board shows tasks that exist only in sibling git worktrees, and task tools cannot write
into the wrong checkout.

1. When a sibling worktree of the open repository holds a task folder the open root does not, the board
   shall show a row for it with the worktree path and branch.
2. When the same task ID exists in the open root and a sibling, the board shall show one row (the
   open-root copy) with an indicator that a sibling copy exists and where.
3. Open, edit and status actions on a sibling row shall act on the sibling worktree's folder (routed by
   `worktreePath`), never on the open root.
4. A sibling row shall reflect a change in its worktree within the existing visibility cache TTL (60 s).
5. When a sibling worktree is removed, its rows shall disappear on the next refresh, without errors.
6. Sibling rows shall not be fed into the PR reconciler, sweep, or retirement batches of the open root.
7. When a task tool creates or writes a task without `worktreePath` from a session linked to a different
   worktree than the open root, the tool shall refuse with an error naming that worktree (D15).

#### 0f-S1. Session inspector resolves worktree tasks (user-reported, decision 8)

Requirement: the chat view's session inspector (TASK section) shows a linked task's title, status and
documents when the task folder exists in the session's worktree, and reports "Task folder not found" only
when the folder exists nowhere.

Today `withMissingTasks` (`session-organization-rpc.handlers.ts:380-409`) computes `missing` from
`taskIndex.list(<session workspaceRoot>)`, the main-checkout index, while a task lives only in its
worktree until merge. The inspector's reads in `session-task-reader.ts` — `tasks:getDigest` (`:420-423`),
`tasks:getArtifact` / `tasks:readFolderMarkdown` (`:287-291`, `:319-333`) and `tasks:listFolderEntries`
(`:481-486`) — also pass the link's `workspaceRoot`. The session summary already carries the session's
`worktreePath` and `branch` (`session-organization.types.ts:130-131`). It reads correctly only when the
folder also exists in the main checkout (for example after merge).

1. When a session's linked task folder exists in the session's `worktreePath`, but not in the main
   checkout, the inspector shall show its title, status and document list, and `missing` shall be false.
2. When the session has no `worktreePath`, or the folder is not in it, but the folder exists in another
   registered worktree of the same repository (`git worktree list`), the inspector shall resolve it from
   that worktree.
3. Opening or previewing a document from the TASK section shall read the file from the same root that
   resolved the digest.
4. `missing` shall be true only when the folder exists in none of: the session's worktree, any registered
   worktree of the repository, the main checkout.
5. When the task's PR has merged and its worktree has been removed, the inspector shall resolve the task
   from the main checkout, with no "not found" state and no error.
6. When `git worktree list` fails, the inspector shall fall back to today's main-root lookup and shall not
   mark a task missing because of that failure alone.
7. Each of criteria 1, 2, 4, 5 and 6 shall have a test (backend handler spec and/or renderer reader spec).

### K1. Kanban columns use the board width (BUGFIX, user-reported, decision 9)

Requirement: the Tasks Kanban board spreads its expanded columns across the available width, so the board
has no large empty area and card titles have room.

Today each expanded column has a fixed width, `w-[242px]` and `min-[1100px]:w-[220px]`
(`task-column.component.ts:67`, asserted in `task-column.component.spec.ts:229-230`); the collapsed rail is
`w-[58px]` (`:43`, spec `:239`). With six columns about a third of the board stays empty (user screenshot).

1. When the board is wider than the sum of the columns' minimum widths, the expanded columns shall share
   the available width (collapsed rails excluded) and the board shall have no horizontal scrollbar.
2. When the board is narrower than that sum, the columns shall keep a minimum width the designer or
   implementer states, and the lanes container shall scroll horizontally.
3. Each card shall fill the width of its column, so a wider column shows more of the title before
   truncation.
4. A collapsed column shall stay a narrow rail of today's width (58 px) and shall not grow.
5. The list view (`task-list.component.ts`) shall look and behave as before.
6. The specs that assert fixed widths (`task-column.component.spec.ts:229-230`) shall be updated to assert
   the new behaviour, and the rail assertion (`:239`) shall still pass.
7. Before/after Electron screenshots of the board, in dark and light themes, at one wide and one narrow
   window width, shall be attached to the PR.

### X1. Bulk safety (cross-cutting; risk R1)

1. Before any bulk apply (0c, 0e), the preview shall state how many tasks change status into a terminal
   state and how many close-out runs that would start.
2. When the batch applies, it shall not start more close-out runs than `queueCap`; the chosen mechanism
   (hook suppression recorded as `noRunReason`, or chunking under `queueCap`) shall be tested.
3. `autoRemoveMergedWorktreeAndBranch` shall not be triggered by a bulk apply.
4. A failed item shall not abort the batch silently: the result lists applied, skipped and failed items.

## Non-functional requirements

- Compatibility: Electron first (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`); VS Code host
  must compile. Renderer template changes require `typecheck-templates`.
- Safety: every bulk action is previewed and user-confirmed; nothing deletes or moves folders; carriers
  are never rewritten for merge state.
- Git hygiene: read-only reports (0b, 0d) leave `git status` unchanged; confirmed edits (0c, 0e) write only
  to the root shown in the preview.

## UI impact

Phase 0 adds UI. Minimal-surface option, recommended:

| Surface | Sub | New or existing host |
|---|---|---|
| Reconciler skip counters | 0a | Existing: excluded-folders drawer in `task-maintenance-dialog.component.ts` (Manage menu) |
| Retirement queue preview/confirm | 0e | New panel inside `ptah-task-maintenance-dialog`, following the sweep dialog pattern (preview list, confirm button) |
| Normalize/adopt preview | 0c | Same retirement-style panel (one "Doctor batch" view, two sections) |
| Git reconcile report | 0b | No new view: its results feed the retirement panel and the overlay; raw report via MCP/RPC |
| Archived filter | 0e | Existing board filter bar: one "Show archived" toggle |
| Sibling-worktree rows | 0f | Existing task card: one worktree badge + sibling indicator; no new view |
| Session inspector TASK section | 0f-S1 | Existing chat inspector; no visual change, only correct data |
| Kanban column widths | K1 | Existing board lanes; layout fix, no new surface |

Design gate 1.7 is needed for the maintenance-dialog panel (0c/0e) and the card badge (0f). K1 lands
before the gate so that the badge is designed on the corrected column layout.

## Suggested split

Recommendation: 6 PRs, each its own child task (`relatesTo: TASK_2026_2412_64ac`); this task stays the
phase-0 umbrella. Reason: L total across 6 projects is too large for one review; 0e carries the data risk
and should land on reviewed foundations.

| PR | Sub-scopes | Size | Depends on | Why grouped |
|---|---|---|---|---|
| P1 | 0a | S | none | Renderer/index only, low risk, fast feedback |
| P2 | 0b + 0d | M | none | Same git-evidence derivation; both read-only on files |
| P3 | 0c + X1 | S-M | none | First bulk writer; establishes the bulk-safety mechanism |
| P4 | 0e | M | P2, P3 | Uses 0b evidence and the X1 mechanism; needs design gate |
| P5 | 0f + 0f-S1 | M | none | Independent; S1 is user-reported and P5 may land first |
| P6 | K1 (BUGFIX) | S | none | User-reported layout bug; lands before design gate 1.7 |

Order and shared files:

- P6 lands first or early, and before gate 1.7. It touches only `task-column.component.ts`,
  `task-column.component.spec.ts`, and if the lanes container needs it `task-board.component.ts` and its
  spec. It shall not touch `task-card.component.ts`, `tasks-store.service.ts` or the maintenance dialog.
- P5 has no dependencies and may land first. It touches `session-organization-rpc.handlers.ts`,
  `session-task-reader.ts` (S1), the task index / sibling-row backend, `task-card.component.ts` (badge),
  and `tasks-store.service.ts` (sibling rows). Its board-file changes are disjoint from P6's; if P5 needs
  `task-board.component.ts`, it starts after P6 merges.
- P1 and P5 both touch `tasks-store.service.ts`: they run one after the other (P1 first unless P5 is
  ready sooner), not in parallel.
- P1 (0a.7 counters) and P4 (0e panel) both touch `task-maintenance-dialog.component.ts`; P4 already
  depends on P2 and P3 and lands after P1.
- P1 and P5 may each run in parallel with P2 and P3.

## Stakeholders

| Stakeholder | Need | How they judge it |
|---|---|---|
| User (board owner) | Open-task count reflects reality; safe cleanup | Merged tasks show `done`; retired tasks hidden; nothing lost |
| Agents / skills | Carrier contract unchanged | `task.md` schema and folder names stable; harvest still reads folders |
| Skill-synthesis harvest | Truthful grades | No `failed` grades from retired tasks |
| Other clones / worktrees | Same view of merged state | Identical `done` set at the same `main` commit |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| R1 bulk terminal flips flood close-out runs | HIGH | MEDIUM | X1 criteria; test with 3 tasks before a real batch (implementer) |
| False `merged` from cross-references in commit text | MEDIUM | MEDIUM | Right-boundary match, implementation-vs-status-sync split, evidence shown per task (0b) |
| Retirement poisons harvest grades | HIGH without guard | HIGH | 0e.6 guard lands in the same PR as the first retirement write |
| Archive tag hides a still-relevant task | MEDIUM | LOW | Per-item deselect, archived filter, unretire action (0e.9) |
| Retirement/adoption edits land on main checkout | MEDIUM | MEDIUM | Preview names target root; host never commits; user commits via PR |
| git-log scan cost on 13k+ commits | MEDIUM | LOW | Architect bounds it (cache by HEAD); not a numeric gate |

| Wider columns re-truncate or reflow card content badly in narrow windows (K1) | MEDIUM | LOW | Minimum width + horizontal scroll (K1.2); narrow-window screenshots in both themes (P6 implementer) |
| S1 worktree lookup reads a worktree of another repository or a stale removed path | LOW | MEDIUM | Resolve only from `git worktree list` of the session's repository; test removed-worktree fallback (0f-S1.5, P5 implementer) |

Dependencies: 0e needs 0b (evidence) and X1 (from 0c); 0d needs 0b's classifier; 0a, 0f (with S1) and K1
are independent.

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| Git evidence is derived at read time, not stored in a tracked file | tracked file on main / derived | Report Axis C G: "can be generated, not stored"; U3; CLAUDE.md main stays clean | yes |
| Retirement marks are `cancelled` + `superseded_by` + archive tag | new enum / relation + guard | U7; `spec-harvester.service.ts:363` | yes |
| Archive = in-carrier tag, no dot-dir move | tag / `.archive/` | Scanner skips only dot dirs (`task-scanner.service.ts:112-113`); moving breaks relations; U9 | yes |
| Host-UI maintenance actions edit the open root and leave changes uncommitted | require worktree / open root | Sweep precedent in the same dialog | yes |
| D15 guard refuses instead of auto-routing | refuse / auto-route / warn | Silent routing repeats D15's hidden-root problem | yes |
| D7 allocator fix is out of scope | include / defer | Roadmap 0f lists D7 but B3 only surfaces it | yes |
| Split into P1-P6 child tasks | one PR / split | Size L, 6 projects, R1 data risk; K1 added as P6 (decision 9) | yes |
| S1 joins 0f/P5 rather than a separate PR | own PR / join P5 | Same root cause class as D1/D15 (main-root lookup for worktree tasks); decision 8 | yes |
| 0a.4 withdrawn, kept as a regression guard | keep / re-scope / withdraw | `reconcileAfterBulk` already reloads the board (`tasks-store.service.ts:2202-2214`) | yes |

## Open questions

- Should git-derived merged evidence feed harvest (0d.7)? Architect decides; test proves it.
- Threshold for delta vs full refresh (0a.2)? Architect sets it.

## Clarifications Needed

None. U1-U10 cover the user-reserved items for phase 0.

## Handoff

- Next specialist: software-architect (then ui-ux-designer for gate 1.7 on the 0c/0e panel and 0f badge).
- Why: the requirements are settled; the evidence mechanism, bulk-safety mechanism and archive tag shape are design questions.

## Revision log

Revision 1 (2026-12-06), from `task-description-review.md` (REVISE) and `decisions.md` rows 8-9.

| Finding / issue | Change |
|---|---|
| Review 1 (Serious): 0a.4 pins existing behaviour; D8 claim wrong | Context D8 sentence replaced with the verified flow (`tasks-store.service.ts:1188-1191`, `:2202-2214`, `:2216-2228`). 0a.4 withdrawn (number kept), restated as a regression guard on bulk-run push handling. D8 removed from the 0a heading, requirement line and Goal 3. No residual D8 gap found. |
| Review 2 (Moderate): "7 non-canonical carriers" wrong | Re-verified in this worktree by reading the first 3 bytes and the `status:` line of each §1.3 `task.md`: 10 folders, 9 fail `frontmatterValid` (8 no frontmatter, 1 `completed`); `TASK_2026_314` BOM carrier parses (`task-frontmatter.ts:246-248`). Context and the 0c requirement line updated; 0c made count-agnostic. |
| Review 3 (Minor): 0e.4 vs automatic `updated` stamp | 0e.4 now allows the writer's `updated` timestamp (`task-writer.service.ts:1323-1326`). |
| Review 4 (Minor): shared files between "parallel" PRs | Suggested split gains an "Order and shared files" list: P1 and P5 serialised on `tasks-store.service.ts`; P1 before P4 on the maintenance dialog; P5/P6 board files listed. |
| Review 5 (Minor): 0b.1 rules not self-contained | 0b.1 requires the architect to copy the §2.1 subject patterns into `implementation-plan.md`. Not copied here: the source is in an unmerged sibling worktree and the patterns are a design input. |
| Review 6 (Minor): D15 "main checkout" | Context now says "open workspace root" and cites `tasks-namespace.builder.ts:922-926`. |
| Review 7 (Minor): file count drift | Count marked approximate ("about 4,470 on 2026-12-06"; `git ls-files .ptah/specs` = 4469). |
| Issue S1 (decision 8): inspector "Task folder not found" | New 0f-S1 with 7 criteria; P5 = 0f + 0f-S1, no dependencies, may land first; UI impact row and risk added. |
| Issue K1 (decision 9): Kanban columns fixed width | New K1 section with 7 criteria; new P6 (BUGFIX, S, no dependencies, before gate 1.7); file list disjoint from P5; UI impact row, risk and classification note added. |
