# Command Center Voice-First Dock & Rail Header — Code Re-Review (TASK_2026_2403_92eb)

## Verdict

- **Verdict:** **APPROVE**
- **Score:** **9.5 / 10**

All five findings from the initial review (**DH-01** through **DH-05**) are resolved cleanly with focused behavioural tests and no regressions found in the new orb action dispatch, `Ctrl/Cmd+Shift+Space` mapping, `Escape` handling, `childStatsOf` helper, or removed `outputLevel` input.

---

## Verification of Prior Findings

### DH-01 — Push-to-talk hold bugs in `CommandVoiceOrbComponent`
- **Status:** **Resolved**
- **Evidence:**
  - **Modifier-key exclusion:** `libs/frontend/command-center/src/lib/components/command-voice-orb.component.ts:219-231, 258-260` — `onKeydown` now ignores events where `hasModifier(event)` (`ctrlKey || metaKey || altKey || shiftKey`) is true, leaving `Ctrl/Cmd+Shift+Space` to the page host without calling `preventDefault()` or starting a second hold. `onKeyup` continues to match `isActivationKey(event)` without checking modifiers, so a Space/Enter hold still ends cleanly if a modifier is pressed mid-hold.
  - **Blur during pointer hold:** `libs/frontend/command-center/src/lib/components/command-voice-orb.component.ts:234-236` — `onBlur()` now cancels any active hold (`if (this.hold() !== null) this.cancel()`), covering both `'pointer'` and `'key'`.
  - **External hold termination:** `libs/frontend/command-center/src/lib/components/command-voice-orb.component.ts:163-173` — Constructor `effect` resets `hold` to `null` whenever `!this.holding()` (mode change or error) or when transitioning out of `listening` (`wasListening && !listening`, e.g., `Escape` cancel or failed start), preventing stale `holdEnd` emissions on a later release.

### DH-02 — `Ctrl/Cmd+Shift+Space` diverged from orb tap
- **Status:** **Resolved**
- **Evidence:**
  - `libs/frontend/command-center/src/lib/components/command-dock.component.ts:287-297, 344-360, 386-391` — `DockKeyContext` now carries `orbAction: OrbAction`. `resolveDockKeydown` maps `Ctrl/Cmd+Shift+Space` 1:1 to `orbAction`: `null` (transcribing) returns `null`; `'hold'` returns `'pttStart'` only from `'idle'` or `'error'` (and `null` during `'ptt-held'`); every other `DockOrbKeyAction` (`'start' | 'finish' | 'pauseListening' | 'openVoiceSettings' | 'goToRequest' | 'retrySend'`) is returned as-is.
  - `libs/frontend/command-center/src/lib/components/command-dock.component.ts:147, 287-297` & `command-center-page.component.ts:563, 602-616` — `CommandDockComponent.runOrbAction(action)` is now the single dispatch point for both orb taps (`(activate)="runOrbAction(orb().action)"`) and page shortcut execution (`default: return this.dock()?.runOrbAction(action)`).
  - Verified against `command-center-page.component.html:183-199`: every output emitted by `runOrbAction` (`start`, `finish`, `pauseListening`, `openVoiceSettings`, `goToRequest`, `retrySend`) is bound to its matching page handler.
  - Verified tests in `command-dock.component.spec.ts:196-204, 269-285` and `command-center-page.component.spec.ts:710-730`.

### DH-03 — `Escape` in an open, empty typing field during hands-free listening was a no-op
- **Status:** **Resolved**
- **Evidence:**
  - `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts:31-35, 184-196` — `'hands-free-listening'` was removed from `CAPTURING`. `escapeCancels()` now treats `'hands-free-listening'` as capturing only when `hasDraft` (`this.hasText() || this.draft().pendingClips > 0`), matching `resolveDockKeydown` (`command-dock.component.ts:408-411`) and `CommandCenterPageComponent.hasDraft` (`command-center-page.component.ts:462-465`).
  - `onEscape` also ignores IME composition (`event.isComposing || event.keyCode === 229`), matching `onEnter` and `resolveDockKeydown`.
  - Verified tests in `command-draft-composer.component.spec.ts:111-128`.

### DH-04 — `command-center-page.component.ts` exceeded ESLint `max-lines` (702 / 700) & dead `outputLevel` input
- **Status:** **Resolved**
- **Evidence:**
  - `libs/frontend/command-center/src/lib/components/command-rail-stats-rows.ts:23-35` & `command-center-page.component.ts:158-168` — Snapshot mapping extracted to pure `childStatsOf(snapshot)`, bringing `command-center-page.component.ts` under the 700-line `max-lines` limit.
  - `command-center-page.component.ts:144` — `public activateDisplaySource()` access modifier added.
  - `command-dock.component.ts` & `command-center-page.component.html:163-200` — Dead `outputLevel` input and its `<ptah-command-dock>` binding removed, while `<ptah-command-scene [outputLevel]="...">` at line 103 remains intact. No stale `outputLevel` references remain on the dock.
  - ESLint reports 0 errors and 0 warnings across all 11 touched files.

### DH-05 — Missing pointer push-to-talk and modifier-key tests in `command-voice-orb.component.spec.ts`
- **Status:** **Resolved**
- **Evidence:**
  - `libs/frontend/command-center/src/lib/components/command-voice-orb.component.spec.ts:83-171` — Adds behavioural coverage for pointer `pointerdown`/`pointerup`, non-primary mouse button filtering, duplicate down/up deduplication, `pointercancel` and `lostpointercapture`, `blur` during pointer hold + recovery on next press, modifier-key exclusion (`Ctrl+Shift`, `Meta+Shift`, `Shift`, `Alt`), keyup completion when a modifier is pressed during a key hold, `listening -> idle` Escape reset, error/mode-change reset, and release while listening.

---

## Regression Check

- **Orb action dispatch (`runOrbAction` / `runKeyAction`):** Exhaustive over `DockOrbKeyAction = Exclude<OrbAction, 'hold' | null>`, safely ignores `'hold'` and `null`, and guards unmounted `dock()` via optional chaining.
- **`Ctrl/Cmd+Shift+Space`:** Matches orb tap behaviour in every state (`needs`, `setup`, `mic-denied`, `worklet`/`mic-unavailable`, `sendError: 'failed'`, `transcribing`, `working`, `speaking`, `idle`, `ptt-held`) across `tap`, `ptt`, and `hands-free`.
- **`Escape` rules:** Composer and page `resolveDockKeydown` use identical `hasDraft` and capturing semantics.
- **`childStatsOf` helper:** Preserves provisional-zero omission and finite-number guards for `tokenCount` and `totalCost`, with unit tests in `command-rail-stats-rows.spec.ts:51-82`.
- **Removed `outputLevel` input:** Confirmed via workspace grep that only `CommandCenterStore`, `<ptah-command-scene>`, and scene/store tests reference `outputLevel`.

## New Findings

None.

---

## Checks Run (Focused Only)

1. `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — **exit 0**
2. `npx eslint <10 modified .ts files + command-center-page.component.html>` — **exit 0** (0 errors, 0 warnings)
3. `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <7 specs: orb, orb-state, dock, composer, stats-rows, page, accessibility-list>` — **exit 0** (7/7 suites, 167/167 tests passed)
