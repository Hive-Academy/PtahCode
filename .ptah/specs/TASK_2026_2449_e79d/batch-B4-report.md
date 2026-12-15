# Batch B4 report

Implemented the DOM helpers and view token for the two-level session rail. The canvas library and its pre-tree callers type-check with their existing source. All six focused suites passed, with 74 tests total.

## Changed files

All code paths below are relative to `libs/frontend/canvas/src/lib/canvas-rail/`.

| Source | Spec |
| --- | --- |
| `canvas-rail-keyboard.ts` | `canvas-rail-keyboard.spec.ts` |
| `canvas-rail-focus-owner.ts` (new) | `canvas-rail-focus-owner.spec.ts` (new) |
| `canvas-rail-reveal.ts` (new) | `canvas-rail-reveal.spec.ts` (new) |
| `canvas-rail-flip.ts` | `canvas-rail-flip.spec.ts` |
| `canvas-rail-geometry.ts` | `canvas-rail-geometry.spec.ts` |
| `canvas-board-focus.ts` | `canvas-board-focus.spec.ts` |
| `canvas-rail-view.ts` (new, view token, interface and FA-13 types) | Types and token declaration per B4 |

## Acceptance and parity

| B4 acceptance item | Spec and test name |
| --- | --- |
| Legacy optional context and fallback alias | `canvas-rail-keyboard.spec.ts` — “steps with wrap outside cards and returns on Escape without selecting”, “keeps the interim alias and focuses a pre-tree select or collapsed dot” |
| New focus callbacks take precedence. A false Escape callback leaves the event unprevented | `canvas-rail-keyboard.spec.ts` — “prefers the new focus callbacks and prevents Escape only on a successful restore” |
| Exclusions first, exact chord before the modifier guard, and closest row ownership | `canvas-rail-keyboard.spec.ts` — “applies exclusions before handling any chord or row action”, “owns the exact move chord and stays silent in Recent and at a Manual boundary”, “returns from an inner button to its closest row and navigates relative to that row” |
| Outer handler excludes every row target, including no-ops, routes off-row Escape, and preserves overlay and scroll guards | `canvas-rail-keyboard.spec.ts` — “leaves in-card arrows to the card and never wraps from a tree row”, “prefers the new focus callbacks and prevents Escape only on a successful restore”, “returns from an inner button and ignores inputs, menus and tablists”, “leaves arrows outside the canvas and inside scrollable content alone”, “navigates from a vertically scrolling region with no horizontal overflow” |
| AC-8.1 open header entry | `canvas-rail-keyboard.spec.ts` — “enters only an open group on plain ArrowDown” |
| AC-8.2 Up and Down across trees in visible order with clamping, AC-8.5 Home and End | `canvas-rail-keyboard.spec.ts` — “moves from %s on %s to %s in visible order” (six cases) |
| AC-8.3 and AC-8.4 parent, child and leaf horizontal keys | `canvas-rail-keyboard.spec.ts` — “expands a folded parent, enters its first child, and leaves Right on a leaf alone”, “collapses an expanded parent, returns a child to its parent, and leaves Left on a folded parent alone” |
| AC-8.6 row selection and inner-control isolation | `canvas-rail-keyboard.spec.ts` — “selects only the originating row on %s without folding”, “returns from an inner button to its closest row and navigates relative to that row” |
| AC-8.8 and parity 41 inner Escape and overlay priority | `canvas-rail-keyboard.spec.ts` — “returns from an inner button to its closest row and navigates relative to that row”, “applies exclusions before handling any chord or row action” |
| AC-8.10 compact keyboard order | `canvas-rail-keyboard.spec.ts` — “uses complete order and keeps the parent fold unchanged in the 56 px rail”. B6 covers roving tab order in the mounted Rail |
| AC-8.11 off-row wrap and Escape | `canvas-rail-keyboard.spec.ts` — “steps with wrap outside cards and returns on Escape without selecting”, “moves focus when the window keydown target is the document body”, “prefers the new focus callbacks and prevents Escape only on a successful restore” |
| AC-7.1 and AC-7.2 silent move shortcuts | `canvas-rail-keyboard.spec.ts` — “owns the exact move chord and stays silent in Recent and at a Manual boundary” |
| AC-9.5 and parity 44 close focus and fallbacks | `canvas-board-focus.spec.ts` — “moves focus lost with a closed card to the neighbouring treeitem”, “focuses the first folded group toggle before New session when no neighbour is visible”, “moves focus lost with the last card to the empty board New session, then the footer one”, “leaves live focus alone after a close (a pointer close kept it in the composer)”, “prefers the surviving pane menu while the split is still shown”, “falls back from a missing actions trigger to the surviving treeitem”. The real Board closes are B7a |
| Focus-owner matrix, including detection of Rename | `canvas-rail-focus-owner.spec.ts` — “classifies rows, nested actions, the Rename editor, headers and outside focus”, “restores the same visible row from a %s owner after remount”, “restores a hidden child to its visible parent after a parent fold”, “restores to the group toggle when the group hides the row and its parent”, “uses the next surviving neighbour, then the previous one, then the first group toggle after removal”, “leaves header and outside focus owners alone”. `canvas-rail-keyboard.spec.ts` — “focuses the containing treeitem and scrolls it to the nearest edge” |
| Reveal plan, actual group and parent, exact copy and null message | `canvas-rail-reveal.spec.ts` — “opens a hidden child’s actual group and parent and names both in one message”, “names only the disclosure that opened”, “returns a null message when nothing opens and no plan for an off-board tile” |
| AC-10.1 and parity 45 promotion and carry | `canvas-rail-flip.spec.ts` — “measures a promoted child from its old card position and carries its new block”, “carries the regrouped block over a larger displacement and suppresses nested moves and inserts”, “carries the card with the largest delta and delays displaced cards and headers”. B6 owns layout-key wiring |
| AC-10.2 and AC-10.3 a single block transition with final child order | `canvas-rail-flip.spec.ts` — “carries the regrouped block over a larger displacement and suppresses nested moves and inserts” |
| AC-10.4 and parity 47 fresh entry, instant reveals under reduced motion and nested suppression | `canvas-rail-flip.spec.ts` — “drops fresh cards in and only fades them under reduced motion”, “captures hidden identity and skips its geometry until a fold opens”, “animates an inserted block once and reveals a folded family instantly in reduced motion”, “carries the regrouped block over a larger displacement and suppresses nested moves and inserts” |
| AC-10.6 and parity 54 visible sampling, height extras, permutation rejection and first complete baseline | `canvas-rail-geometry.spec.ts` — “samples rendered cards in DOM order and subtracts attention and workflow extras”, “requires the same length and order for geometry completion”, “rejects a permutation as the first baseline and waits for a complete frame after a key reset”, “resets on a new key and counts reordered or incorrectly sized cards”. B7a owns Board metrics, including fold, reorder and streaming controls |
| Parity 30 menu wrap and Home/End | `canvas-rail-keyboard.spec.ts` — “wraps menu focus with Up and Down and jumps with Home and End” |
| Parity 39 tree key and collapsed-row navigation | `canvas-rail-keyboard.spec.ts` — “moves from %s on %s to %s in visible order”, “uses complete order and keeps the parent fold unchanged in the 56 px rail”, “focuses the containing treeitem and scrolls it to the nearest edge”. The mounted Rail case is B6 |
| Parity 46 resumed mid-lift scale | `canvas-rail-flip.spec.ts` — “resumes a scaled mid-lift card at the same visual top and size” |
| Parity 71 FLIP interruption, cleanup and late callback isolation | `canvas-rail-flip.spec.ts` — “cleans lifted state on %s”, “cancels both running animations and ignores a late old cancel event”, “resumes a scaled mid-lift card at the same visual top and size”, “marks new cards for entry and tolerates browsers without animate”, “clears an interrupted carried tree when a fold hides it” |

