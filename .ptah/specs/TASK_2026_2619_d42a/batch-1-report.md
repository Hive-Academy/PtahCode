# Batch 1 Report — Breakpoints, Viewport Fixes, and Mobile Overflow Guard (TASK_2026_2619_d42a)

## Skills Loaded

All required and design skills were present in the workspace and loaded before implementation (none missing):

- `.claude/skills/angular-developer/SKILL.md`
- `.claude/skills/tailwind-css-patterns/SKILL.md`
- `.claude/skills/playwright-cli/SKILL.md`
- `.claude/skills/ui-ux-designer/SKILL.md`
- `plugins/ptah-angular/skills/angular-frontend-patterns/SKILL.md`

## Files Changed

### Created
- `libs/frontend/core/src/lib/layout/layout-breakpoints.ts` — Exports `LAYOUT_BREAKPOINT_QUERIES` (`compact`, `medium`, `expanded`) and `LayoutBreakpoint`.
- `libs/frontend/core/src/lib/layout/layout-breakpoint.service.ts` — `@Injectable({ providedIn: 'root' })` signal service backed by `document.defaultView.matchMedia` with `DestroyRef` listener cleanup, `expanded` fallback when `matchMedia` is absent, and zero `innerWidth` / `ResizeObserver` / polling usage.
- `libs/frontend/core/src/lib/layout/index.ts` — Barrel exports for `layout-breakpoints` and `LayoutBreakpointService`.
- `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts` — Unit tests covering initial state for all three breakpoints, `change` events, listener removal on destroy, missing-`matchMedia` fallback, and a spy verifying `window.innerWidth` is never read.
- `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts` — Parity spec verifying `tailwind.config.js` `theme.extend.screens` `.raw` values match `LAYOUT_BREAKPOINT_QUERIES` from `@ptah-extension/core` and verifying `cq-narrow` / `cq-wide` variants.
- `apps/ptah-electron-e2e/mobile-guard.config.ts` — Opt-in Playwright configuration (`testDir: './src/mobile-guard'`, `testMatch: ['**/*.guard.ts']`, `workers: 1`, `retries: 0`, `globalSetup: './src/support/build-precheck.ts'`, `outputDir: '../../dist/apps/ptah-electron-e2e/mobile-guard-results'`).
- `apps/ptah-electron-e2e/src/support/remote-client.ts` — TypeScript port of `.ptah/tmp/mobile-audit/lib.mjs` and `measure(page)` from `capture.mjs`: `seedWorkspace()`, `launchIsolated()`, `rpc()`, `pairRemoteClient()`, and `measureLayout()` (reusing `createScratchRepo`, `escapeWorkspacePath`, and `resolveElectronEntry`).
- `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts` — Sandbox-gated (`PTAH_MOBILE_GUARD_SANDBOX=1`), loopback-only (`state === 'local-only'`, `exposure === null`, `urls.tailnet === null`) 390x844 phone overflow guard with `KNOWN_OVERFLOW` ratchet across all 10 surfaces (`chat-empty`, `chat-session`, `tasks`, `reviews`, `apps`, `bots`, `machines`, `analytics`, `voice`, `settings`).
- `apps/ptah-electron-e2e/scripts/run-mobile-guard.sh` — Executable Linux/bubblewrap wrapper script running `mobile-guard.config.ts` under `scripts/verify.mjs --exec --task mobile-guard`.

### Modified
- `libs/frontend/core/src/index.ts` — Added `export * from './lib/layout';`.
- `apps/ptah-extension-webview/tailwind.config.js` — Added `theme.extend.screens` (`compact`, `medium`, `expanded` `{ raw }`) and `cq-narrow` / `cq-wide` container query variants alongside `row-split`.
- `apps/ptah-extension-webview/src/index.html` — Updated viewport meta to `width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content`.
- `apps/ptah-extension-webview/src/app/app.html` — Changed `<main>` `h-screen` to `h-dvh` and added `ptah-safe-area`.
- `apps/ptah-extension-webview/src/app/app.css` — Added `height: 100dvh;` after `height: 100vh;` on `:host` and `.vscode-main-container`.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts` — Changed line 227 `h-screen` to `h-full` on `.electron-shell-root` (grep confirmed no `*.spec.ts` under `libs/frontend/chat/src/lib/components/templates/` asserted `h-screen`).
- `apps/ptah-extension-webview/src/styles.css` — Appended the `TASK_2026_2619 B1` block (`.ptah-safe-area`, compact-only `16px !important` input/textarea/select font-size rule, and `@media (hover: none)` hover-reveal visibility rule).
- `apps/ptah-electron-e2e/README.md` — Added the opt-in "Mobile overflow guard (opt-in)" documentation section.

## Tests Written First (TDD Failure Output)

1. `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - Command: `node scripts/verify.mjs --exec --task b1-lane -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - First failing output lines:
     `FAIL core libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
     `Cannot find module './layout-breakpoints' from 'src/lib/layout/layout-breakpoint.service.spec.ts'`
