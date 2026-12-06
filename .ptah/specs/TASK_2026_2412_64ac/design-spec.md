# Design spec - TASK_2026_2412_64ac (phase 0 UI)

Prototype: `prototype/index.html` (states, both themes, screenshots in `prototype/screenshots/`).
Design system: the existing Ptah system, authoritative and not re-derived: daisyUI 4 themes `anubis` (dark)
and `anubis-light` in `apps/ptah-extension-webview/tailwind.config.js:171-311`, surface tokens in
`apps/ptah-extension-webview/src/styles.css:167-183`, `--ptah-*` tokens in
`libs/frontend/ui/src/lib/tokens/ptah-tokens.css`, `ptahBadge` / `ptahButton` / `ptahCheckbox` from
`libs/frontend/ui`. No new token, colour or component family is introduced.

## 1. Audience and goals

The board owner, a developer who runs many agent tasks across worktrees. Goals per surface:

| Surface | Req | The user must be able to... |
|---|---|---|
| Review stale tasks dialog | 0c, 0e, X1 | see exactly which files change and why, deselect anything doubtful, and know no folder is deleted and no close-out flood starts |
| Skip counters | 0a.7 | learn why tasks were never checked for a merged PR |
| Show archived | 0e.7 | find retired tasks again |
| Worktree / merged badges | 0f, 0d | see that a card lives in another worktree (and which branch), and why a task shows Done |
| Inspector TASK section | 0f-S1 | see the task, and where it was read from, instead of a false "not found" |
| Board lanes | K1 | use the full board width |

## 2. Current-state evidence

- Sweep preview/confirm pattern: `libs/frontend/tasks-ui/src/lib/components/task-maintenance-dialog.component.ts:39-215`
  (modal `max-w-2xl bg-surface-2 border-surface-border rounded-box p-5`, table in `max-h-72 overflow-y-auto bg-surface-1`,
  ghost Cancel + count-named confirm, focus trap and Escape `:193-214`, focus return `:179-187`).
- Excluded drawer: same file `:251-310` (`ptah-native-drawer`, `widthClass="w-full max-w-xl"`, rows `rounded-box border bg-surface-2 px-3 py-2`).
- Manage menu: `task-board-header.component.ts:118-205` (items Reindex, Generate registry, Tidy finished…, Excluded folders).
- Filter bar: `filter/task-filter-bar.component.ts:369-380` ("Warnings only" `ptahCheckbox size="sm"` + `text-sm` label).
- Lanes: K1 shipped in PR #1692 (TASK_2026_2413_6a32): `board/task-column.component.ts` `host: { '[class]': 'hostClass()' }`,
  `hostClass()` `:218-222` (expanded `min-w-[220px] flex-1 basis-0`, collapsed `flex-none`); board container
  `board/task-board.component.ts:70` (`flex h-full items-stretch gap-3 overflow-auto p-4`).
- Card meta row: `board/task-card.component.ts:390-493` (`ptahBadge size="xs" appearance="outline"`, icon `w-2.5 h-2.5`, `ptah-badge-text` for truncation, `max-w-[7rem]` executor). Parent crumb link pattern `:318-358`.
- Inspector TASK section: `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:243-251` (missing copy "Task folder not found"), title `:253-257`, meta row `:259-262` (`text-[11px] text-base-content-muted`).
- Badge tones: `libs/frontend/ui/src/lib/badge/badge.types.ts` (`neutral|accent|info|ok|warn|err`, `soft|outline`, `xs|sm`).

## 3. Surfaces: layout, hierarchy, components, tokens

Token sources used below: **[TW]** Tailwind class already used in the cited file; **[ST]** `styles.css:167-183`;
**[PT]** `ptah-tokens.css`; **[UI]** `libs/frontend/ui` directive.

### 3.1 Review stale tasks dialog (0c + 0e + X1)

Entry: new Manage menu item after "Tidy finished…": icon `ListChecks` (lucide), label **Review stale tasks…**,
`aria-haspopup="dialog"`, disabled under the same rule as Tidy (`busy() || !canWrite()`), title
"Preview task-file repairs and tasks to retire". The Manage `<summary>` `aria-label`
(`task-board-header.component.ts:125`) becomes "Manage tasks: reindex, registry, tidy finished, review stale
tasks, excluded folders".

Layout (top to bottom), one modal, `modal-box max-w-3xl bg-surface-2 border border-surface-border rounded-box p-5 shadow-[var(--elev-shadow-raised)]` [TW, sweep dialog with `max-w-2xl` → `max-w-3xl` for the evidence line]:

