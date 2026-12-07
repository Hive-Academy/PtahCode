# VR fix 1: visual-review-v2 findings VR-01..VR-13 and CE-01

The previous agent left uncommitted edits for every item. This pass mapped each hunk to an item and checked it against the review's suggested fix and the source. It also added the missing `buttonSize` spec on the shared `ptah-inline-confirm` and ran the focused checks. Nothing is committed.

Paths below are relative to `libs/frontend/`. `cc/` means `command-center/src/lib/components/`.

| ID | Status | Fix | Files |
|---|---|---|---|
| VR-01 | fixed | The typing zone has no static `flex` class. `[class.flex]="open()"`, `[class.hidden]="!open()"` and `[hidden]` are bound, so the collapsed zone is `display:none`. A spec checks the computed display through open, closed and open again. | `cc/command-draft-composer.component.ts` (+spec) |
| VR-02 | fixed | The tabs use `min-w-max flex-1` and the label is `whitespace-nowrap` instead of `truncate`. A container query hides the tab icons below 300 px of strip width. | `cc/command-rail-tabs.component.ts` (+spec) |
| VR-03 | fixed | The node-stats rows pass `[value]="display(row)"`, so the slot probe is not used, and they track by `row.label`. The sr-only "estimated" text stays in the slot. A spec covers repeated node switches. | `cc/command-node-stats.component.ts` (+spec) |
| VR-04 | fixed | A lane with no output shows the compact empty `ptah-state-panel`: "No output yet." while it runs, or "No output was captured. The agent failed / finished / timed out / was stopped." after it ends. | `cc/command-live-panel.component.ts` (+spec) |
| VR-05 | fixed | `stageCaption` is removed. The dock caption binds `page.store.caption()` and shows only spoken or heard words, with no node hint and no second live region. | `cc/command-center-page.component.ts`, `.html` (+spec) |
| VR-06 | fixed | The voice output group is `flex-nowrap`. The dock's third grid column is `minmax(min-content, 1fr)` and `.dock-side` has `min-width: min-content`. Under the 560 px container query the column resets to 0. | `cc/command-voice-output-controls.component.ts`, `cc/command-dock.component.ts` (+dock spec) |
| VR-07 | fixed (not seen rendered) | `.dock-side` has `padding-block: 36px`, which clears the 32 px corner icon group. The narrow layout resets it to 0. | `cc/command-dock.component.ts` (+spec) |
| VR-08 | fixed | The alert action is `ptahButton variant="outline" size="sm"` with `data-testid="dock-alert-action"`. | `cc/command-dock.component.ts` (+spec) |
| VR-09 | fixed | The completed hero says "Finished 2m ago" (or "Finished") and no longer repeats the Ran badge. | `cc/command-rail-header.component.ts` (+spec) |
| VR-10 | fixed | `ptah-inline-confirm` gets a `buttonSize: 'xs' \| 'sm'` input (default `xs`, so other users do not change). Stop work confirm uses `sm` (32 px). The Stop work trigger was already `sm`. | `ui/src/lib/patterns/inline-confirm/inline-confirm.component.ts` (+spec, added in this pass), `cc/command-session-controls.component.ts` (+spec) |
| VR-11 | fixed | `laneStatsRows` adds a Cost row when `usageTotals.costUsd` is usable, formatted with `formatCost` like the header. | `cc/command-rail-stats-rows.ts` (+spec) |
| VR-12 | fixed | The origin banner row is `min-h-6 flex-wrap`, so "Started by ..." wraps to a second line instead of being cut by "Open parent". | `chat/src/lib/components/molecules/agent-origin-banner/agent-origin-banner.component.ts` (+spec) |
| VR-13 | fixed (not seen rendered) | The textarea has a 2 px `focus-visible` outline with offset 2 and no shadow. Its specificity (1,6,0 with the emulated attribute) beats the glass 1 px inset rule (1,4,0) in `ptah-form-controls.css`. | `cc/command-draft-composer.component.ts` |
| CE-01 | fixed | The three single-item `@for` remount loops used identity tracking (`track id` over `[tabId]` / `[nodeId]`), which Angular reports as NG0956 when the whole list is replaced. They now loop over `retainedKeys()` / `nodeKeys()` (`{ id }` items) with `track key.id`. A spec checks that a new node id remounts the card and that no NG0956 warning is logged. | `cc/command-live-panel.component.ts` (+spec) |

## Files changed in this pass

- `ui/src/lib/patterns/inline-confirm/inline-confirm.component.spec.ts`: the host binds `[buttonSize]`, and a new test checks `btn-xs` by default and `btn-sm` when asked.

No files outside the original list were changed.

## Checks (focused only)

| Check | Result |
|---|---|
| `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` on 9 changed cc specs | PASS: 9 suites, 187 tests |
| same, `command-voice-output-controls.component.spec.ts` | PASS: 7 tests |
| `npx jest --config libs/frontend/ui/jest.config.ts ... inline-confirm.component.spec.ts` | PASS: 7 tests |
| `npx jest --config libs/frontend/chat/jest.config.ts ... agent-origin-banner.component.spec.ts` | PASS: 7 tests |
| `npx tsc --noEmit -p libs/frontend/{command-center,chat,ui}/tsconfig.lib.json` | PASS: 0 errors in each |
| `npx tsc --noEmit -p libs/frontend/{command-center,chat,ui}/tsconfig.spec.json` | FAIL with 25 / 394 / 16 errors. None are on a changed line. They are TS2737/TS1501 target errors in `libs/shared`, `libs/worker-protocol` and `transcript-noise.ts`, plus TS2352/TS2345 casts in specs this task did not touch. The 3 errors in `command-center-page.component.spec.ts` are at lines 951, 994 and 1012 (ResizeObserver entry casts). They are outside the changed hunks (around line 1847), so they predate this task. |
| `npx eslint` on all changed lib files | PASS: exit 0, no findings |
| Angular template compile (`typecheck-templates`, ngc) | Not run. It needs `nx` / `npm run verify`, which this brief does not allow. Jest's JIT compile rendered every changed template. PR CI runs the renderer build, which compiles the templates. |
| Electron visual re-check | Not run (a build is not allowed in this brief). VR-07 and VR-13 are pixel and focus findings, so they need a rendered check. |
