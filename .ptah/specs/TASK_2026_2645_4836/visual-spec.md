# Visual spec: Memory page and Knowledge entry (TASK_2026_2645_4836), rev 2

Rev 2 answers `design-review.md` (13 findings). Mock-up: `mockup/memory-page-mockup.html`
(self-contained, invented data; sections a–e). Grouping ideas: `grouping-ideas.md`. Earlier
decisions of `docs/design-system/thoth/` stay: graph is the main view, List and inspector stay,
semantic + subject + session edges from `memory:graph`, Sigma.js + graphology, `ptah-select`
and `ptah-field`, motion (D §9). Sources: `T` = `libs/frontend/ui/src/lib/tokens/ptah-tokens.css`,
`D` = `docs/design-system/thoth/thoth-design-spec.md`.

## 1. Type floor

All informative text on the Memory and Knowledge pages is at least 14 px
(`--ptah-text-body-size` 0.875rem, T). That covers tab labels and tab meta, counts, stats,
search feedback, the legend, chips, filter panel text and hints, graph node labels and hull
labels (canvas text 14 px), the inspector, the graph summary and the Thoth sidebar tiles
(unit and description go from `text-[11px]` to 14 px). The native tab group's 10 px count
badge is not used.

Field labels on these pages are also 14 px: the filter panel and the header do not use the
12 px floating label of `ptah-select` / `ptah-field`; each control gets a visible 14 px
`<label>` (or `aria-labelledby` to a 14 px label) above it. The shared components do not
change. (Round 2 finding 02.)

## 2. Layout grid and heights

Rows: panel and card padding 12 + 12 (`--ptah-space-3`) · header row 40 (`--ptah-control-h-md`)
· gap 8 · tab bar 48 · gap 8 · **graph frame** (`flex: 1; min-height: 0`) · padding 12 + 12.
Fixed chrome 152 px. Each alert row adds 48 px.

| Window | Graph frame | Share | Canvas (frame − 46) | Share |
| --- | ---: | ---: | ---: | ---: |
| 1280 x 800 | 648 | 81.0 % | 602 | 75.3 % |
| 1920 x 1080 | **928** | **85.9 %** | 882 | 81.7 % |
| 3440 x 1440 | 1,288 | 89.4 % | 1,242 | 86.3 % |
| 390 x 844 (96 px top nav, 8 px padding) | 628 | 74.4 % | 582 | 69.0 % |
| 1920 x 1080 + paused alert + index banner | 832 | 77.0 % | 786 | 72.8 % |

Measured in the mock-up (headless Chromium): 85.9 % / 81.7 % at 1920 x 1080, 81.0 % / 75.3 % at
1280 x 800, phone 628 px (74.4 %) / 582 px (69.0 %).

**Height chain.** Every link from the window to Sigma gets `display: flex; flex-direction:
column; flex: 1; min-height: 0` (or `height: 100%`):
`thoth-shell` panel section (today `overflow-y-auto`) → `ptahMotionStage` wrapper → the
`ptah-motion-panel` div → `ptah-memory-curator-tab` host → `surface-1` card → native tab group
host → its `role="tabpanel"` (`native-tab-group.component.ts`, add a `fill` input) →
`ptah-memory-graph-view` host → `.graph-pane` → `.graph-grid` → `.graph-main` → `.graph-canvas`
→ `ptah-memory-graph-canvas` host (`height: 100%`, no `min-height`) → Sigma container
(`absolute inset-0`). **One floor only**: the Memory panel wrapper has `min-height: 34rem`
and the Thoth panel section scrolls below it. Remove `min-height: 20rem` (canvas host),
`26rem` (`.graph-canvas`) and `34rem` (`.graph-grid`). Other Memory views and other Thoth tabs
keep their normal page scroll (the chain applies to the Graph view only).

## 3. Compact header

One 40 px row: "Memory" (page-title 20 px / 600) · Memory switch (`input[ptahToggle]`, label
"Memory is on" / "Memory is paused") · info button (`ptahIconButton`, "About Memory") opening a
`ptah-popover` with the description and the pause help · spacer · tier stats.

- `ptah-memory-pause-switch` `variant="inline"`: no bordered card; help in the popover; save
  error stays in its live region and shows as a one-line alert under the row.
- `ptah-instrument-band` `density="inline"`: label 14 px muted + value 14 px / 600 mono pairs,
  split by a 1 px border. Segments: Core, Recall, Archival, Last curated. The Code index count
  leaves the band for the Code index tab (test id `memory-stat-code-index` moves with it).
- Pane < 900 px: stats on a second 32 px row. Pane < 600 px: behind a "Details" disclosure.
- Alerts are compact `ptah-alert`s (one line, 40 px, actions right), at most two rows:
  1. Paused: "Memory is paused. Curation and new captures stop until you turn Memory on."
  2. Indexing banner, one per state, actions kept from `memory-indexing-banner`:

