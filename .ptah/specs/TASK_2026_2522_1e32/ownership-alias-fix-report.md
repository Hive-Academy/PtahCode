# Host gate ownership alias fix

The coordinator binds the current SDK session to the tab on session changes and on gate and reminder publication. The registry keeps one tab record for HTTP and resolves the SDK dispatcher to that record for ownership, spawn facts, phase context and reminder pins. Rekeying replaces the previous alias. Clearing the current SDK session clears the shared tab record. Scope changes retain the existing gate revocation and live context cleanup.

Regression tests cover both keys, replaced and unrelated sessions, expiry and revocation. The coordinator test checks the current SDK binding after an in-flight rekey. Electron sources and tests are unchanged.

## Modified files

- `libs/backend/lane-routing/src/lib/route/route-record.registry.ts`
- `libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts`
- `libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts`
- `.ptah/specs/TASK_2026_2522_1e32/ownership-alias-fix-report.md`

## Focused checks

All commands exited 0. Jest passed 154 tests in seven suites.

`npx jest --config apps/ptah-electron/jest.config.ts --runInBand --coverage=false --runTestsByPath apps/ptah-electron/src/di/host-gate-spawn.spec.ts`

Passed. 1 suite, 1 test. Unchanged Electron dispatcher returned gate-route / B6 and SDK cleanup removed the gate.

`npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.metrics.spec.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.multi-turn.spec.ts`

Passed. 3 suites, 83 tests. Node emitted a Jest config ES module loading warning.

`npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts`

Passed. 2 suites, 17 tests.

`npx jest --config libs/backend/vscode-lm-tools/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.spec.ts`

Passed. 1 suite, 53 tests. Node emitted a Jest config ES module loading warning.

`npx eslint libs/backend/lane-routing/src/lib/route/route-record.registry.ts libs/backend/lane-routing/src/lib/route/route-record.registry.spec.ts libs/backend/lane-routing/src/lib/route-decide.service.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.ts libs/backend/rpc-handlers/src/lib/chat/host-routing/host-routing.coordinator.spec.ts`

Passed. 0 errors. Two max-lines warnings in route-decide.service.ts and host-routing.coordinator.ts.

`npx ts-node --transpile-only tools/degradation-audit/check-degradation.ts`

Passed. 5,273 files scanned, 0 unsuppressed sites.

`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json`

Passed. No TypeScript errors.

`npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json`

Passed. No TypeScript errors.

`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`

Passed. No TypeScript errors.

`npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.lib.json`

Passed. No TypeScript errors.

The additional Ptah diagnostic tool (ptah_get_diagnostics, severity error, five changed TypeScript files) exceeded its 1,024 MB memory limit and left all five unchecked. The separate library and spec TypeScript commands above completed for both affected projects. Remote CI was outside this local verification.

