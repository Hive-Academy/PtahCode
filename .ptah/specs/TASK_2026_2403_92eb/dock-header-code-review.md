# Code Review: Command Center Voice-First Dock & Rail Header Redesign (TASK_2026_2403_92eb)

- **Verdict:** REVISE
- **Score:** 7/10
- **Branch / Base:** `feat/command-center-rail` (uncommitted working tree on top of `84c2ab4cb0`)
- **Scope reviewed:** `git diff 84c2ab4cb0 -- libs apps` plus untracked `command-orb-state.ts(+spec)` and `command-voice-orb.component.ts(+spec)` against `dock-header-redesign-spec.md`, `decisions.md` (D2, D3, D9, D35–D40), `reports/dock-A.md`, `reports/header-B.md`, and `reports/caption-move.md`.

## Summary

The redesign is clean, well-structured, and faithful to D35–D40. All components use standalone + `OnPush` + signal inputs/outputs, reuse `@ptah-extension/ui` primitives where they fit (with the D39-accepted header-local metric tiles), keep a single polite `role="status"` line in the dock alongside the caption strip's debounced announcer, enforce Stop work confirmation (D9) and speaking-only voice output controls (D35), and implement the 7.5rem rail header and hide-if-missing `headerMetrics` cleanly.

Focused verification checks:
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: **PASS** (0 errors)
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <14 specs>`: **PASS** (14/14 suites, 221/221 tests)
- `npx eslint <26 changed/new files>`: **0 errors, 2 warnings** (in `command-center-page.component.ts`, including `max-lines` 702/700 introduced by this diff)

Five findings need addressing before approval: one serious PTT hold state bug on the orb, two moderate keyboard/shortcut mismatches (`Ctrl+Shift+Space` vs orb tap, and `Escape` in an empty typing field during hands-free listening), one minor `max-lines` regression, and one minor spec coverage gap.

---

## Findings

### DH-01 — Push-to-talk hold bugs in `CommandVoiceOrbComponent` (modifier double-fire, pointer blur stuck state, stale release after cancel)
- **Severity:** serious
- **Location:** `libs/frontend/command-center/src/lib/components/command-voice-orb.component.ts:157, 182-221, 239-241`
- **Problem:**
  1. `isActivationKey` checks only `event.key === ' ' || event.key === 'Enter'` without rejecting modifier keys (`ctrlKey`, `metaKey`, `altKey`, `shiftKey`). When the orb button has focus in push-to-talk mode and the user presses `Ctrl/Cmd+Shift+Space`, `onKeydown` starts a `'key'` hold (`holdStart` → `startTalk()`) **and** lets the event bubble to `CommandCenterPageComponent.onKeydown`, where `resolveDockKeydown` also returns `'pttStart'` (`heldTalkKey = 'Space'`, calling `startTalk()` a second time while `startPtt()` is awaiting `getUserMedia`). Plain `Shift+Space` or `Alt+Space` on the focused orb also starts PTT.
  2. `onBlur()` only cancels when `this.hold() === 'key'`, ignoring `this.hold() === 'pointer'`, even though line 187 explicitly relies on blur as a fallback (`// Capture is best effort: a release outside still arrives as lostpointercapture or blur.`). If `setPointerCapture` fails or the window loses focus without firing `lostpointercapture`, `this.hold()` stays `'pointer'`, blocking subsequent `pointerdown` presses (`if (... || this.hold()) return;`).
  3. `hold` is a plain `signal<HoldSource>(null)` that is never cleared when `holding()` becomes `false` (e.g., error/mode change) or when `Escape` cancels an active PTT capture at the page host (`micState` returns to `'idle'`). Releasing the pointer or key afterward emits a stale `holdEnd`.
- **Evidence:**
  - `command-voice-orb.component.ts:206-211, 239-241`: `isActivationKey` ignores modifier keys; `onKeydown` does not stop propagation.
  - `command-voice-orb.component.ts:184-188, 219-221`: `onBlur()` checks `if (this.hold() === 'key') this.cancel();`.
  - `command-center-page.component.ts:588-589` & `command-voice-loop.ts:934-940`: `startPtt()` checks `if (... || this.capture) return false;` before `await this.start()`, so two synchronous calls before `capture` is assigned both enter `start()`.
- **Suggested fix:**
  1. Reject modifier keys in `isActivationKey`: `return !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey && (event.key === ' ' || event.key === 'Enter');`.
  2. In `onBlur()`, cancel any active hold (`if (this.hold() !== null) this.cancel();`).
  3. Reset `hold` to `null` (via `linkedSignal` keyed on `this.holding()` and `this.view().state === 'listening'`, or clearing when leaving `'hold'` / `'listening'` after a hold started) so a post-`Escape` release does not emit a stale `holdEnd`.

---

### DH-02 — `Ctrl/Cmd+Shift+Space` diverges from orb tap action for non-idle/non-listening orb states
- **Severity:** moderate
- **Location:** `libs/frontend/command-center/src/lib/components/command-dock.component.ts:349-356, 378-389`
- **Problem:**
  Spec §3 and §5 require `Ctrl/Cmd+Shift+Space` to perform the orb action ("Same as clicking the orb"), and the orb button advertises `aria-keyshortcuts="Control+Shift+Space"` in every state. However, `resolveDockKeydown` inspects only `micMode` and `micState`, so `Ctrl/Cmd+Shift+Space` disagrees with clicking the orb in five states:
  - **Needs you** (`answersQuestion` or `sendError === 'question' | 'approval'`): orb tap emits `goToRequest`, while `Ctrl+Shift+Space` returns `'start'` / `'pttStart'`.
  - **No voice** (`setup`) or **Microphone blocked** (`mic-denied`): orb tap emits `openVoiceSettings`, while `Ctrl+Shift+Space` returns `'start'` / `'pttStart'`.
  - **Not sent** (`sendError === 'failed'`): orb tap emits `retrySend`, while `Ctrl+Shift+Space` returns `'start'` / `'pttStart'`.
  - **Transcribing** (`micState === 'idle'` with `pendingClips > 0`): orb tap is disabled (`busy: true, action: null`), while `Ctrl+Shift+Space` returns `'start'` / `'pttStart'`.
