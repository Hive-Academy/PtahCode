# Batch A: voice-first Command dock (TASK_2026_2403_92eb)

Implements dock-header-redesign-spec.md §2.1, §3 to §8 (Batch A) with D37 on top.

## Files

Path prefix: `libs/frontend/command-center/src/lib/components/`

- CREATED `command-orb-state.ts`. Pure `orbStateOf(input)` returns `OrbView` {state, ink, glyph, word, detail, action, held, busy}. Also `orbTooltipOf`, `MOD_KEY` and `ORB_SHORTCUT`.
- CREATED `command-orb-state.spec.ts`. One test per state row, plus priority and tooltip tests.
- CREATED `command-voice-orb.component.ts` (`ptah-command-voice-orb`). The 2D orb button has rings, a transcribing arc, equaliser bars and up to 4 working satellites. It takes `inputLevel` (halo reach) and `agents`. Its `aria-label` is "word. detail", with `aria-keyshortcuts="Control+Shift+Space"` and a `ptahTooltip`. It handles the push-to-talk hold: pointer and key press, release, and cancel on lost capture or blur. It honours `prefers-reduced-motion` with static shapes. It also exports `orbInkVar`.
- CREATED `command-voice-orb.component.spec.ts`.
- MODIFIED `command-dock.component.ts`. New template:
  - Keyboard corner button (`aria-expanded`, `aria-controls`, and a draft dot while collapsed).
  - A corner button group: Ask for status, New session, then the mic-mode toggle group.
  - Main grid `1fr auto 1fr`: a caption slot (`<ng-content select="[dockCaption]">`), the orb with the one `role=status` line, then the voice output and Stop work.
  - The collapsed typing zone and one `ptah-alert` row.
  - The container query at 560 px collapses to one column and hides the Pause/Skip/Mute labels.
  - New `agents` input, `openTyping()`, `closeTyping()`, `dockAlertOf()`, and the `TYPE_SHORTCUT`/`STATUS_SHORTCUT` constants.
  - `resolveDockKeydown` gains `openTyping` and `requestStatus`.
- MODIFIED `command-mic-controls.component.ts`. It is now only the mode toggle group: three `ptahIconButton` ghost buttons with `aria-pressed`, in a `role=group` labelled "Microphone mode". While a capture runs, the buttons get `aria-disabled` and the label explains why. Outputs: `modeChange` only.
- MODIFIED `command-draft-composer.component.ts`. It is now the collapsed zone. When collapsed with text, a draft row shows the Draft tag in the `you` ink, a preview, Send (primary), Edit and Discard. When open, it shows a 1 to 4 row textarea (`field-sizing`, max `4lh`) and Send or "Send follow-up". The follow-up placeholder and hint are included, and failed clips show as Retry/Remove chips. When the mic is not capturing, Esc collapses the zone and is consumed. New outputs: `openField`, `closeField`, `discard`. New input: `open`. The live clock, head and hints are removed.
- MODIFIED `command-voice-output-controls.component.ts`. It renders only for `speaking`, `held` or `paused`. It shows Pause/Resume, Skip and Mute as ghost buttons with icon and label, plus tooltips and `aria-keyshortcuts`. The label, meter and Skipped label are removed, and so is the `outputLevel` input.
- MODIFIED `command-session-controls.component.ts`. It now holds only Stop work, as an `outline` button with the danger tone, and renders only while `turnAbortable`. The confirm reads "Stop all work?" with the detail "N agents stop now. Your last message stays in the chat." and the buttons Keep working and Stop work. The confirm closes when the session changes or work ends. New output: `stopped`, after which the dock focuses the orb. The `requestStatus` and `newSession` outputs moved to the dock's buttons. The dock outputs are unchanged.
- MODIFIED the specs for the dock, mic, draft, voice output and session controls (rewritten or updated), plus `command-center-page.component.spec.ts` (4 tests, see below).
- MODIFIED `apps/ptah-extension-webview/src/styles.css`. It adds `--ptah-state-you` and `--ptah-state-tint`: on `:root` (dark) `#efd48c` and 16%, and on `[data-theme-mode='light']` `#75570a` and 8%.
- `command-caption-strip.component.ts` is unchanged (spec: no visual change).

## Contract with the page (kept)

