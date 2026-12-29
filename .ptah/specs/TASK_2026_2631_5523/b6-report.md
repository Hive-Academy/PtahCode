# B6 implementation report

## Files changed

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-inspector-dock.component.ts`: compact now includes phone portrait and landscape breakpoints as well as the existing board width rule. The rail and dock stay unmounted in compact. Details use the full height sheet, keep desktop dock state untouched, move focus to its close control, and return focus to the opening control on close.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-board.component.ts`: compact displays one pane even when a split is saved, hides the split menu action, blocks an open beside request, removes the split pane minimum width and horizontal scrolling, and wires the details opener. The saved split returns outside compact.
- `libs/frontend/canvas/src/lib/canvas-rail/canvas-focus-area.component.ts`: adds a visible, 44 px minimum “Session details” button beside the focus header.
- `libs/frontend/canvas/src/lib/canvas-detail/canvas-lane-tabs.component.ts` and `agent-dock-menu.component.ts`: raw lane tabs, overflow trigger and menu rows have 44 px minimum targets in compact.
- `libs/frontend/chat/src/lib/components/molecules/peer-session-send/peer-session-send.component.ts`: the raw peer session trigger has a 44 px minimum target in compact.
- `libs/frontend/chat/src/lib/components/templates/shell/navigation-drawer.component.ts`: at compact landscape sizes, the surface tiles occupy one horizontally scrollable row with 44 px targets, freeing vertical space for session rows. Portrait layout stays as before.
- `canvas-inspector-dock.component.spec.ts` and `canvas-rail-board.component.spec.ts` in the canvas rail directory: cover opener focus restoration and 844 × 390 compact split, sheet, and inert cleanup behavior.

## Focused checks

- Canvas Jest through `scripts/verify.mjs --exec`: exit 0; 5 suites, 239 tests passed.
- Chat Jest through `scripts/verify.mjs --exec`: exit 0; 2 suites, 15 tests passed.
- `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json`: exit 0.
- `npx eslint` on the nine changed TypeScript files: exit 0; 38 existing warnings in large files and the module boundary rule could not run without a cached Nx graph.
- `npx prettier --check` on the nine changed TypeScript files: exit 0.
- `ptah_get_diagnostics` scoped to changed files: no requested file errors. It reported 387 errors in sibling specs, including existing type mismatches in `canvas-rail-clear-finished.spec.ts` and `resize-handle.component.spec.ts`; both focused library TypeScript checks passed.

## Decisions

- Used `LayoutBreakpointService.isCompact()` OR the existing board width threshold for the inspector sheet. The brief requires landscape compact while preserving narrow desktop behavior. Reversible by changing that one computed expression.
- Kept the saved split and derived a compact-only visible split. This preserves the medium layout and desktop persistence while removing phone horizontal overflow. Reversible in the board's `splitVisible` computed value.
- Placed “Session details” beside the focus header because the existing header has no details control. It uses the existing `toggleDetails()` path. Reversible in the focus area template.
- Scoped the compact split-action CSS to `ptah-canvas-rail` because the menu can render outside the board through a portal. Reversible by removing the media rule.

## Left out

- `libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-card.component.ts:561`, `:585`, and `:609` use raw menu buttons with `min-h-8` (32 px) inside the phone rail drawer. These do not meet the 44 px compact target. That component is outside the B6 write set, so it needs a separate change.
- No files outside the allowed write set were edited. No desktop layout or persisted state migration was added.
- The host exposed no skill-loading tool. `ui-ux-designer` appeared in skill search, while `angular-frontend-patterns` did not, so neither skill could be loaded in this lane.

## Visual review

- A live browser screenshot was unavailable under the brief's no serve/e2e rule. Check 390 × 844 and 844 × 390 for a full width chat, a visible Session details opener and close button, no side inspector or split overflow, and focus return after closing the sheet. In landscape, confirm at least three session rows are visible with the surfaces on one scrollable row. Check 1024 px and wider for unchanged dock and split layout.
