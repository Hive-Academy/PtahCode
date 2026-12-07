# Design Spec Review (Round 1) — TASK_2026_2412_64ac (Gate 1.7)

Re-reviewed `design-spec.md` (with `## Revision log`), `prototype/index.html`, `prototype/assets/proto.css`, `prototype/README.md`, and re-captured screenshots in `prototype/screenshots/` against `design-spec-review.md` (7 findings) and `decisions.md` row 15.

> Note on host skills: `ui-ux-designer` and `angular-frontend-patterns` are not installed in this Antigravity CLI host's skill list; verification proceeded directly against the spec, live rendered prototype, and repository components.

## Verdict

**APPROVED** — All three Serious findings, both Moderate findings, Minor Finding 7, and the Orchestrator row 15 hygiene-branch delivery fix are resolved and verified in live dark and light renders; no new Blocking or Serious issues were introduced.

## Finding status

| # | Severity | Finding summary | Status | Evidence (spec / prototype / render) |
|---|---|---|---|---|
| 1 | Serious | `Merged on main` defaulted to selected (violating 0e.11 / U1) | **Resolved** | `design-spec.md:57-67, 283` specifies default selection driven by plan row `defaultSelected` (`true` only for `repair`/`adopt`, `false` for all three retirement groups) and adds `"Not selected by default."` to all retirement group hints. `prototype/index.html:78-79` initializes `selected = new Set(defaultIds())` (only the 4 `Fix task files` rows). Verified live: default open selects `4 of 10` (`Fix task files` 4/4; `Merged on main` 0/2; `Replaced by another task` 0/3; `Work already complete` 0/1; X1 `1 task(s)`). |
| 2 | Serious | K1 lane width targeted inner `<section>` instead of `<ptah-task-column>` host | **Resolved** | `design-spec.md:31-33, 169-179, 257, 287, 304` marks K1 as shipped in P6 / PR #1692 (`TASK_2026_2413_6a32`) via `<ptah-task-column>` host-element sizing (`hostClass()` expanded `min-w-[220px] flex-1 basis-0`, collapsed `flex-none`, no further work here). `prototype/index.html:214-216` and `prototype/assets/proto.css:71-75` wrap each lane in `.col-host` as the flex item; live render check at 1440 px measured `5 × 252 px + 58 px` rail (`1408 / 1408 px`, zero horizontal scroll). |
| 3 | Serious | Reusing `TaskSweepDialogComponent` button-only focus trap leaked focus on checkboxes | **Resolved** | `design-spec.md:98-117, 236, 283, 289` explicitly forbids reusing the sweep dialog's button-only `FOCUSABLE`, defines `button:not([disabled]), input:not([disabled]), [href], summary, [tabindex]:not([tabindex="-1"])`, places initial focus on the first group checkbox (else first enabled button), traps visible elements on Tab/Shift+Tab, and keeps Escape closing in every phase. `prototype/index.html:272-280` implements `DIALOG_FOCUSABLE` and wrap logic; verified live via keyboard dispatch (see Render check). |
| 4 | Moderate | Candidate row `<label>` conflicted with nested `superseded_by` `<button>` | **Resolved** | `design-spec.md:69, 236-238` specifies candidate rows are `<div>` (not `<label>`) with the 20 px checkbox in an `h-6 w-6` (24 px SC 2.5.8) cell. Verified in `prototype/index.html:95-105, 116-123` and live DOM (`tagName === "DIV"` on all 10 candidate rows). |
| 5 | Moderate | No expandable preview of exact proposed `task.md` text for 0c repairs/adoptions | **Resolved** | `design-spec.md:77-80, 283, 308` adds a collapsed native `<details>` (`<summary>` `"Preview task.md"`, `min-h-6`, `▸`/`▾` chevron, focus ring) rendering verbatim `proposedText: string \| null` on repair/adoption rows only. Verified in `prototype/index.html:54-57, 122`, `proto.css:51-57`, and live DOM (starts collapsed, 24 px summary height, expands to full frontmatter/body text). |
| 6 | Minor | Two saved screenshots predated prototype micro-fixes | **Partially resolved** *(acceptable, Minor)* | `prototype/screenshots/dark-doctor-partial-failure.png` was re-captured and verified visually (shows post-apply lead and hygiene-branch delivery notice); `dark-doctor-partial-wide.png` and `light-doctor-partial-wide.png` were also re-captured. `dark-filter-archived-board-wide.png` and 4 older doctor captures (`dark-doctor-partial-narrow.jpg`, `dark-doctor-loading.jpg`, `dark-doctor-applying.jpg`, `light-doctor-empty.jpg`) were left un-recaptured due to capture budget, and `light-doctor-partial-wide.png` predates the `▸` chevron CSS; both `design-spec.md:324` and `prototype/README.md:50-55` explicitly disclose the stale captures and point to the live prototype (where all fixes are verified). |
| 7 | Minor | Focus-ring tuple, Manage `<summary>` label, pluralization/zero-worktree copy, prototype `Clear` button | **Resolved** | Focus ring: `design-spec.md:234` uses full `focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content`. Manage label: `design-spec.md:47-49, 288` adds `"review stale tasks"`. Pluralization / edge cases: `design-spec.md:159` lists all siblings when `n > 1`; `design-spec.md:192-194` separates `n ≥ 1`, `n = 0`, and `git worktree list` failed (never falsely claiming worktrees were searched). Prototype `Clear` button (`prototype/index.html:227, 269`): verified live — enabled when `Show archived` is checked and resets it on click. |

