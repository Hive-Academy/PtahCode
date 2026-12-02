# Drawer width and glass overlays

## Root causes

- Installed CDK leaves `DialogConfig.maxWidth` unset and forwards width, maxWidth and height to the overlay (`node_modules/@angular/cdk/fesm2022/dialog.mjs:48,515-525`). The overlay writes size values to inline styles (`_overlay-module-chunk.mjs:939-948`). The hypothesized inline 80vw cap is absent. The prebuilt and runtime CDK styles both declare an unlayered `.cdk-overlay-pane { max-width: 100%; }` (`overlay-prebuilt.css:23-29`, `_overlay-module-chunk.mjs:573`). The previous drawer put its equally specific Tailwind max-width utility on that same pane, where the runtime rule can win by source order. The wrapper is a horizontal flex container whose global strategy uses justify-content for placement (`_overlay-module-chunk.mjs:1950-2001`). The pane's w-full and max-width cascade explain the width behavior. The renderer Tailwind config includes renderer and Nx dependency TS/HTML sources (`apps/ptah-extension-webview/tailwind.config.js:7-10`). The default and current callers use complete width utility literals. Generated output was not checked.
- The glass scrim and enclosing surface lift were written for DaisyUI wrappers (`apps/ptah-extension-webview/src/styles.css:3281-3288,3321-3329`). CDK attaches its overlay container directly to body (`_overlay-module-chunk.mjs:620`). Its prebuilt container z-index of 1000 clears the glass header at 30 and legacy lift at 40. The drawer's regular backdrop uses a separate blur rule (`styles.css:1004-1007`).
- The portaled modal scroll body falls outside the native modal host's emulated host-context selector. The global modal-box surface rules still match the portaled box and supply isolation and pseudo layers (`styles.css:3166-3201`). The drawer already matches the global overlay surface rules via its data attribute and establishes positioning. Source inspection found no need for a CDK ancestor lift or an additional drawer fill. Electron compositing remains unverified.

## Changes

- `libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts` binds the public widthClass to the visible panel and uses a full-width, click-through pane. The panel remains interactive and aligns to the selected physical side.
- `libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts` checks the pane width class and empty inline max-width, and checks the default and live-updated max-width utilities on the panel.
- `libs/frontend/ui/src/lib/native/modal/native-modal.component.ts` adds a stable modal backdrop class alongside CDK's dark backdrop and moves the glass scroll-shadow override to renderer CSS.
- `libs/frontend/ui/src/lib/native/modal/native-modal.component.spec.ts` asserts the modal backdrop class on the real CDK backdrop.
- `apps/ptah-extension-webview/src/styles.css` makes the drawer pane click-through, applies the flat glass scrim to both CDK backdrops, anchors the modal glass pseudo layers and scopes the scroll-shadow override to the portaled glass modal. Existing DaisyUI wrappers are still used, including in the chat update dialog and dashboard skill selection card.

## Verification

- `npx jest --config libs/frontend/ui/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts libs/frontend/ui/src/lib/native/modal/native-modal.component.spec.ts` passed both suites and all 36 tests. An initial run exposed CDK forcing flex-start for an inline width of 100%. Applying w-full as a pane utility preserved side alignment, and the rerun passed.
- `npx eslint libs/frontend/ui/src/lib/native/drawer/native-drawer.component.ts libs/frontend/ui/src/lib/native/drawer/native-drawer.component.spec.ts libs/frontend/ui/src/lib/native/modal/native-modal.component.ts libs/frontend/ui/src/lib/native/modal/native-modal.component.spec.ts` exited 0. The Nx module-boundary rule was skipped because no cached project graph was available.
- `ptah_get_diagnostics` reported no diagnostics in the four changed TypeScript files and surfaced 15 errors in other UI files. It does not analyze CSS. The focused checks exclude Electron, Angular template typecheck, and workspace targets under this assignment's verification restrictions.

## Decisions

- Considered overriding an inline CDK maxWidth and assigning preset-specific pane CSS. Installed CDK has no inline cap here and the public input accepts arbitrary utility strings. The visible panel owns those classes so the CDK pane's runtime stylesheet cannot compete for max-width. The pane carries w-full and the panel carries the caller's sizing utilities. This is a reversible change to the internal DOM and keeps widthClass reactive.
- Kept CDK's existing overlay container stacking and the DaisyUI scrim rules. The prebuilt stacking value and remaining wrapper consumers support that choice.
- angular-developer, frontend-design, ui-ux-designer and angular-frontend-patterns were unavailable as loadable local skills in this lane.

## Open risks

- Electron review should confirm the default and max-w-lg drawer widths at wide and narrow window sizes, both drawer edges, scrim dismissal outside the drawer, and panel interaction. Check plain and shell modals, light and dark glass, and glass-off behavior. Compare the flat dim against the existing DaisyUI scrim and confirm the grain, blur and fill render on the panel across the header and scene. No Electron instance was launched under the task's verification restriction.


