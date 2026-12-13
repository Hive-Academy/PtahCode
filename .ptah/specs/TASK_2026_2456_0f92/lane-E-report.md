# Batch E — AC-C1 and shim cleanup

## Files changed

- `apps/ptah-extension-webview/src/app/scene-contrast.spec.ts` extends the existing stage checks with graphical, badge, plate and composited checks for both themes and all nine states.
- In `libs/frontend/command-center/src/lib/scene/`, removed CHILD_ORBIT_RADIUS from scene-layout.ts and drawWaitingHalo from command-scene-status.ts. The pre-edit TypeScript search found only the definitions. Made SpriteRequest.inks required in sprite-cache.ts, supplied root-logo fixture inks and removed the redundant fallback in sprite-cache.spec.ts.
- design-spec.md attributes user intent to context.md, reduced motion to inherited rules and leaves performance in the existing inherited-budget row. Both cap references cite the requested baseline :149. Batch A has since moved the cap to admit (current scene-layout.ts:130).
- This report.

## Decisions

- The alias exports CHILD_SILVER_INK but omits node-look. Jest resolves the internal module beside the aliased entry, with a type-only path for inference. This keeps the barrel outside the write set unchanged. A direct import can replace that lookup if the constants become public.
- The Jest test uses the §3 gradients and actual theme, motion, boost and cap constants. It samples DPR 1 pixel centres on both sides every 3° outside the badge sector. It checks status and silver for all nine states and elapsed for running, the only state with that stroke. Only coordinates are rounded. Peak halo factor is 1. The separate Chromium reference uses the prototype’s canvas rasterization.
- CSS colors are normalized with culori for comparison with hex tokens. State text is tested over solid plates and 95% plates on stage and sampled halo/body backgrounds.

## Results

| Minimum ratio | anubis | anubis-light |
| --- | ---: | ---: |
| Jest angular sweep | 3.0744715853616045 | 3.1773788388607267 |
| Chromium prototype contrastProbe | 3.0737915125496977 | 3.117467942816756 |

Jest minima were captured with temporary instrumentation removed before the final rerun. Chromium's lowest pairs were dark running status and light awaiting-input silver. The analytic model omits canvas quantization and texture filtering.

- `npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/scene-contrast.spec.ts` exited 0, 20/20 passed. Tailwind warned about its deprecated Nx helper and missing cached project graph.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/scene/scene-layout.spec.ts libs/frontend/command-center/src/lib/scene/command-scene-status.spec.ts libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts` exited 0, 72/72 passed.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` exited 0.
- `npx eslint apps/ptah-extension-webview/src/app/scene-contrast.spec.ts libs/frontend/command-center/src/lib/scene/scene-layout.ts libs/frontend/command-center/src/lib/scene/command-scene-status.ts libs/frontend/command-center/src/lib/scene/sprite-cache.ts libs/frontend/command-center/src/lib/scene/sprite-cache.spec.ts` exited 0. ESLint skipped @nx/enforce-module-boundaries because no cached project graph was available.

- ptah_get_diagnostics reported zero errors or warnings in the five changed TypeScript files and 28 errors in sibling files. None referenced SpriteRequest or inks.

## Limitations

The §3 claim for the brightest pixel lacks a specified underlying RGB value. The plate checks cover the sampled scene backgrounds. A separate stress check using pure white behind a dark 95% plate yielded 4.477024833276018 for run and 4.3756301139297795 for err, below 4.5. This does not establish whether those backgrounds occur under actual labels. Verify plate placement over bright artwork before claiming arbitrary-background compliance. No palette, opacity or renderer changes were made.