1. `h2` `text-lg font-semibold` "Review stale tasks".
2. Lead `text-sm text-base-content-muted`: "Nothing changes until you apply. Changes are then committed on a new branch `{targetBranch}` in its own worktree, for you to review before it reaches main. Your main checkout is not edited. No folder is deleted or moved." Branch in `font-mono` (the preview names where changes land; decisions.md row 15). The batch never writes uncommitted carrier edits into the main checkout (CLAUDE.md "Never create task files or task changes in the main checkout"). Mechanism (worktree creation, commit, optional PR) is **architecture decides**; the dialog only renders `targetBranch`, `targetWorktree` and `deliveredAs` from the plan/result.
3. Scroll list `max-h-[26rem] overflow-y-auto rounded-box border border-surface-border bg-surface-1` [TW]. Groups in this order, each a `role="group"` with a sticky header (`sticky top-0 bg-surface-1 border-b border-surface-border px-3 py-2`):
   - **Fix task files** (0c): repairs then adoptions.
   - **Merged on main** (evidence `merged`), hint: "A commit on main cites the task ID. The board already shows these as Done; retiring only archives them. Not selected by default."
   - **Replaced by another task** (`superseded_by` target), hint: "A newer task covers the same work. Not selected by default."
   - **Work already complete** (`status_contradicted_by_artifacts`), hint: "The folder holds a passing review and test report, but the status was never moved. Not selected by default."
   Empty groups are not rendered. Within a group rows are ordered by age, oldest first (0e.1).
   **Default selection** (U1 "no mass carrier edit", 0e.11 opt-in): on open, only **Fix task files** rows are
   selected. Every row in Merged on main, Replaced by another task and Work already complete starts
   **unselected**; the group header checkbox selects the whole group in one click. Initial selection is
   driven by the plan row flag `defaultSelected` (`true` for `repair`/`adopt`, `false` for retirement kinds),
   so the rule lives with the plan, not in the template. Footer counts, the X1 sentence and the Apply label
   start from that default (prototype default: 4 of 10 selected, X1 "1 task(s) move to a finished status" —
   the `completed → done` repair).
   Group header: `ptahCheckbox size="sm"` select-all (indeterminate when partial), `h4 text-sm font-semibold`, right-aligned `text-xs text-base-content-muted tabular-nums` "N of M selected".
4. Candidate row: a `<div>` (not a `<label>`: the row holds the `superseded_by` link button), grid `24px 1fr`, `px-3 py-2 border-b border-surface-border last:border-b-0`. The checkbox sits in an `h-6 w-6` cell (24 px hit target, SC 2.5.8, as `task-card.component.ts:213`).
   - Line 1: task ID `font-mono text-xs` + title `text-sm truncate` (full title in `title`).
   - Line 2 evidence, `text-xs`:
     merged → `ptahBadge tone="ok" appearance="outline" size="xs"` "merged (git)" with `GitMerge` icon, commit short hash `font-mono`, date muted, subject truncated, "PR #n" muted when known.
     superseded → "Replaced by" muted + target ID as a link button (parent-crumb style, opens that task) + its title.
     artifacts → "Found" muted + the artifact names and verdicts.
     adoption → `ptahBadge` neutral outline "new task.md" on line 1, evidence sentence muted.
   - Line 3 "what will change" `text-[11px] text-base-content-muted font-mono`, one token per change, e.g. `status: backlog → cancelled`, `+ superseded_by: TASK_…`, `+ archive tag`, `strip BOM`, `status: completed → done`, `status: backlog (inferred)`. `aria-label="What will change"`. This line is the preview; it shows the plan's real diff per row.
   - Line 4, repair and adoption rows only (0c.1–0c.2 "exact proposed carrier text"): collapsed native
     `<details>`, `<summary>` "Preview task.md" (`text-xs text-base-content-muted`, `min-h-6`, chevron
     `▸`/`▾`, focus ring as §5), body `<pre class="mt-1 rounded-box border border-surface-border bg-surface-2 p-2 font-mono text-[11px] whitespace-pre-wrap break-words">`
     with the plan's `proposedText` verbatim. Retirement rows have no preview: their full change is the diff line.
5. X1 notice (always visible before apply, `aria-describedby` target of the confirm):
   `rounded-box border border-surface-border bg-surface-1 px-3 py-2 text-xs`, `CirclePause` icon.
   Bold line: "{t} task(s) move to a finished status. Close-out runs this starts: {n}." Muted line: "Close-out stays paused for these tasks when the branch merges, and merged worktrees are not removed. Until you merge, Undo this batch discards the commit." (Finished statuses reach main only at merge, so the X1 guarantee must hold at merge time — architecture item.) `{n}` is the host's planned count (0 with hook suppression; ≤ `queueCap` with chunking — copy then reads "Close-out runs this starts: {n} (at most {queueCap} at a time).").
