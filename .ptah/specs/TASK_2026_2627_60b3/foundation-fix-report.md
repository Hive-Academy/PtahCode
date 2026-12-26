# Foundation fix report

## Findings

1. **Machines:** `libs/frontend/machines-ui/src/lib/components/machines-view/machine-overview.component.ts:145` shows All machines below 768 px and under `compact`, with the compact display rule taking precedence. `machines-view.component.ts:16,382-386` uses the core compact query alongside the existing narrow query for focus after selection. `machines-view.component.spec.ts:446-470` checks the Back classes and return flow.
2. **Reviews:** `libs/frontend/review-runs-ui/src/lib/components/detail/review-run-header.component.ts:15` shows All runs under `compact` even when the 768 px hide rule matches. `review-runs-page.component.spec.ts:60-65` checks both classes on the rendered button. `review-runs-page.component.ts:105-114` delegates pane selection to InboxLayout; its open/back handlers contain no width-only focus condition to correct.
3. **List detail:** `libs/frontend/ui/src/lib/foundation/list-detail.component.ts:4-5,65-108` uses one single-pane condition for selection focus, Back focus return, and compact/resize transitions. It guards missing `matchMedia` and removes its listener on destroy. `list-detail.component.spec.ts:159-223` pins the query to core and tests focus at 844 px with compact matching, including a media transition and listener removal.
4. **Fixed-size parents:** `libs/frontend/chat/src/lib/components/file-suggestions/file-tag.component.ts:24` grows the badge; `libs/frontend/git-ui/src/lib/spot-editor/spot-editor.component.ts:124` lets the header grow and wrap; `libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-session-callout.component.ts:68,97` lets both callouts grow. `libs/frontend/chat/src/lib/components/molecules/attachment-tray/attachment-tray.component.ts:23-50` puts the 44 px remove target below the thumbnail in compact and keeps the blocked marker and name on the image. `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-header.component.ts:31,46` gives the menu trigger a 44 px box and moves its popup below it. `libs/frontend/chat/src/lib/components/molecules/agent-card/agent-card-header.component.ts:86` wraps crowded controls. No change to `canvas-detail/canvas-lane-tabs.component.ts:274`: its overflow button is outside the tablist and has no fixed-size parent; the shared compact minimum makes its used size 44 px. No change to `open-in/open-in-button.component.ts`: its buttons have no fixed-size parent within that component; the spot editor header was the clipping parent.
5. **Form controls:** `apps/ptah-extension-webview/src/styles.css:4455-4464` retains only the coarse-pointer 16 px font rule. `libs/frontend/ui/src/lib/form-controls/ptah-form-controls.css:55-62` gives input/select 44 px minimum height under compact; `rich-select/ptah-select.css:97-102` covers the rich-select trigger. Specificity and source order beat the smaller size rules without `!important`. Textareas and checkboxes are outside these selectors.
6. **Specs:** `libs/frontend/ui/src/lib/button/button-css.spec.ts:45-55` asserts compact rule order; `form-controls/form-controls-look.spec.ts:8-37` checks query parity, selector scope, order, and specificity marker. `foundation/list-detail.component.spec.ts:159-223` checks landscape focus and query parity. `surfaces/inbox-layout.component.spec.ts:45-53` checks component media styles and query parity. Machines and Reviews specs check rendered Back classes.

## Checks

- Focused Jest: ui 4 suites/36 tests, machines-ui 1 suite/30 tests, review-runs-ui 1 suite/9 tests; each exit code **0**.
- `npx tsc --noEmit --project <lib>/tsconfig.lib.json`: ui, machines-ui, review-runs-ui, chat, chat-ui, canvas, git-ui; each exit code **0**.
- `npx eslint` on changed TypeScript files, including the final inbox spec: exit code **0**. Twelve warnings remain in existing component code; no lint errors.
- Scoped Ptah diagnostics: requested files have no errors. The tool also reports errors in unrelated sibling files, while each changed library's focused `tsc` check passed.

## Visual check

- [x] Source checked for 844 × 390 compact precedence on both Back controls and single-pane focus.
- [x] Source checked for 44 px controls staying inside the file chip, image tray, spot header, callouts, canvas header, and agent card.
- [ ] Rendered screenshot comparison: no running preview or design reference was supplied, and build/serve are forbidden for this round. The coordinator should inspect these locations in the existing screenshot capture.

## Decisions

- Kept the ui library free of a core import; the exported compact query is pinned to core by a spec.
- Preserved the coordinator's existing list-detail and inbox-layout edits.
- The requested CLI skill names were not exposed in this lane's available skill catalog; implementation followed the repository's existing Angular and Tailwind patterns.
