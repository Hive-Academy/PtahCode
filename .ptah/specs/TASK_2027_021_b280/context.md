# TASK_2027_021_b280 — Phone chrome follow-ups

Follow-up of TASK_2027_005_3c41 (PR #2250, merged). Phone width is below 480 px.

## Problem

1. The bell badge sat 3.3 px above the top bar (measured at 320, 360 and 390 px, both
   themes, with 1 and 12 notices), so its top edge was cut. At 480, 600 px and 844x390
   it was 1.7 px above.
2. The voice-on pill was about 42 to 43 px high in a 40 px bar.
3. The split-row details button was 36 px (CodeRabbit thread on #2250).
4. `mobile-b9-overlays.shot.ts` clicked four composer triggers that sit in the closed
   options tray on a phone. The shot logged a skip line and went on, so it passed with
   nothing opened. The MCP state also matched the tray toggle, not the MCP chip.

## Decisions

- Badge: move it inside the button corner (`right-0.5 top-0.5`) with the `compact:` variant.
  The compact bar keeps a 44 px bell in a 48 px bar from 480 px up and in phone landscape
  (844x390), where the badge was 1.7 px above the bar. Both reviewers found this; the
  capture measures 480, 600 and 844x390 too.
- Pill: drop the 1 px border below 480 px, so the pill is 40 px.
- Split row: no code change. The split row never shows in the app:
  `splitVisible = splitDisplayed() && !isCompact()` in the board, and the focus area's
  split row is `hidden … compact:flex`. A phone is always compact. The capture asserts
  that a phone with a second pane requested still shows one floating details button.
  The split row is effectively dead code. Removing it is a separate cleanup.
- Overlays shot: open the tray first at phone width, click the chip's own button, and
  fail the capture when a required composer state did not open.

## Follow-ups (not in this PR)

- Remove the dead split row in the focus area (new task).
- CI check for the phone mic CSS (owned by TASK_2027_005_3c41).
