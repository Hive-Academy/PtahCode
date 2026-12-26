# DI lint review of `16b38efddf`

**Approve.** No actionable findings. The commit restores lint coverage without changing how Electron supplies Pi child consent.

## Findings

- **Registration order and lookup.** At `apps/ptah-electron/src/di/pi/pi-composition.ts:1023` and `:1146–1149`, the runtime is created first, the lookup is registered synchronously, and the runtime is returned. The diff preserves the callback body. `apps/ptah-electron/src/di/pi/pi-child-consent-registration.ts:11–19` passes that callback unchanged to the same container and token. Each call reads the current settings connection and forwards both arguments. An unavailable connection still yields `undefined` (`pi-composition.ts:270–275`).
- **Imports.** `pi-composition.ts:6` imports the helper. Its only runtime dependency is the CLI runtime package already imported by the composition module (`pi-child-consent-registration.ts:1–5`, `pi-composition.ts:13–18`). Both types erase at compilation. No import cycle was introduced.
- **Token coverage.** `tools/di-lint/check-injects.ts:83` matches the new filename. The direct-child pattern at line 86 misses the nested composition file. The binding at `pi-child-consent-registration.ts:15–18` covers the optional injection at `libs/backend/rpc-handlers/src/lib/chat/session/chat-session.service.ts:766`. No other Pi injection has this gap. Of the symbols at `libs/backend/cli-agent-runtime/src/lib/di/tokens.ts:25–28`, `PI_CHILD_SAVED_ONLY` marks a configuration property (`pi-composition.ts:858`).
- **Conventions.** The typed registration function follows the pattern at `libs/backend/platform-electron/src/settings/electron-settings-registration.ts:59`. The commit uses the allowed `fix(electron)` type and scope (`.commitlintrc.json:13,27`). The existing file-length warning at `pi-composition.ts:706` remains. The diff shortens that file by one line.

## Focused checks

All four commands exited 0 under the repository lock. TypeScript emitted no diagnostics. The Jest fixture calls `createPiComposition` directly (`apps/ptah-electron/src/di/pi/pi-composition.spec.ts:295`), so registration order and callback timing were verified by inspecting the diff.

```
npx ts-node --transpile-only tools/di-lint/check-injects.ts
di-lint OK: 2479 @inject sites all resolve to a registered token (1156 tokens); every container-constructed class names all required and non-equivalent defaulted dependencies
[verify 2026-12-21T23:03:49.778Z] lock released after 2.4s, exit code 0
```

```
npx tsc --noEmit --project apps/ptah-electron/tsconfig.app.json
[verify 2026-12-21T23:04:06.731Z] lock released after 16.9s, exit code 0
```

```
npx eslint apps/ptah-electron/src/di/pi/pi-child-consent-registration.ts apps/ptah-electron/src/di/pi/pi-composition.ts
  706:1  warning  File has too many lines (1118). Maximum allowed is 700  max-lines
✖ 1 problem (0 errors, 1 warning)
[verify 2026-12-21T23:04:07.298Z] lock released after 0.5s, exit code 0
```

```
npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/pi/pi-composition.spec.ts
Test Suites: 1 passed, 1 total
Tests:       50 passed, 50 total
Snapshots:   0 total
Time:        5.949 s, estimated 30 s
Ran all test suites within paths "apps/ptah-electron/src/di/pi/pi-composition.spec.ts".
[verify 2026-12-21T23:04:13.672Z] lock released after 6.3s, exit code 0
```
