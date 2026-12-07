# Visual Review - TASK_2026_2413_6a32

Change under review: PR #1692, branch `fix/kanban-column-width`, commit `645b5113b8`.
The Kanban lanes now share the board width: the column host gets `flex-1 basis-0 min-w-[220px]`.
An empty Cancelled column stays a fixed 58px rail.
Source: `libs/frontend/tasks-ui/src/lib/components/board/task-column.component.ts:35-37` (host binding) and `:217-222` (`hostClass`).

## Summary

| Metric            | Value                                                      |
| ----------------- | ---------------------------------------------------------- |
| Overall score     | 9/10                                                       |
| Assessment        | APPROVED (Verdict: PASS)                                   |
| Visual breaking   | 0                                                          |
| Serious           | 0                                                          |
| Moderate          | 0 caused by this change (1 existing issue noted)           |
| Viewports tested  | 1600x1000, 1400x900, 1340x900 (measured only), 1100x900    |
| Screenshots taken | 9 (8 required + 1 extra)                                   |
| Components tested | Kanban board lanes container, task column, rail, task card |

Why 9 and not 10: the change itself has no defect, but the review did not cover a real window resize or more content shapes (see Residual uncertainty).
Why not 8: every K1 check passed on measured geometry in both themes.

## Environment

- **BEFORE (base = `main` @ `10daa37437`):** the build ran in `C:\projects\PtahCode` under the verify lock.
  - `npx nx build-dev ptah-electron` exited 0 (log: `.ptah/tmp/vr-build-main.log`).
  - `build-dev` does not build the renderer. The `dist/.../renderer` folder was 2 days old, so I also ran `npx nx copy-renderer-dev ptah-electron` under the lock. It exited 0 (log: `.ptah/tmp/vr-build-main-renderer.log`).
  - Check: the renderer chunk contained `w-[242px] flex-shrink-0` and did not contain the new class.
  - Launched with `launch.js --remote-debugging-port=9333`.
- **AFTER (worktree):** the same two builds ran under the lock with `--task electron-build-p6` and `electron-build-p6-renderer`. Both exited 0. Logs are in the worktree's `.ptah/tmp/vr-build-p6*.log`.
  - Check: the renderer chunk contained `min-w-[220px] flex-1 basis-0` and no `w-[242px]`.
  - Launched with `--remote-debugging-port=9334`.
- **Driver:** Playwright `connectOverCDP`, using a throwaway script outside the repo (since deleted). The renderer loaded from `file:///.../dist/apps/ptah-electron/renderer/index.html`.
- **Data:** a temp workspace (`%TEMP%\vr-kanban\ws`) with 24 copied `task.md` carriers: 6 each of backlog, in_progress, in_review and done.
  - There were no cancelled tasks, so the empty-Cancelled rail path shows.
  - Blocked is empty too, so the "No tasks" lane shows.
- **Themes:** set with the app's own theme menu (Change theme > Glass > "Ptah Glass Light" / "Ptah Glass"). `data-theme` was `ptah-glass-light` / `ptah-glass`. The app was left on `ptah-glass`, the theme the user had set before.
- **Viewport method:** Electron does not support CDP `Browser.setWindowBounds`. Widths were set as CSS viewport overrides with `Emulation.setDeviceMetricsOverride` at DPR 1. The window itself was 1920 wide.
- **Sample:** these widths are an audit selection, not a support contract. 1600 is wide. 1400 is just above the fit threshold. 1340 is just below it. 1100 matches the old `min-[1100px]` breakpoint.

## Screenshots

| Screenshot                    | Theme            | Width | Before/after | Observation |
| ----------------------------- | ---------------- | ----- | ------------ | ----------- |
| before-light-wide-1600.png    | ptah-glass-light | 1600  | before       | Five 220px lanes and the 58px rail end at x=1282. That leaves a **270px empty band** inside the 1504px lanes container. Cards are 184px wide, with heavy title truncation. |
| before-light-narrow-1100.png  | ptah-glass-light | 1100  | before       | Lanes are 220px. Container 1004 / scroll 1250, so it scrolls horizontally. |
| before-dark-wide-1600.png     | ptah-glass       | 1600  | before       | Same 270px empty band as in light. |
| before-dark-narrow-1100.png   | ptah-glass       | 1100  | before       | Same geometry as light narrow. Scrolls horizontally. |
| after-light-wide-1600.png     | ptah-glass-light | 1600  | after        | Five lanes are 271px each, plus the 58px rail. The rail's right edge is at 1536, which is the container's 16px padding, so there is no empty band. No horizontal scroll (1504/1504). Cards are 235px wide and titles wrap to 2 lines. |
| after-light-narrow-1100.png   | ptah-glass-light | 1100  | after        | Lanes clamp at 220px. Scroll width 1250 > 1004, so it scrolls horizontally. The rail is 58px. Same as before. |
| after-dark-wide-1600.png      | ptah-glass       | 1600  | after        | Same geometry as light wide (271px lanes, 16px trailing padding only, no scroll). |
| after-dark-narrow-1100.png    | ptah-glass       | 1100  | after        | Lanes 220px, rail 58px, horizontal scrollbar visible at the bottom of the board. |
| after-dark-fit-1400.png (extra) | ptah-glass     | 1400  | after        | Lanes are 231px, filling 1304/1304 with no scroll. This confirms the board does not scroll horizontally while the minimums fit. |

