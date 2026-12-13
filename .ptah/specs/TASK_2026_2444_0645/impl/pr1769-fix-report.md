# PR #1769 usage attribution fixes

## Changes

Paths below are relative to each project. Each paired spec is in the same directory.

- `apps/ptah-electron/src/di/` — `codex-runtime-composition.ts:842`, `codex-runtime-composition.spec.ts:48`, new `codex-usage-roots.ts:15`, and `phase-2-libraries.ts:331`. Live chat matches the native real path to the registry canonical path because the route helper is internal. Both paths resolve dependencies per call and allow only registered ambient homes to claim legacy keys.
- `libs/backend/rpc-handlers/src/lib/chat/codex-host/` — `codex-chat-host-ports.ts:660` and `codex-chat-host-ports.spec.ts:222`. Home lookup follows admitted references. Failures log a fixed warning and leave the open usable.
- `libs/backend/persistence-sqlite/src/lib/session-store/` — `codex-usage-scope.repository.ts:12` and `codex-usage-scope.repository.spec.ts:35`. The transaction permits promotion of an existing non-owner row only when eligible and no owner exists. Existing owners remain unchanged.
- `libs/backend/auth-providers/src/lib/providers/codex/` — `codex-usage-ref.resolver.ts:44`, `codex-usage-ref.resolver.spec.ts:196`, `codex-home-registry.ts:99`, and `codex-home-registry.spec.ts:72`. Unsettled references are retried. Usage discovery skips credential revisions, retains readable roots on metadata failures and warns once per registry.

## Focused verification

- `npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>` passed 200 tests in six suites. SQLite passed 13, auth providers passed 51 including `register-providers.spec.ts`, RPC passed 105 and Electron passed 31. No dedicated phase-2 root listing spec exists. Registry tests cover coordination failure and metadata degradation.
- `npx tsc --noEmit -p <config>` passed for Electron's app and all three library configs, plus each project’s spec config.
- `npx eslint <changed TS files>` passed for all 12 files with zero errors and three warnings. Both Electron composition files exceed the line limit and an existing throw in `codex-runtime-composition.ts:436` lacks a cause.

All requested checks completed. No commit or push was made.
