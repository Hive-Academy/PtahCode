# B9a implementation report

## Files changed

- `libs/frontend/ui/src/lib/patterns/settings-layout/settings-layout.component.ts`: navigation mode gains a compact, full-width vertical section list and a detail level with a labelled Back button. Rows have a 48 px minimum height. The list and footer scroll together in short landscape. The detail has 8 px outer gutters. Focus moves to Back on opening and to the selected row on return. Tabs mode and wide navigation keep their existing layout.
- `libs/frontend/ui/src/lib/patterns/settings-layout/settings-layout.component.spec.ts`: covers compact opening, Back focus, tabs isolation and wide navigation isolation.
- `libs/frontend/chat/src/lib/settings/settings.component.ts` and `settings.component.html`: opening without a target starts at the list; selecting or deep-linking to a section opens detail. Back retains the selected section. The old narrow icon-only Back to Chat action hides in compact detail; the labelled Back to Settings control is at the top. Back to Chat remains in the compact list header. Long custom endpoint text can break at any character.
- `libs/frontend/chat/src/lib/settings/settings.component.spec.ts`: covers list initial state, deep-link detail state and selected-section retention after Back.
- `libs/frontend/chat/src/lib/settings/feedback/settings-toast.component.ts` and its spec: compact portrait and short landscape override desktop drawer offsets with 8 px side gutters and safe-area-aware bottom placement. Drawer placement stays above its footer.
- `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`: removed the `settings: 'B9'` entry only.

## Phone behavior and causes

The existing navigation strip in `settings-layout.component.ts` at the navigation list classes was the confirmed page overflow cause: at 390 px, Decision matrix began at x=379 and Advanced at x=553; at 360 px, Context Management crossed the edge. The compact vertical list removes the strip. At 844 x 390, the prior fixed-height nav and pinned footer left only one row visible. Compact mode now lets the full nav, including footer, flow in the page scroll.

Other files inside Settings that can still need local review, outside this write set:

- `libs/frontend/chat/src/lib/settings/providers/provider-connection-card.component.ts:245` has a `min-w-[7rem]` card column; check dense provider cards at 360 px.
- `libs/frontend/chat/src/lib/settings/ptah-ai/decision-matrix-page.component.css:118` gives the matrix table a 28 rem minimum width. Its `.table-scroll` wrapper at line 114 supplies local scrolling; verify that it stays inside the page at 360 px.
- `libs/frontend/chat/src/lib/settings/providers/decision-model-row.component.html:97` has a 27 rem popover width with a viewport max width; verify popover placement at 360 px.

These are review points, not confirmed remaining page overflow. No files outside the write set were edited.

## Checks

| Check | Result |
| --- | --- |
| Focused UI Jest (`settings-layout.component.spec.ts`) | Exit 0, 29 tests passed |
| Focused chat Jest (`settings.component.spec.ts`, `settings-toast.component.spec.ts`) | Exit 0, 105 tests passed |
| `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json` | Exit 0 |
| `npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` | Exit 0 |
| `npx eslint` on the eight changed source/spec files | Exit 0; Nx module-boundary rule warned that no cached ProjectGraph was available and skipped itself |
| `npx prettier --check` on the same files | Exit 0 |
| `ptah_get_diagnostics` on changed source files | No diagnostics in requested files; it also reported 395 errors in unrelated sibling spec files, e.g. `resize-handle.component.spec.ts:6`. The focused library TypeScript checks above pass. |

## Decisions

- **Parent owns the compact level.** The Settings route already owns section selection and deep-link routing, so an optional layout input and Back output preserve that ownership. Reversible.
- **Use the breakpoint service for behavior and CSS for layout.** This follows the approved design and covers 844 x 390 short landscape. Reversible.
- **Keep section content mounted on Back.** Hiding the detail with CSS preserves child draft state and any child unsaved-change guard. Reversible.

## Left out and visual review

No live after-image was captured in this lane: the brief forbids serve, build and e2e. Compare against the supplied before captures at 360 x 740, 390 x 844, 844 x 390, 768 x 1024 and 1280 x 800. Check that all rows and the footer are reachable by page scrolling at 844 x 390; Back to Chat is reachable from the list; the labelled Back sits above the detail title; the 360 px page has no horizontal scroll; a deep link starts in detail; Back restores focus to the row; resizing to wide restores side-by-side layout; and a toast with an open drawer stays within 8 px side gutters above the safe area without covering Back.