6. Footer `mt-4 flex justify-end gap-2`: left `text-xs muted tabular-nums` "{k} of {total} selected"; `ptahButton variant="ghost"` **Cancel**; `ptahButton variant="primary"` **Apply {k} change(s)**, disabled at 0. Primary, not danger: the batch is reversible and deletes nothing (sweep uses `danger` because it deletes).

States:

| State | Content | Controls |
|---|---|---|
| Scanning | `role="status" aria-live="polite"`: `loading-spinner loading-xs` + "Reading main's history for task IDs ({n} commits)…"; 5 skeleton row pairs `bg-surface-3`, `motion-reduce:animate-none` | Cancel; Apply disabled "Apply changes" |
| Empty | "Nothing to retire and no task file needs fixing." + muted "Checked {n} open tasks against main at `{sha}`. Tasks with no evidence stay as they are." | Close (ghost) only |
| Populated / partial | as above; deselecting updates counts, X1 sentence and the confirm label live | Cancel, Apply {k} |
| Applying | lead switches to "Changes are committed on a new branch `{targetBranch}` in its own worktree…"; "Applying {i} of {k}…" + `role="progressbar"` bar (`h-1.5 bg-surface-3`, fill `bg-base-content`); muted "Close-out is paused while the batch runs. You can close this; the batch keeps going." Escape still closes (unlike sweep, the batch is not cancelled by closing). | Close (ghost); primary disabled with spinner "Applying…" |
| Success | "Applied {k} changes"; list "● {a} applied · {r} tasks retired, {f} task files fixed"; **delivery notice** (same `notice` box, `GitBranch` icon): bold "Committed on branch `{targetBranch}` · commit `{sha}`" (`deliveredAs: 'commit'`) or "Pull request #{n} opened on branch `{targetBranch}` · commit `{sha}`" (`deliveredAs: 'pr'`); muted "Written in `{targetWorktree}`. Your main checkout has no uncommitted changes. The board shows these changes after the branch merges into main."; X1 result "Close-out runs started: {n}. Retired tasks never start close-out or harvest grading, also after the merge."; muted "After the merge, archived tasks are hidden from the board. Turn on **Show archived** in the filter bar to see them." | **Undo this batch** (ghost), **View changes** (ghost; opens the commit diff) or **Open pull request #{n}** (ghost, when `deliveredAs: 'pr'`), **Done** (primary) |
| Partial failure | heading "Applied {a} of {k} changes"; three lines: applied (`state-done` filled dot), skipped (`state-idle` hollow ring, reason per item), failed (`state-err` square, reason + fix per item). Glyph shapes follow `ptah-status` inks so colour is never the only cue. Delivery notice as Success (the commit holds the applied rows only). | Undo this batch, View changes / Open pull request, Done |
| Error (git unreadable) | `role="alert"` notice with `AlertTriangle` `text-state-err`: "Could not read git history" / "This folder is not a git repository, or git is not installed. Nothing was changed. Open the repository root and try again." | Close (ghost), **Scan again** (primary) |

