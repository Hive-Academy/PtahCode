# B17 — Manifest and exact headless exclusions

## Changed files

- `libs/backend/rpc-handlers/src/lib/host-profile/manifest.spec.ts` checks the exact `host.remoteMachines` group against the shared list and full RPC registry. It checks the registered and excluded partitions for Electron with the capability enabled and for CLI and TUI with it disabled.
- `libs/backend/cli-engine/src/lib/rpc/expected-absent.ts` documents that the existing headless capability exclusion covers the entire shared machine RPC group.
- `libs/backend/cli-engine/src/lib/rpc/rpc-surface.spec.ts` adds all eleven exact names from B16 in registry order to the independent baseline. The exact equality, partition and TUI parity assertions are preserved.

## Evidence

- `manifest.ts` already sources `host.remoteMachines` membership from `MACHINES_RPC_METHOD_NAMES` and gates the group on `remoteMachines`. The shared list and `RPC_METHOD_ENTRIES` both contain all eleven B16 methods. This satisfies B17.1 through the existing manifest.
- The CLI and TUI continue to exclude the capability through their existing profiles. B17 adds no headless handler or platform-cli dependency.

## Decisions

- Retain the existing manifest binding. Listing the new methods directly in the manifest would create a second source for group membership. The shared registry already covers every method, and the manifest spec checks the binding. Reversible.
- Append the new names in registry order and sort the filtered baseline before comparing it. Alphabetical insertion would disperse the new names, while the derived RPC surface already returns sorted arrays. The comparison still checks every exact name. Reversible.

## Checks

| Check | Result | Log |
| --- | --- | --- |
| `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.spec.json` (required B17 command) | Pass on final source, exit 0 | `.ptah/tmp/B17-cli-engine-spec.log` |
| `npx tsc --noEmit --project libs/backend/rpc-handlers/tsconfig.spec.json` | Pass, exit 0 | `.ptah/tmp/B17-rpc-handlers-spec.log` |
| `npx tsc --noEmit --project libs/backend/cli-engine/tsconfig.lib.json` | Pass, exit 0 | `.ptah/tmp/B17-cli-engine-lib.log` |
| `npx eslint` on all three changed TypeScript files | Pass, exit 0 | `.ptah/tmp/B17-eslint.log` |
| `ptah_get_diagnostics` on all three changed TypeScript files | Unavailable, TypeScript exceeded the tool's 1024 MB limit | `.ptah/tmp/B17-ptah-diagnostics.log` |

## Residual risks

The new Jest assertions and live Electron and headless registration still need the coordinator's runtime verification. Platform-cli was outside the B17 write set and its runtime was outside the scoped lane checks.

Token usage is unavailable.