2. `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
   - Command: `node scripts/verify.mjs --exec --task b1-lane -- npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
   - First failing output lines:
     `FAIL ptah-extension-webview apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
     `Received: undefined`

## Verification Commands and Results

All checks below ran after the final edit (logged under `.ptah/tmp/b1-*.log`):

1. **Shell syntax check**
   - `bash -n apps/ptah-electron-e2e/scripts/run-mobile-guard.sh` -> exited 0.
2. **Core unit suite**
   - `node scripts/verify.mjs --exec --task b1-lane -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - Result: `Test Suites: 1 passed, 1 total` / `Tests: 7 passed, 7 total` (`exit code 0`).
3. **Webview unit suites (parity + design tokens + theme boot + app)**
   - `node scripts/verify.mjs --exec --task b1-lane -- npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts apps/ptah-extension-webview/src/app/design-tokens.spec.ts apps/ptah-extension-webview/src/app/theme-boot-lists.spec.ts apps/ptah-extension-webview/src/app/app.spec.ts`
   - Result: `Test Suites: 4 passed, 4 total` / `Tests: 114 passed, 114 total` (`exit code 0`).
4. **Electron shell config-gate spec**
   - `node scripts/verify.mjs --exec --task b1-lane -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/electron-shell.config-gate.spec.ts`
   - Result: `Test Suites: 1 passed, 1 total` / `Tests: 18 passed, 18 total` (`exit code 0`).
5. **Focused TypeScript checks**
   - `node scripts/verify.mjs --exec --task b1-lane -- npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` -> `exit code 0`.
   - `node scripts/verify.mjs --exec --task b1-lane -- npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` -> `exit code 0`.
   - `node scripts/verify.mjs --exec --task b1-lane -- npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` -> `exit code 0`.
   - `ptah_get_diagnostics` on all 10 changed/created `.ts` files -> `No diagnostics in the requested files.`
   - Note on `libs/frontend/core/tsconfig.spec.json` and `apps/ptah-extension-webview/tsconfig.spec.json`: both fail with pre-existing errors in untouched files (`auth-state.service.spec.ts`, `electron-layout.service.spec.ts`, `mock-rpc-service.ts`, `zone-change-detection.spec.ts`, and `target: es2016` BigInt literals in shared/worker libs). Zero errors were reported in any B1 file (`layout-breakpoint*`, `layout-breakpoints.parity.spec.ts`).
   - Note on standalone `tsc` invocation for `apps/ptah-electron-e2e/mobile-guard.config.ts` and `apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`: passing file paths directly to `tsc` bypasses `tsconfig.base.json` path mappings (`@ptah-extension/shared` in `session-seed.ts`, exiting 2); `ptah_get_diagnostics` (using project config) reported zero diagnostics in both files.
6. **ESLint on changed files**
   - `node scripts/verify.mjs --exec --task b1-lane -- npx eslint libs/frontend/core/src/index.ts libs/frontend/core/src/lib/layout/index.ts libs/frontend/core/src/lib/layout/layout-breakpoints.ts libs/frontend/core/src/lib/layout/layout-breakpoint.service.ts libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts apps/ptah-extension-webview/tailwind.config.js apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts apps/ptah-electron-e2e/mobile-guard.config.ts apps/ptah-electron-e2e/src/support/remote-client.ts apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts`
   - Result: `✖ 1 problem (0 errors, 1 warning)` (`exit code 0`; the 1 warning is pre-existing `max-lines` at line 773 of `electron-shell.component.ts`). Zero errors and zero warnings across all new files.
   - `node scripts/verify.mjs --exec --task b1-lane -- npx eslint apps/ptah-extension-webview/src/app/app.html` -> `exit code 0`.

## What Could Not Be Run in This Lane

- Did not run `apps/ptah-electron-e2e/scripts/run-mobile-guard.sh` or any Electron build (`build-dev` / `copy-renderer-dev`) or Angular template typecheck (`ngc`), per the brief's guard rails forbidding builds, `nx`, `npm run verify`, and e2e runs in this lane. Runtime execution of `remote-overflow.guard.ts` remains to be run by the coordinator after building `ptah-electron`.

## Deviations from Brief

- None in the closed write set.
- `run-mobile-guard.sh` also guards `--tmpfs` mount points (`/run/tailscale`, `$HOME/.ptah`, `$HOME/.ptah-dev`) alongside `--ro-bind /dev/null /usr/bin/tailscale` with existence checks so `bwrap` does not fail if those directories do not yet exist on a host.


## Fix round 1

### Changes Made per Finding