Interaction (keyboard and focus — do **not** reuse the sweep dialog's `FOCUSABLE` constant as is):

- Focusable selector for this dialog:
  `button:not([disabled]), input:not([disabled]), [href], summary, [tabindex]:not([tabindex="-1"])`.
  The sweep dialog's `FOCUSABLE = 'button:not([disabled])'` (`task-maintenance-dialog.component.ts:26`)
  skips checkboxes, so first focus would land on a footer button and Shift+Tab from the first checkbox
  would leave the modal.
- First focus on open: the first group header checkbox (populated / partial), else the first enabled
  button (scanning: Cancel; empty / error / result: the first footer button).
- Tab from the last focusable wraps to the first; Shift+Tab from the first wraps to the last. Only
  visible elements count (collapsed `<details>` content is skipped).
- Escape closes in every phase, including applying (the batch keeps running). Focus returns to the
  Manage `<summary>` (same return logic as the sweep dialog `:179-187`).
- Row checkbox click toggles; Space on a focused checkbox toggles; group checkbox toggles the whole
  group; Enter/Space on a `<summary>` opens the preview.
- The prototype implements this trap (`DIALOG_FOCUSABLE` in `prototype/index.html`); render check:
  Shift+Tab from the first group checkbox moves to "Apply 5 change(s)".
- **Sweep dialog** (`TaskSweepDialogComponent`): recommend adopting the same selector as a separate small
  item (shared `DIALOG_FOCUSABLE` constant in that file). It has no inputs today, so it is not broken, but a
  shared constant keeps the two dialogs from diverging. Not part of this task's acceptance.

### 3.2 Excluded-folders drawer: Pull-request check block (0a.7)

Inserted between the drawer header and the folder list (`task-maintenance-dialog.component.ts:266`),
`section aria-labelledby` with `h3 text-sm font-semibold` **Pull-request check**.

- Muted `text-xs`: "Last check {HH:mm} ({relative}). These tasks were not checked for a merged pull request."
- `dl` grid `grid grid-cols-2 gap-2` (`grid-cols-1` below 640px). Each item `rounded-box border border-surface-border bg-surface-2 px-3 py-2`:
  `dt` label `text-xs font-semibold` + count `font-mono text-sm tabular-nums`; `dd` sentence `text-xs text-base-content-muted`; `dd` reason key `font-mono text-[10px] text-base-content-muted`.
- Copy (label / sentence):
  `no-session-link` No session link / "No chat session is linked, so there is no branch to look up." ·
  `no-branch` No branch / "The linked session has no branch name." ·
  `invalid-frontmatter` Invalid task file / "task.md has no valid frontmatter. Fix it in Review stale tasks." ·
  `ineligible-status` Not in progress or review / "Only in-progress, in-review and done tasks are checked."
- Zero counts are shown as 0 (stable layout). States: never scanned → "The pull-request check has not run since the app started. It runs after the next reindex."; no skips → "Every open task was checked. Last check {HH:mm}."
- Counts are not buttons (status is a hint). The drawer header count ("{n} folder(s) skipped") is unchanged.

### 3.3 Filter bar: Show archived (0e.7)

A second checkbox immediately after "Warnings only" (`task-filter-bar.component.ts:369-380`), same markup:
`label.flex.cursor-pointer.items-center.gap-1` > `input ptahCheckbox size="sm"` + `span.text-sm` "Show archived".
When off and archived tasks exist, a muted `text-xs tabular-nums` "({n})" follows the label so the hidden
set is discoverable. `title`: "Show tasks retired in Review stale tasks. They stay hidden by default."
`data-testid="task-filter-archived"`. Off by default; persists with the rest of the filter. Archived
tasks are excluded from the board count while off. "Clear" turns it off (it is part of the filter).

Archived card (in the Cancelled lane when shown): card border `border-dashed` (structure change, not
opacity — the content keeps full contrast); meta-row `ptahBadge tone="neutral" appearance="outline" size="xs"`
with `Archive` icon "archived", title "Retired: hidden from the board unless Show archived is on. task.md
stays in .ptah/specs."; when `superseded_by` exists, a crumb row in the parent-crumb style
(`CornerLeftUp` icon, `text-[10px]`) "Replaced by" + navigable ID button. Unretire (0e.9) lives in the
card's existing status menu as "Restore from archive" — no new button on the card.

### 3.4 Task card: worktree and merged badges (0f, 0d) on the K1 board

All three are `ptahBadge size="xs" appearance="outline"` appended to the existing meta row
(`task-card.component.ts:390`), after the duplicate badge, so they wrap with the row:

| Badge | When | Tone | Content | `title` (also `aria-label`) |
|---|---|---|---|---|
| Worktree | row comes only from a sibling worktree (0f.1) | neutral | `GitBranch` icon + branch in `.ptah-badge-text`, `max-w-full` (truncates with ellipsis) | "Lives in worktree {relativePath} on branch {branch}. Opening, editing and status changes act on that worktree." |
| Also in worktree | open-root row with a sibling copy (0f.2) | neutral | `Copy` icon + "also in 1 worktree" / "also in {n} worktrees" | n = 1: "A copy also exists in {path} (branch {branch}). This card shows the copy in this checkout." n > 1: "Copies also exist in: {path} (branch {branch}); {path} (branch {branch}); … This card shows the copy in this checkout." (every sibling listed, `; `-separated) |
| Merged (git) | effective status Done from git evidence (0d.1), not from the close-out store | ok | `GitMerge` icon + "merged (git)" | "Shown as Done because commit {sha} on main cites this task. task.md is unchanged." |

Neutral tone for the worktree badge is deliberate: `info` ink measures 4.23:1 on the card hover surface in
`anubis` (below AA), neutral measures 12.46:1. Badges are non-interactive. Click/route: the whole card
keeps one open target; for a sibling row, open, edit and status actions carry the row's `worktreePath`
(0f.3) — the badge only explains where they will act. The status menu on a sibling card keeps all items.
Selection checkbox on sibling cards stays, but bulk actions skip sibling rows and say so in the existing
outcome badge ("not attempted") because 0f.6 keeps them out of open-root batches.

K1 lane widths: **done in P6 / PR #1692 (TASK_2026_2413_6a32), no further work here.** That PR sizes the
`<ptah-task-column>` **host element**, which is the flex item of the board container
(`task-board.component.ts:70`, `flex gap-3 overflow-auto p-4`): `hostClass()` = `flex h-full min-h-0 min-w-[220px] flex-1 basis-0`
when expanded, `flex h-full min-h-0 flex-none` when collapsed (rail `w-[58px]` inside); the inner `<section>`
fills the host (`flex h-full min-w-0 flex-1 flex-col …`). The badges above assume that layout: card width =
host width − section padding, so meta-row badges wrap and the branch text truncates inside a ≥ 220 px lane.
The prototype models the host as `.col-host` (render check at 1440 px: 5 × 252 px + 58 px rail, no board
scroll; same numbers as the Gate 1.7 review). Result: lanes share the width
equally; below 6×220 + 5×12 + 32 = 1412 px of board width (all six expanded) or 5×220 + 58 + 5×12 + 32 = 1250 px
(Cancelled collapsed) the container scrolls horizontally. Card already fills its lane (`relative … p-3`, no width), so
titles get the extra room automatically (K1.3). No `max-width` per lane: with fewer statuses visible, each lane grows.

### 3.5 Inspector TASK section (0f-S1)

No layout change. One new muted source line under the title, same style as the meta row
(`flex items-center gap-1 text-[11px] text-base-content-muted`):

| Resolution | Line | Tooltip |
|---|---|---|
| Session worktree (0f-S1.1) or other registered worktree (S1.2) | `GitBranch` icon + "From worktree" + branch `font-mono truncate` | absolute worktree path |
| Main checkout, session had a worktree that is gone (S1.5) | "Worktree removed · read from the main checkout" | "The session's worktree was removed after merge." |
| Main checkout, session never had a worktree | no line (today's look) | — |
| `git worktree list` failed (S1.6), found in main | "From the main checkout · worktrees not checked" | "git worktree list failed; only the main checkout was checked." |
| Missing everywhere (S1.4), n ≥ 1 worktrees searched | existing alert row, copy changed to "Task folder not found in this checkout or any worktree", plus `text-[11px]` muted "Looked in the main checkout and 1 worktree." / "…and {n} worktrees." + " The folder may have been deleted or renamed." | — |
| Missing, no other worktree exists (n = 0) | alert "Task folder not found in this checkout" + muted "There are no other worktrees. The folder may have been deleted or renamed." | — |
| Missing, `git worktree list` failed | alert "Task folder not found in the main checkout" + muted "Worktrees could not be listed, so they were not checked. The folder may be in a worktree." (never claims worktrees were searched) | — |

## 4. Responsive widths

- Dialog: `max-w-3xl`, daisyUI modal shrinks to viewport minus padding; at 400 px the evidence line wraps
  (`flex-wrap`), the diff tokens wrap, no horizontal overflow (screenshot `dark-doctor-partial-narrow.jpg`).
- Drawer counters: 2 columns ≥ 640 px, 1 column below.
- Filter bar: already `flex-wrap`; the new checkbox wraps with "Warnings only".
- Board: lanes min 220 px, scroll horizontally below the thresholds in 3.4 (`light-board-k1-narrow.jpg`).
- Card badges: wrap within the meta row; branch text truncates inside the badge.
- Inspector: fixed-width panel; branch truncates.

## 5. Accessibility

Criterion: WCAG 2.2 AA (project states none; matches the contrast notes already in `tailwind.config.js`
and `ptah-tokens.css`). Pairs measured with culori `wcagContrast` from the generated theme values
(surface mixes computed as in `styles.css:169-172`, badge fills at `--ptah-badge-fill-mix` 10%):

| Pair | anubis | anubis-light | Use |
|---|---|---|---|
| base-content on surface-2 | 13.89 | 14.21 | titles, dialog text |
| base-content on surface-3 (card hover) | 12.46 | 13.33 | card text, neutral badge text |
| base-content-muted on surface-1 | 5.72 | 5.47 | group hints, diff line, counter sentences |
| base-content-muted on surface-2 | 5.66 | 5.39 | lead, card mono path |
| base-content-muted on surface-3 | 5.08 | 5.05 | muted text on hovered card |
| state-ok ink on surface-2 (outline badge) | 5.25 | 5.10 | "merged (git)" |
| state-ok ink on surface-3 | 4.72 | 4.78 | "merged (git)" on hovered card |
| state-ok ink on its 10% soft fill | 4.70 | **4.41 fail** | reason the merged badge is `outline`, not `soft` |
| state-info ink on surface-3 | **4.23 fail** | 5.08 | reason the worktree badge is `neutral`, not `info` |
| state-info ink on surface-2 | 4.71 | 5.42 | inspector status badge (existing) |
| state-err ink on surface-2 | 4.60 | 5.47 | error icon (non-text, 3:1 needed) |
| primary-content on primary | 4.82 | 6.99 | Apply button |
| neutral badge edge (45% mix) on surface-2 | 3.38 | 3.07 | non-text UI boundary ≥ 3:1 |
| checkbox edge (`--ptah-check-edge` 55%) | 5.05 | 3.68 | from `tailwind.config.js:208` |

Keyboard and semantics: dialog `role="dialog"` via native `<dialog>` + `aria-labelledby`, focus trap and
return reused; each candidate checkbox has `aria-label="Retire {id}"` / "Fix {id}" and
`aria-describedby` → its evidence line; group checkboxes `aria-label="Select all in {group}"` and
`indeterminate`; Apply `aria-describedby` → X1 notice; progress `role="progressbar"` with
`aria-valuenow/max`; scan and apply status `aria-live="polite"`; error `role="alert"`. Focus ring: the
project's `focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content`
(`task-board-header.component.ts:124`, `task-card.component.ts:368`) on every new control, including the
preview `<summary>`. Focus order and trap: §3.1 Interaction. Targets: checkboxes 20 px inside an `h-6 w-6`
cell (24 px hit target); the row stays a `<div>` so the `superseded_by` link button is never nested in a
`<label>`; preview summary `min-h-6`; crumb link `min-h-6 min-w-6` like the card's existing link. Motion: skeleton pulse and spinners respect `prefers-reduced-motion`. Colour is
never the only cue: result lines use glyph shape + word; archived uses dashed border + word.

## 6. Copy (final strings)

Menu: "Review stale tasks…". Title: "Review stale tasks". Groups: "Fix task files", "Merged on main",
"Replaced by another task", "Work already complete". Buttons: "Cancel", "Apply {k} change(s)",
"Applying…", "Close", "Undo this batch", "View changes", "Open pull request #{n}", "Done", "Scan again".
Preview: "Preview task.md". Delivery: "Committed on branch {b} · commit {sha}" / "Pull request #{n} opened on
branch {b} · commit {sha}". Group hints end with "Not selected by default." for the three retirement groups. Result: "Applied {k} changes" /
"Applied {a} of {k} changes". Filter: "Show archived". Badges: "archived", "merged (git)",
"also in {n} worktree(s)", branch name. Drawer: "Pull-request check". Inspector strings as in 3.5.
The action keeps one verb: Apply → "Applied". Sentence case throughout; no apology in errors.

## 7. Parity decisions (nothing removed)

- Sweep dialog, excluded folder list, drawer header count, all Manage items: unchanged.
- Filter bar: all controls unchanged; one checkbox added.
- Card: every existing badge, crumb, menu and footer unchanged; three conditional badges added.
- Columns: no change in this task; K1 (rail 58 px K1.4, host-element lane sizing) shipped in PR #1692. List view unchanged (K1.5).
- Inspector: existing rows unchanged; one conditional line and longer missing copy.

## 8. Open questions

0. **Status after revise round 1:** Q1 is routed to architecture by `decisions.md` row 13 (strong git evidence →
   effective Done, carrier untouched; weak evidence → retirement row); the dialog stays agnostic. Q2 unchanged.
   Q3 now reads: before merge, "Undo this batch" discards the hygiene commit (and closes the PR when
   `deliveredAs: 'pr'`); after merge, per-card "Restore from archive" remains. Exact mechanism: architecture decides.
   New Q4: the delivery mechanism (worktree name, commit message, PR or not, cleanup of the hygiene worktree)
   is **architecture decides**; the design only needs the four fields in §9.
1. **Merged backlog rows and status (architect).** The brief says merged rows get no carrier status
   rewrite; 0e.4 says each retired carrier gets `status: cancelled`. 0d.5 keeps the git overlay to
   `in_progress`/`in_review`, so a merged *backlog* task that is not rewritten would stay Backlog on the board
   (hidden only by the archive tag). The design renders whatever diff the plan returns per row; the prototype
   shows "status line unchanged" for merged rows and counts them out of the X1 terminal total. Recommended:
   architect confirms one rule and the row diff follows it.
2. **X1 mechanism** (suppression vs chunking) changes only the number and the parenthetical in the notice (3.1 item 5).
3. **Undo scope**: "Undo this batch" assumes the doctor journal can revert the whole batch (0c.4, 0e.9). If it
   cannot for retirement, the button is hidden and per-card "Restore from archive" remains.

## 9. Implementation handoff

| Surface | Target file | Reuse | New inputs / outputs |
|---|---|---|---|
| Manage item | `libs/frontend/tasks-ui/src/lib/components/task-board-header.component.ts` (after `:188`) | existing menu `li > button` markup, `closeMenu` | output `openDoctorBatch` |
| Doctor batch dialog | `task-maintenance-dialog.component.ts`: new `TaskDoctorBatchDialogComponent` beside `TaskSweepDialogComponent`, rendered by `TaskMaintenanceDialogComponent` under `@if (doctorBatch(); as plan)` | modal markup, focus trap, `ptahButton`, `ptahBadge`, `ptahCheckbox`, `loading` | inputs `doctorBatch: DoctorBatchPlan \| null`, `doctorBatchPhase: 'scanning'\|'preview'\|'applying'\|'result'\|'error'`, `doctorBatchProgress: {done,total} \| null`, `doctorBatchResult: {applied,skipped,failed} \| null`; outputs `doctorBatchClosed`, `doctorBatchApply(ids: string[])`, `doctorBatchUndo`, `doctorBatchRescan`, `doctorBatchViewChanges`, `openTask(id)`. Selection is component-local (`signal<Set<string>>`), **initialised from rows with `defaultSelected === true`** (repairs/adoptions only; retirement rows `false`). Plan row needs `kind: 'repair'\|'adopt'\|'merged'\|'superseded'\|'artifacts'`, `taskId`, `title`, `evidence`, `changes: string[]`, `becomesTerminal: boolean`, `defaultSelected: boolean`, `proposedText: string \| null` (repair/adopt). Plan needs `targetRoot` (kept: the specs root the edits apply to, inside the hygiene worktree), `targetBranch: string`, `targetWorktree: string`, `plannedCloseOutRuns`, `queueCap`. Result adds `deliveredAs: 'commit'\|'pr'`, `commitSha`, `prNumber: number \| null`, `prUrl: string \| null`. Focus selector per §3.1 Interaction (new constant, not the sweep `FOCUSABLE`). Delivery mechanism: architecture decides. |
| Skip counters | same file, drawer body before `:268` | drawer row classes | inputs `prSkipCounts: Record<'no-session-link'\|'no-branch'\|'invalid-frontmatter'\|'ineligible-status', number> \| null`, `prLastScanAt: number \| null`; labels via a new `taskPrSkipReasonLabel()` in `task-presentation` |
| Show archived | `filter/task-filter-bar.component.ts` after `:380` | "Warnings only" markup | filter field `showArchived: boolean` (default false, in `EMPTY_FILTER`), input `archivedCount` |
| Archived card, badges | `board/task-card.component.ts` meta row `:390-493`, crumb rows `:318-358`, status menu | `ptahBadge`, crumb pattern, lucide `GitBranch`/`GitMerge`/`Archive`/`Copy` | task view fields `archived`, `supersededBy`, `worktree: {path, branch} \| null`, `siblingCopies: {path, branch}[]`, `mergedEvidence: {sha, date, subject} \| null`; status-menu item "Restore from archive" emits existing `statusChange` path or new `unarchive` output |
| K1 lanes | — | — | **Done in P6 / PR #1692 — host-element sizing (`hostClass()` on `<ptah-task-column>`); no further work.** |
| Manage summary label | `task-board-header.component.ts:125` | — | `aria-label` text per §3.1 |
| Sweep dialog focus selector (optional, separate item) | `task-maintenance-dialog.component.ts:26` | — | share the §3.1 selector; not in this task's acceptance |
| Inspector | `inspector-task-section.component.ts:243-262` | existing meta-row classes, `alertIcon` | digest/lead fields `resolvedFrom: 'worktree'\|'main'\|'main-worktree-removed'\|'main-worktrees-unchecked'`, `resolvedBranch`, `resolvedPath`, `searchedWorktrees: number` |

Renderer template changes need `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
Visual review in Electron, both themes, wide and narrow (K1.7).

## Decisions

| Decision | Options | Evidence | Reversible |
|---|---|---|---|
| One modal "Review stale tasks" with groups, not a drawer | modal / drawer / new view | Brief: follow sweep preview/confirm; `task-description.md` UI impact table | yes |
| Apply is `primary`, not `danger` | primary / danger | Batch is reversible and deletes nothing (0e.10, 0c.4); sweep's danger is for deletion | yes |
| Worktree badge tone neutral | info / neutral | info on surface-3 = 4.23:1 (anubis) fails AA; neutral 12.46:1 | yes |
| Merged badge `ok` outline | soft / outline | ok soft fill 4.41:1 in anubis-light fails AA; outline 5.10 | yes |
| Archived shown by dashed border + badge, not opacity | opacity / dashed + word | opacity would drop text contrast; badge text carries meaning (`badge.directive.ts:7`) | yes |
| K1 lane min width 220 px, equal share, sized on the host element | section / host | Shipped in PR #1692 (`hostClass()`); Gate 1.7 Serious 2 | yes |
| Retirement groups unselected by default; repairs selected | all / repairs only / none | U1, 0e.11 opt-in; Gate 1.7 Serious 1 | yes |
| Batch delivered as a commit on a hygiene branch in its own worktree, never uncommitted on main | uncommitted on main / commit / PR | `decisions.md` row 15; CLAUDE.md worktree rule; mechanism: architecture decides | yes |
| Dialog focus selector includes inputs and summary | reuse sweep `FOCUSABLE` / new selector | Gate 1.7 Serious 3; `task-maintenance-dialog.component.ts:26` | yes |
| Exact `task.md` preview in a collapsed `<details>` on repair/adopt rows | none / always open / collapsed | 0c.1 "exact proposed carrier text"; Gate 1.7 Moderate 5 | yes |
| Unretire via card status menu, not a new card button | new button / menu item | one primary action per surface; card already has a status menu | yes |

## Revision log

Gate 1.7 revise round 1 of 2 (`design-spec-review.md`, Gemini: REVISE; `decisions.md` rows 13-15).

| Finding | Change |
|---|---|
| Serious 1: default selection "all" pre-selects Merged on main | §3.1 "Default selection": only Fix task files rows start selected; Merged on main, Replaced by, Work complete start unselected, group checkbox selects a whole group; hints end "Not selected by default."; plan row flag `defaultSelected` (§9). Prototype `defaultIds()`; default 4 of 10 selected, X1 "1 task(s)…"; partial state = 3 repairs + 2 opted-in replaced rows, X1 "3 task(s)…", Apply 5. |
| Serious 2: K1 targets the inner `<section>` | §2, §3.4, §7, §9: K1 marked "Done in P6 / PR #1692 — host-element sizing; no further work", citing `hostClass()`. Badge text states the card-width assumption. Prototype wraps each lane in `.col-host` (host = flex item); render check 5 × 252 + 58 px at 1440, no scroll. |
| Serious 3: button-only focus trap | §3.1 Interaction: new selector incl. `input`, `[href]`, `summary`, `[tabindex]`; first focus on the first group checkbox; Tab/Shift+Tab wrap; Escape closes in every phase; sweep dialog recommended to share the selector as a separate small item (§9). Prototype implements the trap; Shift+Tab from first checkbox lands on Apply. |
| Row 15: copy said "written to …\.ptah\specs and left uncommitted" on main | Lead, applying, success and partial-failure copy now say changes are committed on `{targetBranch}` in its own worktree; result shows a delivery notice (branch, commit, worktree, "board updates after merge") and a "View changes" / "Open pull request #n" ghost action. §9 keeps `targetRoot`, adds `targetBranch`, `targetWorktree`, `deliveredAs: 'commit'\|'pr'`, `commitSha`, `prNumber`, `prUrl`. X1 muted line and Undo wording follow the commit model. Mechanism: architecture decides (§8 Q4). |
| Row 13 (Q1 merged backlog) | §8 item 0 records the routing; design stays agnostic. |
| Moderate 4: `<label>` wrapping a row with a button | §3.1 item 4 and §5: row is a `<div>`, checkbox in an `h-6 w-6` cell. Prototype already used `<div>`. |
| Moderate 5: no exact-text preview | §3.1 line 4: collapsed `<details>` "Preview task.md" with `proposedText` on repair/adopt rows. Prototype adds it (`.pv` in `proto.css`). |
| Minor 6: stale screenshots | Re-captured `dark-doctor-partial-wide.png`, `light-doctor-partial-wide.png`, `dark-doctor-partial-failure.png`. Not re-captured (capture budget limited to the doctor dialog): `dark-filter-archived-board-wide.png` (Replaced-by wrap and Clear state are fixed in the live prototype), `dark-doctor-partial-narrow.jpg`, `dark-doctor-applying.jpg`, `light-doctor-empty.jpg`, `dark-doctor-loading.jpg` (old lead copy). `light-doctor-partial-wide.png` was taken before the preview chevron was added. |
| Minor 7: focus-ring tuple | §5 uses the full `focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-base-content`. |
| Minor 7: Manage summary label | §3.1 and §9: label adds "review stale tasks". |
| Minor 7: pluralization / zero worktrees / list failed | §3.4 "also in" badge copy for n = 1 and n > 1 lists every sibling; §3.5 missing copy split into n ≥ 1, n = 0 and "worktree list failed" rows (never claims worktrees were searched). |
| Minor 7: prototype Clear disabled | Prototype Clear is enabled when Show archived is on and turns it off (render-checked). |
