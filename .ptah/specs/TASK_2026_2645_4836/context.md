# Context — Memory page UI and UX (TASK_2026_2645_4836)

Child session of the parent orchestrator. Related: `TASK_2026_2271_7a3e` (Thoth redesign
program), `TASK_2026_2273_b41e` (Memory graph, phase 2). Earlier decisions stay: graph is the
main view, List and inspector stay, edges semantic + subject + session from `memory:graph`,
Sigma.js + graphology, `ptah-select` and `ptah-field`.

## User request (via parent, 2026-12-28)

1. The graph needs much more room.
2. Advanced grouping in the graph, or similar ideas (user chooses; PR 2).
3. The Memory tab list is small and hard to notice.
4. Move Knowledge boards and Knowledge library to an own Thoth sidebar entry under Memory.
   Code index stays in Memory and must be easy to notice.

## Plan

- Step 1: before-captures (Electron harness, invented data), visual spec, HTML mock-up with
  grouping ideas, independent design review (other model family), report to parent.
- Step 2 (PR 1): room for the graph + size defect, tab bar, duplicate/unclear controls,
  Knowledge sidebar entry with redirects. No grouping.
- Step 3 (PR 2): grouping ideas the user picks.

## Findings in the code (2026-12-28)

- Canvas size defect: `MemoryGraphCanvasComponent` host is `display:block; position:relative;
  min-height:20rem` (memory-graph-canvas.component.ts styles). The Sigma host is
  `absolute inset-0` inside it. The parent `.graph-canvas` is `flex:1; min-height:26rem` and
  grows, but the canvas host does not stretch, so Sigma draws in a 20rem box at the top. Nodes
  are clipped at the 20rem edges and the area under it is empty. Zoom buttons, legend and
  minimap sit at the bottom of the 20rem box.
- Right gap: `.graph-grid` at container width >= 1280 is `15rem 1fr 20rem`. The 20rem inspector
  column is reserved also when nothing is selected (memory-graph-view.helpers.ts).
- Duplicate controls: `GraphToolbarComponent` has "Color by" and "Size by" `ptah-select`s;
  the filter rail "Layout" section has them again. The toolbar selects render full width and
  show only the value (`kind`, `salience`) with raw lowercase option labels.
- "Select" placeholder: the rail session `ptah-select` has value `null`; the option
  `{ value: null, label: 'All sessions' }` is not shown as selected.
- "0 matches" shows when the search is empty (toolbar always renders `{{ matchCount }} matches`).
- Nodes/Clusters: `role="radio"` + `aria-checked`, but no visual variant for the checked one.
- Counts: "N memories · M links" and "Showing N of T memories" repeat. Rail edge counts come
  from `edgeCounts` = all edges in the result before the similarity threshold; "links" =
  `edges()` after the edge-kind toggles and `minSimilarity`. So 788 + 3 + 109 != 216.
- Sidebar "2,796 queued for curation": `ThothStatusService.loadMemory` sets
  `queueLength: stats.recall` (libs/frontend/dashboard/src/lib/services/thoth-status.service.ts).
  Recall is a memory tier, not a queue. `memory:stats` has no queue count. Label is wrong.
- Memory views are a local signal `activeView` in `MemoryCuratorTabComponent`, not in the URL.
  Thoth tabs are `/thoth/:tab` with ids `memory|skills|cron|gateway`
  (`THOTH_TAB_IDS` in thoth-shell, `ThothActiveTabId` in core app-state.service.ts, persisted
  per workspace as `thothActiveTab`). Harness type `ThothTab` in ui-driver.ts.
- Links into knowledge: onboarding `knowledge-base-selector.component.ts` links
  `routerLink="/thoth/memory"` with text "Add or review documents in the Knowledge library".
  e2e shot `knowledge-library.shot.ts` clicks the "Knowledge library" tab in Memory.
- Remote client hides the Knowledge library chip (`vscodeService.isRemoteClient`).

## Visual harness

`apps/ptah-electron-e2e/design-preview.config.ts` runs `*.shot.ts` with a fresh `mkdtemp`
profile and DB per launch and RPC mocks (`ui.mockRpc`). Resize with CDP
`Emulation.setDeviceMetricsOverride` (see mobile-chat-layout.shot.ts). No real memory DB.