- **B1 (`apps/ptah-extension-webview/tailwind.config.js:11-15,168-180`)**: Removed `theme.extend.screens` (`compact`, `medium`, `expanded`) completely so Tailwind 3.4 preserves all arbitrary `min-[...]` / `max-[...]` variants. Registered `compact`, `medium`, and `expanded` via `addVariant(...)` inside the existing plugin alongside `row-split`, `cq-narrow`, and `cq-wide` using the exact `@media <LAYOUT_BREAKPOINT_QUERIES.*>` strings.
- **Parity / compile spec (`apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts:1-69`)**: Rewrote with `/** @jest-environment node */` to compile `@tailwind utilities;` through `postcss` + `tailwindcss` against the real `tailwind.config.js` (keeping all plugins including `daisyui` — `daisyui` compiled cleanly and fast in Jest without needing to be filtered out) with `content` overridden to the test markup snippet. Asserts `theme.extend.screens` is `undefined`, normalized `@media` blocks for `compact`/`medium`/`expanded` match `LAYOUT_BREAKPOINT_QUERIES`, `min-[600px]:flex`, `max-[700px]:hidden`, `md:flex`, and `lg:grid` still emit, `cq-narrow`/`cq-wide` emit `@container` rules, and `styles.css` contains `LAYOUT_BREAKPOINT_QUERIES.compact` verbatim.
- **M1 (`apps/ptah-extension-webview/src/styles.css:4432-4442`)**: Wrapped the 16 px input/textarea/select rule inside `@media (pointer: coarse) { @media (max-width: 639.98px), (max-height: 499.98px) and (max-width: 1023.98px) { ... } }` so narrow desktop child windows are unaffected, and added `:not([type='hidden']):not([type='submit']):not([type='button']):not([type='reset']):not([type='file'])` exclusions.
- **M2 (`libs/frontend/core/src/lib/layout/layout-breakpoint.service.ts:49-69`, `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts:117-231`)**: Updated the service to query and listen only to `compact` and `expanded` `MediaQueryList`s and derive `resolve()` as `expandedMql.matches ? 'expanded' : compactMql.matches ? 'compact' : 'medium'` so sub-pixel gaps resolve to `medium` (keeping the no-`matchMedia` fallback as `expanded`). Updated the spec to assert 2 `matchMedia` calls and added cases for initial and transitioned "neither matches -> medium".
- **M3 (`apps/ptah-extension-webview/src/styles.css:4435`, `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts:65-68`)**: Kept `LAYOUT_BREAKPOINT_QUERIES.compact` verbatim on a single line in `styles.css` and pinned it in `layout-breakpoints.parity.spec.ts`.
- **M4 (`apps/ptah-extension-webview/src/styles.css:4444-4454`)**: Added `.pointer-events-none.group-hover\:pointer-events-auto { pointer-events: auto; }` inside `@media (hover: none)`.
- **M5 (`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:227`)**: Changed `.electron-shell-root` class `w-screen` to `w-full` (line 227 only).
- **M6 (Deferred)**: Deferred to B2 (top bar and drawer insets) and B9 (fixed overlays, toasts, update dialog); no code change in this round.
- **M7 (`apps/ptah-electron-e2e/src/support/remote-client.ts:299-323`)**: Stripped `ELECTRON_RUN_AS_NODE`, every inherited `PTAH_*` environment key, and `CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GROK_HOME`, `KIMI_CODE_HOME` before applying the guard's own `NODE_ENV`, `PTAH_NO_DEVTOOLS`, `PTAH_E2E`, `HOME`, `USERPROFILE`, `XDG_*`, and `PTAH_DB_PATH` values, with an explanatory comment.
- **M8 (`apps/ptah-electron-e2e/tsconfig.spec.json:12,17`)**: Added `"src/mobile-guard/**/*.ts"` and `"mobile-guard.config.ts"` to `include`.
- **S1 (`apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts:90-112,153-246`)**: Added hard assertions after every navigation (`aria-selected="true"` on the clicked tab plus surface component selector presence/visibility) and moved `!measurement.mainHost.found` into a hard assertion before the `KNOWN_OVERFLOW` ratchet so only overflow failures (`(a)`, `(b)`, `(c)` bounds) are ratcheted.
- **S2 (`apps/ptah-electron-e2e/src/support/remote-client.ts:525-549`, `apps/ptah-electron-e2e/README.md:115-129`)**: Restricted `nearestHorizontalScroller` / `inLegitimateScroller` so only intentional horizontal scrollers (`pre`, `[role="tablist"]`, `[data-guard-scroll-x]`, or computed `overflow-x: auto|scroll` paired with `overflow-y: hidden|clip`) lying within `[−1, vw + 1]` grant an exemption; vertical panels (`overflow-y: auto|scroll`) give no exemption. Documented the rule in both a code comment and `README.md`.
- **m1 (`apps/ptah-electron-e2e/src/support/remote-client.ts:416-425`)**: Moved the loopback safety check (`state === 'local-only'`, `exposure === null`, `urls.tailnet === null`) into `pairRemoteClient` right after `remoteAccess:getStatus` and before `remoteAccess:createPairingCode`.
- **m2 (`apps/ptah-electron-e2e/src/support/remote-client.ts:221-283`)**: Wrapped `seedWorkspace` setup in `try/catch` to clean up `repo` and remove `base` before rethrowing on error.
- **m3 (`apps/ptah-electron-e2e/src/support/remote-client.ts:345-353`)**: Wrapped post-launch steps in `launchIsolated` with `try/catch` to close `app` before rethrowing on error.

