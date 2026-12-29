# Phone check of `main` at e4ca3afa7b

Build: development Electron build of `main` with #2025, #2032, #2035 and #2037. Client: Chromium with touch, paired over loopback, temporary profile and seeded data.

## Results

- Overflow guard at 390 x 844: passed. `settings` is still in `KNOWN_OVERFLOW` (batch B9).
- Screens captured: chat, drawer, Tasks, Reviews, Apps, Bots, Machines, Analytics, Voice and Settings at 390 x 844, 360 x 740, 844 x 390, 768 x 1024 and 1280 x 800, dark and light.
- Page overflow at each size: none, except Settings at 390 px (3 controls) and 360 px (4 controls).

## Findings

| # | Screen | Finding | Goes to |
| --- | --- | --- | --- |
| 1 | Chat 390 | The right detail strip takes about 55 px. Its controls are 47 x 40 and 38 x 38 px. The transcript gets about 300 px | B6 |
| 2 | Chat 390 | "Orchestrator" chip is 32 px high, "Message another peer session" is 26 x 24 px | B6 |
| 3 | Drawer 844 x 390 | The surfaces grid takes half of the height, so the session list shows one card | B6 |
| 4 | Settings 390, 360 | Section strip passes the right edge, unlabelled back arrow | B9a |
| 5 | Settings 844 x 390 | Only one section row is visible | B9a |
| 6 | Analytics 390 | Plan-limit column headers overlap, rows are cut off | B8b |
| 7 | Apps 390 | Composer near the top, empty pane below | B8a |
| 8 | Voice 390 | Header takes four rows | B8b |
| 9 | All | Shared buttons are 24 to 32 px high, inputs and selects 32 px | shared touch targets |

Checked and not a defect: the "Open navigation" tooltip in the images comes from scripted clicks. With real taps it does not stay, and the focus ring does not show.

## Limits

- Tasks, Reviews, Bots and Machines had no data, so the images show their empty states only. The check of B7 and B8 must seed data.
- No real iOS or Android device was used.

## After the shared touch-target change

- Shared buttons, icon buttons, inputs and selects are at least 44 px high in `compact`. On Reviews, Apps, Analytics and Voice no control below 44 px is left at 390 x 844 (empty states for Apps and Voice).
- Machines, Reviews and list-detail pages show one pane in `compact`, also at 844 x 390, with a visible Back control.
- The overflow guard passes at 390 x 844. `settings` stays in `KNOWN_OVERFLOW` until B9.
- Second capture with sample data for Tasks, Reviews, Bots and Machines, with their detail views. At 1280 x 800 the shared change moved no layout: only relative times and the sample tasks differ.
