# Batch C — Atmospheric scene renderer and component

Implemented the delegate halo, body/status and interaction passes, independent canvas and plate hover, focus and pin inputs, and layout-driven owner orbits. Preserved voice effects, pulses, twinkle, meter, label placement and canvas hit radii. No DOM elements were added.

## Files changed

- libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts
- libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts
- libs/frontend/command-center/src/lib/scene/command-scene.component.ts
- libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts
- .ptah/specs/TASK_2026_2456_0f92/lane-C-report.md

## Decisions

- Batch D integration follow-up for AC-L2. ResizeObserver preserves the last full measurement of plate-compact elements to avoid a 44 × 44 feedback loop. Visible full labels use ceiling dimensions from getBoundingClientRect. Zero dimensions retain the previous candidate. Fresh overlay candidates still apply on projection changes.

- Followed the approved prototype and §8 for the root. It uses its existing gold edge, root glow after owner orbits and voice halo. Only delegates request cached work halos. Body and halo requests share one object with resolved inks. Cache pruning follows requests.
- Rounded delegate radii to half pixels once per snapshot for body, halo and dynamic arcs. Hit testing uses original layout geometry. The two representations can be changed independently.
- Kept transient interaction IDs outside the render snapshot so hover and focus changes preserve the reduced elapsed sample. Canvas hover wins over plate hover. Missing canvas targets clear hover and emit null. Hidden or missing plates send null to the renderer. Parent and overlay own their input values.
- Used separate even-odd masks for adjacent artwork and badges as in §5. Pin wins over selection on the same node. Preserved the prototype's delegate-only cardinal ticks.
- Loaded angular-developer, angular-frontend-patterns and ui-ux-designer from workspace skill files. ptah_inspect missed hidden paths during discovery. ptah_get_dependents returned a building graph and scoped ptah_inspect grep confirmed the public silver ink export and renderer callers.

## Verification

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts` passed, 2 suites and 67 tests. The AC-L2 regression checks fractional full measurements, compact and hidden transitions, and a subsequent full resize. TypeScript, ESLint and diagnostics were rerun after this change.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` passed with exit 0.
- `npx eslint libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/command-scene.component.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts` exited 0. The Nx module boundary rule skipped all four files because no cached project graph was available.
- ptah_get_diagnostics reported zero errors in the four requested files and 19 errors in sibling files, including page and pulse specs. No sibling edits.
- AC-P1/P2 warm paint after snapshot preparation, 25 delegates plus root, voice idle. Each paint used 52 images including root and backdrop, one radial gradient, zero linear gradients, no filter or nonzero shadow blur. Completed had zero dynamic status arcs. Running had 50 status arcs and 25 badge clips. Three distinct owner/radius pairs produced three orbit strokes including a duplicate and an omitted radius in the input. These are mock paint counts. Cache misses and Electron frame timings were not measured here.
- AC-M1 compared ordered drawing calls across 59 seconds with a recent start and hover changes. No follow-up frame was scheduled. AC-I1 covered canvas precedence, hover, selected dashes, solid pin, ticks and keyboard focus.
- AC-I3 inspected the reference and actual renderer screenshots in Chromium. An in-memory harness used the renderer, sprite cache and node look with providerless children and unused brand tables stubbed. Two radius-29 children were 96 px apart. Compared the same peak awaiting-input frame before and after focusing its neighbour. Zero changed pixels in the ownership stroke band in both directions at DPR 1 and 2. Unobstructed focus changed 603/604 and 2152/2158 pixels respectively.
- AC-I4 component test at 860 × 430 projected 25 nodes and confirmed overflow, a pointer-transparent chip wrapper, correct hover and selection at all 24 rendered centres, cursor and stale hover clearing.

## Deviations and remaining checks

- The write set excludes scene-layout.ts, command-scene-status.ts and sprite-cache.ts. Removed renderer uses of CHILD_ORBIT_RADIUS and drawWaitingHalo and supplied inks on every body request. Their deprecated exports and the optional inks type remain for the owning lane to remove or tighten.
- The component test dispatches events directly to the canvas. The integrated page still needs browser elementFromPoint verification at rendered centres and (643.43, 402) with the Batch D overlay. No Electron, serve, build, Nx or e2e target ran.


## Review fix round

- Item 7. In `command-scene.component.ts`, theme or device pixel ratio changes now use a separate SpriteCache because theme and voice halo lookups can release active canvases. Ordinary updates reuse the cache. The renderer receives the snapshot before pruning. The component spec forces a missing 2D context during a theme switch and verifies that the previous body and voice halo retain their dimensions and no swap occurs.
- Item 8. Teardown clears hover locally without emitting. Logo callbacks from retired caches or a destroyed component are ignored. The component spec destroys a hovered scene and checks for exceptions and extra emissions. SpriteCache internals remain unchanged.
- Item 9. In `command-scene-renderer.ts`, the original main circles keep priority. A second pass tests only visible delegate badges at the painted scale. The renderer spec covers the outer badge, a point just beyond it and a miss beside the main circle. Selection ticks remain outside the target as requested.

Final focused checks

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/integration/{delegation-and-status,failure-and-fallback,accessibility-list,voice-turn-loop,session-identity-and-lock}.spec.ts` exited 0. All 102 tests passed across seven suites in 6.742 seconds.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `npx eslint libs/frontend/command-center/src/lib/scene/command-scene.component.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts` exited 0 with no warnings.
- Ptah diagnostics found no errors in the four requested files and 14 in sibling files outside this round. No sibling files were changed.

## Review fix round 2

- Finding 1. `command-scene.component.ts` passes the previous SpriteCache when staging a theme or DPR change. In `sprite-cache.ts`, the replacement reuses the same image without assigning its source again. A complete image with positive natural width is available on the first bake. Pending load and error handlers transfer to the new cache. The sprite cache spec covers first-bake drawing and pending callback ownership.
- Finding 3. `command-scene-renderer.ts` now tests badges in reverse draw order after all main circles miss. Its spec verifies that the last of two overlapping badges wins.
- Test gap 8. The component spec verifies one image creation and one source assignment across a successful theme change. Both old node bodies and the delegate halo go to 0 × 0. The renderer receives distinct, nonempty replacements. Voice halo disposal is separate finding 2 and remains unchanged outside this round.

Focused checks

- The first Jest attempt failed to write its transform cache in /tmp before any tests ran. `TMPDIR=/dev/shm npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts libs/frontend/command-center/src/lib/integration/{delegation-and-status,failure-and-fallback,accessibility-list,voice-turn-loop,session-identity-and-lock}.spec.ts` exited 0. All 117 tests passed across eight suites in 7.162 seconds on the final run.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `npx eslint libs/frontend/command-center/src/lib/scene/command-scene.component.ts libs/frontend/command-center/src/lib/scene/command-scene.component.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.ts libs/frontend/command-center/src/lib/scene/command-scene-renderer.spec.ts libs/frontend/command-center/src/lib/scene/sprite-cache.ts libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts` exited 0 without warnings.
- Ptah diagnostics reported no errors in the six requested files and 14 in sibling files.
