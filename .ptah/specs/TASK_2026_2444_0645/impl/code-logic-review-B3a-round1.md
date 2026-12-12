# Code logic re-review — B3a, revise round 1 of 2

Verdict: APPROVED
Review family: claude (implementer: codex)
Scope: the fix round 1 changes in `libs/backend/auth-providers/src/lib/accounts/provider-account.store.ts` and `provider-account.store.spec.ts`, against the first review `code-logic-review-B3a.md`. D4 is out of scope (accepted limitation, decision D-16).

## Defect status

- D1 (Moderate) — closed. `assertLabelFree` (`provider-account.store.ts:399-413`) adds, for a non-Claude provider only, the labels of `provider_account_ambient_routes` rows with `registered_provider = provider`, and compares with `hasLabel` (`providerAccountLabelKey`, `:421-424`). Named `add` (via `insert`, `:360`) and named `rename` (`:381`) call it inside `atomic`. `renameAmbientRoute` (`:500-517`) reads the row, checks `label_revision`, then checks live named labels of `route.registered_provider` with the same normalized key, and runs the CAS `UPDATE` in the same `BEGIN IMMEDIATE` transaction. The `exceptProfileId` filter applies to named rows only, so a case-only self-rename still passes. The Claude path is unchanged (no ambient lookup, still `isProviderAccountLabelTaken`). `updateAmbientRegisteredProvider` (`:489-498`) has no label check, so it does not block. The spec at `:123` proves this: the update to `codex-api` succeeds while `codex-api` already has a named "Work".
- D2 (Minor) — closed. The 3-argument branch refuses `conflict` when `providerSchema` (`z.enum(PROVIDER_ACCOUNT_PROVIDERS)`, `:49`) accepts `providerOrId` (`:348-350`). The refusal occurs before `withNewProviderAccountDirectory`, so no directory is created. The spec at `:153` loops over all providers and checks that the directory does not exist.
- D3 (Minor) — closed. `createAmbientRoute` calls `assertNamedRouteFree` (`:375-380`) inside its transaction before the `INSERT` (`:480`). The query checks `canonical_route` or `route_fingerprint` across live and tombstoned profiles, the same rule as `insert`. The check reads only `provider_account_profiles`, so a repeat `createAmbientRoute` of the same ambient row is not blocked. The existing spec at `:205` (repeat create returns the registered row) still passes. The spec at `:162` covers fingerprint match and path match against a tombstone.
- D5 (Minor) — closed. The migration 0095 spec (`:240-276`) now checks `find(legacyId)` with the Claude default, `list('codex-api')`, the Codex selection, a Codex `add` with the legacy label "Work", and a Claude `remove`. It then compares the raw legacy row with its snapshot.

## New defects

None found.

## Observations (no action required in B3a)

- Two ambient rows registered to the same provider can have the same label, because `renameAmbientRoute` checks only named labels. This existed before the fix and is outside D1. Normally one ambient home is active per provider. B3b can show a suffix if two ambient instances appear.
- D3 is one-way: named `insert` does not check ambient rows. This is safe because public `add` always creates a new directory, so its path cannot equal an existing ambient home.
- A collision that existed before the fix (an ambient row on a named home) now makes a repeat `createAmbientRoute` refuse `conflict` instead of returning the row. This is the correct D-11 result. No production caller of the ambient methods exists yet (only the store and its spec).

## What I ran

- `npx jest --config libs/backend/auth-providers/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/auth-providers/src/lib/accounts/provider-account.store.spec.ts` — 1 suite, 107 tests passed, 0 failed (log: `.ptah/tmp/b3a-r1-jest.log`; only the known Jest ES module configuration warning).
- `npx tsc --noEmit --project libs/backend/auth-providers/tsconfig.spec.json` — exit 0, no errors.
- Read the store at `:300-560` and the new spec cases at `:115-185` and `:235-276`.
