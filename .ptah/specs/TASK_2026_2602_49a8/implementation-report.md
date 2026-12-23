# Implementation Report — TASK_2026_2602_49a8

Branch: `fix/scene-hardening`

## 1. What Changed

### Product changes

1. **Backward frame time (`libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts`, `draw()`)**:
   - When `time < this.lastPaintTime`, shifts each non-null `failedSince` entry by `time - this.lastPaintTime`, resets `this.lastPaintTime = time` and `this.lastMeterTime = time`, and sets `this.needsPaint = true` so the frame paints immediately with `dt = 0`.
   - Other `time` uses audited:
     - `lastMeterTime`: reset to `time` on backward clock move so the FPS meter neither stalls until `time` catches up nor reports a bogus spike on the reset frame.
     - `lastFrameTime`: safe because resetting `lastMeterTime = time` prevents reading `lastFrameTime` on the reset frame when continuing, and line 795 updates `this.lastFrameTime = time` before subsequent frames.
     - `drawBackdropTwinkle`, `drawStatus`/`drawVoiceRing` (`command-scene-status.ts`): pure functions of `time` (sin/cos/angle or clamped `[0, 1]`), unaffected by lower `time`.
     - `VoiceRippleEmitter` (`command-scene-ripples.ts`) and `DelegationPulseEmitter` (`command-scene-pulses.ts`): already guard `now < this.lastEmit` and `now < this.lastUpdate`. No emitter changes needed.
2. **Reduced motion level-only voice updates (`libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts`, `setVoice()`)**:
   - Always stores `this.voice = voice`, but returns before `this.invalidate(...)` when `!stateChanged && this.snapshot.reducedMotion`. Voice state changes still recompute active state and repaint immediately.
3. **Voice halo release on cache retirement (`libs/frontend/command-center/src/lib/scene/sprite-cache.ts`, `libs/frontend/command-center/src/lib/scene/command-scene.component.ts`)**:
   - Added `SpriteCache.dispose()` releasing `sprites`, `halos`, and `voiceHalos` and clearing `nodeKeys` (reused by `useTheme()`).
   - Replaced both cache-retire `prune(new Set())` calls in `CommandSceneComponent` (theme/DPR/context-restore swap and `teardown()`) with `dispose()`, preserving order: `renderer.setSnapshot(...)` runs before `previous.sprites.dispose()`, and `renderer.destroy()` runs before `this.cache.sprites.dispose()`. Normal `cache.prune(live)` keeps the active voice halo.

### Test additions / updates

- `libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts`:
  - Fix 1: backward frame time (ambient and invalidated during hover easing, meter recovery, exact 10 s failure deadline).
  - Fix 2: replaced reduced-motion level-only repaint test with non-repaint assertion for level-only updates and immediate repaint for state changes.
  - Gaps: `muted`/`stopped`/`error` voice on an idle scene; node failing while excluded by resize or admission cap and becoming visible later; reduced motion switched off with a failed node (within and past the 10 s deadline).
- `libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts`:
  - Fix 3: `dispose()` releases bodies, halos, and voice halos while `prune(live)` keeps the active voice halo.
- `libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts`:
  - Fix 3: retired voice halos released after `setSnapshot` on theme, DPR, `contextrestored`, and after `renderer.destroy()` on teardown.
  - Gap: `IntersectionObserver` off-screen hiding combined with `contextrestored` defers rebuild/repaint until re-intersecting.
- `libs/frontend/live-voice/src/lib/ui/voice-orb.component.spec.ts`:
  - Gap: idle `.ring-a` remains static without CSS animation or `@keyframes orb-breathe`, while listening `.ring` retains `animation: orb-ripple`.

## 2. Failure Proofs (Reverted Fix / Temporary Wrong Change)

Each proof temporarily edited the product file, ran the targeted Jest test, recorded the failure line, and restored the product file immediately:

