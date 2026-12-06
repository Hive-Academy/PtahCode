# Rail B8: Display card index (rail display + card)

## Files
- MODIFIED `libs/frontend/command-center/src/lib/components/command-rail-display.component.ts`: card index, worker empty state, error row, and the exported pure helpers `railDisplayKeys` / `railDisplayCards`.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-rail-display.component.spec.ts`: rewritten for the card index (16 tests).
- CREATED `libs/frontend/command-center/src/lib/components/command-rail-display-card.component.ts`: `ptah-command-rail-display-card`, plus the `RailDisplayCardVm`, `RailDisplayItemKind` and `RailDisplayCardIcon` types.
- CREATED `libs/frontend/command-center/src/lib/components/command-rail-display-card.component.spec.ts`: 4 tests.

## Inputs and outputs (for B9)
`ptah-command-rail-display`:
- `tabId: string | null` (railDockTabId)
- `dock: DisplayDockState | null`
- `bindingKind: RailBindingKind` (default `'none'`)
- `noneReason: 'no-session' | 'not-started' | 'ended' | null` (default `null`). This input is new; see Decisions.
- `seenKeys: ReadonlySet<string>`
- `now: number` (required)
- Output: `showOrchestrator: void`

Exports from `command-rail-display.component.ts`:
- `RailBindingKind`: a local structural union, with no import from other new files.
- `RailNoneReason`
- `RailDisplaySource` (= `Pick<DisplayDockTabState,'surfaces'|'files'>`). A full `DisplayDockTabState` is assignable to it.
- `railDisplayKeys(dock, artifacts): string[]`
- `railDisplayCards(dock, artifacts, now, seenKeys?)`: without `seenKeys`, `isNew` is false for every card.
- Re-exports `RailDisplayCardVm` and `RailDisplayItemKind`.

Card keys equal the panel strip keys: `surface.key`, `artifact:<id>`, `file.key`.

`ptah-command-rail-display-card`:
- Inputs: `card` (required), `selected`
- Output: `activate`
- The whole card is a button with `data-glass-surface="tile"`. The selected card gets `aria-current="true"` and a 2 px `oklch(var(--bc))` bar, which becomes `CanvasText` under forced colors.
- The "New" chip uses `ptahBadge` with `appearance="outline"`.
- An sr-only ", " separates the title and the meta in the accessible name.

## Behaviour
- Ordering: surfaces by `updatedSeq` then `createdSeq`, newest first. Then artifacts by `Date.parse(createdAt)`, newest first; unparsable dates go last, then ties break by revision (highest first), then by `id`. Then files in reverse insertion order. The three groups never mix.
- Meta strings: Display / Artifact[, rel time] / Markdown file / Image / PDF / HTML file / File.
- Worker empty state: shown for `subagent`, `lane`, and `none` with `noneReason === 'not-started'`. It includes a ghost "Show orchestrator" button that emits `showOrchestrator`. Other `none` reasons and an empty tab show "Nothing displayed yet. Tables, charts and files the agent shows appear here."
- Error row: window, artifact store and link errors appear in one `role="alert"` row at the top. When the window is detached, the status reads "The Display window is open." and the cards stay. A "N new since you last looked" caption shows when at least one card is new.
- Electron: card list plus the primary "Open Display window" button; no inline panel. Activating a card calls `dock.select` and then `dock.open` (or `DisplayWindowSync.focus()` when there is no dock or tab).
- Non-Electron: the cards and, below them, the existing deferred `ptah-display-panel`. A card selects only, because there is no window.
- Link error handling, retry and the cross-bucket selected artifact are kept.

## Decisions
- **`noneReason` input added.** The design spec §3 table gives `none/not-started` (a worker with no record) the worker empty state, but `none/no-session` and `none/ended` the plain empty state. `bindingKind` alone cannot tell them apart.
  - Options: (a) treat every `none` as a worker; (b) treat every `none` as plain empty; (c) add an optional reason input.
  - Chose (c). It defaults to `null`, so existing callers keep the plain empty state.
  - B9 should pass `[noneReason]="binding().kind === 'none' ? binding().reason : null"`.
  - Reversible.
- "Open Display window" shows only when there are cards, as in the prototype's empty state, and only on Electron, because other hosts have no Display window.

## Notes for B9 / out of scope
- `now` is now `input.required`. The current page template does not pass `now`, `bindingKind` or `seenKeys`, so the renderer's `typecheck-templates` will fail until B9 wires them. The page is outside B8's write set.
- D15 (Electron auto-open removal) lives in `command-center-page.component.ts` (the `dock.open(tabId)` effect on switching to the Display tab). It is outside the B8 write set and was not edited; B9 owns it.

## Checks (run in the worktree)
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <both specs>`: 2 suites, 21/21 passed.
- `npx eslint <4 files>`: exit 0. `@nx/enforce-module-boundaries` was skipped ("No cached ProjectGraph"). No new lib imports were added beyond those the file already used, plus `lucide-angular`, which the lib already uses.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0. This does not compile Angular templates.
- Not run, per the rules: `npm run verify`, nx, `typecheck-templates`, build.