- Every existing dock input and output keeps its name and type, `outputLevel` included (kept, unused). `focusDraft()`, `isMicOpen`, `resolveDockKeydown`, `isBackgroundSpace` and `DockKeyAction` are still exported.
- The orb state is derived internally: `orb = computed(() => orbStateOf({...existing inputs}))`.
- Exactly one new input: `agents = input<number>(0)`. It drives the satellites only. The status detail uses the existing `runningAgents`.
- Batch B must wire one thing in the page: `runKeyAction` needs the cases `'openTyping' -> this.dock()?.openTyping()` and `'requestStatus' -> void this.requestStatus()`. Until then the page calls preventDefault on those keys and nothing else happens. The coordinator has passed this on.
- Optional for Batch B: project the caption strip into the dock's left column with a `dockCaption` attribute.

## Shortcuts (D37)

- Ctrl/Cmd+Shift+T opens or focuses the typing field.
- Ctrl/Cmd+Shift+A asks Ptah for status. Ctrl+Shift+I clashes with the Electron View menu's `toggleDevTools` role (`apps/ptah-electron/src/menu/application-menu.ts:137`), whose default accelerator on Windows and Linux is Ctrl+Shift+I. The coordinator chose option 2. A grep found no clash for KeyA or Ctrl+Shift+A in libs/frontend, apps/ptah-extension-webview/src or apps/ptah-electron/src/menu: the menu accelerators are Cmd/Ctrl+N, O and ",", and the roles' Ctrl+A select-all has no Shift.
- Both keys are next to Ctrl+Shift+Space in `resolveDockKeydown` and reject `repeat`. Each key lives in one constant. The tooltips (`ptahIconButton` labels) carry the shortcut, along with `aria-keyshortcuts`.

## Contrast of `--ptah-state-you` (culori, sRGB, ink on base-200 mixed with the ink at its tint)

| Theme | On tint | On bare base-200 |
|---|---|---|
| anubis (16%) | 8.03 | 11.93 |
| ptah-glass (16%) | 7.25 | 10.85 |
| anubis-light (8%) | 5.04 | 5.63 |
| ptah-glass-light (8%) | 5.02 | 5.61 |

All are at least 4.5. The token is used for listening, transcribing and Draft ready (the orb and the status word), the draft tag and the keyboard dot.

## Checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` on the 7 dock specs: 82/82 passed after one test fix. Re-run of the dock and caption-strip specs: 37/37 passed.
- The same command on `command-center-page.component.spec.ts`: 69/69 passed. Before the edit, 4 tests failed. Updated tests:
  1. The outputLevel test became "voice controls only while Ptah speaks".
  2. The failed-send focus test now waits for the render that opens the field and asserts `dock.typing()`.
  3. The Esc-while-narrating test now runs change detection after `setMicState`, so the field sees the capture and lets Esc reach the page (spec §5).
  4. The New session test uses `[data-testid="dock-new-session"]`.
- `npx eslint` on the changed sources and specs: 0 errors. The only 2 warnings are in `command-center-page.component.ts` (Batch B's file): max-lines 704 and a missing accessibility modifier.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: clean.
- Not run: `typecheck-templates` (ngc) and visual review in Electron. Both are for the coordinator.

## Deviations

1. **"Needs you" priority.** Listening and transcribing rank above "Needs you". With the spec order, narrating an answer to a pending question would make a tap jump to the card instead of finishing the answer. The order is now error, setup, listening/transcribing, needs, speaking, working, idle. Reversible in `orbStateOf`.
2. **Needs-you source.** The dock receives no `pendingInput`, so it uses `answersQuestion`, or a `sendError` of `question`/`approval`.
3. **Send failure** is the error state (tap = Retry send), as spec §3 says ("or send error"). The alert row also offers Retry send.
4. **No-voice state** fires when either provider is missing, matching the old recovery row.
5. **Mute is never shown pressed.** The store moves to `muted`, which hides the group (D35). The idle detail says "Ptah's voice is muted".
6. **Icon-button accessible names include the shortcut text**, e.g. "Ask Ptah for status (Ctrl+Shift+A)". `ptahIconButton` uses one `label` for both the name and the tooltip, and D37 needs the shortcut in the tooltip.
7. **The hidden field stays in the DOM** (`[hidden]`), so `focusDraft()` and page queries for the textarea keep working.
8. **The status line is not an alert.** Send errors moved to the alert row.

## Out of scope (not edited)

- `libs/frontend/command-center/src/lib/integration/accessibility-list.spec.ts` now fails 2 of 5 tests. They expect a `ptah-command-voice-output-controls button` while Ptah is silent, but the controls now exist only while Ptah speaks (D35). The fix is to set `voiceOutputState` to `speaking` before those assertions, or to assert that they are absent while silent. This needs an owner.
- `apps/ptah-extension-webview/src/app/state-ink-contrast.spec.ts` could pin `--ptah-state-you`. It is outside the scope; the measured values are above.
