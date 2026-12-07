# DQ fix B - Work list, rail tabs, page template (TASK_2026_2403_92eb, PR 2)

Paths are under `libs/frontend/command-center/src/lib/` unless stated.

## Files changed

- MODIFIED `components/command-work-list.component.ts`: DQ-02, DQ-04, DQ-05, DQ-09
- MODIFIED `components/command-work-list.component.spec.ts`: row selectors and assertions now target the shared row, plus new assertions for the empty state, the count badge and Space activation
- MODIFIED `components/command-rail-tabs.component.ts`: DQ-03, DQ-09
- MODIFIED `components/command-rail-tabs.component.spec.ts`: new test that the active tab has no glow and that the tabs use the type-role class
- MODIFIED `components/command-center-page.component.html`: DQ-02 (Stats), DQ-06 page part, DQ-07
- MODIFIED `components/command-center-page.component.css`: DQ-03 hairline and clip, B3 panel contract (12px gutters, 16px gap)
- MODIFIED `components/command-center-page.component.ts`: imports `PtahAlertComponent`, `PtahSectionHeaderComponent` and `PtahStatePanelComponent`, and adds `statsEmptyIcon = ChartColumn`
- MODIFIED `components/command-center-page.component.spec.ts`: notice, stats empty-state and "This session" header assertions
- MODIFIED (outside the write set, selector-only change) `integration/accessibility-list.spec.ts`, `integration/delegation-and-status.spec.ts` and `integration/failure-and-fallback.spec.ts`. The selector `ptah-command-work-list ul button` became `ul [role="button"]`. DQ-05 replaced the row `<button>` with `div[ptahListRow]`, so these three suites could not find the rows without this change. No assertions changed.

## Shared components per finding

| Finding | What changed |
|---|---|
| DQ-02 | Work and Stats empty states now use `<ptah-state-panel state="empty" density="compact" [icon]>` inside a `py-[var(--ptah-space-6)]` wrapper. The icons are `ListTodo` for Work and `ChartColumn` for Stats, which is the current name of BarChart3. The panel sits on the 12px gutter of `.rail-scroll`. The old 20px indent and the centered bare text are gone. |
| DQ-03 | The tab strip stays hand-written (reason below). The active tab now has a flat 1px `oklch(var(--s))` border and an `oklch(var(--bc)/0.1)` tint, or `--glass-sel` when glass is on. `glass-glow` is removed. Focus outlines use a negative offset, and `.rail-tabs` has `overflow: hidden`, so nothing spills past the 40px bar. The hairline under the tabs is now a visible `1px solid oklch(var(--bc) / 0.15)`; it was `var(--color-base-300)`. The roving tabindex, arrow/Home/End keys, aria-controls and the count `ptahBadge` are unchanged. |
| DQ-04 | `<span ptahBadge count status>` inside the section header. |
| DQ-05 | Each row is a `div[ptahListRow]` with `[title]`, `[meta]` and `[current]`. The provider mark and child glyph go in the `[leading]` slot, the state icon in `[trailing]`. The heading is `<ptah-section-header heading="Delegated work" [level]="2" size="group">`. The rows keep two lines (title and meta), the selected gold bar and tint from the shared row, and the depth indent through inline `padding-inline-start` (12/24/36/48). Each row is `role="button"` with a single tab stop; arrow keys wrap, and Enter or Space selects. The polite announcer is unchanged. |
| DQ-06 (page part) | "This session" is now `<ptah-section-header heading="This session" headingId="command-rail-session-stats" [level]="3">`, so `aria-labelledby` still resolves. The raw `<p>` empty state is now `ptah-state-panel` (see DQ-02). |
| DQ-07 | `<ptah-alert tone="warning" live="polite" [compact]="true">`. It keeps `role="status"`. The text is interpolated as before; no HTML is bound. |
| DQ-09 | The work-list footnote uses `text-ptah-caption` (it was `text-[11px]`). The tabs use `text-ptah-label` (it was `text-xs`). These Tailwind classes map to the `--ptah-text-<role>-*` tokens in `apps/ptah-extension-webview/tailwind.config.js`. Row title and meta type now comes from `ptahListRow`. |
| Icons | State and kind icons stay at 14px (`h-3.5 w-3.5`). Empty-state icons are 20px, rendered by the state panel. Both use the default lucide stroke. |

## Not possible, and why

- **`ptah-native-tab-group` for DQ-03.** It renders one `role="tabpanel"` directly under its strip, with its own namespaced ids. The rail keeps the tab bar outside the scroll region, places notices between the tabs and the panel, and keeps the Live panel mounted but hidden next to the switched panels. The rail tabs also accept ArrowUp/ArrowDown; the native group handles Left/Right only. Adopting it would mean restructuring the rail shell, which B3 says is sound, so the strip is restyled instead.
- **`aria-current` value.** `ptahListRow` sets `aria-current="page"` when `[current]` is true; the old row used `"true"`. Its host binding owns the attribute, so a template override would conflict with the shared component's behaviour. The spec now asserts `page`. If `true` is required, a `currentValue` input belongs in `libs/frontend/ui`.
- **Row element.** `ptahListRow` only matches a `div`, so each row is a `div role="button" tabindex` instead of a native `<button>`. Enter and Space are handled in `onKeydown`.
- **Template compile check.** `typecheck-templates` (ngc) was not run, because this lane may not use nx or `npm run verify`. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
- **No visual check this round.** These are source and spec changes only; there are no new Electron screenshots.

## Check results

- `npx eslint` on the 7 changed files in the write set and the 3 integration specs: 0 errors. One warning, `explicit-member-accessibility` on `activateDisplaySource` in `command-center-page.component.ts`, was already there and is not in a line this round changed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` on the work-list, rail-tabs and page specs plus the 5 `integration/*.spec.ts` suites: 8 suites passed, 120 tests passed.

## Out of scope observations

- `command-center-page.component.ts` is 814 physical lines. Lint has `max-lines: 700` (warn) with blank and comment lines skipped, and reported no warning. This round added about 12 lines.
- While editing, my script briefly turned the line endings of the touched files into CRLF. I converted them back to LF; all touched files are LF, matching HEAD.
