VERDICT: REVISE

# Visual review, Usage dashboard Phase B (TASK_2026_2422_0dcd)

## Scope and limit: no rendered review was possible

This is a source-level review. No screenshots exist, so nothing was verified visually in dark or light.

Why the render was not run:
- The only design-preview path is `apps/ptah-electron-e2e/src/design-preview/usage-dashboard.shot.ts`. It runs through `design-preview.config.ts`, a Playwright Electron launch.
- Its `globalSetup` (`src/support/build-precheck.ts`) needs `dist/apps/ptah-electron/{main.mjs,preload.js,renderer/index.html}`. The worktree has no `dist/apps/ptah-electron`.
- The `dist` in the main checkout was built from a different source tree. It does not contain this change, so rendering it would prove nothing.
- What is needed:
  1. `npx nx build-dev ptah-electron` and `npx nx copy-renderer-dev ptah-electron`, run in the worktree, which the repo rule forbids without the user's ask.
  2. Then `node scripts/verify.mjs --exec --task usage-dashboard-shots -- node node_modules/@playwright/test/cli.js test --config apps/ptah-electron-e2e/design-preview.config.ts usage-dashboard.shot`.
- `usage-dashboard.shot.ts` also cannot capture the requested states as written. Its output directory defaults to `TASK_2026_2286_b442`, and set `PTAH_SHOT_DIR` to override it. It never expands the worktree list, pages it, focuses controls, opens `Info (N)` or sets a narrow width. The fixtures need capped-repository, unavailable-reason, 28-worktree and 91-worktree cases, and the shot needs expand, next-page and Tab steps.

Reviewed: `usage-dashboard.component.html` (diff), `usage-worktree-list.component.ts`, `stacked-bar-chart.component.html` and `stacked-bar-chart.geometry.ts`. Contrast figures are not measured, because no theme was rendered.

## Findings

1. **Serious. Repository identity is lost when two repositories share a folder name.**
   - Where: `usage-dashboard.component.html`, repository heading, and `repositoryDisplayName` in `usage-formatting.ts:137`.
   - Problem: the full path now appears only in a `title` tooltip. Two clones named `PtahCode` look identical. A `title` is unreachable by keyboard and by touch.
   - Screenshot: none (source-level).
   - Fix: when two or more repositories share a display name, append the parent folder (`PtahCode (projects)`) or show the path as a muted second line. Keep the `title`.

2. **Moderate. Full worktree paths are mouse-only.**
   - Where: `usage-worktree-list.component.ts:55`.
   - Problem: rows show only the folder name (`worktreeLabel`), and the full path is in `title`. Sibling worktrees with the same folder name cannot be told apart without a hover.
   - Fix: keep the `title`, and add a muted parent segment when labels collide, or make the row focusable with the path available to assistive technology.
   - Screenshot: none (source-level).

3. **Moderate. The capped and totals-unavailable notes are hidden while the list is collapsed.**
   - Where: `usage-worktree-list.component.ts:38-47`.
   - Problem: the collapsed line shows "28 worktrees" with no hint that totals are missing or the list is truncated. The user learns this only after expanding.
   - Fix: add a muted suffix to the toggle, for example "28 worktrees (totals unavailable)" or "(top 50 listed)".
   - Screenshot: none (source-level).

4. **Moderate. Next and Previous disabled state loses focus and there is no page announcement.**
   - Where: `usage-worktree-list.component.ts:72-95`.
   - Problem: pressing Next on the last page disables the focused button, so keyboard focus is stranded. The range label `Showing 11-20 of 91` is not a live region.
   - Fix: add `aria-live="polite"` to the range label, and move focus to the other button or the list when a button becomes disabled. Check the xs icon button footprint is at least 24x24 CSS px.
   - Screenshot: none (source-level).

5. **Moderate. Small hit areas on the disclosure controls.**
   - Where: `usage-worktree-list.component.ts:21-28` and the `Info (N)` `<summary>` in `usage-dashboard.component.html`.
   - Problem: both are `text-xs` with no padding, so their height is about 16 px. That is below the 24 px WCAG 2.2 AA target size unless the spacing exception applies. The focus ring offset is correct and uses the primary colour.
   - Fix: add `py-1 -my-1` or `min-h-6`.
   - Screenshot: none (source-level).

6. **Moderate. The not-recorded marker is low in visual weight, and its contrast is unmeasured.**
   - Where: `stacked-bar-chart.component.html:70-87,144-159`.
   - Problem: info-coloured stroke at 0.45 opacity, 1.5 px dashed, plus a rect stroke at 0.5 opacity with a `1 3` dash. On a light theme this is likely under the 3:1 non-text contrast, with the legend swatch, the `<title>` and the readout as the backup.
   - Fix: raise the hatch opacity to about 0.6 and verify at least 3:1 against `base-200` in both themes. Rendering is needed to confirm.
   - Screenshot: none (source-level).

7. **Minor. The band sits close to the x-axis labels at the minimum plot height.**
   - Geometry: baseline is y=214, the band is y=215-221, and labels are centred at y=232 (`viewH - 8`).
   - SVG scaling and label sizing: the SVG scales non-uniformly (`preserveAspectRatio="none"`). The labels are HTML at a fixed 11 px. At the 220 px minimum plot height (scale 0.92) the band ends near 203 px and the label top is near 206 px, a gap of about 3 px.
   - Larger plots: the gap grows, so crowding is only at the minimum height.
   - Fix: if the render shows contact, shrink the band to 4 and lower the labels.
   - Screenshot: none (source-level).

8. **Minor. The "Info (N)" label is vague.**
   - Fix: label it "Notes (N)" or "More about sources (N)" so it reads as plain language next to the actionable list.
   - Screenshot: none (source-level).

## Source-level checks that look sound
- The actionable source list is always visible. Info caveats sit in a `<details>`, and only actionable degradations raise the `partial` badge. Both lists use `role="list"` and `aria-label`.
- The worktree list rows use `grid-cols-[minmax(0,1fr)_auto_auto]` with `truncate` on the name, so long paths cannot overflow at narrow widths. The repository name uses `break-all`.
- Paging bounds are clamped, and a stale page falls back to the first. `aria-expanded` and `aria-controls` are wired, and the chevron animation respects `motion-reduce`.
- Not-recorded days use a different hatch slant and the info colour, so they do not read as unpriced days. A legend entry, a tooltip and a readout line exist, so the meaning is not colour-only.

## Re-review
Run the design-preview after a user-approved build, with the shot extended to the states listed above. Then re-check findings 1, 4, 6 and 7 against screenshots in dark and light at about 400, 900 and 1500 px.
