# DH fix round 1: code review of the voice-first dock and rail header

Source: `dock-header-code-review.md` (DH-01 to DH-05). Worktree: `.claude-worktrees/command-center-rail`.
Nothing was committed, pushed or stashed.

## Findings

### DH-01: push-to-talk hold bugs in the orb. **Valid** (all 3 parts)

I confirmed each part in `command-voice-orb.component.ts`:
1. `isActivationKey` ignored modifier keys. A focused orb plus Ctrl/Cmd+Shift+Space started an orb hold, and the page's global shortcut started a second one.
2. `onBlur` cancelled only a `'key'` hold. A pointer hold whose release was lost stayed stuck and blocked every later press.
3. `hold` was never cleared when the hold ended somewhere else. After Escape the orb returns to idle and its action is still `hold`, so a later release emitted a stale `holdEnd`.

Fix:
- **Modifier keys.** `onKeydown` now ignores keys pressed with Ctrl, Meta, Alt or Shift (new `hasModifier`), so the page host owns Ctrl/Cmd+Shift+Space. `onKeyup` still matches on the key alone, so a Space hold still ends if a modifier is pressed during it.
- **Blur.** `onBlur` now cancels any active hold, pointer or key.
- **Holds that end elsewhere.** A constructor `effect` sets `hold` back to null in two cases: the orb action stops being `hold` (an error or a mode change), or the orb leaves `listening` after being in it (Escape or a failed start).
  - I tried `linkedSignal` first. It does not work here, because nothing reads `hold` between view changes, so it never saw the listening→idle transition. The Escape test failed with it.

Tests added (`command-voice-orb.component.spec.ts`):
- Pointer press and release send. A non-primary button is ignored, and a repeated down or up adds nothing.
- `pointercancel` and `lostpointercapture` (it.each) cancel the hold.
- Blur during a pointer hold cancels it, and the next press holds again.
- Ctrl+Shift, Meta+Shift, Shift and Alt with Space on the focused orb start nothing and do not call preventDefault.
- A key hold still ends with its release when a modifier is pressed during the hold.
- An Escape-style cancel (idle→listening→idle) emits no stale `holdEnd`, and the next pointer hold works.
- An error, and separately a mode change, end the hold with no stale release or cancel.
- A release while the capture is listening still sends.

### DH-02: Ctrl/Cmd+Shift+Space differs from the orb tap. **Valid**

`resolveDockKeydown` looked only at `micMode` and `micState`. In the needs-you, setup, mic-denied, not-sent and transcribing states, the shortcut started the mic while a tap did something else.

Fix:
- `DockKeyContext` gains `orbAction: OrbAction`. The shortcut maps it one to one:
  - `null` (transcribing) does nothing.
  - `hold` gives `pttStart`, only from `idle` or `error`. During `ptt-held` it does nothing.
  - Every other action returns as itself.
- `DockKeyAction` is now `DockOrbKeyAction | …`, where `DockOrbKeyAction = Exclude<OrbAction, 'hold' | null>`. That adds `openVoiceSettings`, `goToRequest` and `retrySend`.
- `CommandDockComponent.onOrbActivate` became the public `runOrbAction(action)`. Both the orb tap and the shortcut use it.
- Page change: the context reads `orbAction: this.dock()?.orb().action ?? null`. `runKeyAction` dropped its `start`, `finish` and `pauseListening` cases and gained `default: return this.dock()?.runOrbAction(action)`. The dock emits the same outputs the page already handles in its template.
- Behaviour change: when voice is not set up, the shortcut now opens Voice settings, as a tap does. Three existing page tests depended on the page fixture's default "provider missing" setup while expecting the shortcut to start the mic. They now set up a ready provider first:
  - "handles the page keyboard map…"
  - the two "cancels a keyboard push-to-talk hold…" cases.