- **Evidence:**
  - `command-orb-state.ts:131-159`: `orbStateOf` resolves `error`, `setup`, `transcribing`, and `needs` to `openVoiceSettings`, `retrySend`, `null`, and `goToRequest`.
  - `command-dock.component.ts:382-389`: `resolveDockKeydown` only branches on `ctx.micMode` and `ctx.micState`.
- **Suggested fix:**
  Pass the derived `orbAction: OrbAction` (from `dock()?.orb().action` or `orbStateOf(...)`) into `DockKeyContext` (or add the missing actions `'openVoiceSettings' | 'goToRequest' | 'retrySend'` to `DockKeyAction` and `CommandCenterPageComponent.runKeyAction`) so `Ctrl/Cmd+Shift+Space` maps 1:1 to `orb().action` (`'hold'` → `'pttStart'`, `null` → `null`, and every other action to its matching handler).

---

### DH-03 — `Escape` in an open, empty typing field during hands-free listening does nothing
- **Severity:** moderate
- **Location:** `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts:27-32, 180-186` and `libs/frontend/command-center/src/lib/components/command-dock.component.ts:406-410`
- **Problem:**
  When `micMode` is `'hands-free'` and `micState` is `'hands-free-listening'` with an empty draft (`hasDraft === false`), opening the typing field (`Ctrl+Shift+T` or the keyboard button) and pressing `Escape` inside the textarea neither collapses the field nor cancels capture:
  1. `CommandDraftComposerComponent.onEscape` checks `CAPTURING.has(this.micState())`, which unconditionally includes `'hands-free-listening'`, so it returns early without emitting `closeField`.
  2. The `Escape` event bubbles to `resolveDockKeydown`, which only returns `'cancelDraft'` in `'hands-free-listening'` when `ctx.hasDraft` is `true`, so it returns `null`.
- **Evidence:**
  - `command-draft-composer.component.ts:27-32, 182`: `CAPTURING` contains `'hands-free-listening'`; `if (CAPTURING.has(this.micState()) || ...) return;`.
  - `command-dock.component.ts:406-409`: `const capturing = state === 'narrating' || state === 'narration-paused' || state === 'ptt-held' || (state === 'hands-free-listening' && ctx.hasDraft);`.
- **Suggested fix:**
  Match `resolveDockKeydown`'s condition in `CommandDraftComposerComponent.onEscape`: treat `'hands-free-listening'` as capturing only when the draft is non-empty (`this.hasText() || this.draft().pendingClips > 0`), and also guard `event.keyCode === 229` alongside `event.isComposing` for IME parity with `onEnter`.

---

### DH-04 — `command-center-page.component.ts` exceeds ESLint `max-lines` (702 / 700)
- **Severity:** minor
- **Location:** `libs/frontend/command-center/src/lib/components/command-center-page.component.ts:821`
- **Problem:**
  At commit `84c2ab4cb0`, `command-center-page.component.ts` was at 700 non-blank/non-comment lines. Adding `railHeaderMetrics`, `headerMetrics`, and the two `runKeyAction` cases (net +2 after removing `CAPTION_RESERVE_PX`/`captionReserve`) pushed it to 702/700, introducing a new ESLint `max-lines` warning. (Additionally, `CommandDockComponent.outputLevel` at `command-dock.component.ts:204` and its binding at `command-center-page.component.html:178` are now dead code once the speaker meter was removed.)
- **Evidence:**
  - `npx eslint` output: `821:1 warning File has too many lines (702). Maximum allowed is 700 max-lines`.
- **Suggested fix:**
  Trim at least 2 code lines from `command-center-page.component.ts` (for example, collapsing the two single-line `case` statements or moving `childStats` mapping into `command-rail-stats-rows.ts`) so `max-lines` returns to ≤ 700, and optionally add the missing `public` modifier on `activateDisplaySource` (line 144) if touching the file.

---

### DH-05 — Missing pointer push-to-talk and modifier-key tests in `command-voice-orb.component.spec.ts`
- **Severity:** minor
- **Location:** `libs/frontend/command-center/src/lib/components/command-voice-orb.component.spec.ts:68-87`
- **Problem:**
  The orb spec tests keyboard PTT (`Space`/`Enter` + `blur`), but has no tests for pointer PTT (`pointerdown` → `pointerup` → `holdStart`/`holdEnd`, non-primary button ignored, `pointercancel`/`lostpointercapture`/`blur` during pointer hold → `holdCancel`) or for modifier-key exclusion (`Ctrl+Shift+Space` on focused orb). This allowed DH-01 to slip through.
- **Evidence:**
  - `command-voice-orb.component.spec.ts:68-87`: only `KeyboardEvent` and `FocusEvent('blur')` after `Enter` are exercised.
- **Suggested fix:**
  Add behavioural tests covering pointer press/release, `pointercancel`, `lostpointercapture`, `blur` during pointer hold, non-left mouse button, and `Ctrl+Shift+Space` on the focused orb in PTT mode.
