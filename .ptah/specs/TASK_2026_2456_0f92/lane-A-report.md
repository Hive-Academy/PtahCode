# Batch A — Command Center scene layout and labels

Implemented the pure layout and label rules. All 61 focused tests passed. The supported fixtures and seeded battery had zero dropped admitted IDs and zero geometry violations. Label suites had zero duplicate visible keys with the injected test measurement.

## Files changed

- `libs/frontend/command-center/src/lib/scene/scene-layout.ts`
- `libs/frontend/command-center/src/lib/scene/scene-layout.spec.ts`
- `libs/frontend/command-center/src/lib/scene/scene-label.ts`
- `libs/frontend/command-center/src/lib/scene/scene-label.spec.ts`
- `.ptah/specs/TASK_2026_2456_0f92/lane-A-report.md` (this report)

## Decisions

- Followed the approved prototype's solve order, trying all six ring factors before free packing. Rings reject unplaceable descendants immediately. The root slot is 196 × 64 and the final plate geometry uses rounded coordinates and ceiling dimensions. The old fixed 100 px plate offset assertion now checks the measured half width plus the delegate clearance and 2 px gap.
- Below 640 × 400, section 6.3 and AC-L1 allow reporting unplaceable IDs. `layout.unplaced` lists them and the existing overflow counts include them. Supported fixtures require exact placed/admitted equality. The 480 × 300 battery checks the union and collision safety.
- Kept `CHILD_ORBIT_RADIUS` deprecated because command-scene-renderer.ts still imports it. Batch C should remove that import and the export together. Each distinct owner/radius appears on one tether. Packed links omit orbitRadius.
- The fifth argument to `layoutScene` is pinnedId (defaults to null). `SceneNode.compact` marks a 44 × 44 slot. Batch C should pass the pin and Batch D should use that flag and handle null labelRect. New fields on existing layout and node interfaces are optional for compatibility with existing callers.
- `labelDisplays(nodes, measure)` returns a map by original ID with text, tag (nullable) and full. The measure callback takes (text, mono) and returns pixels. The full value preserves normalized untruncated text for the overlay. Used NFKC comparison and NFC display per round 3. Cross-script homoglyphs remain distinct. Raw ID breaks ties when NFC IDs coincide.
- The 17-node regression selects n4758-9 and pins n6377-8 to exercise two actual visible slots with fractional measurements. In the unselected projection, either ordinary plate may be absent. The regression checks the stored final rectangles. Actual DOM transforms, accessible names, focus handoff and browser font clipping require the later overlay/renderer batches. No rendered production UI or Electron performance check was run in this pure-function batch.

## Verification

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/scene-layout.spec.ts libs/frontend/command-center/src/lib/scene/scene-label.spec.ts` — exit 0, 2 suites passed, 61 tests passed, 0 snapshots, 8.48 s. Includes the named round-3 cases, independent admission reference, deterministic trees, 200 seeded trees plus 60 selected overflow trees per size at 640 × 400, 1280 × 610 and 480 × 300, and reorder and grapheme checks.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — exit 0, no output.
- `npx eslint libs/frontend/command-center/src/lib/scene/scene-layout.ts libs/frontend/command-center/src/lib/scene/scene-layout.spec.ts libs/frontend/command-center/src/lib/scene/scene-label.ts libs/frontend/command-center/src/lib/scene/scene-label.spec.ts` — exit 0, no file findings. ESLint skipped @nx/enforce-module-boundaries for all four files because no cached ProjectGraph was available.
- ptah_get_diagnostics on the four TypeScript files reported no requested-file diagnostics, 23 sibling errors and 0 warnings. Examples include TS2352 in command-center-page.component.spec.ts lines 950 and 993 for ResizeObserverEntry casts. Sibling files were untouched.
- ptah_get_dependents returned a building graph. Scoped ptah_grep confirmed the renderer import. All three assigned skills were available in the worktree.

