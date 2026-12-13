# Lane B — Command Center overlay

Hover and keyboard previews pass pointer events through to neighboring plates. Click, Enter and Space select and pin a node. Escape works anywhere while a preview is pending or a card is open. Background pointerdown dismisses details. Closing from within details restores plate focus.

## Files changed

- `libs/frontend/command-center/src/lib/components/command-overlay.component.ts`
- `libs/frontend/command-center/src/lib/components/command-overlay-positioner.ts`
- `libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts`

The public inputs, outputs, shared detail content, reduced-motion behavior and w-64 footprint remain unchanged. No CSS file changes were necessary.

## Decisions

- Kept the existing 150 ms open and 200 ms leave delays for scene and plate transitions. Pointerdown and Escape dismiss immediately. This resolves the brief’s conflicting leave timing in favor of its short delay and the existing scene-hover tests. Both timers remain constants.
- Kept one shared card. Angular switches its role and pointer classes when pinned. Document capture listeners run outside Angular and are removed on cancellation, close or destruction.
- Prefer FloatingUI placement, then nearby and viewport edge and corner candidates. Hide a preview if every candidate intersects a plate. Pins use the lowest summed intersection area, which can still obscure part of a plate in dense layouts. Recheck placement on pin and FloatingUI style updates. Candidate order and spacing are local to the positioner.
- Loaded angular-developer, angular-frontend-patterns and ui-ux-designer. Followed the explicit focused-only verification and edit scope.

## Proposed Removals

Removed the invisible bridge, its geometry and hover state, card hover handlers and their keep-open test assertions as requested. Moving onto a preview no longer holds it open. Pinning retains interactive details.

## Verification

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts` passed 30/30 in one suite, including focus restoration, outside Escape, delayed cancellation, neighbor clicks, background dismissal, automatic repositioning and crowded pin fallback.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` exited 2 with 25 errors outside the changed files. Locations below.
- `npx eslint libs/frontend/command-center/src/lib/components/command-overlay.component.ts libs/frontend/command-center/src/lib/components/command-overlay-positioner.ts libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts` exited 0. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available.
- ptah_get_diagnostics reported no diagnostics in the three requested files and 23 sibling errors.
- No live browser session was connected. No build, serve or e2e was run. jsdom checks classes, dispatched events and mocked geometry. Real browser hit testing remains unverified.

### Spec type-check errors

```text
libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts(951,17): error TS2352
libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts(994,17): error TS2352
libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts(1012,17): error TS2352
libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts(177,33): error TS2345
libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts(226,17): error TS2493
libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts(227,16): error TS2493
libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts(90,13): error TS2493
libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts(90,26): error TS2352
libs/frontend/command-center/src/lib/scene/command-scene-pulses.spec.ts(256,9): error TS2322
libs/frontend/command-center/src/lib/scene/command-scene-pulses.spec.ts(257,9): error TS2322
libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts(321,27): error TS2493
libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts(327,61): error TS2493
libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts(116,23): error TS2352
libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts(118,23): error TS2352
libs/frontend/command-center/src/lib/voice/transcript-noise.ts(40,60): error TS1501
libs/shared/src/lib/types/capability-id-codec.ts(289,22): error TS2737
libs/shared/src/lib/types/capability-id-codec.ts(290,21): error TS2737
libs/shared/src/lib/types/messages/attention-identity.ts(20,14): error TS2737
libs/shared/src/lib/types/messages/attention-identity.ts(22,55): error TS2737
libs/shared/src/lib/types/messages/attention-identity.ts(24,26): error TS2737
libs/shared/src/lib/types/messages/attention-identity.ts(24,32): error TS2737
libs/shared/src/lib/types/messages/attention-identity.ts(24,39): error TS2737
libs/worker-protocol/src/lib/pairing-code.ts(55,15): error TS2737
libs/worker-protocol/src/lib/pairing-code.ts(57,23): error TS2737
libs/worker-protocol/src/lib/pairing-code.ts(61,57): error TS2737
```

## Fix round

Updated `command-overlay.component.ts` and `command-overlay.component.spec.ts` only.

- New previews and pins use the static invisible class until placement supplies inline visibility. Primary pointerdown on the preview's own plate now preserves the card and its coordinates through click. Other plates still dismiss previews. The existing crowded-layout fallback remains in effect.
- Escape ignores composition, key code 229, previously prevented events and idle state. It prevents the default action only after dismissal.
- Secondary buttons and non-primary pointers leave hover suppression unchanged. No additional capabilities were removed.

### Focused checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts` passed all 40 tests. Coverage includes same-node click before and after initial placement, a fresh pin, all Escape guards, and secondary and non-primary pointer input.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.spec.json` exited 2 with 25 errors outside the overlay. Neither changed file appeared in the errors.
- `npx eslint libs/frontend/command-center/src/lib/components/command-overlay.component.ts libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts` passed after removing an unused fixture from the updated test.
- ptah_get_diagnostics reported no diagnostics in either changed file and 23 sibling errors. The visibility checks use jsdom classes and inline styles. Browser rendering was not verified.