## Step 1 result (2026-12-28)

- Before captures and perf: `shots/before/`, `report-capture-before.md`. Drawn graph = 29.6 % of
  the window height at 1920x1080 (canvas 957 x 320 px in a 589 px container).
- Design: `visual-spec.md`, `mockup/memory-page-mockup.html` (published as a Ptah artifact),
  `grouping-ideas.md`, mock-up PNGs in `shots/mockup/`. Graph frame 85.9 % at 1920x1080.
- Design review (codex, other family): `design-review.md`, 3 rounds, all findings resolved for
  PR 1. Coordinator decisions: 14 px floor also for field labels; List is not a graph copy, the
  Graph summary + inspector + keyboard model are the text alternative; Knowledge panes stay
  unchanged in function at 390 px.
- Visual harness note: the Playwright filter must be `'design-preview/memory-page\.shot'`
  (the worktree folder name matches `memory-page`).

## Phases

| Phase | PR | State | Batches |
|---|---|---|---|
| Step 1 design and report | #2205 | merged | - |
| Step 2, PR 1: room for the graph, tabs, library entry | #2205 | merged | G, N |
| Step 3, PR 2: grouping | #2214 | merged | - |
| PR 3a: quarantined memories list | #2245 | in review | - |
| First-draw speed (branch feat/memory-page-ux-4) | - | in progress | - |
| PR 3: whole-store view | - | not started | - |

## Parent decisions (2026-12-28, after Step 1)

- Layout and grouping screenshots approved; coordinator decisions accepted. Continue PR 1.
- (a) Topic groups: `graphology-communities-louvain` after a license, size and maintenance
  check; stable result with a fixed seed (groups must not jump between loads). Own step only if
  the check fails.
- (b) PR 2 = recommended set (1+2 as one "Group by" control, 3, 4, 6 without contradictions) on
  the loaded graph, with an honest text, e.g. "Groups cover 1,500 of 2,798 memories".
  PR 3 = whole store through a new aggregation call; then ideas 5, 7, 8. The user can still
  change the set (parent forwards; do not wait).
- Mock-up notes for PR 2: idea 1 labels overlap and areas overlap: separate groups in the
  layout, hide or shorten colliding labels; group colors must not read as kind colors; limit
  long names.
- PR 1 visual check: real renderer in Electron, both themes, contrast measured again, the same
  performance scenario on the larger canvas; report numbers if 1,500 nodes is clearly slower.
- Run only the memory page shot: exact file path check in the command (folder name matched).

## Louvain check (for PR 2, 2026-12-28)

`graphology-communities-louvain` 2.0.2: MIT; unpacked 47 KB; same monorepo as `graphology`
(0.26.0, already a dependency; repository updated 2025-01); peer `graphology-types` (installed
0.24.8). New transitive packages: `graphology-indices`, `mnemonist`, `pandemonium`
(`graphology-utils` is installed). It takes an `rng` option, so a seeded PRNG gives stable
groups. Result: check passes; use it in PR 2, loaded lazily with the Sigma chunk.

## State log

- 2026-12-29: PR 1 implementation (batches G and N) done by lanes, with two fix rounds after a
  codex code review (REQUEST CHANGES) and an Electron visual check (REJECTED, blank canvas
  after resize). Inner loop after both rounds: related tests 39 suites / 843 tests pass,
  lint+typecheck 6 projects pass, typecheck-templates passes.
- Privacy correction: an earlier local branch had raw shot output with absolute paths and lane
  ids in its history. PR 1 now lives on branch `feat/memory-page-ux-2` from origin/main with
  fresh commits; the earlier branch stays local and is never pushed. Raw measurement output,
  lane reports, fix-round notes and review reports stay in the git-ignored
  `.ptah/tmp/TASK_2026_2645_4836/`. Tracked here: task.md, this file, visual-spec.md,
  grouping-ideas.md and the mock-up.
- Codex re-review of the fix rounds: REQUEST CHANGES (phone search focus, phone graph cap,
  stacked modal focus, isolated-node keyboard traversal, legacy saved views, sidebar Boards
  race, and minor items). Fix round 3 runs in two file-disjoint lanes.
