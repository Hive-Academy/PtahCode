# Visual Review - TASK_2026_2414_0b2e (S1: inspector TASK section for worktree tasks)

## Summary

| Metric            | Value                                           |
| ----------------- | ----------------------------------------------- |
| Overall score     | 8/10                                            |
| Assessment        | APPROVED (PASS)                                 |
| Visual breaking   | 0                                               |
| Serious           | 0                                               |
| Moderate          | 2                                               |
| Minor             | 2                                               |
| Viewports tested  | 1 (1600x1000, DPR 1, both themes, as briefed)   |
| Screenshots taken | 24 (`screenshots/`)                             |
| Components tested | 1 (inspector TASK section: header, source line, absence block, Documents list, inline preview, Display window) |

Why 8: the bug is fixed in the real app. The worktree-only task shows its title, status and "From worktree feat/wt-demo". "Task folder not found" does not appear. The missing copy renders correctly. Contrast and the focus ring pass in both themes. Why not 9: the focus reveal of the worktree path shifts the layout and wraps mid-path, and I could not confirm the opened document's path in the Display window because that window renders blank.

## Environment

- Worktree `C:\projects\PtahCode\.claude-worktrees\task-folder-s1`, branch `fix/task-folder-not-found-s1`, head 9300534012, tree clean.
- Built under the verify lock: `electron-build-p5a` (`nx build-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p5a.log`) and `electron-build-p5a-r` (`nx copy-renderer-dev ptah-electron`, exit 0, `.ptah/tmp/vr-build-p5a-r.log`).
- Renderer chunk `dist/apps/ptah-electron/renderer/chunk-7T244KER.js` contains "From worktree" and "not found in this checkout or any worktree". The renderer URL loaded in the app is this worktree's `dist/.../renderer/index.html`.
- Launched `node apps/ptah-electron/scripts/launch.js --remote-debugging-port=9337 <temp ws>`. Driven by Playwright `connectOverCDP` (playwright-core from the worktree's node_modules) from scripts in `%TEMP%\vr-s1\s` (outside the repo). The viewport was set to 1600x1000 at DPR 1 with CDP `Emulation.setDeviceMetricsOverride`.
- Temp workspace `%TEMP%\vr-s1\main`: a git repo with a committed `TASK_2026_0001_aaaa`, plus a registered worktree `%TEMP%\vr-s1\wt-demo` (branch `feat/wt-demo`) that holds `TASK_2026_0002_bbbb` (does not exist in main). A third folder `TASK_2026_0003_cccc` exists in main only (uncommitted).
- Themes were set with the app's own theme menu (swatch "Ptah Glass Light", then back to "Ptah Glass"). `data-theme` read `ptah-glass` and `ptah-glass-light`. The app was restored to `ptah-glass`, the theme it had at the start, and I verified it.
- Cleanup: killed only the node/electron PIDs whose command line held port 9337 (last launch: node 27124, electron 11792, 12264, 27316, 13576). Earlier launches of this review were stopped the same way. One caution: my first kill pattern was too broad and also stopped four of my own `bash.exe` tool shells. 0 `electron.exe` processes remain. I deleted the fixture session through `session:delete` and removed `~/.claude/projects/C--Users-abdal-AppData-Local-Temp-vr-s1-main`.

### How the session was linked (exact steps)

1. Opened the temp workspace and used the app's "New session" dialog. That session is not persisted until a provider call, so `session:linkTask` returned no session for it. I did not make a provider call.
2. Wrote one small JSONL transcript (system init plus one user line, 2 records) into `~/.claude/projects/C--Users-abdal-AppData-Local-Temp-vr-s1-main/`. The app's own session importer imported it at the next start. It is session `11111111-2222-4333-8444-555555555555`, named "Visual review fixture session". It has `worktreePath: null`.
3. Linked tasks from the renderer through the app's own RPC `session:linkTask` (sent through `window.vscode.postMessage` as `rpc:call`): TASK_2026_0002_bbbb (primary), then TASK_2026_0001_aaaa, TASK_2026_0003_cccc and TASK_2026_9999_zzzz (primary, each demoting the last). I switched the lead task between captures.
4. In the UI I selected that session in the Sessions rail, so the inspector showed its TASK section.

Consequence: the session has no `worktreePath`, so the case exercised is S1.2 ("other registered worktree"), not S1.1 ("the session's own worktree"). The renderer output is identical, but the resolver's session-worktree branch was not exercised in the UI.

## Findings by severity

### Visual breaking

None.

### Serious

None.

### Moderate

#### M1. Focusing the source line pushes the section down 35px and wraps the path mid-token

- File: `libs/frontend/chat/src/lib/components/organisms/session-inspector/inspector-task-section.component.ts:378-380`
- Viewports affected: 1600x1000, both themes (measured identical)
- Screenshot: `dark-2-focus-section.png`, `light-2-focus-section.png`, compare `dark-1-task-section.png`
- Problem: the detail element is `sr-only truncate ... peer-focus-visible:not-sr-only`. `not-sr-only` sets `white-space: normal`, which overrides `truncate`. The path therefore wraps ("...Temp/vr-" / "s1/wt-demo", 2 lines, rect 376x35 at y=645) and is inserted in flow. Everything below it (the todo bar, counters, Documents) moves down 35px on every focus.
- Impact: layout shift under a keyboard user's focus. A long worktree path will wrap on more lines. Nothing is clipped or lost.
- Fix: add `peer-focus-visible:whitespace-nowrap` (so `truncate` works again; the ellipsis would then hide the end of long paths, and the text is a path, so use `break-all` if the full path must stay visible). To remove the shift, position it absolutely (`peer-focus-visible:absolute`) inside a `relative` wrapper, or reserve the line.

#### M2. The preview "Open" action opens a Display window whose viewer is blank (not confirmed as part of S1)

- File: not traced (the opener is `session-task-reader.ts:405-448`, which calls `opener.open({ path, workspaceRoot })`; the viewer is `ptah-display-file-viewer`)
- Screenshot: `dark-4-display-window.png`, `dark-4-display-window-2.png`, `light-4-display-window.png`, control `main-ctl-4-display-window.png`
- Problem: "Open" calls `displayWindow:open`, `displayWindow:publishState` and `file:viewContent`. The Display window shows the tabs `context.md`/`task.md`, but `ptah-display-file-viewer` has 480x589 px and its DOM is only `<!--container-->` comments. No path is shown anywhere, so the open path cannot be read from that view.
- Not proven to be an S1 regression: a direct `file:viewContent` call with the worktree path returns success with `absolutePath: C:\...\wt-demo\.ptah\specs\TASK_2026_0002_bbbb\context.md` and the content. The same blank view appears for a task resolved in the open root (control run). It may be an environment or window-size issue. Needs a check by the owner of the display window.
- Impact: the user may see an empty viewer after "Open".
- Fix: none proposed for S1. Open a separate task if it reproduces on `main`.

### Minor

- m1. Design §3.5 asks for a count line on the missing state ("Looked in the main checkout and 1 worktree."; separate n = 0 and list-failed copy). The build shows one generic line, "The folder may have been deleted or renamed.". This is a documented decision (B4 decisions in `implementation-notes.md`). Screenshot `dark-5-missing-section.png`. It is less informative but never claims a false search.
- m2. A title that does not fit ends in the ellipsis character (see title row, `truncate` true, 376px). The full title is not exposed on hover or focus. This predates the change.

## Prototype fidelity

- Approved prototype: None (`prototype/` is absent; design-spec §3.5 states "no layout change, one muted source line").
- Fidelity assessment: MATCHES the design-spec §3.5 table, with the count-line difference in m1.
- Before/after comparison (no prototype): the "before" state is the bug itself, "Task folder not found", and it is absent on the fixed build. No base-commit build was made, so there are no before screenshots. After screenshots, dark and light: `dark-1-task-section.png` / `light-1-task-section.png` (worktree), `dark-5-missing-section.png` / `light-5-missing-section.png` (missing), `main-ctl-1-task-section.png` (main-only, no source line). No visual regression observed on the surrounding sections (SESSION, AGENTS, PLAN LIMITS, GIT).

## Viewport results

| Viewport | Theme | Screen | Elements checked | Status | Screenshot |
| --- | --- | --- | --- | --- | --- |
| 1600x1000 | ptah-glass | chat + inspector | TASK header, title, source line, counters, Documents | PASS | `dark-1-full.png`, `dark-1-task-section.png` |
| 1600x1000 | ptah-glass-light | same | same | PASS | `light-1-full.png`, `light-1-task-section.png` |
| 1600x1000 | both | missing link | alert row plus muted line | PASS | `dark-5-*`, `light-5-*` |

No horizontal page scroll (`scrollWidth <= innerWidth`). The inspector is a fixed 400px column (section rect 1152,555,400x286). Other viewports were not opened (the brief set 1600x1000 only), so narrow behaviour is not reported.

## Component and interaction results

| Scenario (brief) | Result | Evidence |
| --- | --- | --- |
| 1. Worktree-linked task: title, status, "From worktree <branch>", no "Task folder not found" (both themes) | PASS. Title "Worktree only task with a fairly long title...", "In Progress", `GitBranch` + "From worktree" + `feat/wt-demo` (mono). `document.body.innerText` has no "Task folder not found". Host answer: `resolvedFrom: worktree, root: .../wt-demo, branch: feat/wt-demo, searchedWorktrees: 1`, `missing: false` | `dark-1-*`, `light-1-*` |
| 2. Keyboard focus on the source line shows the worktree path | PASS with M1. `tabindex=0`, `:focus-visible` true. The path appears as "Worktree path: C:/Users/abdal/AppData/Local/Temp/vr-s1/wt-demo", with a native `title` equal to the path. The focus ring is visible (dark: 2px solid near-white `oklch(0.96...)` plus a 5px dark halo; light: 2px solid `rgb(110,74,0)`). | `dark-2-focus-*`, `light-2-focus-*` |
| 3. Open a document from the section | PASS for the read, UNVERIFIED for the open path. The Documents control lists `task.md` and `context.md`. The inline preview shows content that I wrote only in the worktree copy ("...context document for TASK_2026_0002_bbbb at C:\Users\...\vr-s1\wt-demo"). That proves `tasks:readFolderMarkdown` read the sibling worktree, since main has no such folder. The "Open" button then opens a Display window, which is blank (M2). | `dark-3-*`, `dark-4-doc-opened.png`, `light-4-doc-opened.png`, `dark-4-display-window*.png` |
| 4. A link that exists nowhere | PASS. Copy: "Task folder not found in this checkout or any worktree" + "The folder may have been deleted or renamed.", with the id chip kept. Warning icon plus alert text. | `dark-5-*`, `light-5-*` |
| Extra: task that exists only in the open root | PASS. No source line (`main` case). Digest and status render. | `main-ctl-1-*` |

## Design system compliance

Source of expectation: design-spec §3.5, "muted line, `text-[11px] text-base-content-muted`, branch `font-mono truncate`".

| Item | Expected | Observed |
| --- | --- | --- |
| Source line size and weight | 11px muted, flex, gap-1 | 11px, `text-base-content-muted`, `gap-1`, line height 18px |
| Branch | `font-mono truncate` | mono, not truncated at 79px |
| Icon | `GitBranch` | `lucide` git-branch svg, `size-3`, `aria-hidden` |
| Tooltip | absolute worktree path | `title` and an in-flow detail line on focus |

## Accessibility audit

Criterion: WCAG 2.2 AA (4.5:1 for text under 24px, 3:1 for UI components and focus indicators). The repository declares none in the files I read, and the design spec §5 also names AA.

| Pair | Dark | Light |
| --- | --- | --- |
| Source line "From worktree" and branch (11px) on composited surface | 13.07 | 8.60 |
| Missing-state muted line (11px) | 13.07 | 8.60 |
| Title 13px and id chip 11px | 15.71 | 15.39 |
| Focus ring (2px, offset 2px) | near-white on dark glass, visible in `dark-2-focus-section.png` | `rgb(110,74,0)` on light glass, visible in `light-2-focus-section.png` |

- The "In Progress" status pill's contrast was not measured with a script (its text sits in nested nodes). It reads clearly in both themes.
- Focus order: the source line is reachable by Tab (`tabindex=0`). I did not tab through the entire panel stop by stop, so focus order across the whole screen is not reported.
- Semantics: the source line is a `p` with `aria-describedby` pointing at the detail element, which has `sr-only` text until focus. Screen-reader users get the path.
- Target size: the source line is 18px high and not a pointer target (focus-only), so the 24x24 rule is not applicable. The Documents and "Open" buttons are existing controls and were not measured.

## Visual performance

- No loading flash on the TASK section: the title and status were present at the first screenshot 3 s after selecting the session. Faster sampling was not done.
- Layout shift: M1 (35px on focus). The Documents expansion and the preview also grow the panel and add a vertical scrollbar, which narrows the content by about 10px (visible in `dark-4-doc-opened.png`, where the title truncation changes from "wrapping ..." to "wrappin..."). That is existing behaviour of the panel.

## Scenarios exercised and not exercised

Exercised: scenarios 1, 2, 3 (read and preview), 4; the `main` case (no source line); both themes at 1600x1000.

Not exercised:

- The session's own worktree (S1.1) via a persisted `worktreePath`. The imported session had none.
- `main-worktree-removed` ("Worktree removed · read from the main checkout") and `main-worktrees-unchecked` ("worktrees not checked"). I would have had to remove the worktree or break `git worktree list`, and the session had no `worktreePath` anyway.
- The "unresolved" copy ("Task folder not found in this checkout" / "Worktrees were not checked...").
- The "Task folder could not be read" copy for a resolved folder that reads empty.
- Path text of the opened document in the editor/Display window (M2: blank viewer).
- Narrow or other widths, hover tooltip (native `title` only), real provider sessions.

## Verdict

- Recommendation: APPROVE (PASS). Score 8/10.
- Confidence: MEDIUM-HIGH. The core behaviour and copy are verified in the real app in both themes. The session-worktree key and the other source-line variants are not, because they need a persisted worktree session.
- Key concern: M1, the focus-triggered 35px layout shift and wrapped path. Secondary: M2 needs an owner to confirm that the Display window blank is not new.
