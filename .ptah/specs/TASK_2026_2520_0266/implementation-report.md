# Implementation Report — TASK_2026_2520_0266

## Summary

Fixed the two stale assertions/locators in `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts`:

1. **Field info popover locator (`openInfo`, lines 244-247)**: replaced `field.locator('[role="dialog"]')` with a page-level locator bound to the clicked trigger's `aria-controls` id (`page.locator(\`[id=${JSON.stringify(panelId)}][role="dialog"]\`)`) after waiting for `aria-controls` to be populated.
2. **Session budget grid column count at 1168 px (line 296)**: updated `expect(columns, 'Session budget grid columns at 1168').toBe(2)` to `.toBe(1)` to match the intended single-column layout at 1168 px.

## Evidence

### 1. Field info popover location (CDK overlay outside `<ptah-field>`)

- `libs/frontend/ui/src/lib/surfaces/field.component.ts:113-139` — `PtahFieldComponent` renders the info trigger and panel inside `<ptah-native-popover>`:
  - Trigger (`:119-133`): `<button trigger ... [attr.aria-label]="'More about ' + label()" [attr.aria-expanded]="infoOpen()" [attr.aria-controls]="infoOpen() ? infoPanelId : null" aria-haspopup="dialog">`
  - Panel (`:134-136`): `<div content class="ptah-field__info-panel" [id]="infoPanelId" role="dialog" [attr.aria-label]="'More about ' + label()">` (no `data-testid` on the dialog panel itself; `infoTestId` is only on the `.sr-only` span at `:143`).
  - Panel ID (`:201-202`): `infoId = \`ptah-field-info-${fieldId}\`` and `infoPanelId = \`${this.infoId}-panel\``.
- `libs/frontend/ui/src/lib/native/popover/native-popover.component.ts:47-76` — `NativePopoverComponent` projects `<ng-content select="[content]" />` inside `<ng-template [cdkConnectedOverlay]="overlayPolicy" ...>`, which mounts the dialog in Angular CDK's `.cdk-overlay-container` under `document.body`, outside `<ptah-field>`.
- `libs/frontend/ui/src/lib/surfaces/field.component.spec.ts:397-401` and `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.spec.ts:330-332` — unit tests confirm `.ptah-field__info-panel` mounts in `OverlayContainer` with `role="dialog"` and `id === trigger.getAttribute('aria-controls')`.
- Tying the page-level locator to `trigger.getAttribute('aria-controls')` uniquely targets the opened field's dialog in `.cdk-overlay-container`, including when opened inside `voice-details-drawer` (`settings-field-info.shot.ts:358-368`).

### 2. Session budget grid columns at 1168 px (1 column is intended)

- `libs/frontend/chat/src/lib/settings/ptah-ai/orchestration-settings.component.ts:22-24,31-34` — Context Management (`ptah-orchestration-settings`) overrides the field-grid minimum column width on its host:
  - `style: '--ptah-field-grid-min-sm: 14.5rem; --ptah-field-grid-min-md: 14.5rem'` (`:33`).
  - Documented design intent (`:22-24`): *"The field grids of this page use a wider column minimum (14.5rem): the long field labels and unit suffixes do not fit a half column of the 470px content column at 1168px, so that width shows one field per row, and 1440px and wider still show three columns."*
- `libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts:271,394-411` — `.session-budget-grid` uses `<div ptahFieldGrid minColumn="md" class="session-budget-grid">` inside `ptah-orchestration-settings`, inheriting `--ptah-field-grid-min-md: 14.5rem` (232 px).
- `libs/frontend/ui/src/lib/patterns/form-section/field-grid.directive.ts:9,24` — `minColumn="md"` applies `grid-cols-[repeat(auto-fit,minmax(min(100%,max(var(--ptah-field-grid-min-md),calc((100%_-_2*var(--ptah-gap-field))/3))),1fr))]` with `gap-[var(--ptah-gap-field)]`.
- `libs/frontend/ui/src/lib/tokens/ptah-tokens.css:15,23,549` — `--ptah-gap-field` resolves to `--ptah-space-4` (`1rem` = 16 px); the default `--ptah-field-grid-min-md` (`14rem` = 224 px) is overridden to `14.5rem` (232 px) on the Context Management tab.
- Two tracks require `2 * 14.5rem + 1rem = 30rem` (480 px), which exceeds the ~470 px content column at 1168 px viewport width; therefore 1 column at 1168 px is the intended design.

## Check Results

| Check | Result | Notes |
| --- | --- | --- |
| `ptah_get_diagnostics` (`settings-field-info.shot.ts`) | PASS | 0 errors, 0 warnings (`typescript-compiler`). |
| `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.json` | PASS (exit 0) | No errors (`tsconfig.json` has `"files": [], "include": []`). |
| `npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` | PASS (exit 0) | No errors (note: `tsconfig.spec.json` does not include `src/design-preview`). |
| `npx tsc --noEmit` directly targeting `settings-field-info.shot.ts` (via scratch tsconfig extending `tsconfig.spec.json`) | 0 errors in changed file | 0 diagnostics in `settings-field-info.shot.ts`. Two pre-existing errors exist in imported fixtures outside the write set (`settings-advanced.fixtures.ts:65` and `settings-lanes.fixtures.ts:151`, missing `kimi` on `agent:listCliModels`). |
| `npx eslint apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts` | PASS (exit 0) | 0 errors (1 non-fatal `@nx/enforce-module-boundaries` warning due to no cached ProjectGraph). |

Playwright, build, serve, e2e, `nx`, and `npm run verify` were not run (per lane rules; coordinator runs the scenario).

## Additional Observation (Out of Scoped Two-Defect Fix)

- `apps/ptah-electron-e2e/src/design-preview/settings-field-info.shot.ts:300-302,393` (originally lines 297-299, 390) still asserts:
  `expect(metrics['autoHandoffHintLines1168'], 'Auto handoff description lines at 1168 px').toBe(1);`
- In `TASK_2026_2485_8cda`, `BOOLEAN_HELP.autoHandoffAtLimit` (`libs/frontend/chat/src/lib/settings/ptah-ai/session-budget-settings.component.ts:134-136`) was updated and approved as a 2-line hint at 1200x738 (`.ptah/specs/TASK_2026_2485_8cda/visual-review.md:32,36-43`, `decisions.md:122`).
- Left unchanged because it was outside the two specified defects and 1168 px line wrapping cannot be measured without running Playwright. The coordinator should expect line 393 to fail at 1168 px unless that assertion is also updated to match the approved multi-line hint.

## Coordinator follow-up (2026-12-17)

- Scenario run (verify lock, `main` build `57958d3c91` linked as the worktree dist):
  first run failed only at `autoHandoffHintLines1168` (expected 1, got 2), as the lane predicted.
- TASK_2026_2485_8cda D10 approved the 2-line auto-handoff hint ("Visual recheck after the copy
  change: PASS in dark and light (2-line hint)"). The coordinator set the assertion to 2.
- Second run: `1 passed (19.4s)`, 28 images in both themes, including
  `context-fields-dark-1168-after.jpg` and `context-fields-light-1168-after.jpg`.
- Test-only change: no renderer source changed, so no before/after UI comparison is needed.
