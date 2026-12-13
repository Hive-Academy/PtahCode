# Code Logic Review — TASK_2026_2456_0f92

Review family: Claude (reviewer) vs Codex (implementer)

Verdict: APPROVED (no Blocking, no Serious findings). Confidence: MEDIUM. Moderate follow-ups are listed below.

Scope read in full: `scene/command-scene-renderer.ts`, `scene/sprite-cache.ts` (lines 1-360), `scene/command-scene.component.ts`, `scene/scene-layout.ts`, `scene/scene-label.ts`, `scene/command-scene-status.ts`, `scene/node-look.ts` (partly; theme tables omitted by the reader), `components/command-overlay.component.ts`, plus the diffs of the page component, projection source, state icons, `work-projection.ts` and the overlay CSS.

Not examined, so residual uncertainty remains:
- The tail of `sprite-cache.ts` (`paintDisc` / `paintStatus` pixel work).
- The spec files.
- `scene-contrast.spec.ts`.
- Visual output in a running Electron app.
- No tests were run (read-only review, no npm/nx).

Callers outside the diff: no external references found for the changed signatures. `onLabelFocus(event, id)` is template-only, `getOverlayLabels(fullSize = true)` keeps the old default, and `stateIcon` is still exported from `command-state-icon.ts`.

## Findings

### Moderate

1. **Control characters are stripped before whitespace is collapsed** — `scene/scene-label.ts:13-21`.
   - The `\p{Cc}` removal also deletes `\n` and `\t`, and it runs before `\s+` -> `' '`.
   - Failing scenario: a session title such as `"fix\nlogin bug"` becomes `"fixlogin bug"`. Two titles that differ only by a line break can collapse to the same string and produce a spurious chip collision.
   - Fix: replace `\r\n\t` and other `\s` characters with a space first, then strip the remaining `Cc` characters.

2. **`fitMiddle` is O(9 x n) `measureText` calls on the full-length string** — `scene/scene-label.ts:39-51`.
   - `labelDisplays` runs over every projection node, and `displays` is a `computed` that re-runs on every projection change (`command-overlay.component.ts:269-281`).
   - Failing scenario: a multi-KB first-prompt title takes tens of thousands of `measureText` calls, each on a long string, on every tick, on the UI thread.
   - Fix: clamp the label to a sane grapheme count first (for example 200), or binary-search the head length.
   - `displays` also creates a new canvas element on every recompute (`command-overlay.component.ts:270-272`). Hoist it into a field.

3. **Idle scenes keep a 60 Hz rAF loop alive** — `scene/command-scene-renderer.ts:471-483, 592`.
   - When `active` is true but `live` is false (more than one node, all completed or idle, motion enabled), the early-return branch re-requests a frame every vsync just to skip painting.
   - This is not an output bug, but it is a permanent wake-up for a canvas that only moves tether dashes and twinkle.
   - Fix: schedule the next frame with `setTimeout` or a timestamp gate, or request the next frame only after a paint.

4. **Plate button carries both `aria-pressed` and `aria-expanded`** — `components/command-overlay.component.ts:95,101-105`.
   - The diff changed `aria-expanded` from `null` to `'false'`, so every plate now announces as "toggle button, pressed/not pressed, collapsed".
   - The two states mean different things (selection versus disclosure). `aria-controls` is only set when pinned.
   - Fix: keep `aria-expanded` only for the pinned plate, or drop `aria-pressed` and expose selection another way.

5. **Hover state goes stale when the layout moves under a stationary pointer** — `scene/command-scene.component.ts:459-476`.
   - `hoveredId` is recomputed only on `pointermove`. The new effect (`:251-253`) clears it only when the node leaves the layout.
   - Failing scenario: a node moves (selection reorders plates, resize, relayout) while the pointer is still. The ring and card stay on the old node and the cursor stays `pointer` until the next move.
   - Fix: re-run `hitPointer` after each snapshot when a pointer position is known.

6. **Plate placement order depends on `updatedAt`** — `scene/scene-layout.ts:533-542`.
   - For ordinary nodes (priority >= 4) the sort uses `updatedAt`.
   - Failing scenario: when several running nodes compete for plate slots, activity timestamps reorder plate claims, so plates jump between slots on every update.
   - Fix: use a stable key (id or start order) once the first 12 are chosen.

### Minor

7. **Sprites released before the snapshot is swapped** — `scene/command-scene.component.ts:236-290` with `sprite-cache.ts:170-192`.
   - `useTheme`, `prune` and `getVoiceHalo` zero the old canvases (`width = height = 0`) before `renderer.setSnapshot` runs.
   - This is safe while the effect runs to completion. If anything throws mid-effect (for example `SCENE_PALETTES[theme][name]` is undefined, or a 2D context is unavailable), the renderer keeps zero-size canvases.
   - Chromium throws `InvalidStateError` from `drawImage` on a zero-size canvas, which would kill the rAF loop until the next `invalidate`.
   - Fix: build the snapshot first, then prune.