## Focused verification

| Exact command | Log path | Exit code | Result |
| --- | --- | ---: | --- |
| `npx jest --config libs/frontend/canvas/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-focus-owner.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-reveal.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-flip.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-geometry.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-board-focus.spec.ts` | `.ptah/tmp/B4-jest.log` | 0 | 74 passed in six suites |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.lib.json` | `.ptah/tmp/B4-tsc-lib.log` | 0 | Empty log |
| `npx tsc --noEmit --project libs/frontend/canvas/tsconfig.spec.json` | `.ptah/tmp/B4-tsc-spec.log` | 2 | 15 existing diagnostics, zero additions versus B3 |
| `npx eslint libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-keyboard.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-focus-owner.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-focus-owner.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-reveal.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-reveal.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-flip.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-flip.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-geometry.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-geometry.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-board-focus.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-board-focus.spec.ts libs/frontend/canvas/src/lib/canvas-rail/canvas-rail-view.ts` | `.ptah/tmp/B4-eslint.log` | 0 | Three existing non-null assertion warnings in `canvas-board-focus.spec.ts`, zero errors |

The same Jest command also exited 0 in `.ptah/tmp/B4-jest-initial.log` and `.ptah/tmp/B4-jest-rerun.log`. The first spec typecheck exited 2 in `.ptah/tmp/B4-tsc-spec-initial.log` and flagged two index-signature accesses in the new FLIP assertions. Both were corrected before the final run. The first ESLint run exited 0 in `.ptah/tmp/B4-eslint-initial.log`.

### Full TypeScript log diff against B3

Both `diff -u .ptah/tmp/B3-tsc-lib.log .ptah/tmp/B4-tsc-lib.log` and `diff -u .ptah/tmp/B3-tsc-spec.log .ptah/tmp/B4-tsc-spec.log` exited 1. The only changes in either full-log comparison were these two removed lines.

```diff
-libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts(654,17): error TS2347: Untyped function calls may not accept type arguments.
-libs/frontend/chat-ui/src/lib/molecules/compact-session/compact-rail-card.component.ts(655,17): error TS2347: Untyped function calls may not accept type arguments.
```

The spec log retains the board `Element.click` diagnostic (TS2339), four mock RPC cast diagnostics (TS2352), and ten BigInt target diagnostics (TS2737). D38 records the resolution of the two chat-ui diagnostics before B4. D37 identifies `ngc --noEmit -p tsconfig.lib.json` as the project typecheck gate.

## Implementation details and scope

- A parent-only reveal names the parent alone because it is the only disclosure that opened. A normal-motion group header can still appear with a fresh animation. It appears immediately in reduced motion because it has no inserted tile identity. Normal-motion block reveals also suppress descendant animations so a reveal applies one transform to the family.
- The geometry helper reports a skipped frame as `orderMismatches: 1` when expected IDs are supplied. B7a wires that result into `railOrderMismatches`. B6 wires the focus and reveal planners into the Rail and owns the layout key and live-region emission. The deferred Rail keyboard and Orchestra in-card suites belong to B6 and B7a respectively.
- Loaded `angular-developer`, `angular-frontend-patterns` and `ui-ux-designer` from the worktree. The lane followed Electron-first scope with `apps/ptah-extension-webview` as the renderer. It used one focused check at a time. There was no visual review, Git mutation, workspace-wide check, build, serve, dev, e2e, package, Nx or verify-wrapper run. Source changes stayed within the B4 write set, with no dependency, backend, RPC or `libs/shared` changes.

