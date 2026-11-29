# Batch C — Parent delivery offline recheck

## Confirmed hold path

`ParentDeliveryDrainerService.drainOnce` checks `isSessionActive`, which the SDK adapter implements through `sessionLifecycle.find`. An inactive parent reaches `ParentEnvelopeStoreService.markWaiting`, which persists `parent-offline` with no `nextRetryAt`. The send-retry scheduler skips these rows, so a parent that resumed without a session activity event could wait for a separate wake-up.

## Changes

- `parent-delivery-drainer.service.ts` routes both offline exits through `waitForParent`, which arms a shared 30-second recheck for queued offline rows of an unfrozen parent. Each tick re-enters the serialized drain and rearms if offline work remains. The existing timer handles disposal and chooses the earlier wake-up when send retries are due.
- `parent-envelope-store.service.ts` documents that the drainer owns the recheck interval.
- `parent-delivery-drainer.service.spec.ts` covers eventless recovery with one send, a shared timer across offline parents, rearming and disposal. The failed-send regression now expects an offline recheck after the parent goes offline.

## Decisions

Use the existing drainer timer with a 30-second polling interval. A stored deadline or a separate timer would add state to a path that already rechecks activity on each drain and restores queued rows at startup. The interval can be changed independently of send backoff and persisted data.

## Verification

PowerShell blocked `npx.ps1`, so the focused checks used `npx.cmd`. Two early Jest runs and the first ESLint run were stopped after extended startup with no results. The completed Jest and ESLint runs used `NX_DAEMON=false` and `NX_ISOLATE_PLUGINS=false`.

- `npx.cmd jest --config libs/backend/cli-agent-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts` — passed, 49 tests in one suite.
- `npx.cmd tsc --noEmit --project libs/backend/cli-agent-runtime/tsconfig.lib.json` — passed, exit 0.
- `npx.cmd eslint libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-delivery-drainer.service.spec.ts libs/backend/cli-agent-runtime/src/lib/cli-agents/parent-delivery/parent-envelope-store.service.ts` — exit 0. ESLint reported the existing store `max-lines` warning and skipped `@nx/enforce-module-boundaries` because the cached project graph was unavailable.
- `ptah_get_diagnostics` scoped to the three changed TypeScript files returned unavailable because its TypeScript worker was terminated after another run timed out. The focused `tsc` check completed independently.