Tests added:
- `command-dock.component.spec.ts`: a `key()` helper derives `orbAction` with `orbStateOf`, so all existing mapping tests stay meaningful. A new test covers the tap, ptt and hands-free modes in these states: needs-you (question and approval), setup, mic-denied, failed send, transcribing (null) and working. It also covers `ptt-held` (null), a worklet error in ptt mode (`start`) and `orbAction: null`. A second new test checks that `runOrbAction` emits the matching output for each action and nothing for `null` or `hold`.
- `command-center-page.component.spec.ts`: through the real dock, a failed send makes the shortcut retry the send (`voice.finishDraft`), and a missing provider makes it call `openVoiceSettings`. Neither starts the mic.

### DH-03: Escape in an empty field during hands-free listening does nothing. **Valid**

The composer counted `hands-free-listening` as capturing unconditionally, while the page cancels in that state only when a draft exists. With an empty draft, nothing handled Escape.

Fix (`command-draft-composer.component.ts`):
- `CAPTURING` no longer contains `hands-free-listening`.
- A new private `escapeCancels()` treats hands-free listening as capturing only when there is a draft (`hasText() || pendingClips > 0`). This matches `resolveDockKeydown` and the dock's `hasDraft`.
- `onEscape` now also ignores `keyCode === 229` (IME), as `onEnter` does.

Tests added:
- With an empty field in hands-free listening, Escape collapses the field. With a draft, the field leaves Escape to the page.
- Escape during IME composition (`isComposing`, and `keyCode` 229) does not collapse the field.

### DH-04: the page component is over `max-lines` (702 / 700). **Valid**

Fix:
- The snapshot→`CommandChildStats` mapping moved out of `childStats` into the pure helper `childStatsOf(snapshot)` in `command-rail-stats-rows.ts`. Behaviour is the same, and the unused `SessionStatsEntry` import is gone.
- With the DH-02 dispatch change, the page is at **685** effective lines (limit 700). eslint reports no warnings.
- The `activateDisplaySource` warning is also fixed: the method now has `public`.
- The finding's side note was valid too: the dock's `outputLevel` input was dead code. I removed it and its binding on the page's `<ptah-command-dock>`. The scene's `outputLevel` binding is still used and stays.

Tests added (`command-rail-stats-rows.spec.ts`, `childStatsOf`):
- Every finite figure is mapped.
- A provisional zero message count and non-finite token or cost figures are left out.

Prettier reformatted `command-rail-stats-rows.ts`. It also wrapped two lines this task had already changed: the `chat-ui` import and the signature of `subagentStatsRows`.

### DH-05: no pointer or modifier push-to-talk tests. **Valid**

Covered by the orb tests listed under DH-01.

## Files changed

- `libs/frontend/command-center/src/lib/components/command-voice-orb.component.ts` (+ spec)
- `libs/frontend/command-center/src/lib/components/command-dock.component.ts` (+ spec)
- `libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts` (+ spec)
- `libs/frontend/command-center/src/lib/components/command-center-page.component.ts` (+ spec)
- `libs/frontend/command-center/src/lib/components/command-center-page.component.html`: removed the dock `[outputLevel]` binding
- `libs/frontend/command-center/src/lib/components/command-rail-stats-rows.ts` (+ spec)

## Checks (focused only)

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <13 changed or new command-center specs> libs/frontend/command-center/src/lib/integration/*.spec.ts`
  - Result: **18/18 suites, 262/262 tests pass.**
  - The run included the page, dock, orb, composer, orb-state and stats-rows specs and all 5 integration specs.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: **exit 0**.
- `npx eslint <the 10 changed .ts files + command-center-page.component.html>`: **0 errors, 0 warnings.** The page is at 685/700 effective lines.
- I also ran `tsc --noEmit -p tsconfig.spec.json` as an extra check. It reports 25 errors, all in files and lines this round did not touch (page spec lines 951–1012, integration, scene, shared and worker-protocol). None come from these edits.
- Not run, because this round allows focused checks only: `typecheck-templates` for `ptah-extension-webview`. The page template changed by one removed binding, so the coordinator should run `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
