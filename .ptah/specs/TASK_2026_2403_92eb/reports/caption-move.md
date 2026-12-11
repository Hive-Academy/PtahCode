# Caption move into the dock left column — TASK_2026_2403_92eb

## Files

- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.component.html` — `<ptah-command-caption-strip dockCaption ...>` now projects into `<ptah-command-dock>` (all four bindings kept); the stage-column copy is gone; scene `[reservedBottom]="16"`.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.component.ts` — removed `CAPTION_RESERVE_PX` and `captionReserve` (unused now). max-lines warning 704 -> 702.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-caption-strip.component.ts` — host is in-flow (`display:block; min-width:0; text-align:inherit`), no absolute overlay, no plate surface (border/bg/`data-glass-surface`) and no pill class. Text is 14/20 like the prototype, two-line clamp for agent, held and user lines, one line for status hints. Alignment comes from `.dock-caption` (right beside the orb, centered under the dock's 560px container query). Held badge, speaker eyebrow for long lines, fade/cut exit, reduced-motion and the debounced polite announcer are unchanged.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-caption-strip.component.spec.ts` — plate test now asserts no glass surface and no eyebrow; new test asserts the host is not absolute and is block; pill test reduced to the eyebrow assertion.
- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` — asserts the strip sits in `ptah-command-dock .dock-caption`, not in `.stage-column`, and the scene gets `reservedBottom` 16.

The dock spec and the integration specs needed no change.

## Checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath` caption strip, page, dock and `integration/voice-turn-loop.spec.ts` specs: 4 suites and 112 tests pass.
- `npx eslint` on the 5 changed files: 0 errors and 2 warnings. Both warnings were already in `command-center-page.component.ts`: max-lines is now 702/700, down from 704, and `activateDisplaySource` has no accessibility modifier.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json`: exit 0.
- `typecheck-templates` was not run because the brief allows focused checks only. The coordinator should run it, since the page template changed.

## Deviations

1. **No "+N" queued count.** The store and the voice loop expose no count of queued sentences. The count exists only inside `TtsPlaybackQueue` (`voice/tts-playback-queue.ts`, owned by `voice/command-voice-loop.ts`), and nothing surfaces it to `CommandCenterStore`. Rendering "+N" needs a new store signal that the voice loop feeds, plus a strip input. Both files are outside this brief. An unbound input would be dead code, so I did not add one. To wire it later: (a) give `TtsPlaybackQueue` a pending-count callback, (b) have the voice loop set a store signal, (c) add a `queued` input to the strip that renders a muted `+N` span (0.75rem, `text-base-content-muted`) after `.caption-text`.
2. **Scene default left at 62.** Only the page binds `reservedBottom`. The page spec stub and the integration harness stub copy the default. I did not lower the default because `scene/command-scene.component.ts` is outside this brief. Its doc comment still says "e.g. for the stage caption". The page now passes 16 explicitly. Spheres already keep a 44px margin inside `sceneRect` (`scene-layout.ts` orbit radius) and labels clamp to `sceneRect` bottom - 6, so 16 gives a breathing margin above the stage's rounded bottom edge. If the scene file is opened up later, lower its default to 16 and drop the binding.
3. **Plate dropped.** The spec's file table (§ "no visual change") predates the brief. I followed the brief and the prototype (`.caption`: plain text in the column, no plate).
