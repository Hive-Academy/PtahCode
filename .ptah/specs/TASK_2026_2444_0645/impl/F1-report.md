# F1 report: shared provider route fingerprint

## Changes

- `libs/backend/auth-providers-tokens/src/lib/provider-route-fingerprint.ts:1` (new): `ProviderRouteIdentity` (line 4) and `providerRouteFingerprint` (line 12). The SHA-256 input and the hex output do not change.
- `libs/backend/auth-providers-tokens/src/index.ts:52-53`: exports the function and the type.
- `libs/backend/auth-providers/src/lib/accounts/provider-account-route.ts:40-42`: calls the helper. The `createHash` import is removed. The `filesystemIdentity` shape does not change.

## Tests

- `libs/backend/auth-providers/src/lib/accounts/provider-route-fingerprint.spec.ts` (6 tests): hard-coded digest of a known triple, stability, a change in each of the three fields, 64 lower-case hex characters. It imports from `@ptah-extension/auth-providers-tokens`.
- `provider-account-route.spec.ts` (1 new test): the route fingerprint of a temporary directory equals `providerRouteFingerprint` of its stat values. `filesystemIdentity` holds only `volumeId` and `fileId`.

## Spec move (correction)

The spec moved from `libs/backend/auth-providers-tokens/src/lib/` to `libs/backend/auth-providers/src/lib/accounts/`. The tokens library has no `test` target, and its `tsconfig.lib.json` excludes specs. Only the import line changed. The old file is deleted. The tokens library gets no test configuration.

| Command | Result |
| --- | --- |
| `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/accounts/provider-route-fingerprint.spec.ts libs/backend/auth-providers/src/lib/accounts/provider-account-route.spec.ts` | exit 0, 2 suites, 15/15 (Node printed an ES module warning for the config file) |
| `npx tsc --noEmit --project libs/backend/auth-providers-tokens/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | exit 0 |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` | exit 0 |
| `npx eslint libs/backend/auth-providers/src/lib/accounts/provider-route-fingerprint.spec.ts` | exit 0. `@nx/enforce-module-boundaries` was skipped (no cached Nx project graph) |

The log is `.ptah/tmp/f1-move.log`.

## Checks before the move

These results are from the first F1 run. The temporary configurations applied to the old spec location.

| Command | Result |
| --- | --- |
| `npx jest --config <temporary config> --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers-tokens/src/lib/provider-route-fingerprint.spec.ts` | pass, 6/6 |
| `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/accounts/provider-account-route.spec.ts` | pass, 9/9 (Node printed an ES module warning for the config file) |
| `npx tsc --noEmit --project libs/backend/auth-providers-tokens/tsconfig.lib.json` | pass |
| `npx tsc --project <temporary tsconfig.spec.json>` (`noEmit`, tokens sources and spec) | pass |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json` | pass |
| `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` | pass |
| `npx eslint <the five files>` | exit 0. `@nx/enforce-module-boundaries` was skipped (no cached Nx project graph) |

## Open items

1. **Closed.** The spec now is in `libs/backend/auth-providers`, which has a `test` target. CI can run it and lock the digest.
2. The module boundary lint rule did not run locally. CI must confirm it. The import edge from `auth-providers` to `auth-providers-tokens` existed before this change.
