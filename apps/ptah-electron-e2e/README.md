# ptah-electron-e2e

Playwright-Electron E2E harness for the Ptah desktop app.

## Run locally

```bash
# Build + smoke specs (build chain runs automatically via dependsOn)
npx nx run ptah-electron-e2e:e2e

# CI configuration (list reporter only)
npx nx run ptah-electron-e2e:e2e:ci

# Nightly suite (specs tagged @nightly)
npx nx run ptah-electron-e2e:e2e:nightly
```

The `e2e` target depends on `ptah-electron:build-dev` and
`ptah-electron:copy-renderer-dev`, so you do not need to run the build by
hand. If artifacts are missing for any reason, `globalSetup` fails fast
with the exact command to run.

`copy-renderer-dev` is a separate target from `copy-renderer` (used by
`package`): Nx cannot pin a configuration on a `dependsOn` edge, so a single
target can't serve both the development bundle e2e needs and the production
bundle packaging needs. Do not point e2e-family targets back at bare
`copy-renderer` — it always resolves to production (TASK_2026_229).

## Debug

```bash
# Inspector (steps through with the Playwright UI)
PWDEBUG=1 npx nx run ptah-electron-e2e:e2e

# Interactive UI mode
cd apps/ptah-electron-e2e && npx playwright test --ui
```

The Electron child process inherits `NODE_ENV=test` and `PTAH_E2E=1` so
features that gate on E2E mode can opt in.

### Never run two `e2e` invocations at once

Do not start a second `nx run ptah-electron-e2e:e2e` (or `:ci` / `:nightly`)
while one is still running — not in another terminal, not from another agent
or worktree on the same machine. The suite is serial by design (`workers: 1`):
the app owns global state (DI container, file handles, sockets), and the
per-launch `userDataDir` / `PTAH_DB_PATH` isolation does not stop two runs from
contending for CPU, the single-instance lock and the shared `dist/` output.
Nothing in the harness enforces this; two runs slow each other into timeouts.

### What `PTAH_E2E=1` switches off

Each gate skips work no spec asserts on. A spec that genuinely needs one of
them passes the opt-back-in variable through `launchPtah({ env: { ... } })`.

| Subsystem skipped                                                       | Where                                                     | Opt back in                     |
| ----------------------------------------------------------------------- | --------------------------------------------------------- | ------------------------------- |
| GitHub Releases update check                                            | `ptah-electron/src/services/update/update-manager.ts`     | `PTAH_E2E_ALLOW_UPDATE_CHECK=1` |
| Embedder warmup barrier (30 s wait on a no-workspace boot)              | `ptah-electron/src/activation/boot-coordinator.ts`        | none — no spec needs it         |
| Messaging gateway + chat bridge start (`gateway:status` reads settings) | `ptah-electron/src/activation/start-messaging-gateway.ts` | none — no spec needs it         |

Add an opt-back-in variable, mirroring `PTAH_E2E_ALLOW_UPDATE_CHECK`, only
when a spec actually depends on one of these.

## Adding new specs

1. Drop a `*.spec.ts` file under `src/specs/`.
2. Import `test` and `expect` from `../support/fixtures`.
3. Use the `electronApp`, `mainWindow`, or `rpcBridge` fixtures.

```ts
import { test, expect } from '../support/fixtures';

test('opens settings panel', async ({ mainWindow, rpcBridge }) => {
  await mainWindow.waitForLoadState('domcontentloaded');
  // ...
});
```

## Architecture

- `src/support/electron-launcher.ts` -- resolves the built `main.mjs`
  and launches via Playwright's `_electron.launch()`.
- `src/support/rpc-bridge.ts` -- IPC test helper running inside the
  Electron main process via `electronApp.evaluate()`. Supports
  fire-and-forget RPC, correlation-id matching, push-message waits, and
  state get/set.
- `src/support/fixtures.ts` -- the Playwright `test` extension wiring
  the three fixtures together.
- `src/support/build-precheck.ts` -- `globalSetup` that verifies
  `main.mjs`, `preload.js`, and `renderer/index.html` exist before any
  spec runs.

The harness uses Playwright's built-in Electron support
(`@playwright/test ^1.50`). No separate `playwright-electron` package
is needed.

## Mobile overflow guard (opt-in)

`apps/ptah-electron-e2e/mobile-guard.config.ts` and
`src/mobile-guard/remote-overflow.guard.ts` boot an isolated Electron instance,
enable loopback-only remote access, pair a mobile Chromium client at `390x844`,
and visit each surface (`chat-empty`, `chat-session`, `tasks`, `reviews`,
`apps`, `bots`, `machines`, `analytics`, `voice`, `settings`). For each surface
it asserts that `document.scrollingElement.scrollWidth <= innerWidth`, no
visible interactive element extends past `innerWidth + 1` outside a legitimate
horizontal scroller, and the main surface host sits within `[0, innerWidth + 1]`.

- **Opt-in only**: excluded from `playwright.config.ts` and the default `e2e`
  Nx target. Requires an existing dev Electron build (`build-dev` +
  `copy-renderer-dev`) and refuses to run without `PTAH_MOBILE_GUARD_SANDBOX=1`.
- **How to run (Linux with `bwrap`)**:
  `bash apps/ptah-electron-e2e/scripts/run-mobile-guard.sh`
- **Ratchet rule**: `KNOWN_OVERFLOW` in `remote-overflow.guard.ts` maps
  surfaces with known mobile overflow to the batch scheduled to fix them. A
  listed surface that fails overflow checks `(a)`, `(b)`, or `(c)` bounds emits
  a `known-overflow` annotation; a listed surface that passes fails the run with
  `remove <surface> from KNOWN_OVERFLOW` so entries are removed as each batch
  lands. Navigation/activation failures (tab `aria-selected="true"` or surface
  root missing) and missing main surface hosts (`mainHost.found === false`)
  always fail hard outside the ratchet.
- **Horizontal-scroller exemption rule**: check `(b)` exempts an overflowing
  interactive element only when its nearest intentional horizontal-scroll
  ancestor lies inside `[−1, innerWidth + 1]` and has computed `overflow-x` in
  `auto|scroll` with either: (1) tag/role/marker `pre`, `[role="tablist"]`, or
  `[data-guard-scroll-x]` (e.g. a `table` scroll wrapper), or (2) computed
  `overflow-y` in `hidden|clip`. Vertical panels with `overflow-y: auto|scroll`
  never grant an exemption.