- Shot console errors (UpdateDialog `state`, AgentDeliveryStore `receipts`, session list,
  models list, SpaceCatalog `length`) come from RPC methods that the shot did not mock: the
  e2e driver answers them with one generic object, while the contracts make those fields
  required. The shot now stubs them.
- Shared file outside the two libraries: `apps/ptah-extension-webview/src/styles.css` (one rule
  that lifts graph full screen above the side rails); reported to the parent.

- 2026-12-29, PR 1 moved onto current main as fresh commits (no file overlap with main's
  changes; the medium-breakpoint shell of main was checked by behaviour). Findings of the last
  visual check and their cause:
  - S2 (graph zoomed and cut after a window widen): Sigma 4.0.6 reads the device pixel ratio on
    every render but resizes the canvas only when the CSS size changes. A change of the ratio at
    the same size (display scale, window moved to another display, page zoom; the screenshot
    harness toggles it too) drew the picture 1.5 times too large, anchored bottom-left. The
    adapter now resizes the canvas when the ratio changes, without a re-fit.
  - E1 (no label on the selected memory): the label and the ring show at rest in both themes.
  - Review (other-family reviewer was not available without an API key, so a fresh-context
    reviewer subagent was used): APPROVE for the fix round, two review findings fixed (pan flag
    stays set into the next layout; no fit after the synchronous layout with reduced motion).
  - First draw at equal canvas area, 6 alternating pairs, 1 run each, median: 1,500 nodes 1.0x
    (paired median 1.11x), 2,800 nodes 1.1x, 150 nodes 1.46x (396 ms against 272 ms; the first
    and coldest run of each launch, cause not confirmed). At full size the slowest run is
    481 ms, under the 600 ms limit. Contrast and keyboard: no new defect.
  - Known limit: at 640 to 1023 px the Thoth strip (Memory, Knowledge, Skills, ...) takes about
    250 px of height, so the graph is small at 700 px height (main's medium layout; full screen
    is available). Candidate for PR 2.

## Exit rule for PR 1 (parent, 2026-12-29)

- Must be fixed in PR 1: review majors F1 (Electron memory spec indexing mock), F2 (late Boards
  list from the old workspace), F3 (phone sheets leave the app usable); visual S2 (framing
  after a resize), E1 (selected memory without a label), E2 (minimap after a tab return), E3
  (chevron covers a tab at 390 px); phone tabs at least 44 px; every contrast or keyboard defect
  that is new in this PR.
- First draw at 1,500 nodes: at most 1.3 times the old median. Measure before and after
  alternately in one session, at least 5 runs each, median. If it stays above the limit after
  one try, draw the graph first and the minimap in a later frame, and report the numbers.
- After round 4: one codex review of the round 4 diff and one visual check at the final head
  after the merge of main. New minor findings go to PR 2; only a new major reopens PR 1.

## PR 3a (quarantined rows, 2026-12-31)

