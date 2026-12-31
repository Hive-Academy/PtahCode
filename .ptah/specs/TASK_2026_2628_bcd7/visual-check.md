# B9 visual check and remote call check

Method: a real paired remote client (Chromium with touch, device scale 3) against a development
Electron build, temporary profile and home, seeded workspace, loopback only. Before = `main`
at 5442e3e90e, after = this branch. Sizes 390 x 844, 360 x 740, 844 x 390 and 1280 x 800, dark and
light. States: the Settings section list and the first five section details.

## Layout

- Page overflow and interactive elements past the right edge at 390 x 844: 3 before, 0 after
  (360 x 740: 4 before, 0 after). The overflow guard passes with `settings` removed from
  `KNOWN_OVERFLOW`, and it now opens each section.
- 844 x 390: the section list and the details fill the screen (before: one section row visible).
- Controls under 44 px at 390 x 844: Providers 33 before, 12 after; Context Management 6 and 0;
  Decision matrix 5 and 0. Advanced (25) and Search and Voice (9) keep small native toggles,
  checkboxes, range sliders and text links. That is a shared form control size, recorded as a
  follow-up.
- 1280 x 800 on a remote client: same layout as `main`; the differences are the removed
  host-only controls (Connect provider, Add key, Sign in) and the desktop-app notices.

## Remote call check

The capture records every `rpc:call` the paired client sends while it opens Settings and each
section at all sizes and themes (`wire.log`).

- Distinct methods: 62 before, 62 after. Calls to a method the registry marks host-only or
  desktop-admin: none before, none after.
- `settings:get` keys: before, 36 keys, of which only `canvas.maxRunningSessions` is allowed for a
  remote client (the other 35 are refused by the param rule, for example `skills.enhancement.*`,
  `training.intern.*`, `voice.refiner.*`, `ptahCliAgents`, `sessionBudget.*`, `compaction.*`).
  After: only `canvas.maxRunningSessions`.

## Not checked

- A real iOS or Android device.
- Dialogs, popovers and dropdowns at phone size by rendering (unit tests and the guard only).
- The Settings sections that need a connected provider account.