| State | Banner | Actions | Code index tab meta |
| --- | --- | --- | --- |
| indexing | "Indexing code 42 % · 312 of 740 files" + 2 px progress line under the tab bar | Cancel | "● Indexing 42 %" (run ink) |
| paused | "Code indexing is paused at 42 %." | Resume, Cancel | "● Index paused" (need ink) |
| never-indexed | "This workspace has no code index yet." | Index now | "● Not indexed" |
| stale | "Code index is out of date." + commits behind | Re-index, Dismiss | "12,408 · ● Out of date" |
| code-only-no-memory | current copy | current | "12,408 symbols · ● Indexed" |
| error | "Code indexing failed. Details are in Health." | Index now | "● Index error" |
| indexed, loading, no-workspace | none | — | "12,408 symbols · ● Indexed" / "—" / no meta |

## 4. Tab bar (prominent)

`ptah-native-tab-group` `variant="prominent"`, new tab fields `icon` and
`meta: { text; state?: 'ok'|'warn'|'err'|'run'|'idle' }`. Tab 48 px high, icon 18 px, label
15 px (500; active 600), meta 14 px with mono numbers. Active: `surface-3` fill + 3 px primary
bottom bar + weight (not color only). 1 px rule before Code index. Each tab `aria-label` =
label + meta text. Keyboard stays APG tabs.

**Meta sources** (cheap, loaded by the tab component without mounting a pane):

| Tab | Source | Loading | Empty / failed |
| --- | --- | --- | --- |
| Graph | `memory:stats` core + recall + archival | "—" | "0" / "Unavailable" when `memory:stats` failed |
| List | same total | "—" | "0" / "Unavailable" when `memory:stats` failed |
| Timeline | the active range of `TimelineStateService` filters ("Last 7 days"); a null range shows "All time" | "—" | "No events" / "Unavailable" when its last read failed |
| Code index | `memory:stats.codeIndex` + `WorkspaceIndexingService.uiState()` (table §3) | "—" | "● Index error" |
| Health | `MemoryDiagnosticsStateService`: Error if `error()` or the db-health read failed; Check if vectors or embedder degraded, last curator run failed or stuck storage items; OK only after one successful diagnostics read | "● Checking…" | "● Error" |

Narrow panes and phone: tabs show icon + label + short meta ("2,798", "Indexed", "OK"); the
strip scrolls sideways with a 48 px edge fade and a chevron; the focused tab scrolls into view
(`scrollIntoView({ inline: 'nearest' })`).

## 5. Graph frame

Border 1 px, radius 10 px, `--graph-canvas` fill (D).

**Tool strip** (44 px, `surface-2`): Filters (outline, `aria-expanded`, `aria-controls`, badge =
non-default filters) · search (`ptah-field` compact, 260 px, "Search memories") · match line
"12 matches Prev Next" only while a query is active · time-range chip ("Last 91 days ×") ·
spacer · count line · "Show up to 1,500" · Summary · Full screen. Frame < 1200 px: Summary and
Full screen are icon buttons with `aria-label`, the chip hides, the count line shortens.

- Count line (`role="status"`): "300 of 2,798 memories · 216 links shown"; without a cap and
  default filters "300 memories · 216 links shown"; narrow "300 of 2,798 · 216 links".
- "Show up to 1,500" shows only while `capped` and the current `maxNodes` < 1,500. At 1,500 it
  hides (no repeated identical RPC).
- Canvas overlays: legend bottom-left (kind dot + kind word, edge line samples, "◯ Core tier"),
  zoom group bottom-right, minimap at frame ≥ 1168 px. With the inspector open, zoom and minimap
  move left by the drawer width.
- Hover tooltip: subject + kind and tier as words ("— Fact · Recall").

## 6. Filter panel

One panel replaces the toolbar selects and the rail. Width 18rem. Docked left of the canvas
when the frame is ≥ 1200 px, else an overlay slide-over (phone: bottom sheet, max 85 % height,
`role="dialog"`, Done button). **Open by default when the frame is ≥ 1600 px**, closed below;
the user's choice persists per workspace.

| Section | Controls (each once) |
| --- | --- |
| Display | Nodes / Clusters segmented · Cluster by (Clusters only) · Color by · Size by · Show labels · Re-run layout · Freeze |
| Show | Tier chips · Kind chips · Pinned only · Scope · Session ("All sessions") · Created |
| Links | three kind toggles with line sample and count · Similarity at least · explanation |
| Footer | Reset filters |

