# B18 Electron boot, surface and reporter resolution

## Changed files

- `apps/ptah-electron/src/activation/wire-runtime.ts` schedules Machines startup after RPC surface registration. It captures the service for shutdown before starting the asynchronous list, retries eligible rows through the existing service, and stops dispatch if shutdown starts while list is pending. Unexpected failures produce fixed warnings with the machine ID where applicable.
- `apps/ptah-electron/src/activation/wire-runtime.boot-order.spec.ts` pins pre-window registration and disposal order. The boot fixture uses the real Machines service, connection, registry and security store with mocked SSH and worker boundaries. Gatsby, Horus and Chappie use their existing secret keys and authenticate. The fixture verifies persisted pins and worker IDs, with worker ID persistence observed before Connected. It checks that the credential and grant are reused without code issuance, an alias with no credential remains unpaired, and a durable cleanup journal survives startup. It also checks independent retries, sanitized failures, shutdown during list, and disposal of connected clients.
- `apps/ptah-electron/src/di/rpc-surface.spec.ts` exercises Electron's platform and handler registrations and resolves the Machines handler selected by the live manifest. Its method registrations match the shared method list exactly. The phase fixture verifies the secret store and Machines dependencies, the development and packaged reporter paths, and zero added Electron IPC listeners in those phases.

## Decisions

- Kept asynchronous list/retry and used the listed security state to skip cleanup-pending rows. Dispatching every retry would repeat a service gate failure for those rows. Requiring an existing worker ID or paired summary would exclude legacy rows that need identity recovery. This dispatch rule is reversible without changing disk or RPC formats.
- Tested through the real Machines service and connection with SSH and worker boundary doubles. This exercises migration and persistence deterministically in the permitted Jest scope. The runtime needs no test-specific configuration.

## Checks

| Check | Result | Evidence |
| --- | --- | --- |
| Batch Jest command on the two requested specs | Pass, 44 tests across two suites | `.ptah/tmp/B18-jest-final.log` |
| ESLint on the three changed TypeScript files | Pass, exit 0 | `.ptah/tmp/B18-eslint-final.log` |
| Initial batch Jest command | Fail, then corrected | `.ptah/tmp/B18-jest.log` recorded a fixture dialog type mismatch and an assertion that counted client construction as worker activity. The corrected rerun passed. |
| Intermediate Jest and ESLint reruns | Pass | `.ptah/tmp/B18-jest-rerun.log` and `.ptah/tmp/B18-eslint.log` |
| Ptah diagnostics scoped to the three changed files | Incomplete | `.ptah/tmp/B18-diagnostics.log` records the TypeScript compiler exceeding the tool's 1024 MB memory limit. The focused Jest run completed with ts-jest. |

## Residual risks

- Actual packaged reporter launch, OpenSSH argument handling with spaces and ProxyJump remain with the controlled fixture. B18 verifies path handoff only.

## Token usage

unavailable