| Item                                                | Temporary revert / wrong change                                                                                                     | Spec failure line                                                                                                                                          |
| --------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Fix 1 (backward `time`)                             | Removed `if (time < this.lastPaintTime)` block in `command-scene-renderer.ts`                                                       | `command-scene-renderer.spec.ts:543` — `expect(context.clearRect).toHaveBeenCalledTimes(1)` (`Expected number of calls: 1`, `Received number of calls: 0`) |
| Fix 2 (`setVoice` reduced motion)                   | Removed `if (!stateChanged && this.snapshot.reducedMotion) return;` in `command-scene-renderer.ts`                                  | `command-scene-renderer.spec.ts:967` — `expect(frame).toHaveBeenCalledTimes(1)` (`Expected number of calls: 1`, `Received number of calls: 2`)             |
| Fix 3a (`SpriteCache.dispose`)                      | Removed `releaseUnused(this.voiceHalos);` from `dispose()` in `sprite-cache.ts`                                                     | `sprite-cache.spec.ts:192` — `expect([voiceHalo.width, voiceHalo.height]).toEqual([0, 0])` (`Received: [192, 192]`)                                        |
| Fix 3b (retire via `dispose`)                       | Reverted `previous?.sprites.dispose()` to `previous?.sprites.prune(new Set())` in `command-scene.component.ts`                      | `command-scene.component.spec.ts:879` — `expect([first.width, first.height]).toEqual([0, 0])` (`Received: [192, 192]`)                                     |
| Gap 4a (idle orb ring)                              | Re-added `animation: orb-breathe 4s ease-in-out infinite;` to `.orb[data-state='idle'] .ring-a` in `voice-orb.component.ts`         | `voice-orb.component.spec.ts:270` — `expect(idleRing?.[1]).not.toMatch(/\banimation\b/i)`                                                                  |
| Gap 4b (`muted`/`stopped`/`error` idle voice)       | Added `'muted'`, `'stopped'`, `'error'` to `LIVE_VOICE_STATES` in `command-scene-renderer.ts`                                       | `command-scene-renderer.spec.ts:202` — `expect(pending.size).toBe(0)` (`Expected: 0`, `Received: 1`) for all 3 states                                      |
| Gap 4c (`IntersectionObserver` + `contextrestored`) | Changed `this.contextRestorePending = document.hidden \|\| !this.intersecting` to `document.hidden` in `command-scene.component.ts` | `command-scene.component.spec.ts:975` — `expect(snapshots).not.toHaveBeenCalled()` (`Expected number of calls: 0`, `Received number of calls: 1`)          |
| Gap 4d (failed while excluded)                      | Eagerly stamped `projectedFailedIds` into `this.failedSince` in `setSnapshot()` in `command-scene-renderer.ts`                      | `command-scene-renderer.spec.ts:491` — `expect(failedAlpha).not.toBeCloseTo(steady, 6)` (`Expected: not 0.405`) for both `resize` and `cap`                |
| Gap 4e (reduced motion off with failed node)        | Skipped `this.recomputeActive(time)` while `snapshot.reducedMotion` in `draw()` in `command-scene-renderer.ts`                      | `command-scene-renderer.spec.ts:202` — `expect(pending.size).toBe(0)` (`Expected: 0`, `Received: 1`)                                                       |

## 3. Verification Results

- **Jest (`command-center`)**:
  `node scripts/verify.mjs --exec --task scene-hardening -- npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts`
  - **PASS**: 3 suites passed, 123 tests passed (1.425 s, exit 0).
- **Jest (`live-voice`)**:
  `node scripts/verify.mjs --exec --task scene-hardening -- npx jest --config libs/frontend/live-voice/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/live-voice/src/lib/ui/voice-orb.component.spec.ts`
  - **PASS**: 1 suite passed, 18 tests passed (0.954 s, exit 0).
- **TypeScript (`tsc --noEmit`)**:
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — **PASS** (exit 0).
  - `npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.lib.json` — **PASS** (exit 0).
  - `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` — exit 2: **0 errors in changed files**; 13 pre-existing errors in untouched files (`command-scene-pulses.spec.ts` (2), `transcript-noise.ts` (1), `capability-id-codec.ts` (2), `attention-identity.ts` (5), `pairing-code.ts` (3)).
  - `npx tsc --noEmit --project libs/frontend/live-voice/tsconfig.spec.json` — exit 2: **0 errors in changed files**; 8 pre-existing errors in untouched files (`transcript-noise.ts` (1), `capability-id-codec.ts` (2), `attention-identity.ts` (5)).
- **ESLint**:
  `npx eslint` on all 7 changed code/spec files — **PASS** (exit 0; 0 errors, 1 pre-existing `max-lines` warning on `command-scene-renderer.ts`: 764 lines vs 700 max).
- **Prettier**:
  `npx prettier --check` on all 7 changed code/spec files — **PASS** (exit 0; `All matched files use Prettier code style!`).
