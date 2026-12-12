# Follow-ups — TASK_2026_2456_0f92

Source: `code-logic-review.md` (Claude reviewer, Codex implementer). No Blocking or Serious items.
Rule applied: fix a Moderate item only if it can lose data or break a lane config. None can, so all six are recorded here. Minor items that are local to one file are fixed in this PR (items 7, 8 in part, 9).

## Moderate (not fixed in this PR)

| # | Item | File | Cheapest fix |
| - | ---- | ---- | ------------ |
| 1 | Newline and tab are removed before whitespace collapse, so `fix\nlogin bug` becomes `fixlogin bug` | `scene/scene-label.ts:13-21` | Map `\s` to a space first, then strip the other control characters |
| 2 | `fitMiddle` calls `measureText` up to 9 times on the full string, and `displays` makes a new canvas on each recompute | `scene/scene-label.ts:39-51`, `components/command-overlay.component.ts:269-281` | Clamp the label to about 200 graphemes before measuring. Keep one canvas in a field |
| 3 | Idle scene keeps a 60 Hz `requestAnimationFrame` loop that paints nothing | `scene/command-scene-renderer.ts:471-483,592` | Request the next frame only after a paint, or gate it with a timer |
| 4 | Plate button has `aria-pressed` and `aria-expanded="false"` together | `components/command-overlay.component.ts:95,101-105` | Set `aria-expanded` only on the pinned plate |
| 5 | Hover goes stale when layout moves under a still pointer | `scene/command-scene.component.ts:251-253,459-476` | Run `hitPointer` again after each snapshot when the pointer position is known |
| 6 | Plate slot order uses `updatedAt`, so plates can jump between slots | `scene/scene-layout.ts:533-542` | Use a stable key (id or start order) after the first 12 plates |

Suggested order: 1, 2 and 4 first. They are the cheapest and the most visible.

## Fixed in this PR after the re-review

- Review item 7 (snapshot built before the cache is pruned), item 8 in the component (no emit after destroy), item 9 (badge hit area).
- Re-review finding 1: a new `SpriteCache` inherits the loaded logo, so the root logo does not flash on a theme change.
- Re-review finding 3: badge hit pass runs in reverse draw order. Test gap 8 has a test.

## Minor (not fixed)

- Re-review finding 2: `voiceHalos` are not zeroed on swap or teardown. Add `SpriteCache.dispose()`.
- Re-review findings 4, 5 and test gaps 6, 7, 9 (stale scale for one frame, parent hover after unmount, extra tests).

- Item 7 outside the component: none.
- Item 8, `voiceHalos` release and logo `onload` detach in `sprite-cache.ts` (a second file).
- Item 10: an ellipsis in a plain label is read as a truncation marker (cosmetic).
- Item 11: bidi control characters are removed on purpose to stop display-order tricks. Keep.
- Item 12: sprite size rounding, off by at most 0.25 px (not visible).

## Not covered by the review

- The end of `sprite-cache.ts` (pixel painting), spec files, `scene-contrast.spec.ts`.
- Visual output in a running Electron app. Screenshots in `electron-screenshots/` cover this.
