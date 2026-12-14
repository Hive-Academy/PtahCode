# TASK_2026_2444_0645 · F2

## Changes

Paths below are relative to `libs/backend/auth-providers/src/`.

- `lib/providers/codex/codex-home-registry.ts:31–40,108–124` adds the identity and usage root types and checks stored paths and fingerprints before revalidating a named home. Conflicts and failed matches return degraded. Named ownership takes precedence when the default aliases a profile.
- `lib/providers/codex/codex-home-registry.ts:127–172` replaces the one-shot warning with per-call coverage. An unreadable individual route leaves independently verified roots available. Discovery reserves named paths and fingerprints even during revalidation failures.
- `lib/providers/codex/codex-sessions-root.ts:5–13` resolves both paths on each use and enforces a strict descendant boundary.
- `lib/providers/codex/codex-account-ref.service.ts:13–48` injects the token-backed registry and uses the existing usage resolver for launch and import. Only ambient candidates qualify for the legacy claim. Import descriptors include the canonical home. Unsafe roots and reference failures are skipped with partial coverage.
- `lib/providers/register-providers.ts:48,165–167` registers the singleton. `index.ts:53–55` exports the service, sessions helper and registry types.

## R4 correction applied

Rules 3 and 4 use the passed candidate's own canonical path and fingerprint. A missing or unreadable default cannot veto a valid selection. An unreadable candidate degrades. Rule 5 and section 2.9 require an authoritative profile listing. An absent store or failed store read produces a degraded verdict, an unavailable-storage launch error and an empty partial import listing. No ledger claim is attempted. This replaces the original storeless fallback test.

## Regression coverage

- `lib/providers/codex/codex-home-registry.spec.ts:74–146,174–181` covers named alias priority, recurring ambient and named failures, healthy roots, recovery, fingerprint-only matches, conflicting owners, missing candidates and directory replacement at a registered path.
- `lib/providers/codex/codex-account-ref.service.spec.ts:45–145` exercises token injection, singleton resolution, transient revalidation failure and recovery, a selected home absent from discovery with a missing default, absent and failing stores, launch/import agreement, ledger refusal and escaping sessions.
- `lib/providers/codex/codex-sessions-root.spec.ts:20–40` covers a real directory, outside, equal and sibling-prefix links, and a valid internal link retargeted between calls.

## Focused checks

Ptah diagnostics reported zero errors and zero warnings. The commands below ran sequentially. Absolute workspace prefixes have been removed from the output.

### Jest (exit 0)

```sh
npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts
```

```text
(node:1166708) Warning: Failed to load the ES module: libs/backend/auth-providers/jest.config.ts. Make sure to set "type": "module" in the nearest package.json file or use the .mjs extension.
(Use `node --trace-warnings ...` to show where the warning was created)

Test Suites: 3 passed, 3 total
Tests:       39 passed, 39 total
Snapshots:   0 total
Time:        12.783 s
Ran all test suites within paths "libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts", "libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts", "libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts".
```

### Library type check (exit 0)

```sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.lib.json
```

No output.

### Spec type check (exit 0)

```sh
npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json
```

No output.

### ESLint (exit 0)

```sh
npx eslint libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.spec.ts libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts libs/backend/auth-providers/src/lib/providers/codex/codex-account-ref.service.ts libs/backend/auth-providers/src/lib/providers/codex/codex-sessions-root.ts libs/backend/auth-providers/src/lib/providers/register-providers.ts libs/backend/auth-providers/src/index.ts
```

```text
warning No cached ProjectGraph is available. The rule will be skipped.
          If you encounter this error as part of running standard `nx` commands then please open an issue on https://github.com/nrwl/nx
          @nx/enforce-module-boundaries
(repeated for all eight files)
```

## Open items

ESLint skipped module-boundary enforcement because the cached project graph was unavailable. No F2 implementation items remain. Host wiring, selected-home discovery after launch, reader revalidation and legacy payload handling belong to the other batches and were outside these focused checks.
