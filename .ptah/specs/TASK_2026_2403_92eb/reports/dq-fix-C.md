# DQ fix C: rail header, node stats, Display (DQ-06 component part, DQ-08, DQ-09)

Worktree: `C:\projects\PtahCode\.claude-worktrees\command-center-rail`.
All files are under `libs/frontend/command-center/src/lib/components/`.

## Files changed

- MODIFIED `command-rail-header.component.ts`: type-role classes and label icons (DQ-08, DQ-09).
- MODIFIED `command-rail-header.component.spec.ts`: one assertion changed (`Updated —`), one icon assertion added.
- MODIFIED `command-node-stats.component.ts`: replaced the hand-rolled grid, scoped CSS and raw `<h3>` with shared components (DQ-06).
- MODIFIED `command-node-stats.component.spec.ts`: the render helper now waits one stable cycle. The selectors follow the new markup, and assertions for the shared components were added.
- MODIFIED `command-rail-display.component.ts`: state panels, alerts, button icons and type tokens.
- MODIFIED `command-rail-display.component.spec.ts`: assertions added for the state panel, the button icons and `ptah-alert`.
- MODIFIED `command-rail-display-card.component.ts`: replaced `text-xs` and `text-[11px]` with type-role tokens.
- `command-rail-display-card.component.spec.ts`: no change was needed. It passes as before.

## Shared components used, per finding

**DQ-08, header**
- The 4 rows, the 7rem block, no wrapping, `—` with sr-only "not available", and the h2 with `aria-describedby` are all unchanged.
- Labels (`dt`) use `text-ptah-label text-base-content-muted` (12 px, weight 500, muted). Each label leads with a 14 px lucide icon (`h-3.5 w-3.5`, the same size as the state icon): Cpu for Provider, Clock for Elapsed, ListChecks for Work or Task.
- Values (`dd`) use `text-ptah-hint text-base-content` (12 px, weight 400, full contrast). Label and value now differ in weight, colour and glyph. The gap between them is 6 px.
- Row 3 still shows `ptah-provider-mark` (or `ptah-monogram-tile` for an unknown provider) before the provider name. At idle with no provider the build shows `—`, because there is no data.
- Row 1 uses `text-ptah-caption`. Row 2 uses `text-ptah-section-title`, or `text-ptah-body` for "No agent selected". The state word uses `text-ptah-label`.
- With a node selected and no `updatedAt`, row 1 shows `Updated —` (VR-01). With no node it still shows the bare `—`.

**DQ-06, Stats "This node"**
- The heading is `ptah-section-header heading="This node" size="group" [level]="3" [headingId]`. The `section` keeps `aria-labelledby`.
- The figures are `ptah-description-list density="compact"` with `div[ptahDescriptionItem]` rich rows. Each value is a `truncate font-semibold tabular-nums` span. The `~` prefix and the sr-only " estimated" are kept.
- The empty state ("Stats appear after the first turn.") and the missing state ("No session data for this agent.") use `ptah-state-panel state="empty" density="compact" [icon]` with BarChart3, wrapped in `py-[var(--ptah-space-6)]` (24 px, B3).
- The scoped `.stats-grid` CSS is removed.
- I chose the description list over a `ptah-stat-card` grid. The prototype's "This node" is a label/value list, not tiles. Stat cards would also lose the sr-only "estimated" text, because `value` is a plain string input.

**Display**
- **Empty state:** `ptah-state-panel density="compact"` with the Monitor icon, inside 24 px of block padding.
- **Worker state:** `ptah-state-panel density="compact"` with the MonitorOff icon. "Show orchestrator" is the panel's own action, which renders as a ghost `ptahButton`.
- **Detached state:** `ptah-state-panel density="compact"` with the MonitorUp icon and body "The Display window is open.". It sits inside a `role="status"` wrapper above the cards, which stay.
- **Gutter:** compact density is left-aligned on the 12 px `.rail-scroll` gutter. No horizontal padding is added.
- **"Open Display window":** `ptahButton variant="primary" size="sm"` with a MonitorUp icon. `ptah-button.css` sets the icon size for each button size.
- **Error row:** `ptah-alert tone="error" live="assertive" compact` (role alert).
- **Deferred-panel load failure:** `ptah-alert` with the Retry `ptahButton` in the `alertAction` slot.
- **"New" chip:** already `ptahBadge appearance="outline"`. Unchanged.
- **Cards:** still whole-card buttons with `aria-current` and the 2 px bar.

**DQ-09**
- No `text-xs`, `text-sm` or `text-[11px]` is left in the four components.
- The new-count and detached lines use `text-ptah-caption`. The loading text uses `text-ptah-hint`.
- The card title uses `text-ptah-label font-semibold`. The card meta uses `text-ptah-caption`.

**Icons**
- Lucide icons with the default stroke throughout.
- 14 px for inline and label icons. 20 px for empty-state icons, matching DQ-01.
- Button icons are sized by the button.

## Not possible / deviations

1. **"Show orchestrator" has no icon.** It uses the state panel's built-in `actionLabel`/`(action)`, as the coordinator directed. That button renders a ghost `ptahButton` with no icon slot.
   - Follow-up if wanted: add an action icon input in `libs/frontend/ui`.
2. **Type tokens.** There are no `--ptah-type-*` tokens. DQ-09 maps to the `text-ptah-<role>` utilities, which `apps/ptah-extension-webview/tailwind.config.js` builds from `--ptah-text-<role>-size/-leading/-weight`.
3. **Not touched (other agents' files):**
   - The page's "This session" raw `<h3>` and its `stats-empty` `<p>` (`command-center-page.component.html:305-320`, the page part of DQ-06).
   - `command-work-list`.
   - The tabs.
   - `libs/frontend/ui`.

## Check results

- **Specs:** `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <the four specs>` → 4 suites, 36 tests passed.
- **Lint:** `npx eslint <the 7 changed files>` → exit 0, no output.
- **Typecheck:** `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` → exit 0.
- **Not run (per brief):** Angular template compile (`typecheck-templates`) and the page spec. The coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`. The page spec checks only the stats text content, which this change keeps.
- **Not done:** no visual check in Electron.
