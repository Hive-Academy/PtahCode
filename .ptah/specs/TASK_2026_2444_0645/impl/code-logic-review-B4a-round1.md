# Code Logic Re-review — B4a, revise round 1 of 2

Verdict: APPROVED
Review family: claude (implementer: codex)
Score: 8/10. All five defects in scope are closed, and each has a regression test. I found no new Blocking, Serious or Moderate defect. The score is not 9 because of two Minor notes (N1, N2) and because the visibility rule is two copies of the same expression, not one shared function. The score is not 7 because no note changes a contract that B4b, B6a or B7a consumes.

## Scope examined

- `libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.ts` (all 223 lines) and its spec (lines 100-260).
- `libs/backend/auth-providers-tokens/src/lib/codex-account-admission.port.ts` (all).
- `git diff` of `provider-account.service.ts` (`registerAmbient`, `readLastPick`) and of its spec.
- Dependencies: `resolveProviderAccountRoute` and `providerAccountErrorCode` (`provider-account-route.ts:11-44`). The store `fingerprint` schema (`provider-account.store.ts:20`, `/^[a-f0-9]{64}$/`) and `validateFingerprint` (`:898`).
- I did not examine usage-analytics, persistence-sqlite or platform-core (other batches). D5 and D6 stay with B6a and B7a (decision D-18).

## Defect status

- **D1 — closed.** `provider-account.service.ts:352` uses `getAmbientRoute(fp)?.registered_provider ?? 'openai-codex'`. This is the same rule as `ambientMetadata` (`codex-home-registry.ts:186`). An unregistered ambient home is visible under `openai-codex` in both places, and under `codex-api` in neither. The cross-test "matches registry visibility for the ambient last pick before and after registration" uses one directory, fingerprint and store for `registry.list` and `readLastPick`. It covers the unregistered, registered and re-registered states.
- **D2 — closed.** `CodexBoundHome.registered` (`:24`) is `registration !== undefined` for ambient (`:189`) and `true` for named (`:194`). `checkKind` (`:107-115`) returns the provider of the reported kind for an unregistered ambient home and never refuses it (`:109`). A named home or a registered ambient home with a mismatch still refuses with `wrong-provider` and the label (`:110-113`). The spec tests unregistered ambient + `apiKey` → `codex-api`, + `chatgpt` → `openai-codex`, registered ambient mismatch → refusal, and named mismatch → refusal.
- **D3 — closed.** `ambientRoute` (`:171-181`) returns `undefined` for a missing path and for a non-directory path (`statSync(...).isDirectory()` is false), and for `ENOTDIR` (path beneath a file). `list()` then omits ambient, and `namedAlias` gets `ambient === undefined`, so a non-directory path is "no alias". `EACCES` and other errors still refuse with `unsupported-store` and the label, without the path. The degradation-audit comment records the choice. Spec: "lists and resolves named homes when the ambient path is a file or beneath a file" and "refuses discovery and named resolution when access to the ambient path is denied". The second test is not skipped in this run (not root, not win32).
- **D4 — closed.** `CodexHomeListEntry.aliasOf` (`:31-33`). `list()` (`:88`) uses the same `namedAlias` function as `resolve()` (`:61`), so each named entry that `resolve` refuses has a non-null `aliasOf`, and each entry that `resolve` accepts has `null`. The ambient entry is always `aliasOf: null`, and `resolve(ambient)` never does an alias check, so that is consistent too. The alias check uses the full profile list and the ambient route, also when `list(provider)` filters. The class header (`:41`) tells pickers to show non-null entries as duplicates.
- **D7 — closed.** `readLastPick` (`:351`) returns `null` for a fingerprint that is not a string or does not match `/^[a-f0-9]{64}$/`. This is the same regex as the store schema, so `getAmbientRoute` can no longer throw `conflict` from `validateFingerprint`. The spec tests `''`, `'invalid'` and `'A'.repeat(64)`. `registerAmbient` (`:321-328`) resolves the path, refuses `conflict` when `route.canonicalPath !== canonicalPath` or `route.fingerprint !== routeFingerprint`, and writes the resolved values. Spec: "refuses to register an ambient path with the fingerprint of a different directory" and "refuses to register a noncanonical path with the correct ambient fingerprint" (both also assert that no row was written). A symlink path also fails, because `realpathSync` changes it.

## New findings

No new Blocking, Serious or Moderate defect.

- **N1 — Minor (note) — `codex-home-registry.ts:158-161`.** For a duplicate named profile, `aliasOf` is the stored `route_fingerprint` of the other profile. When the match is by `canonical_route` only, that stored value can be different from the live fingerprint of the entry. The field is still non-null, so the picker and the refusal stay correct. Only the value is not a live route ID. Also, two named profiles that share a home both get a non-null `aliasOf`. This is consistent with `resolve`, which refuses both. No change is necessary for B4a. B6a must not use `aliasOf` as a key to find the "primary" entry.
- **N2 — Minor (note) — `provider-account.service.ts:352` and `codex-home-registry.ts:186`.** The default `'openai-codex'` is in two places. The cross-test protects against drift today, but a shared constant or helper would make it one rule in the code. No change is necessary.
- `registerAmbient` on a missing or non-directory path now throws `unsupported-store` from `resolveProviderAccountRoute`, not `conflict`. The caller registers only after a successful `account/read` on a resolved home, so this is acceptable and the error text has no path.

## What I ran

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/providers/codex/codex-home-registry.spec.ts libs/backend/auth-providers/src/lib/accounts/provider-account.service.spec.ts` → 2 suites passed, 47 tests passed, 0 skipped, exit 0 (log `.ptah/tmp/b4a-r1-jest.log`).
- `npx tsc --noEmit --project` for `libs/backend/auth-providers/tsconfig.lib.json`, `libs/backend/auth-providers/tsconfig.spec.json` and `libs/backend/auth-providers-tokens/tsconfig.lib.json` → exit 0 and 0 errors for each.
- I did not run `npm run verify`, `nx` or ESLint. I did not edit source files and did no git writes.

## Decisions

- Verdict APPROVED, not REVISE. Options: APPROVED with notes, or REVISE for N1/N2. Evidence: N1 and N2 do not change visible behavior or a consumer contract, and each item in scope has a regression test. Reversible: the coordinator can send N1 to B6a as a follow-up.
