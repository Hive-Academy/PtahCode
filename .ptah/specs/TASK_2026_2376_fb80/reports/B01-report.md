# B01 shared profile model and RPC contracts

## Changed files and evidence

- B01.1 — `libs/shared/src/lib/types/rpc/machine-security-profile.ts` defines the three presets and strict Zod validation. The pure resolver returns effective values, explicit override fields, weaker fields and Custom status. The reset helper removes only the specified override.
- B01.2 — `libs/shared/src/lib/types/rpc/machine-security-profile.spec.ts` checks every preset, the LAN 90-day lifetime and 30-day audit alternatives, every invalid override field, independent reset, and explicit All and read-write overrides that become weaker after a preset change.
- B01.3 — `libs/shared/src/index.ts` exports the profile model from the existing shared entry point with platform-free dependencies.
- B01.4 — `libs/shared/src/lib/types/rpc/rpc-machines.types.ts` adds strict named request, result and state contracts for drafts, revision-bound operations, trust, tunnel provisioning and cleanup, inventory, explicit pairing selection, storage, profile application and removal. Pairing outcomes carry the grant comparison and actual compensation states, plus the public token ID when a known remote revocation fails.
- B01.5 — `libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` verifies representative wire round-trips, strict nested objects, invalid drafts, selections and revisions, and rejection of credential fields from provisioning results and state pushes. The existing registry and legacy wire tests still pass.

## Decisions

- Use prepared strict profile-aware request and push schemas alongside the active schemas. Widening the active registry in this batch would cross the B16 activation boundary. B16 can adopt the prepared schemas and preserve alias-only add through the optional draft reference.
- Carry exact canonical IDs for both modes and require an inventory ID for All. An implicit All selection cannot express the approved pairing-time set. The implementation plan calls for an exact-set comparison and revalidation. The RPC activation slice owns changes to the wire contract before rollout.
- Keep connection, pairing, trust, tunnel, keyring and stored-credential protection independent. The implementation plan requires legacy detection independent of pairing and storage capability independent of stored representation. These shapes can be revised before B16 activates the contracts.

## Verification

| Command | Result | Log |
| --- | --- | --- |
| `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/types/rpc/machine-security-profile.spec.ts libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` | PASS, 41 tests across 2 suites | `.ptah/tmp/B01-jest.log` |
| `npx tsc --noEmit --project libs/shared/tsconfig.lib.json` | PASS, exit 0 | `.ptah/tmp/B01-tsc.log` |
| `npx eslint libs/shared/src/index.ts libs/shared/src/lib/types/rpc/machine-security-profile.ts libs/shared/src/lib/types/rpc/machine-security-profile.spec.ts libs/shared/src/lib/types/rpc/rpc-machines.types.ts libs/shared/src/lib/types/rpc/rpc-machines.types.spec.ts` | PASS, exit 0 with warnings | `.ptah/tmp/B01-eslint.log` |

Scoped Ptah TypeScript diagnostics reported zero errors and warnings. Loaded the workspace copies of `angular-developer`, `angular-frontend-patterns` and `nx-workspace-architect`.

## Residual risks

- B16 owns callable registry activation and integration with the Electron host and headless RPC exclusions. B01 verifies the prepared contract shapes and the existing registry surface.
- ESLint reported 777 counted lines in the batch-owned RPC contract file against the 700-line warning threshold. Its Nx module-boundary rule skipped because the project graph cache was unavailable.
- Jest emitted a config module-loading warning before completing both suites.

Actual token usage — unavailable.
