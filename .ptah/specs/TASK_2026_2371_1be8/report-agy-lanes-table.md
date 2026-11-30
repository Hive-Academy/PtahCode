# TASK_2026_2371_1be8 — Lane report (antigravity): CLI lanes table

Skills: `angular-developer` and `angular-frontend-patterns` are not in this CLI's skill catalogue, so neither was loaded. I continued with the repository conventions.

## 1. Why Model and Effort open a popover instead of an inline select

The popover is a deliberate design choice. It is also **not free text**. The system-CLI Model popover is a type-to-filter combobox over that CLI's live model catalogue. The cell needs more than a `<select>` can hold:

| Reason | Evidence |
| --- | --- |
| Specified by the design plan and prototype (`#popoverMatrixModel` / `#popoverMatrixEffort`). A choice saves at once, with Undo, through `SettingsSaveFeedbackService`. | `libs/frontend/chat/src/lib/settings/ptah-ai/cli-model-effort-popover.component.ts:84-86` |
| The list comes from `agent:listCliModels`, loaded on demand for each CLI. Catalogues can be long (the list caps at 50 rows, `MAX_MODEL_SUGGESTIONS`), so the control filters as you type. It has loading, error and Retry states that a native select cannot show. | `cli-model-effort-popover.component.ts:87-90`, `:152-168` (error + Retry), `:185` (`ptah-provider-model-search-field`); `libs/frontend/ui/src/lib/native/provider-model-picker/provider-model-search-field.component.ts` header (filtered `computed`, cap of 50) |
| A saved id that is missing from the current list stays listed as "saved, not in the current list", so opening the control never changes the value. | `cli-model-effort-popover.component.ts:88-89`, `:390`, `:475` (Batch 52.7, commit `1a1d1b2f74`) |
| opencode and Pi take a `provider/model` id, so the popover shows a format hint. That is the "(e.g. anthropic/claude-sonnet-4-5)" text from the screenshot. | `cli-model-effort-popover.component.ts:71-76` (#67) |
| Ptah CLI instances use the full `ProviderModelPickerComponent`, fixed to the instance's provider, plus a model-count line (#45, commit `7dd06a8729`). | `cli-model-effort-popover.component.ts:265-287` |
| One cell holds both Model and Effort. Effort is a separate allowlist for each CLI (Pi: off..max), with a guard for unsupported saved values. | `lane-model-effort-cell.component.ts` (one cell, two popovers); `cli-model-effort-popover.component.ts` effort sections |
| Help copy explains what "Provider default" means and that the setting is saved globally. | `cli-model-effort-popover.component.ts:172`, `:274` |

There is no provider column. On system lanes the provider is part of the model id (`provider/model`). On instances it is fixed to the instance's provider and shown read-only in the detail header.

## 2. Popover clipping: cause and fix

**Cause** (from the code; I did not reproduce it on screen):
- The cell opened both popovers with `placement="bottom-start"`. `connectedPopoverPositions` (`libs/frontend/ui/src/lib/overlays/shared/overlay-positions.ts:45`) only produces start-aligned positions (below or above), with no end-aligned fallback.
- The overlay uses `flexibleDimensions` and `viewportMargin: 8` (`overlay-positions.ts:11-17`). The CDK subtracts the 8px margin twice on the start side: once in the narrowed viewport its fit test uses, and again for the bounding box (`_calculateBoundingBoxRect`, `node_modules/@angular/cdk/fesm2022/_overlay-module-chunk.mjs:1499-1501`). A panel that fits by less than that margin ends up in a box narrower than itself.
- The panel is `overflow: auto` (`native-popover.component.ts:83-86`), and its content has a fixed width of 17rem (`cli-model-effort-popover.component.ts:115`). The narrow box therefore gives a horizontal scrollbar, and the title, help text and input are cut off.
- The old column order put the Model column next to the right edge of the table, which made this case common.

**Fix (only in `lane-model-effort-cell.component.ts`):**
- New exported `lanePopoverPlacement(trigger, panelRem)`. On every open it measures the trigger against the viewport:
  - It keeps `bottom-start` while the panel fits after the trigger's left edge. The panel width is 18rem, or 25rem for an instance model (content width plus the panel's 2 × 0.5rem padding), plus 2 × 8px of margin.
  - Otherwise, if the left side has more room, it switches to `bottom-end`, so the panel grows leftwards from the trigger's right edge. The end side's bounding box math has no double margin.
  - CDK push stays as the last fallback.
