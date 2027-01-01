# Phone drafts on main

The paired browser used an isolated Electron host built from the application and library trees of main at `818890a68b`. The workspace and text are fixtures. The tests used simulated phone viewports in both themes.

- `input-before-reload` shows the unsent note at 390 CSS pixels.
- `main-after-reload` shows the empty composer **after reloading** that same page on main. Compare it with `../after-reload` from `ad1026aa02`, where the note returns.
- `before-notice` shows a 220,000-character draft at 320 and 390 CSS pixels. Main displays no storage warning. Compare it with `../not-kept-notice`, where a warning appears above the composer.

The baseline test checked the note before and after reload, the full pasted text and the absence of the warning. It did not send a message.
