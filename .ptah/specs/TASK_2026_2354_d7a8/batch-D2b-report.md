## Usage search

The initial ripgrep search covered all of `libs/` and `apps/`, including hidden and ignored files. The sole external consumer was `choice-evidence.spec.ts`, which imported the builder at line 7 and called it at lines 208 and 225. The similarly named constants in the store and reasons specs are local fixtures. No production consumer or public re-export matched. The initial hits follow.

```text
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:44:const SEED_NOTE = 'Test benchmark result';
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:45:const SEED_SOURCE_REF = 'https://example.test/benchmark';
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:526:          sourceRef: SEED_SOURCE_REF,
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:52:      ...key, sourceRef: SEED_SOURCE_REF, sourceRow: effort ?? 'model', taskKind: 'implement',
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:533:          note: SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:53:      asOf: '2026-02-17', fetchedAt: '2026-02-18', note: SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:56:    aliases: [{ ...key, evidenceRef: SEED_SOURCE_REF, targets: [{ family: 'z-ai', model: 'glm-5', effort }] }],
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:681:      sourceRef: SEED_SOURCE_REF,
libs\backend\lane-routing\src\lib\matrix\capability-matrix.store.spec.ts:685:      note: SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\choice-evidence.spec.ts:208:    const [modelSeed] = buildSeedMatrix(NOW).profiles;
libs\backend\lane-routing\src\lib\matrix\choice-evidence.spec.ts:225:    const [seed] = buildSeedMatrix(NOW).profiles;
libs\backend\lane-routing\src\lib\matrix\choice-evidence.spec.ts:7:import { buildSeedMatrix } from './seed-matrix';
libs\backend\lane-routing\src\lib\matrix\seed-aliases.ts:6:export const SEED_ALIASES = [
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:104:    const freshNow = Date.parse(SEED_SOURCE_ROWS[0].asOf) + DAY_MS;
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:105:    for (const profile of buildSeedMatrix(freshNow).profiles) {
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:111:    const first = buildSeedMatrix(NOW);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:112:    const second = buildSeedMatrix(NOW);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:120:    const result = compileSeed(SEED_SOURCE_ROWS, SEED_ALIASES, NOW);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:122:    expect(buildSeedMatrix(NOW)).toEqual(result.matrix);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:131:    expect(Array.isArray(SEED_ALIASES)).toBe(true);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:136:  const row = SEED_SOURCE_ROWS[0];
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:137:  const alias = SEED_ALIASES[0];
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:142:      SEED_ALIASES,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:150:    const result = compileSeed([{ ...row, licenseId: ' ' }], SEED_ALIASES, NOW);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:156:    const result = compileSeed([row, second], SEED_ALIASES, NOW);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:15:  SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:16:  SEED_SOURCE_REF,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:17:  SEED_SOURCE_ROWS,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:18:  buildSeedMatrix,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:20:} from './seed-matrix';
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:21:import { SEED_ALIASES } from './seed-aliases';
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:44:  sourceRef: SEED_SOURCE_REF,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:47:  note: SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:60:    const result = CapabilityMatrixSchema.safeParse(buildSeedMatrix(NOW));
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:65:    expect(buildSeedMatrix(NOW).profiles.length).toBeGreaterThan(0);
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:69:    for (const profile of buildSeedMatrix(NOW).profiles) {
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:85:    for (const profile of buildSeedMatrix(NOW).profiles) {
libs\backend\lane-routing\src\lib\matrix\seed-matrix.spec.ts:99:    for (const profile of buildSeedMatrix(NOW).profiles) {
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:2:import { SEED_ALIASES } from './seed-aliases';
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:36:export const SEED_SOURCE_REF =
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:40:export const SEED_NOTE = 'backend implementation only';
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:42:export const SEED_SOURCE_ROWS: readonly SeedSourceRow[] = [
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:52:    note: SEED_NOTE,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:53:    sourceRef: SEED_SOURCE_REF,
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:62:export function buildSeedMatrix(nowMs: number): CapabilityMatrix {
libs\backend\lane-routing\src\lib\matrix\seed-matrix.ts:63:  return compileSeed(SEED_SOURCE_ROWS, SEED_ALIASES, nowMs).matrix;
libs\backend\lane-routing\src\lib\reasons\compile-reasons.spec.ts:29:const SEED_NOTE = 'MEASURES-BACKEND-ONLY';
libs\backend\lane-routing\src\lib\reasons\compile-reasons.spec.ts:314:    expect(reason).not.toContain(SEED_NOTE);
libs\backend\lane-routing\src\lib\reasons\compile-reasons.spec.ts:61:    note: SEED_NOTE,
```

## Moved cases

- `seed-document.spec.ts` now checks that repeated parses produce independent profiles. Its document fixture supplies the five compiler cases covering exact case-sensitive aliases, invalid rows, first-wins duplicates, partial target collisions, and independent kinds and efforts.
- The same spec imports `isStale` from `seed-source.ts` and exercises the exact threshold, the following millisecond, ISO timestamps, and unparseable dates.
- All matrix schema cases moved together, including the cell rejection table, valid seed and family cells, task keys, profile identity, blank identifiers, version, and validation paths.
- `capability-seed.asset.spec.ts` checks the compiled asset against the matrix schema, requires at least one profile, matches profile keys to the evidenced alias targets, and verifies every unmeasured cell is unknown. Its existing measured-date test covers stale and fresh implementation cells.

## Dropped cases

- The exact GLM-5 snapshot describes the retired one-row dataset. The packaged asset spec already asserts that every cited row compiles with zero rejections.
- The array-shape assertion for the exported `SEED_ALIASES` constant tests the retired module's export. The asset suite exercises the replacement alias array and its contents.

## choice-evidence fixture

Both former builder calls now use the spec's existing typed `GLM5_SEED` fixture, which matches the local-derivation fixture. It supplies the `z-ai` / `glm-5` implementation score of 80. All assertions and expected values are unchanged.

## Deleted files

After the fixture change, the repeated search across `libs/` and `apps/` found only the independent store and reasons fixture constants outside the removal candidates. Deleted these files from `libs/backend/lane-routing/src/lib/matrix/`:

- `seed-matrix.ts`
- `seed-aliases.ts`
- `seed-matrix.spec.ts`

## Verification

`npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts`

Exit 0. 

```text
Test Suites: 5 passed, 5 total
Tests:       136 passed, 136 total
Snapshots:   0 total
Time:        6.085 s, estimated 114 s
Ran all test suites within paths "libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts", "libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts", "libs/backend/lane-routing/src/lib/matrix/capability-matrix.store.spec.ts", "libs/backend/lane-routing/src/lib/matrix/local-derivation.spec.ts", "libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts".
```

`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`

Exit 0. No output.

`npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json`

Exit 0. No output.

`npx eslint libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts`

Exit 0. No output.

`python -I D:/projects/PtahCode/.ptah/scripts/check_nonascii.py libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts`

Exit 0. 

```text
libs/backend/lane-routing/src/lib/matrix/seed-document.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/matrix/choice-evidence.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Not done

No outstanding D2b work.