At 1340 (measured, no screenshot) the container is 1244px, below the 1250px sum of minimums. Lanes clamp to 220px and the board scrolls by 6px, as designed.
Fit threshold: lanes container ≥ 1250px (5x220 + 58 + 5x12 gap + 32 padding), which is a viewport of about 1346px with the side rails collapsed.

## K1 checks

| Check | Result | Evidence |
| ----- | ------ | -------- |
| Wide: columns fill the width, no empty band | PASS | The 1600 empty band went from 270px before to 16px after, and 16px is the container's `p-4` padding. Shots: after-light-wide-1600.png, after-dark-wide-1600.png. |
| Wide: no horizontal scrollbar when the sum of minimums fits | PASS | 1600: scrollW = clientW = 1504. 1400: 1304 = 1304 (after-dark-fit-1400.png). |
| Narrow: horizontal scroll, columns ≥ 220px | PASS | 1100: scrollW 1250 > clientW 1004, every expanded lane exactly 220px. 1340: lanes 220px, scrolls. Shots: after-*-narrow-1100.png. |
| Cards fill the column width | PASS | Card width = lane width − 36px at every width: 235 of 271, 195 of 231, 184 of 220. The 36px is the `p-3` padding plus the scroll gutter. Before, the card was fixed at 184px. |
| Empty Cancelled column is a 58px rail | PASS | "Cancelled column, empty" measured 58px at 1600, 1400, 1340 and 1100, in both themes. The rail does not grow (`flex-none`). |
| No overlap or clipping | PASS | Lane x positions step by width + 12px gap with no overlap, and the last lane ends inside the container padding. The lanes add no new clipping: elements inside cards that overflow went from 18 at 220px to 0 at ≥231px. The one remaining clip is the existing label chip noted under Defects. |
| Dark and light both OK | PASS | Each light/dark pair gave the same geometry. Lane surfaces, borders and the rail render correctly in both (screenshots above). |

## Defects

No defects come from this change.

Observed, existing on `main`, out of scope:

1. **Minor, existing.** On narrow cards (≤ 220px), the `agent-permission` label chip on Backlog card TASK_2026_1192 runs past its pill border. It shows in before-light-narrow-1100.png and after-dark-narrow-1100.png, and in both 1600 before shots. The new wider lanes give it more room but do not fix it. Track separately against the task-card label chip styling. It is not a regression.
2. **Not a defect (note).** At viewports ≤ 1100px the old design used 242px lanes. The new minimum is 220px at every width. That matches the intent in context.md (one 220px minimum) and does not visibly change the rendering at 1100.

## Residual uncertainty

- Widths came from CDP viewport emulation, not an OS window resize, because Electron has no `Browser.setWindowBounds`. CSS layout is the same either way. Window-chrome effects were not checked.
- One dataset was used: 6 cards per active lane, an empty Blocked lane, and no cancelled tasks.
- Not covered:
  - a non-empty Cancelled lane (all six lanes at flex-1)
  - an open task detail drawer narrowing the board
  - a lane under an active filter
- Focus and hover states were not re-tested, because the change only touches lane sizing.

## Verdict

**PASS** (APPROVED, 9/10, confidence HIGH). The change does what it claims in both themes:
- Wide boards fill edge to edge, with no empty band and no scrollbar while the minimums fit.
- Narrow boards scroll with 220px lanes.
- Cards stretch with their lane.
- The empty Cancelled rail stays at 58px.

## Cleanup done

- I closed both Electron instances I started (ports 9333 and 9334) with CDP `Browser.close`. Afterwards, no `electron.exe` process for PtahCode or Ptah Dev was running.
- **Shared profile:** another session's dev instance (worktree `command-center-rail`) held the `Ptah Dev` single-instance lock.
  - My first AFTER launch quit and passed its workspace argument to that instance. I waited until that instance exited on its own; I did not stop it.
  - I then removed every `vr-kanban` entry from `%APPDATA%\Ptah Dev\global-state.json`, in both `ptah.workspaces` and `ptah.recentWorkspaces`. I did this with no instance running, kept the original compact JSON format, and reset `activeIndex` to the remaining `testrepo` folder.
  - A grep found no other `vr-kanban` reference in Ptah Dev or `~/.ptah-dev`.
- I deleted the temp workspace and helper scripts (`%TEMP%\vr-kanban`, including a backup of the state file).
- I edited no tracked file. The main checkout shows only a ` M .gitignore` that was already there before this review. I did not touch it.
- Build outputs went only to the git-ignored `dist/` and `.ptah/tmp/` folders in each checkout.
- The theme was left on `ptah-glass`, the user's original.

## Decisions

- **Renderer build.** The brief named only `build-dev`, which does not build the renderer, so screenshots would have shown an old bundle. I added `copy-renderer-dev` under the same lock for both checkouts.
  - Evidence: the `apps/ptah-electron/project.json` `build-dev` and `copy-renderer-dev` targets, and the 2-day-old renderer timestamp.
  - Reversible: yes. Output is in git-ignored `dist/` only.
- **Theme pair.** I used the brand "Ptah Glass Light" / "Ptah Glass" pair, not the generic Light/Dark, because Ptah Glass was the user's active theme.
