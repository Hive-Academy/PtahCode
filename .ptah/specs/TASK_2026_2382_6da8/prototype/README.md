# Prototype: Choose skills for your stack (compact tables), revision 1

Open `index.html` in a browser. The top bar is prototype chrome and wraps at any width: Theme (dark `anubis` / light `anubis-light`), Width (1180 / 600 / 400 frames, or Viewport = the real browser width), State (populated, loading, empty, load error, preview error, preparing install, consent, Analyze fallback, Team Builder).

URL parameters for captures: `theme`, `width` (`wide|sidebar|narrow|fill`), `state`, `open` (comma-separated item IDs, empty = none), `filter`, `item`, `other=1`, `selected=1`, `search=drizzle`, `draft=manual|blank`, `scoped=<itemId>`.

Interactive: verdict filter, Stack item select (exact ID, equal names distinct), Show all, row expanders (single open; the draft row stays pinned; Escape closes and returns focus), shared selection key across all tables, scoped Search for X, Write a skill by hand (per row and blank), Preview draft in the build table, discard dialog for dirty drafts, Show selected with Remove (focus moves to the next row), method Details, Other candidates, global search.

Tokens: hex values copied from `apps/ptah-extension-webview/tailwind.config.js`, `apps/ptah-extension-webview/src/styles.css` and `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`. Focus ring = `--ptah-link` (design-spec section 6). Container queries stand in for `PtahTableComponent` column hiding (`collapseBelow` 640, strict less-than); `syncSpans()` stands in for `visibleColumnCount()`. The consent modal is shown for context only.

Screenshots (`screenshots/`), taken with the Ptah headless browser, not in Electron: `wide-dark.png`, `wide-light.png`, `preview-error-light.png`, `loading-sidebar-dark.png`, `empty-sidebar-light.png`, `load-error-sidebar-dark.png`, `viewport-400x900-dark.png`, `viewport-400x900-draft-dark.png`, `viewport-400x900-light-selected.png`, `consent-dark.png` (round 0, unchanged state).

## Lane-introduced constraints

- [lane-proposed] Status badges inside table rows use `appearance="outline"` (filled err/info badges measure 4.22:1 on dark hover rows).
- [lane-proposed] `PtahTableComponent` gets one inert class, `ptah-table-scrollport`, on its existing inner wrapper; the bounded height and sticky header rules live in the onboarding table component, scoped to its host (replaces the round-0 `stickyColumnHeader` / `maxBlockSize` inputs).
- [lane-proposed] The review host sets `--ptah-focus-ring-color: var(--ptah-link)` for its subtree.
- [lane-proposed] Exact "Stack item" select in both modes; the round-0 free-text item filter is dropped.

Project rules applied: [project-rule] inline detail rows, unjudged fallback on the same tables, one row per stack item with nested candidates, bounded viewport with sticky header, no paging (`decisions.md` rows 10-12). Cross-reference: `../parity-inventory.md` (41 capabilities mapped in `../design-spec.md` sections 5.1 and 7).