### Tests Added/Updated First (TDD Failure Output)

1. `libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - Command: `node scripts/verify.mjs --exec --task b1-fix -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts > .ptah/tmp/b1-fix-core-tdd.log 2>&1`
   - First failing output lines:
     `FAIL core libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
     `Expected number of calls: 2` / `Received number of calls: 3` and `Expected: "medium"` / `Received: "expanded"`
2. `apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
   - Command: `node scripts/verify.mjs --exec --task b1-fix -- npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts > .ptah/tmp/b1-fix-parity-tdd.log 2>&1`
   - First failing output lines:
     `FAIL ptah-extension-webview apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts`
     `Expected substring: ".min-\\[600px\\]\\:flex { display: flex }"`

### Final Check Results (Post-Final-Edit)

1. **Core breakpoint Jest suite** (`.ptah/tmp/b1-fix-core-jest.log`)
   - `node scripts/verify.mjs --exec --task b1-fix -- npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts`
   - Result: `Test Suites: 1 passed, 1 total` / `Tests: 7 passed, 7 total` (`exit code 0`).
2. **Webview parity, styles, design-tokens, theme-boot, and app Jest suites** (`.ptah/tmp/b1-fix-webview-jest.log`)
   - `node scripts/verify.mjs --exec --task b1-fix -- npx jest --config apps/ptah-extension-webview/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts apps/ptah-extension-webview/src/app/settings-shared-styles.spec.ts apps/ptah-extension-webview/src/app/design-tokens.spec.ts apps/ptah-extension-webview/src/app/theme-boot-lists.spec.ts apps/ptah-extension-webview/src/app/app.spec.ts`
   - Result: `Test Suites: 5 passed, 5 total` / `Tests: 122 passed, 122 total` (`exit code 0`).
3. **Electron shell Jest suites** (`.ptah/tmp/b1-fix-chat-jest.log`)
   - `node scripts/verify.mjs --exec --task b1-fix -- npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/components/templates/electron-shell.config-gate.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.view-transition.spec.ts`
   - Result: `Test Suites: 2 passed, 2 total` / `Tests: 26 passed, 26 total` (`exit code 0`).
4. **Focused TypeScript checks**
   - `node scripts/verify.mjs --exec --task b1-fix -- npx tsc --noEmit --project apps/ptah-electron-e2e/tsconfig.spec.json` (`.ptah/tmp/b1-fix-tsc-e2e.log`) -> `exit code 0` (now includes `src/mobile-guard/**/*.ts` and `mobile-guard.config.ts`).
   - `node scripts/verify.mjs --exec --task b1-fix -- npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json` (`.ptah/tmp/b1-fix-tsc-core.log`) -> `exit code 0`.
   - `node scripts/verify.mjs --exec --task b1-fix -- npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json` (`.ptah/tmp/b1-fix-tsc-chat.log`) -> `exit code 0`.
   - `ptah_get_diagnostics` on all changed `.ts` files -> `No diagnostics in the requested files.`
5. **ESLint on changed files** (`.ptah/tmp/b1-fix-eslint.log`)
   - `node scripts/verify.mjs --exec --task b1-fix -- npx eslint apps/ptah-extension-webview/tailwind.config.js apps/ptah-extension-webview/src/app/layout-breakpoints.parity.spec.ts libs/frontend/core/src/lib/layout/layout-breakpoint.service.ts libs/frontend/core/src/lib/layout/layout-breakpoint.service.spec.ts libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts apps/ptah-electron-e2e/src/mobile-guard/remote-overflow.guard.ts apps/ptah-electron-e2e/src/support/remote-client.ts apps/ptah-electron-e2e/mobile-guard.config.ts`
   - Result: `✖ 1 problem (0 errors, 1 warning)` (`exit code 0`; the 1 warning is pre-existing `max-lines` at line 773 of `electron-shell.component.ts`).

### Deferred

- **M6**: Safe-area padding for top bar, drawer, and fixed overlays (`ptah-update-dialog`, snackbars, toasts) is deferred to **B2** (top bar and drawer get insets) and **B9** (fixed overlays, toasts, update dialog).