- PR 1 (#2205) and PR 2 (#2214) are on main. PR 3a adds the quarantine review list to the Memory
  Health tab (`memory-quarantine-panel`, `memory-quarantine-state.service`) on the existing
  `memory:listQuarantined` and `memory:restoreQuarantined` calls. It follows the scope switch; in
  the all-workspaces scope each row restores into its own workspace, one call per workspace, and a
  failed call does not stop the others.
- Reviews: two rounds by a fresh-context Claude subagent (aborted multi-workspace restore, state
  and focus gaps, stale message after a scope switch: fixed). Then one whole-diff review each by
  a Claude CLI lane, a Claude subagent and a Codex CLI lane on head b854d139e8 (REQUEST CHANGES,
  no blocker). Fixed in one round: a late restore re-read replaced the pending read of a new
  scope (the list stayed on "loading"); the re-read now reads the loaded range from offset zero in
  requests of at most 500 rows, reconciles ticks once, and restarts from zero when the total
  changes or a page repeats any row or brings none (a third review round fixed the partial
  repeat, focus after Restore selected, a stale load failure, and Load more during a re-read); a purge re-reads in place and only when it deleted rows; focus
  goes to the nearest remaining row and is not touched after the panel is gone; the clicked
  buttons stay focusable while busy; the restore call has a 30 s limit; messages separate rows
  that failed from rows that changed. Not changed: the full workspace path is only in a tooltip,
  and a row checkbox label does not name the kind or date (minor, a later pass). Known limit: a
  restore that ends after a scope switch re-reads the new scope once, silently; a purge that ends
  while a load runs does the same. No message names the old restore.
- Visual check (Electron, `memory-quarantine.shot.ts`, invented data): dark and light at 1920x1080
  and 390x844, list with Load more, ticked, restored and empty states. The shot asserts the
  restore call (one workspace, the ticked ids), that the restored rows leave the list, that Tab
  and Space tick a row, no text below 14 px and no horizontal overflow at 390 px. The run logs two
  console errors from calls that the harness does not mock (a session list and a model load);
  they do not come from this panel.

## Acceptance points for a later PR (whole store, PR 3)

- (Done in PR 3a.) The user can see and restore quarantined memory rows. The backend has
  `memory:listQuarantined` and `memory:restoreQuarantined`, but the Memory page shows only counts
  (Health tab, storage panel) and no list of the rows or a restore control. Until this holds,
  `TASK_2026_577_cbfb` (reversible merge job) cannot ship: the rows that it merges away would
  be invisible to the user. `TASK_2026_577_cbfb` depends on this task for that reason.

## Deferred to PR 2

- M3: core nodes are not clearly distinct on the canvas (size boost only).
- N1: search icon to placeholder gap is below 8 px.
- M4: link kinds differ by color only on the canvas (legend and inspector name them in text).
- Code index view shows two empty full-width fields (also on main before this PR).

## Follow-ups from PR 2

- First-draw speed at 150 nodes (D-PERF): at equal canvas area the first draw is about 1.5 times
  main (cold 452 vs 298 ms, warm second run 403 vs 264 ms; 1,500 and 2,800 nodes about 1.05 times).
  The limit of 1.3 times is exceeded, but the full-size draw (1920x1080, 150 nodes) takes 401 ms,
  under the 600 ms limit, and the limit was accepted for this release. PR 1 measured 1.46 times
  and PR 2 adds no work on the path without groups, but nothing here splits the 1.5 times between
  PR 1 and PR 2: a baseline build of PR 1 is needed to tell. A warm run showed that it is not
  the cold start of the app. Find the cause and reduce it.
- The collapsed view lays the bubbles out as a loose chain; a better packing would use the canvas.
- Group hulls use a gift-wrapping convex hull (O(n h) per frame); use a monotone chain if one
  group can hold about 1,000 memories.
- Selecting a memory opens its group in the collapsed view; a selection can hide again when
  another bubble opens. Consider clearing the selection when its group closes.
- Escape closes an open group only while the canvas has focus.
- `legend` and `summary` look up the group color by slot without the modulo that the model uses;
  they are safe while the palette has 8 entries (`MAX_GROUPS`).
- A pan after `focus()` of a layout that just stopped does not refresh Sigma first; the node can
  sit about one layout frame off the centre.
- Graph tooltip: it is clamped inside the pane but can still sit under a docked inspector; clamp to
  the free area beside the inspector.
- Thoth shell: a view navigation that starts while the workspace path is still null and ends after
  it loads is not remembered for that workspace.
- `memory-page.shot.ts`: `firstDrawMs` now ends when the canvas announces the graph, earlier than
  the old minimap-dots condition, so old and new baselines are not comparable.
- Indexing status after a workspace switch (found in the #2205 review, not fixed there):
  - `IndexingProgressEvent` has no workspace root. The next progress push of the old workspace can
    show the new one as indexing again. Fix: add `workspaceRoot` to the shared type and the backend
    event, then filter in `WorkspaceIndexingService`.
  - A start, pause, cancel or dismiss answer of the old workspace that arrives after the switch
    calls `loadStatus` for the old root and makes it active again. Fix: ignore the answer when the
    active root changed.
  - Fix both in PR 2 or in a small own PR after the release.
- `vec-embedder-recovery.service.ts` (lines 76-77): the offline toast never fires because it reads
  the new value, not the previous one.
- `MemoryStateService` search: after an error the rows of the old workspace stay on screen.
