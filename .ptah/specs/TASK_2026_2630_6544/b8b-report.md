# B8b report

## Files changed

- `libs/frontend/dashboard/src/lib/components/plan-limits/plan-limits-panel.component.ts`: compact board headers no longer collide; each provider's window lines use the full card width, with 44 px rows and a wrapping card header.
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-dashboard.component.html`: the raw partial badge and Notes summary gain compact touch height; the chart control row wraps.
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-breakdown-table.component.ts`: model and day tables sit inside a bounded horizontal scroll guard; the heading and view controls wrap.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.css`: compact stage height is 120–210 px in portrait and 64 px in short landscape, the dock follows immediately, the rail header and 44 px tabs follow, and controls scroll horizontally. Compact padding is 12 px. The voice header stays one row with horizontally scrollable controls. Existing reduced-motion rules remain in force.
- `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`: CSS assertions tolerate formatting and pin the compact stage and tab sizes.
- `libs/frontend/bots-ui/src/lib/bot-skills-picker.component.ts`, `tool-id-chip-input.component.ts`, and `bot-delete-dialog.component.ts`: raw compact buttons and retention radios gain 44 px targets. Long selected IDs truncate with full IDs in `title`.

## Phone behavior and decisions

- **Plan rows:** chose a full-width window line beneath the nearest-limit ring. The existing row has fixed ring and figure columns; at 390 px their combined minimum exceeds the card. This choice changes only compact CSS and is reversible.
- **Voice header:** kept all actions and used horizontal scrolling within its action group. The source header wraps into four rows at 390 px; the page stylesheet can fix it within this lane's write set. This choice is reversible.
- **Tables:** used a local `[data-guard-scroll-x]` wrapper for the breakdown tables. The `ptah-table` component already has its own scrollport; the wrapper makes the phone overflow boundary explicit. This choice is reversible.
- **Skills:** `ui-ux-designer` is installed but no skill-loading tool is exposed to this lane. `angular-frontend-patterns` was absent from the available skill search. The approved design spec and existing source patterns supplied the design and Angular guidance.

## Checks

- Dashboard focused Jest (plan limits, usage dashboard): exit 0, 2 suites and 69 tests passed.
- Command Center focused Jest: exit 0, 1 suite and 80 tests passed after the final tab change.
- Bots focused Jest (delete dialog, editor): exit 0, 2 suites and 41 tests passed.
- `tsc --noEmit --project` for dashboard, command-center and bots-ui `tsconfig.lib.json`: exit 0 each.
- ESLint on changed source and spec files: exit 0, no errors. It reports that CSS has no matching ESLint configuration and the Nx module-boundary rule has no cached ProjectGraph.
- Prettier check on all changed source and spec files: exit 0.
- Scoped `ptah_get_diagnostics`: no errors in requested TypeScript files; 29 errors in sibling specs and shared files outside this write set. The library `tsc` checks above pass.

## Left out and other 390 px findings

- `libs/frontend/dashboard/src/lib/components/dashboard-grid/dashboard-grid.component.html:2-11`: the Back to chat action shares the header with the title and description, and the page wrapper uses `p-ptah-surface` instead of compact 12 px padding. This file is outside the write set, so the measured dashboard header defect and analytics page padding remain.
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-top-sessions.component.ts:74-84`: the Top sessions table has no explicit `[data-guard-scroll-x]` wrapper. Its shared `ptah-table` scrollport handles overflow, but this does not meet the brief's explicit guard marker for every table.
- `libs/frontend/dashboard/src/lib/components/usage-dashboard/usage-worktree-list.component.ts:65-67`: worktree rows use `py-1` and can fall below the 44 px compact row target. Outside the write set.
- `libs/frontend/command-center/src/lib/components/command-center-header.component.ts:11-45`: the underlying header still contains a wrapping action row; the page stylesheet fixes it in this surface. A direct component fix would be outside the write set.
- `libs/frontend/command-center/src/lib/components/command-center-start.component.ts:92`: `md:grid-cols` applies to 844 x 390 landscape despite the viewport being `compact`. Outside the write set.
- `libs/frontend/command-center/src/lib/components/command-rail-tabs.component.ts:74-77`: tabs are 40 px in the underlying component; the page stylesheet raises them to 44 px in compact. A direct component fix would be outside the write set.
- No analytics store files or B8a files were edited by this lane.

## Visual check

No browser session was active, and this lane was forbidden to run build, serve, dev or e2e. Rendered geometry remains unverified. At 390 x 844 inspect the plan-limit window lines, chart labels, dock, and rail header; at 844 x 390 inspect the dock and horizontally scrollable header actions; at 360 px inspect page overflow and long IDs. Compare 1024 px and wider against the prior desktop appearance.
