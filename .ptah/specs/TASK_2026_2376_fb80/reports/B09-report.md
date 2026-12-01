# B09 — Worker CLI producer parity

## Changed file

- `libs/backend/worker-host/src/lib/dispatch.spec.ts` exercises the existing worker CLI producer through `runWorkerCommand`.

## Evidence

- `workspace list --json` reads a nonempty on-disk registry and emits a single JSON line containing a bare array with the exact `workspaceId`, `name`, and `path` fields. The admin call spy records zero calls.
- `pair` forwards both workspace IDs in argument order and passes the numeric 600-second TTL to `admin.pairing.open`. Standalone cases pass a path containing spaces with the default 300-second TTL and omit the workspace field when no selection is provided.
- The real workspace and pairing commands already implement the contract. The batch changes only their dispatch tests.

## Decisions

- Used a temporary registry file and ran the real command modules with the admin transport mocked. Mocking the command modules would only exercise dispatch serialization and would miss changes to registry loading or the pairing payload. This fixture choice is reversible within the spec.
- Retained the lock fixture overrides and loaded the real platform exports before the worker runtime, following the initialization order in the neighboring admin-client spec. This test-only setup is reversible.

## Residual risks

- The pairing cases stop at the admin call boundary. They cover CLI argument and payload mapping. Live SSH, worker service pairing, and workspace path resolution are outside the scoped check.
- Jest emitted a Node warning while loading the TypeScript config and completed successfully.
- The focused suite took about 94 seconds in this worktree with the real runtime import.

## Token usage

Unavailable.

## Checks

| Check | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/backend/worker-host/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/worker-host/src/lib/dispatch.spec.ts` | Pass, 17 tests | `.ptah/tmp/B09-jest.log` |
| `npx tsc --noEmit --project libs/backend/worker-host/tsconfig.lib.json` | Pass | `.ptah/tmp/B09-tsc.log` |
| `npx eslint libs/backend/worker-host/src/lib/dispatch.spec.ts` | Pass | `.ptah/tmp/B09-eslint.log` |
| Ptah diagnostics, initial attempt | Unavailable after 45 seconds | `.ptah/tmp/B09-diagnostics.log` |
| Ptah diagnostics, retry scoped to the changed spec | Unavailable after exceeding the 1024 MB compiler limit. Jest compiled and ran the spec. | `.ptah/tmp/B09-diagnostics-retry.log` |
