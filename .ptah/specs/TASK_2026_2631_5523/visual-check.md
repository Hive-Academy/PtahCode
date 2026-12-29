# B6 visual check

Method: a real paired remote client (Chromium with touch, device scale 3) against a
development Electron build, temporary profile and home, seeded workspace with five sessions,
loopback only. The "before" build is `main` at 5442e3e90e; the "after" build is this branch.
Sizes: 390 x 844, 360 x 740, 844 x 390 and 1280 x 800, dark (`ptah-glass`) and light
(`ptah-glass-light`). States: chat with a session open, session details sheet, navigation drawer.

## Results

- No page overflow at any phone size (scroll width equals the viewport; no interactive element past the edge).
- The right strip beside the transcript is gone at 390 and 360. The transcript gets the full width.
- "Session details" opens a full-height sheet; the close control is reachable; Escape closes it.
- Controls below 44 px at 390 x 844 in chat: 9 before, 2 after (the turn-disclosure and turn-summary
  rows from the chat message components, outside B6). In the details sheet, 6 small controls
  remain, all inside the session inspector (plan-limit view toggle, limit-cell disclosure,
  link button). They are recorded as follow-ups.
- 844 x 390: the surfaces form one horizontally scrollable row, so the session list gets about
  twice the height.
- 1280 x 800, dark and light: the images differ from `main` only in the random scratch workspace
  name in the composer header. No layout change.

## Not checked

- A real iOS or Android device.
- Dragging the board narrower than 400 px inside a 1024 px window is covered by a unit test only.
- Review changes handoff to the compact git sheet is covered by unit tests only (it needs a git
  diff in the seeded repository).
