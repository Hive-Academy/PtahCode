# B9b implementation report

## Files changed

- `libs/frontend/ui/src/lib/native/modal/native-modal.component.ts` and spec: `md`, `lg`, and `xl` use a full `100dvh` compact screen with safe-area padding, pinned header/footer, and a scrolling body. `sm` remains the existing centered card with 16 px viewport gutters. The spec checks the size rule.
- `libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts` and spec: compact drawers fill the viewport with safe-area padding and a 44 px close target. The navigation drawer keeps its caller-supplied `min(88vw, 360px)` width. The spec checks its width marker and close control.
- `libs/frontend/ui/src/lib/native/popover/native-popover.component.ts` and spec: compact anchored panels cap at the viewport minus 16 px, scroll, and give projected action rows 44 px targets. Existing CDK focus and dismissal behavior remains. The spec checks the trap and viewport cap marker.
- `libs/frontend/ui/src/lib/native/dropdown/native-dropdown.component.ts` and spec: compact anchored panels cap and scroll, with 44 px action rows. Added a backdrop-enabled focus trap, Escape dismissal, and focus return to the trigger on Escape or backdrop dismissal. The spec exercises Escape and focus return.
- `libs/frontend/notification-center/src/lib/notification-center.component.ts` and spec: compact panel width is viewport minus 16 px; height uses `dvh`; rows have a 44 px floor. The recent-dismiss button remains visible and reachable. The spec checks compact positioning and dismiss availability.

## Checks

- Focused UI Jest: 4 suites, 85 tests passed, exit 0.
- Focused notification-center Jest: 1 suite, 14 tests passed, exit 0.
- `npx tsc --noEmit --project libs/frontend/ui/tsconfig.lib.json`: exit 0.
- `npx tsc --noEmit --project libs/frontend/notification-center/tsconfig.lib.json`: exit 0.
- `npx eslint` on the 10 changed source/spec files: exit 0. The module-boundary rule reported that its cached ProjectGraph was unavailable, so it skipped that rule.
- `npx prettier --check` on those 10 files: exit 0 after formatting.
- `ptah_get_diagnostics` after edits: no new diagnostics. Its 15 errors include two in the existing popover spec and 13 in other project files; the first diagnostics call, before spec edits, reported the same 15 errors at the same locations. The focused library compiles pass.

## Decisions

- `sm` is the small confirm-card preset; `md` and larger are full screen in compact. Evidence: existing `NativeModalSize` has four presets, and the approved design calls for dialogs to become full screen while the brief exempts small confirms. Reversible in the component size rule.
- Keep popover and dropdown anchored. Evidence: popover uses CDK connected overlay while dropdown uses Floating UI and a native top-layer shell. A shared bottom-sheet mechanism would change their positioning contracts. Reversible within these components.
- Exempt `.ptah-nav-drawer-safe` from compact full width. Evidence: `navigation-drawer.component.ts` passes `widthClass="w-[min(88vw,360px)] max-w-full ptah-nav-drawer-safe"`. Reversible in drawer CSS.
- Angular version is `~22.2.7` from `package.json`. The requested `angular-developer` and `tailwind-css-patterns` repository skills were read and applied; the former's build suggestion was superseded by the brief's explicit build prohibition.

## Left out

- The dropdown's compact CSS caps scrolling to viewport height; near a vertically centered trigger, Floating UI may still place a tall panel beyond the free space on its chosen side. Fully capping to side-specific free space would need compact-aware positioning behavior in `FloatingUIService` or a breakpoint signal at this UI boundary, outside this lane's write set. The existing flip/shift behavior remains.
- No rendered visual comparison was possible in this lane because the brief prohibits build, serve, dev, and e2e commands. B9a's Settings changes and all other files were left intact.

## Visual check

- At 360 x 800 and 844 x 390, inspect all four overlay types and notifications in both themes: safe areas, 16 px gutters on `sm`, full-screen `md`/drawer, navigation width, keyboard-open scrolling, 44 px targets, focus return, and no horizontal overflow.
- At 768 x 800 and 1280 x 800, confirm medium and expanded layouts are unchanged. Include a tall dropdown from a mid-screen trigger because of the free-space limitation above.
