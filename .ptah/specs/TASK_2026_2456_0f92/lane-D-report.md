# Batch D — Command Center plates and scene bindings

Implemented the overlay and page wiring. The three Batch C inputs were present during verification. No binding errors are waiting on C.

## Files changed

- `libs/frontend/command-center/src/lib/components/command-overlay.component.ts`
- `libs/frontend/command-center/src/lib/components/command-overlay.component.css`
- `libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts`
- `libs/frontend/command-center/src/lib/components/command-state-icon.ts`
- `libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts`
- `libs/frontend/command-center/src/lib/components/command-center-page.component.html`
- `libs/frontend/command-center/src/lib/components/command-center-page.component.ts`
- `libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts`

## Decisions

- Kept the existing ID-tracked buttons and the overlay pin signal. Canvas selection clears a different pin before selecting, while selecting the same ID preserves it. The page forwards hover and focus independently of canvas hover. The existing layout visibility filter excludes null rectangles and a second list passes through Batch A’s compact flag only for placed nodes. Batch A owns priority eligibility.
- Read document focus before Angular updates the buttons. A hidden or removed focused button blurs and requests its row once, including without a pin. Retained the existing work-list handler and never-laid-out pin behavior. Surviving nodes retain their DOM identities.
- Used a plate-only Lucide mapping with an empty circle for an idle compact trigger. The shared detail mapping is unchanged. The root uses its reserved 196 × 64 box and shows active voice alongside context. Its accessible name places context before state so the state and voice word stay last.
- Matched canvas measurement to the title and chip fonts. The 144 px title has two 2 px gaps to fit the 24 px fallback monogram, 12 px kind icon and 104 px label. The chip cap is 72 px and Batch A supplies bounded tags. Without a canvas context the overlay uses estimated widths. On projection changes full candidate sizes are measured with ceiling rounding, then compact and hidden presentation is restored.
- The page test supplies a 900 × 560 scene because jsdom's empty layout otherwise gives the renderer a 1 × 1 stage with no room for the root. The overlay test loads the production stylesheet because Jest strips external component styles. These are test-only adjustments.

## Verification

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` — exit 0, 3 suites and 107 tests passed, 0 snapshots, 6.826 s. Includes both round-3 named cases, unrelated focus, 13→14 focus retention and removal, full and compact voice names, AC-T3 markup and CSS sizing, chip stability, full-size remeasurement, bridge transfer, same and neighbour selection, ARIA state, plate outputs and page bindings.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — exit 0, no diagnostics.
- `npx eslint libs/frontend/command-center/src/lib/components/command-overlay.component.ts libs/frontend/command-center/src/lib/components/command-overlay.component.css libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts libs/frontend/command-center/src/lib/components/command-state-icon.ts libs/frontend/command-center/src/lib/components/command-state-icon.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.html libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` — exit 0, 0 errors, 1 warning because CSS has no matching configuration. The six TypeScript checks skipped @nx/enforce-module-boundaries because no cached ProjectGraph was available.
- `ptah_get_diagnostics` on the eight files reported 19 errors and 0 warnings. Three requested-file TS2352 findings were in unchanged page spec ResizeObserverEntry mock casts (reported lines 953, 996, 1014). The other 16 were sibling diagnostics. CSS and HTML were unrecognised. No reported error concerns the new bindings. Kept unrelated mocks outside the change.
- Loaded angular-developer, angular-frontend-patterns and ui-ux-designer from workspace skills. Followed lane verification limits. No build, serve, e2e, Nx or git commands.

## Integration and remaining checks

- Reported the following to the coordinator via ptah_agent_report. The scene ResizeObserver still read offsetWidth and offsetHeight for all labels at last inspection. C should retain previous full dimensions when the element has class `plate-compact` so a 44 × 44 compact measurement cannot become the full candidate and cause layout oscillation. Other visible measurements should round the DOM rectangle up. No scene file edited here.
- Reviewed the running prototype screenshot. No production Electron render was available in this lane. AC-T3 uses the allowed CSS fallback because jsdom has no layout. Real font clipping, AC-L2 final DOM geometry, AC-I4 canvas hit testing, work-list focus in the integrated renderer, and the Angular template typecheck remain coordinator checks. No new pointer-active surface was added.

## Fix round

Changed only `command-overlay.component.ts` and `command-overlay.component.spec.ts`. With no canvas context, the 12 px semibold title now estimates 6.4 px per character. “Implementation” estimates 89.6 px within the 104 px budget. The chip estimate remains 6 px per character. Canvas measurement, visible markup, the full normalized aria-label, and all integration fixtures and assertions remain unchanged.

The regression test checks that “Implementation” stays visible and that a longer title shortens visually while its normalized name remains in aria-label without duplicate visible text. The estimate is an average and individual glyph widths vary.

- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts` — exit 0, 2 suites, 104 tests passed, 0 snapshots, 6.507 s.
- `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts libs/frontend/command-center/src/lib/integration/accessibility-list.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts` — exit 0, 5 suites, 30 tests passed, 0 snapshots, 6.793 s. Includes the previously failing delegation assertion at line 85.
- `npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` — exit 0, no output.
- `npx eslint libs/frontend/command-center/src/lib/components/command-overlay.component.ts libs/frontend/command-center/src/lib/components/command-overlay.component.spec.ts` — exit 0, no output.
- `ptah_get_diagnostics` — no diagnostics in either changed file. Reported 19 sibling errors and 0 warnings.