- Labels: Color by "Kind, Tier, Session, Cluster"; Size by "Salience, Hits, Same size".
- Session: sentinel `'all'` ↔ `null`, so "All sessions" shows as selected.
- Segmented control and chips: checked = `--ptah-btn-selected-bg/-border/-fg`, weight 600 and
  a check glyph.
- Created: `ptah-select` (Last 7, 30, 91 days, All time, Custom…); Custom opens the brush in a
  popover. The brush row under the canvas goes.
- **Link counts**: per kind from the raw `memory:graph` result **after** the similarity
  threshold (and node filters), **independent of the kind toggles**. A toggle only changes
  drawing and the "links shown" total; an off row shows "58 (hidden)". Hint: "Counts are the
  links that pass the similarity threshold, whether shown or hidden. Shown now: X of Y."
  Test: a disabled kind with a non-zero count keeps its count, and the total drops by it
  (mock-up: Same session off → "58 (hidden)", 489 → 431).
- Search stays in the tool strip (main finder with a live match line; the panel may be closed).

## 7. Graph summary (text alternative)

Summary button (`aria-expanded`, `aria-controls`) opens a `role="region"` "Graph summary"
(340 px, over the canvas top-left, `surface-2`): memories shown of total; counts per kind and
per tier; links per kind after the threshold; "Most connected": the 10 memories with most
visible links as an `<ol>` of buttons. Activating one selects the node, opens the inspector
and moves focus to the inspector heading; closing the inspector returns focus to that button.
The canvas keyboard model and live region of D §10 stay; the live region says subject, kind,
tier and link count, also for the first node that an arrow key reaches. The inspector
"Connected" list shows every visible neighbor with its link kind (paged by 20 with "Show
more"), so each relationship is reachable as text. Arrow keys have a deterministic next /
previous fallback (by subject order) for coincident or unreachable nodes. Focus returns to
the opener by node id, also after a re-render. The List view stays independent and works
when the graph fails.

**One data set** (round 2 finding 15): the canvas `aria-label`, the count line, the summary,
"Most connected", the live region and the inspector all use the same visible nodes and edges
(after filters, threshold and kind toggles). Only the per-kind link counts in the filter panel
ignore the kind toggles, and they say so ("58 (hidden)").

## 8. Inspector drawer and layers

Inspector: overlay at the right of the canvas, 20rem, `surface-2`, `--elev-shadow-raised`; no
reserved width. Opens on click (focus stays on the canvas) or Enter (focus moves to the heading,
`tabindex="-1"`). Closing restores focus to the opener (canvas, summary item or Connected
item). Camera pans so the node is not under the drawer.

**Full screen** (button, no keyboard shortcut): the graph frame becomes a modal layer
(`position: fixed; inset: 0` over the renderer). Everything outside is `inert`; Tab wraps inside
the frame. Entering focuses the canvas; leaving restores the Full screen button.

**Escape, once per layer, top first**: popover → inspector → summary or overlay filter panel or
bottom sheet → full screen. Each Escape closes one layer, calls `preventDefault`, and restores
the opener. A docked panel does not close on Escape.

## 9. Knowledge entry and page

Thoth tab `knowledge` directly under Memory: `THOTH_TAB_IDS = ['memory', 'knowledge', 'skills',
'cron', 'gateway']`; `ThothActiveTabId`, `PILLAR_ACCENTS` (`text-primary`), `ThothStatusService`,
harness `ThothTab` get it.

| Field | Electron, local | Electron, remote client | Non-Electron host |
| --- | --- | --- | --- |
| Value + unit | boards count, "boards" (`memory:listCorpora`) | same | "—" |
| Description | "2 knowledge bases" (`knowledge:listBases`; "No knowledge base yet") | "Snapshots of memories" | "Desktop only" |
| Page | Boards + Library tabs | Boards only, no tab bar | current "lives in the desktop app" panel |

- Status reads are gated on host capability: no `knowledge:*` call on a remote client or a
  non-Electron host; no `memory:listCorpora` on a non-Electron host.
- Page: `ptah-page-header` "Knowledge", "Boards are snapshots of your memories. The library
  holds your own documents and repositories." (remote: first sentence). Tabs: Boards (`Layers`,
  "4 boards"), Library (`BookOpen`, "2 bases · ● 1 preparing"). Panes unchanged:
  `ptah-corpus-list`, `ptah-knowledge-library-pane`, with their empty states ("No boards yet",
  "No knowledge base yet").

## 10. Sidebar Memory line and routing

Memory tile: value core + recall + archival, unit "memories"; description from
`memory:stats.lastCuratedAt`: "Curated 2 h ago", `null` → "Not curated yet". `queueLength`
goes (it was the recall tier).

Routes (explicit; no optional segment):

