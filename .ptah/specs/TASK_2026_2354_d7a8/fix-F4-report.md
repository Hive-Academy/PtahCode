## Changes

`readSeed` reports the selected matrix origin as `user`, `asset`, or `empty`. Each store retains its most recent valid user matrix in memory. Both `load` and `readMergedView` use this cache through `loadSeed`.

## Seed order now

- Missing user file clears the cache and selects the packaged asset, then the empty fallback if the asset is wholly invalid.
- A wholly invalid or unreadable user file emits diagnostics and selects the cached user matrix, then the packaged asset, then the empty fallback.
- A valid user file replaces the cached matrix. Partially valid files still contribute accepted rows and report rejected entries.

## Tests

The store regression cases exercise a valid score of 31, a malformed replacement that retains 31 with a `seed-invalid:` reason, and a repair that supplies 65 and clears that reason. Another case verifies the packaged cell on an invalid first load, after deletion of a valid user seed, and after recreating the deleted file with malformed content.

## Verification

- Requested Jest suites passed, 89 tests across two suites.
- Lane-routing TypeScript check passed.
- ESLint passed on all three edited TypeScript files.
- All source edits used the patch tool. Encoding checker output follows.

```text
libs/backend/lane-routing/src/lib/matrix/seed-layer.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.ts head non-ascii lines 3 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Not done

No F4 work remains. Verification covered the requested checks only. Ptah tools and skill discovery were unavailable, so repository inspection used native reads and search.
