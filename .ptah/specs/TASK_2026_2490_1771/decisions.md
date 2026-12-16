# Decisions

## D1 rule: "linked to the task", not "differs from main"

Chosen rule: a sibling copy is shown only when a session linked to the task runs
in that worktree. Copies in worktrees with no such session are hidden.

Why, from evidence in the code:

- **The linked relation already exists and is already on the board.**
  `TaskLinkedSession` is fetched per task for the whole board by
  `TaskSessionLinksService` (`libs/frontend/tasks-ui/src/lib/services/task-session-links.service.ts`
  via `session:listForTasks`), and the organization record carries
  `SessionOrganizationSummary.worktreePath`
  (`libs/shared/src/lib/types/session-organization.types.ts:213`).
  `TaskLinkResolver` already treats a link's own worktree as the primary copy
  and reports the others (`libs/backend/task-specs/src/lib/task-link-resolver.ts:356-364`).
  The rule therefore needs one extra field on an existing payload, not a new scan.
- **The differs rule has no mechanism and would be expensive.**
  `SiblingTaskReader` only probes folder names for tasks the open root holds
  (`libs/backend/task-specs/src/lib/sibling-task-reader.ts:147-204`); it reads a
  copy's carrier only for sibling-only rows. Comparing status or content would
  read `task.md` for every copy of every open task on every board load (the
  review saw 480 tasks across 9 worktrees), which contradicts the deliberate
  read-avoidance in that reader. A git-based comparison would add processes to
  `describeWorktrees`, which link resolution and board invalidation also call;
  the previous follow-up (TASK_2026_2434, finding R2-4) already had to reduce
  forced worktree scans because of their cost.
- **Meaning:** a copy in an unlinked worktree is just `main`'s committed folder
  checked out elsewhere. A copy in the worktree of a session linked to the task
  is the actionable one, so the badge keeps its signal instead of decorating
  almost every card.

Implementation: `worktreePath` on `TaskLinkedSession`, filled from the stored
organization row in `session:listForTasks`; the badge intersects the copies
with those paths (normalised by the existing `normalizeRootKey`).

## D5: already fixed on main

The Codex drawer heading now reads `Used by`
(`libs/frontend/chat/src/lib/settings/providers/connection-drawer/overview-tab.component.ts:246`)
and is pinned by `overview-tab.component.spec.ts:588`. Commit 6aceba2e68
("fix(chat,webview-e2e-harness): fix the visual review and ci findings") changed
`Used by in workspace` to `Used by`; it is an ancestor of this branch. No code
change here.

## D3: aria-disabled with focus kept

`TaskDetailHeaderComponent.onStart` already refuses a sibling start
(`task-detail-header.component.ts:298-301`), so `aria-disabled="true"` keeps the
same no-op semantics while the button stays in the Tab order and its
`aria-describedby` reason is announced. `ptah-button.css:375-395` styles
`[aria-disabled='true']` exactly like `[disabled]`, so the visual state does not
change.

## Visual check

Electron e2e harness (real Electron window, mocked RPC, Playwright) under the
verify lock. The Tasks board scenario ran first
(`node scripts/verify.mjs --exec --task visual-tasks-board -- npx nx run ptah-electron-e2e:e2e -- --grep "Tasks list layout"`,
PASS), then a scratch spec (not committed) rendered the changed states in both
themes (anubis dark / anubis-light):

- Kanban: a task with 3 copies and 1 linked session shows "also in 1 worktree";
  a task with all 3 copies linked shows "also in 3 worktrees" (the old
  always-shown count), so the two states are directly comparable.
- Detail header for a sibling task: Start keeps focus
  (`aria-disabled="true"`, native `disabled` false) and the reason names the
  long branch.

Screenshots (local, gitignored) are in `screenshots/` of this task folder. The
webview was a dev build, so `setTheme` drove the real `ThemeService`.