- Model and Effort both use `[placement]="placement()"`. A new `toggle(field, event)` measures the trigger and then emits `toggled` as before, so the parent's one-popover state is unchanged.
- The projected `ptah-cli-model-effort-popover` element gets `class="block max-w-full [&>div]:max-w-full"`. If the panel is ever narrower than 17rem, the content now shrinks and wraps (the dialog already has `overflow-wrap:anywhere` and a `w-full` input) instead of scrolling sideways. While there is room, the width stays 17rem or 24rem.
- Keyboard, focus and close behaviour are unchanged. Enter or Space on the trigger fires the same click, and the CDK overlay, focus trap, Escape, backdrop close and focus restore all still come from `ptah-native-popover`.

## 3. Model column moved to right after Status

In `lanes-table.component.html`, the wide `colgroup`, the `thead` and every lane row now read **Order | Lane | Status | Model | Permission | Network | Enabled | (chevron)**.
- Group header rows, message rows, the detail row and the empty-state rows use `columnCount()` (8 wide, 5 or 6 collapsed) for their colspan. The column count did not change, so they needed no edit.
- The collapsed colgroup already had Model straight after Status.
- CSS sizes columns by `col.lane-*` class, not by position. The one positional selector, `th:nth-last-child(2)` (the Enabled header), still matches Enabled. No CSS change was needed.

## 4. Specs

`lanes-table.component.spec.ts`:
- The colgroup order assertion is updated to the new order.
- New assertions check the full header order and that a lane row has 8 cells, with cell 3 = `[data-lane-status]` and cell 4 = `cli-matrix-model`.
- New `describe('model popover placement (TASK_2026_2371)')`:
  - A trigger with room opens `bottom-start`, and the content carries the shrink classes.
  - A trigger near the right edge of the window opens `bottom-end`.

The visual and detail specs needed no change, and both pass.

## Changed files
- `libs/frontend/chat/src/lib/settings/ptah-ai/lane-model-effort-cell.component.ts`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.html`
- `libs/frontend/chat/src/lib/settings/ptah-ai/lanes-table.component.spec.ts`

## Checks (actual results)
- `npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath .../lanes-table.component.spec.ts .../lanes-table.visual.component.spec.ts .../lanes-table-detail.component.spec.ts` → **3 suites passed, 102 tests passed**.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` → **exit 0, no errors**.
- `npx eslint lane-model-effort-cell.component.ts lanes-table.component.html lanes-table.component.spec.ts` → **0 errors, 16 warnings**:
  - All 16 are `no-non-null-assertion` in older parts of the spec, none in lines I added.
  - The `@nx/enforce-module-boundaries` rule was skipped because there was no cached ProjectGraph.

## Not verified / limitations
- **No rendered screenshot.** The lane brief forbids serve and build, so I did not run the Electron renderer. The placement logic is tested in jsdom with a mocked trigger rect. The visual result on screen still needs an Electron visual review.
- **`typecheck-templates` for `ptah-extension-webview` was not run**, because the brief forbids `nx`. Plain `tsc` does not compile templates. The template bindings I added (`[placement]="placement()"`, `toggle('model', $event)`) were compiled by the Angular Jest preset (JIT) in the passing specs.
- I did not touch `cli-model-effort-popover.component.ts` or the shared `ui` overlay positions, because they are outside the write set. A shared fix would be to add end-aligned fallback positions in `connectedPopoverPositions` for `*-start` placements. It would help every popover, but it belongs to the ui lib.

## Decisions
- **Where to fix the clipping.** Options: (a) measure and flip placement in the cell; (b) add fallback positions in the shared ui `connectedPopoverPositions`; (c) change the popover content component. I chose (a). (b) and (c) are outside the write set; (a) fixes every place the cell renders (cell, detail, edit). Easy to revert.
- **Column move.** Model is moved in the wide layout only; collapsed was already in that order. Colspans come from `columnCount()`, which is unchanged. Easy to revert.