8. **Teardown leaks and a possible emit-after-destroy** — `scene/command-scene.component.ts:500-515` and `sprite-cache.ts`.
   - `teardown` calls `cache.prune(new Set())` but never releases `voiceHalos`, and the logo `onload` callback stays attached and writes `logoRevision` after destroy.
   - `updateHover(null)` at the end of `teardown` emits `hoveredNodeId` after the output ref is already destroyed. If a node is hovered at destroy, Angular's `OutputEmitterRef` may throw NG0953.
   - This is mostly pre-existing, but the diff added more work to `updateHover`.

9. **Hit area smaller than the drawn badge/selection marks** — `scene/command-scene-renderer.ts:253-265, 410-412`.
   - Hit radius is `max(radius + 8, 24)`. The badge centre sits at `(r + 8) x 0.707` with radius 11, and selection tick marks extend to `r + 20`.
   - The outer part of the badge and the ticks do not respond to hover or click. The boost scale (at most 1.06 x 1.04) stays inside the hit circle.

10. **Compat-equal and ellipsis labels** — `scene/scene-label.ts:103-106`.
    - `headKey` treats any `…` in a label as a truncation marker. Two distinct untruncated labels `"A…B"` and `"A…C"` enter the diff-window pass and are rewritten unnecessarily.
    - `diffWindow` can also show `abc…def` where nothing was elided (start = 3).
    - Cosmetic.

11. **Bidi controls are stripped** — `scene/scene-label.ts:15-18`.
    - U+202A-202E and U+2066-2069 are removed. Mixed RTL/LTR titles can render in a different order than the source text.

12. **Sprite size rounding** — `scene/command-scene.component.ts:264`.
    - The sprite is baked at `round(2 x radius) / 2`, but the root is drawn at its unrounded radius (`renderer.ts:536`). The root is drawn up to 0.25 px off sprite scale.
    - Imperceptible.

## Five logic questions

1. **Silent failure.**
   - Zero-size sprite canvases after a mid-effect throw leave a dead rAF loop with no surfaced error (item 7).
   - A newline in a title is silently dropped, so "fix\nlogin" reads "fixlogin" (item 1).
2. **Unexpected user action.**
   - The pointer rests still while the layout reflows, so hover and cursor go stale (item 5).
   - Screen reader users hear a pressed toggle that is also an expander (item 4).
3. **Wrong answer from input data.** Multi-line or very long titles (items 1, 2).
4. **Dependency fails.**
   - Missing canvas 2D context: `getContext` throws from `bake`/`surface`, aborting the whole snapshot effect (item 7).
   - Logo image error: handled, falls back to the monogram.
   - `Intl.Segmenter` is used at module load (`scene-label.ts:10`). It is available in the Electron/Chromium target and was not checked elsewhere.
5. **Missing, never mentioned.**
   - No re-hit-test after relayout.
   - No cap on label length before measuring.
   - `voiceHalos` and the logo callback are not released on teardown.

## What was checked and found sound

- Reduced motion:
  - `active` is false, so no loop runs for continuous motion. Only hover easing frames are requested (`renderer.ts:592`).
  - `motionOf` returns static `look.reduced`, and dashes, voice ring, ripples and pulses are gated by the `reducedMotion` snapshot flag.
  - Ripples and pulses are cleared when the flag flips.
- Hidden or off-screen: `setHidden` cancels the frame, and `invalidate` is a no-op while hidden. `IntersectionObserver` and `visibilitychange` both feed `onVisibility`.
- Listener and observer cleanup: `ResizeObserver`, `IntersectionObserver`, `MutationObserver`, the media query, document listeners and canvas listeners are all removed in `teardown`. The overlay removes its dismissal listeners on destroy and timers via `clearTimers`.
- Sprite cache: bodies are shared by key and released in `prune` using the live key set, so a shared canvas is kept while any node still uses it. Halos are keyed by theme, ink, radius and dpr. `useTheme` drops everything on a theme switch.
- Layout: collision geometry is deterministic for a given projection and viewport. Minimum separation `minDistance` (>= 62 px between small delegates) exceeds the sum of hit radii (<= 48 px). Plate search avoids all node exclusion zones.
- Label collisions: the three-pass tagging (diff window, id-suffix chip, ordinal fallback) reaches a visible-unique state or caps at 99 ordinals. Root is never tagged.
- PR #1776 interaction model is preserved. The card is `pointer-events-none` when not pinned. Document pointerdown and Escape dismissal, the `dismissedHoverId` logic and the pin/unpin selection coupling are unchanged. New plate hover and focus outputs only drive the canvas rings. `selectFromCanvas` unpins before selecting.
- Provider fallback (`command-center-projection.source.ts`): the tab provider wins and the stored session provider is the fallback. Persisted children now carry `providerId` through `work-projection.ts`.

## Verdict

- Recommendation: APPROVE, with items 1-6 scheduled as follow-ups (1, 2 and 4 are the cheapest and most user-visible).
- Top risk: oversized or multi-line labels (items 1, 2) degrade title correctness and UI-thread time on every projection update.
- What a robust implementation would add:
  - Clamp and normalize label text before measuring.
  - Build the snapshot before pruning the cache, and wrap the effect so a throw cannot leave zeroed sprites.
  - Re-hit-test after layout changes.
  - Release `voiceHalos` and detach the logo callback at teardown.
  - Throttle the idle loop with a timer rather than rAF polling.
  - Fix the plate toggle semantics (`aria-pressed` versus `aria-expanded`).
