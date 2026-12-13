# Code Logic Re-review — TASK_2026_2456_0f92

Scope: the uncommitted diff of `scene/command-scene.component.ts`, `scene/command-scene-renderer.ts` and their two spec files, against items 7, 8 and 9 of `code-logic-review.md`. I read the surrounding code in `sprite-cache.ts`, `command-scene-status.ts` and `node-look.ts`. I ran no checks.

**Verdict: REVISE.** All three fixes remove the failure they name. The item 7 fix adds a visible regression: the root logo disappears briefly on a theme or DPR change. Nothing is Blocking or Serious.

## (a) Does each fix remove its failure?

- **Item 7 (build the snapshot before pruning): yes.**
  - A theme or DPR change now builds a new `SpriteCache` (`component.ts:166-176, 264-270`). The old cache is only released after `renderer.setSnapshot` returns (`component.ts:317-319`).
  - A throw in `bake`/`surface`/`getVoiceHalo` therefore leaves the renderer holding the old, still-sized canvases. `this.cache` is not committed, so the next effect run starts clean.
  - In the same-cache path, `get`/`getHalo` do not release anything, and `useTheme` is a no-op. Orphans are pruned only after the swap. This is correct.
  - The new test asserts the old canvas dimensions are unchanged, that `setSnapshot` was not called, and that the error propagates (`component.spec.ts:109-130`). The old code would fail it, because `useTheme` zeroed the canvases before the throw.
- **Item 8 (no emit after destroy): yes.**
  - `teardown` no longer calls `updateHover(null)`. It sets `hoveredId = null` directly (`component.ts:533-535`).
  - The test hovers a node, destroys the fixture, and asserts exactly one `emit` call (`component.spec.ts:132-145`). The old code made a second call, `emit(null)`, so it would fail.
  - The logo `onload` callback is now guarded by `destroyed` and by `this.cache?.sprites === sprites` (`component.ts:170-173`). This closes the post-destroy `logoRevision` write.
- **Item 9 (badge hit area): yes.**
  - The badge circle is a second pass, after the whole main-circle loop (`renderer.ts:264-270`). It only turns a former `null` into an id.
  - The main radius is unchanged: `max(r + 8, 24)`.

## (b) Badge overlap, root, compact nodes and boost

1. **Neighbour priority is preserved.** The badge pass runs only after every node's main circle has missed. A badge can never win over any node's main circle, including a neighbour's. No former winner changes. A point now returns an id only where it used to return `null`. Overlap with a neighbour's main circle therefore cannot flip hover or click priority.
2. **Root is correctly excluded.** `delegates` excludes the root (`renderer.ts:172`). The root sprite never bakes a badge (`sprite-cache.ts:268`: `if (!root) paintStatus`). No root badge is drawn, so none needs a hit area.
3. **Compact nodes are correct.**
   - The geometry matches the sprite and the `protectNeighbours` clip: centre `(r + 8) * SQRT1_2 * scale`, radius `11 * scale`, with `r` rounded to 0.5 through `delegates` (`renderer.ts:173, 417-419`; `sprite-cache.ts:580-583`).
   - For small `r`, the main circle floors at 24, but the badge is still anchored at `r + 8`. The badge sticks out past the main circle at every radius. At `r = 12` the badge centre is at distance 20 and extends to 31, beyond 24.
4. **The 1.65 boost does not apply here.** `BOOST_MAX` is a halo-alpha cap in `node-look.ts`. It does not scale the body or the badge. The geometry boost is `motion.sc * (1 + 0.04 * mix)`, at most about 1.10, written to `entry.scale` each frame (`renderer.ts:654`). `hitTest` multiplies by that same `scale`, so the badge area tracks the drawn badge. There is a small staleness case, in finding 2.

## (c) New leaks, ordering bugs and throw paths

1. **Moderate — root logo flashes off on every theme or DPR change.**
   - File: `component.ts:166-176, 265-269` with `sprite-cache.ts:151-168, 198, 260`.
   - Each new `SpriteCache` creates a new `Image` with `logoReady = false`. `onload` is asynchronous.
   - The first snapshot after a theme toggle or a window move to a monitor with a different DPR is therefore baked without the logo and swapped in. The logo arrives one task later, through `logoRevision` and a full rebake of the root sprite.
   - Before this change, the one cache kept `logoReady` across theme changes.
   - Fix: let the new cache inherit the loaded logo, for example an optional `ready` image or a flag passed to the constructor. Or carry `logoReady` over from the previous cache.