## Orchestrator fix check

Checked `decisions.md` row 15 (batch edits committed on a hygiene branch in its own worktree, never left dirty in the main checkout) across copy, result states, and handoff contract: **Resolved**.

- **Lead, Applying, and X1 copy** (`design-spec.md:54, 83, 93`, `prototype/index.html:134, 169`):
  - Pre-apply lead states `"Nothing changes until you apply. Changes are then committed on a new branch {targetBranch} in its own worktree, for you to review before it reaches main. Your main checkout is not edited. No folder is deleted or moved."` Applying/result switches cleanly to `"Changes are committed on a new branch {targetBranch}…"`. No leftover "left uncommitted" / main-checkout wording remains in `design-spec.md` or `prototype/index.html`.
  - X1 notice reflects the branch-merge model (`"Close-out stays paused for these tasks when the branch merges, and merged worktrees are not removed. Until you merge, Undo this batch discards the commit."`).
- **Result states (`Success` and `Partial failure`)** (`design-spec.md:94-95`, `prototype/index.html:146-162`):
  - Both states render a `GitBranch` delivery notice box handling both `deliveredAs: 'commit'` (`"Committed on branch {targetBranch} · commit {sha}"`, ghost action **View changes**) and `deliveredAs: 'pr'` (`"Pull request #{n} opened on branch {targetBranch} · commit {sha}"`, ghost action **Open pull request #{n}**), with muted subline `"Written in {targetWorktree}. Your main checkout has no uncommitted changes. The board shows these changes after the branch merges into main."`
  - Post-apply X1 and archived-visibility notices consistently reflect `"after the merge"`.
  - Verified in live prototype: `success` renders the PR form (`Pull request #1701 opened…`, **Open pull request #1701**) and `partial-failure` renders the commit form (`Committed on branch…`, **View changes**).
- **Handoff contract** (`design-spec.md:283`, `§8 Q4 :266-267`):
  - Plan adds `targetBranch: string` and `targetWorktree: string` (retaining `targetRoot` for the specs root inside the hygiene worktree).
  - Result adds `deliveredAs: 'commit' | 'pr'`, `commitSha`, `prNumber: number | null`, `prUrl: string | null`; outputs include `doctorBatchViewChanges` and `doctorBatchUndo`.
  - Delivery mechanism details (worktree lifecycle, commit vs PR, cleanup) are cleanly scoped to architecture (`§8 Q4`).

## Render check

Opened `file:///C:/projects/PtahCode/.claude-worktrees/task-staleness-phase0/.ptah/specs/TASK_2026_2412_64ac/prototype/index.html` in headless Chromium (`ptah_browser_navigate`, `1440×900`, `ptah_browser_evaluate`, `ptah_browser_screenshot`):

1. **Default state (`?surface=doctor`, `state=populated`) — Dark (`anubis`)**:
   - Captured and visually inspected PNG screenshot: zero horizontal overflow (`dlg` box `768×683 px`), crisp legibility, `▸ Preview task.md` chevron on all 4 repair/adoption rows, hygiene-branch lead copy, X1 notice, footer `4 of 10 selected`, primary `Apply 4 change(s)`.
   - Confirmed only **Fix task files** rows (`TASK_2026_1179_d13`, `TASK_2026_MCP_AUTH_REJECT`, `TASK_2026_893_6b26`, `mcp-handshake-fixes`) are preselected (`4 of 4`); **Merged on main** (`0 of 2`), **Replaced by another task** (`0 of 3`), and **Work already complete** (`0 of 1`) are all unselected.
2. **Default state (`?theme=light`) — Light (`anubis-light`)**:
   - Captured and visually inspected PNG screenshot: matching layout, clean contrast on surface-1/surface-2, checkboxes, badges, and primary button.
3. **Focus trap (Tab / Shift+Tab via `ptah_browser_evaluate`)**:
   - Querying `DIALOG_FOCUSABLE` on visible elements inside `.dlg` returned **23 focusables**: 14 checkboxes (4 group + 10 row), 4 `<summary>` previews, and 5 buttons (3 `superseded_by` links + Cancel + Apply).
   - `Tab` from outside `.dlg` moved focus to `input[type=checkbox][data-group=repair]` (`"Select all task-file repairs"`).
   - `Shift+Tab` from the first focusable prevented default and wrapped to `button` `"Apply 4 change(s)"`.
   - `Tab` from the last focusable prevented default and wrapped back to `input[type=checkbox][data-group=repair]`.
4. **Additional spot checks in live DOM**:
   - `doctor` `success` and `partial-failure` states render the PR (`#1701`) and commit (`a1b2c3d`) delivery notices and buttons cleanly.
   - `filter` `archived-shown` enables `Clear`, and clicking `Clear` unchecks `Show archived` and re-disables `Clear`.
   - `board` `k1-wide` sizes `.col-host` flex items at `5 × 252 px + 58 px` (`1408 / 1408 px`, `hasHorizontalScroll: false`).

## New findings

None. No Blocking or Serious issues were introduced by the revision.
