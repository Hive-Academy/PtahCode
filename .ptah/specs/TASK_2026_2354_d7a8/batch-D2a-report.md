## Changes

The store reads the versioned seed once per routing load and once per merged-view request. Resolution, local outcome blending and choice evidence share the selected profiles for that request. MatrixLoadInput accepts the optional catalogLanes field for D3.

## Seed source order

Paths below are relative to libs/backend/lane-routing/src/lib/matrix.

1. capability-matrix.store.ts:212 constructs the home-relative routing/capability-seed.json path. seed-layer.ts:29 reads it and passes its text to parseSeedDocument. A missing file produces no seed diagnostic.
2. seed-layer.ts:46 falls through to CAPABILITY_SEED_ASSET for a missing, unreadable or wholly invalid user seed. The parser retains valid entries from mixed documents. Snapshot reasons include parser details and aggregate rejection counts after any user-matrix reasons. The store warns once per change in seed diagnostics.
3. seed-layer.ts:11 defines the parsed empty document used when the packaged document is wholly invalid.

## Tests

The store suite covers file replacement on the same store instance, per-entry rejection counts, warning deduplication, packaged fallback after a missing or malformed file, user overlay precedence, and blending with a file-provided seed. The packaged fallback case resolves a real packaged cell, including its effort when applicable.

## Updated old tests

The store harness supplies a versioned test seed with a known GLM-5 implement score of 80 for cases that previously inherited the compiled one-row seed. These include independent score layers, blended local scores, user-file rejection, view provenance, family fallback and missing outcome history. The pair-resolution case writes model-wide and effort-specific rows in place of mocking buildSeedMatrix.

## Spec fixtures

Both derivation specs now supply a typed z-ai/glm-5 profile with a score of 80 for implement and unknown cells for every other task kind. The original assertions are intact.

- Local derivation uses the fixture for one, five and fifty seeded failures (three cases), review-only blending, blending both rates, filtering invalid and out-of-window outcomes, separating families/models/task kinds, and shuffle/duplicate determinism.
- Choice evidence uses the same explicit prior for its capacity-exclusion case, including the reference local matrix and the input containing no eligible rates.

## Verification

- The requested four-suite Jest command exited 0. Final summary:

      Test Suites: 4 passed, 4 total
      Tests:       112 passed, 112 total
      Snapshots:   0 total
      Time:        4.986 s

- Lane-routing TypeScript check exited 0 with no output.
- ESLint on all seven changed TypeScript files exited 0 with no output.

## Exports needed

No src/index.ts changes are required. The new seed-layer.ts helper uses module-local library imports.

## Decisions

- Applied the explicit batch instruction to fall through to the packaged asset on a wholly invalid replacement. The broader plan also describes retaining the last valid user seed. The implementation rereads the file without retaining a prior user seed.
- Added the permitted seed-layer.ts helper to keep file I/O and diagnostics out of the blend functions. Direct callers of the two derivation functions may omit profiles and use the parsed packaged default.

## Not done

D2b owns old-file deletion. D3 owns catalog matching. Ptah tools and skill discovery were unavailable in this lane, so inspection and verification used native commands.
