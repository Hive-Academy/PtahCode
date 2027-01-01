# Context: compact phone header, dock and composer below 480 px

Task: TASK_2027_005_3c41. Branch: fix/mobile-chat-header. Builds on TASK_2026_2643_ff4c (compact
chat layout), which made the header and composer compact below the `compact` breakpoint.

## Problem
On a phone (about 320 to 430 px, for example the remote web view) the chat top bar was tall with
large type, the agent dock took the full row and did not fold, and the composer toolbar wrapped
into several rows (attach, approval, delegate, MCP, peer send, auth label, mic, model, effort,
Stop and Send all competed for the width).

## Decisions
- "Phone" is the viewport below 480 px (`PhoneWidthService`, `PHONE_WIDTH_QUERY`). The 480 px and
  wider layouts do not change: every new toolbar rule needs `data-phone`, and the dock fold needs a
  phone viewport.
- Top bar: 40 px, smaller type, subtitle shows the workspace and a short provider name.
- Dock: keeps the agent in view and folds the rest into one "+N" menu that stays on the row at 320 px.
- Composer: one row (options button, Stop, Send). The options button opens an inline tray with the
  rest. The tray survives menus, focus and the 480 px line; a send closes it only when the draft was
  sent. The live-voice mic is in the open tray, and on the first row while voice is on with the tray
  closed (so the off switch stays in reach).
- One CSS hide rule for the mic (`:not([data-options-open]):not([data-voice-on])`); no two
  `!important` rules compete.

## Verification
- Electron design-preview capture `mobile-chat-states.shot.ts` at 320, 360, 390 and 500 px in light
  and dark. For the open tray it asserts that every control is visible and inside the card (the mic
  at least 44 px). Opt-in; CI does not run it.
- Jest for chat-input phone options and live voice, canvas dock specs.
- Reviews: Claude lane, Codex whole-branch review, Claude subagent, front desk reading.

## Follow-ups (owner: the coordinating session of this task, unless it says otherwise)
| # | Follow-up | Owner | State |
|---|-----------|-------|-------|
| 1 | CI check for the phone mic CSS. The capture test does not run in CI, and the mic missing from the open tray came back unseen once. Add a check that CI runs: for example a stylesheet guard spec that fails when a rule hides the phone mic with a selector that can also match the open tray or voice-on state, or a small Playwright run of the mic scenario at 390 px. | coordinating session | open |
| 2 | The voice toggle markup exists twice (top strip and tray); share one template. | coordinating session | open |
| 3 | `chat-input.component.ts`, `canvas-lane-tabs.component.ts` and `electron-shell.component.ts` exceed the max-lines lint warning (already over it on main); split them. | coordinating session | open |
| 4 | At 500 px a long agent name wraps the dock. The dock row has `flex-wrap` on main too; decide whether the fold should also apply there. | coordinating session | open |
| 5 | Tab order differs from visual order while the tray is open (options, tray, then Stop and Send). Documented choice; revisit if a screen reader review asks for it. | coordinating session | open |
| 6 | Capture gaps: page overflow and the mic row are logged, not asserted; live voice on with the tray open is not captured; the 320 px pill spec checks class strings. | coordinating session | open |
| 7 | A peer dialog input that has focus when the viewport widens falls to the textarea. Rare. | coordinating session | open |