| Path | View |
| --- | --- |
| `/thoth/memory` | last Memory view of the workspace, else Graph |
| `/thoth/memory/:view` | `graph` · `list` · `timeline` · `code` · `health` |
| `/thoth/knowledge` | last Knowledge view, else Boards |
| `/thoth/knowledge/:view` | `boards` · `library` |

One function `resolveThothDestination(input)` serves router links, commands, redirects and
restore: an explicit destination wins over a stored one; legacy Memory views `boards` and
`library` map once to `/thoth/knowledge/<view>`; `library` on a remote client becomes `boards`;
an unknown view becomes the tab default. The last view per tab per workspace is saved after
navigation settles (`NavigationEnd`). Today the Memory view is a local signal and is not
persisted, so there is no stored `boards`/`library` value yet; the mapping covers URLs, links
and the new store. Onboarding link → `/thoth/knowledge/library`; "Open Health" →
`/thoth/memory/health`; e2e `knowledge-library.shot.ts` opens Knowledge > Library.

## 11. Phone (390 x 844)

Mock-up section e (real 390 px frames). Thoth top nav 96 px: head row 48 (back, "Thoth") +
scrolling tab strip 48 (icon + label, edge fade). Panel padding 8, card flush. Header: title,
switch, "Details". Tab bar with short meta (§4). Tool strip: icon buttons with labels in
`aria-label`, count "300 · 216 links". Filters and inspector are bottom sheets; legend and
minimap hide. Knowledge: tabs Boards / Library; the panes `ptah-corpus-list` and
`ptah-knowledge-library-pane` stay as they are, with all their functions (base selection,
source actions, review and preparation flows, Prime, Re-prime, Rebuild, Delete). PR 1 changes
only the frame around them; the mock-up cards are a sketch of the frame, not a pane redesign
(round 2 finding 14). Remote: Boards only.

## 12. Color and contrast

WCAG 2.2 AA: 4.5:1 text, 3:1 graphics. Measured in the mock-up (ptah-glass approximations of
the Thoth prototype), dark / light:

| Pair | Dark | Light |
| --- | ---: | ---: |
| base-content on b1 | 15.71 | 14.76 |
| muted on surface-1 / -2 / -3 | 11.84 / 11.70 / 10.38 | 5.01 / 4.97 / 4.58 |
| primary on surface-3 | 7.55 | 5.28 |
| state ink done / need / err / run on surface-1 | 9.60 / 8.84 / 7.63 / 8.32 | 6.42 / 5.51 / 6.68 / 7.00 |
| kind colors on graph canvas | 8.64–10.22 | 5.49–6.05 |
| group colors `--grp-0..7` on graph canvas | 8.21–10.54 | 5.39–6.05 |
| edge (opaque) on graph canvas | 9.68 | 8.82 |
| control edge on surface-2 | 4.38 | 3.67 |

- Edge opacity floor 0.50 (dark) / 0.60 (light), so composites stay ≥ 3:1.
- Group colors are theme-specific tokens (`--graph-group-0..7`; values are `--grp-0..7` in the mock-up); hull
  outlines are opaque; hull fills are decorative (14 % alpha).
- Never hue alone: hull labels name groups; the time view has a weekly text breakdown; kind
  is a word in the tooltip, inspector, legend and live region; core has a ring. Distinct node
  shapes per kind are out of scope for PR 1 (Sigma node programs).
- Re-measure on `ptah-glass`, `ptah-glass-light`, `anubis`, `anubis-light` in Electron.

## 13. Workload

PR 1: resize only resizes Sigma (no graph rebuild, no layout restart); "Show up to 1,500"
hides at the maximum. PR 2 notes: cache adjacency for traversal, compute reduced-motion final
positions off the main thread, benchmark with 1,500 visible nodes and 2,800 stored memories.

## Decisions

| Decision | Evidence | Reversible |
| --- | --- | --- |
| Knowledge sidebar value = boards count | boards exist on every desktop host | yes |
| Filter panel open by default at frame ≥ 1600 px, docked at ≥ 1200 px | coordinator; wide screens have room | yes |
| Full screen without a keyboard shortcut | coordinator | yes |
| Code index count only in its tab | one place per number; request "easy to notice" | yes |
| Search in the tool strip | main finder; panel may be closed | yes |
| Time brush → "Created" select + brush popover | removes a row under the canvas | yes |
| Memory tile unit "memories", "Curated N ago" | no queue in `memory:stats`; four kinds | yes |
| Inspector always an overlay | request: no reserved width | yes |

## Questions for the user

1. Topic groups: Louvain as a new dependency (`graphology-communities-louvain`) or a small own
   label propagation?
2. PR 2 scope: groups for the loaded graph only (≤ 1,500 nodes), or the whole store with a new
   aggregation call?
