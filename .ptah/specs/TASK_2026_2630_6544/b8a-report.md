# B8a report

## Files changed

- `libs/frontend/mcp-apps-page/src/lib/components/apps-page.component.ts`: compact shows the conversation or full-height app pane with a visible switch. The composer stays at the bottom of the conversation pane; compact never evaluates the saved split width in the template or writes it through split gestures. Compact page padding is 12 px.
- `libs/frontend/mcp-apps-page/src/lib/components/apps-surface-panel.component.ts`: visible compact Back control and 44 px compact tab targets. The panel remains mounted across pane switches.
- `libs/frontend/mcp-apps-page/src/lib/components/space-connections-panel.component.ts`: full-screen compact dialog, wrapping row actions, 44 px raw inputs and accessible full names for truncated connection text.
- `libs/frontend/mcp-apps-page/src/lib/components/apps-page-splitter.spec.ts`: compact pane switch preserves the exact iframe element, restores focus, and leaves split state untouched. Covers the short-viewport compact media query.
- `libs/frontend/bots-ui/src/lib/bots-page.component.ts`: 12 px compact page padding and full-width wrapping filters.
- `libs/frontend/bots-ui/src/lib/bot-editor.component.ts`: compact form sections use one column, including short landscape; the save bar is in the scroll flow so it stays reachable without covering fields.
- `libs/frontend/bots-ui/src/lib/bot-list-row.component.ts`: 44 px compact row and retry targets; the full row name is available in a title when text is truncated.

## Focused checks

- Apps Jest: 4 suites, 56 tests passed; exit 0. Final changed splitter spec: 23 tests passed; exit 0.
- Bots Jest: 3 suites, 77 tests passed; exit 0.
- `tsc --noEmit` for `mcp-apps-page` and `bots-ui` library configs: exit 0 each.
- ESLint on all seven changed files: exit 0, no file warnings or errors. The Nx module-boundaries rule reported that no cached ProjectGraph was available and skipped itself.
- Prettier check on all seven changed files: exit 0.
- `ptah_get_diagnostics` after edits: no diagnostics in requested files. It reported 19 errors in unedited sibling files, including `bot-form-sections.spec.ts:91`, `space-connections-panel.component.spec.ts:27`, and shared testing/type files. Both changed libraries' focused library TypeScript commands pass; these sibling diagnostics are outside the write set.

## Decisions

- Use the approved `compact` breakpoint for one-pane Apps behavior, including 844 x 390. Evidence: approved design sections 4.4–4.6 and `LayoutBreakpointService`; the 606 px container query remains for medium stacking. Reversible.
- Keep the Apps surface component in the DOM and hide the inactive pane with CSS. Evidence: an MCP App frame must preserve state; the spec checks the same iframe element before and after switching. Reversible.
- Keep Bots Back wired to its existing `leaveDraft()` guard. Evidence: `bots-page.component.ts` already calls the guard before closing detail; no navigation rewrite was needed. Reversible.
- Override the three existing bot form section grids from the editor in compact. Evidence: their own width-only queries stack at 390 px but miss short landscape; the section files are outside this write set. Reversible.

## Other 390 px issues and visual review

- Apps library: no additional confirmed 390 px issue in the other components inspected. The transcript already flexes with `min-height: 0` and wraps message text (`apps-transcript.component.ts:59-80`).
- Bots library, outside the write set: `bot-skills-picker.component.ts:45,61,98` has raw remove, Add skills, and Done buttons without 44 px targets; selected skill IDs can also crowd the chip at line 38. `tool-id-chip-input.component.ts:29,39,67` has the same raw chip/remove and Add tool target issue. `bot-delete-dialog.component.ts:73-85` has small raw retention radio buttons.
- Electron visual review remains for the coordinator: both themes at 390 x 844, 390 x 470 with keyboard, 844 x 390, and 1280 x 800. Check Apps composer position with no messages, pane switch and Back focus, frame state, connections dialog; check Bots filters, form scrolling, save bar and unsaved Back guard. No Electron browser session was connected in this lane, and this lane cannot build or serve under the brief.

## Left out

- The other bot components above are outside this brief's write set. No sandbox, permission, Space isolation, shared control, or desktop layout code was changed.
- `angular-developer` and `tailwind-css-patterns` could not be loaded: this host exposed no skill-loading tool or listed skill catalogue. Repository instructions and source conventions were followed directly.