2. **Minor — voice halo canvases are never zeroed on swap or teardown.**
   - File: `component.ts:318, 533`; `sprite-cache.ts:179-192`.
   - `prune` releases `sprites` and `halos` but not `voiceHalos`.
   - The old `useTheme` released them on a theme change. The swap path `previous.sprites.prune(new Set())` does not.
   - Item 8's "never releases `voiceHalos`" is therefore still open for teardown, and it is a small regression on swap. The canvases are only reclaimed by garbage collection.
   - Fix: expose a `dispose()` on `SpriteCache` that releases all three maps and detaches the logo `onload`/`onerror`.
3. **Minor — badge-vs-badge order differs from main-circle order.**
   - File: `renderer.ts:264-270`.
   - The main loop iterates in reverse (topmost last-drawn wins). The badge loop iterates forward, over `delegates` order, which is also the draw order.
   - Where two badges overlap, the lower-drawn one wins. Reverse the loop for consistency.
4. **Minor — `delegates` is rebuilt with `scale: 1` on every `setSnapshot` (`renderer.ts:171-176`).**
   - Until the next frame, `hitTest` uses 1 instead of the current pulse or hover scale. The error is at most 10% of the badge, and only during one frame. This is not a defect on its own.
5. **Minor — a scene destroyed while hovered no longer tells the parent.**
   - File: `component.ts:533-535`; `command-center-page.component.html:114`.
   - `page.hoveredNodeId` is left at the last id.
   - The old `emit(null)` in teardown would not have reached it either. Angular drops an emit on a destroyed output with a warning, and the subscription is already gone. So this is not a regression.
   - If the scene can unmount while the page lives (an `@if`), the parent should clear its own hover state.
6. **No new throw paths found.**
   - `this.cache = next` and `prune` run after `setSnapshot`. A throw inside `setSnapshot`, for example from `prepareBackdrop`, leaves the old cache and the old renderer snapshot consistent.
   - If `setSnapshot` throws late (after `this.snapshot` is assigned), the renderer holds new sprites that the component never committed. That is a rare, GC-only orphan, and not an invalid canvas.

## (d) Do the tests assert the behaviour?

- The item 7 and item 8 tests assert behaviour, as shown in (a).
- The badge test (`renderer.spec.ts:693-699`) is meaningful. Hand check with `r = 20`, a `completed` state (badge `check`) and `scale = 1`:
  - Badge centre = `(210 + 19.8, 120 - 19.8)`.
  - `(+27, -27)` is in the badge (10.2 <= 11) and outside the main circle (38.2 > 28).
  - `(+28, -28)` is out (11.6 > 11).
  - `(+29, 0)` is null, which shows the main circle did not widen.
- Gaps, all Minor:
  - 6. No test for a state without a badge. The `continue` at `renderer.ts:266` is unexercised.
  - 7. No test for a scaled badge (`entry.scale != 1`), a compact radius, or a neighbour overlap that proves main-circle priority.
  - 8. The item 7 test covers only the throw path. Nothing asserts that the previous cache's canvases are zeroed after a successful swap. A regression that never releases the old canvases would pass.
  - 9. Nothing tests the logo-callback guard after destroy or after a cache swap.

## Numbered findings

| # | Severity | Location | Finding |
| - | -------- | -------- | ------- |
| 1 | Moderate | `component.ts:166-176, 265-269`; `sprite-cache.ts:151-168` | Per-theme and per-DPR `SpriteCache` reloads the logo, so the root logo flashes off on a theme or DPR change. |
| 2 | Minor | `sprite-cache.ts:179-192`; `component.ts:318, 533` | `voiceHalos` are not released on swap or teardown. There is no `dispose`, and the logo handlers are not detached. |
| 3 | Minor | `renderer.ts:264-270` | The badge pass iterates forward while the main pass iterates reverse, so overlapping badges resolve inconsistently. |
| 4 | Minor | `renderer.ts:171-176` | `scale` resets to 1 on every snapshot, so the badge hit area is briefly wrong until the next frame. |
| 5 | Minor | `component.ts:533-535` | The parent's hover state is not cleared when the scene unmounts while hovered. This is not a regression. |
| 6-9 | Minor | specs | Test gaps: a no-badge state, a scaled or compact badge and neighbour overlap, post-swap release of the old canvases, and the logo-callback guard. |

Fix finding 1 and add the cheap tests (6, 8) to move this to APPROVED.
