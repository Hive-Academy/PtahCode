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
