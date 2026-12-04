# Batch 11 report

## Files changed

- `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts` adds repository-scoped attribution and grade writes, plus mapped lane role admission.
- `libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts` covers role admission, executor and phase metadata, repository boundaries, ownership collisions, and fingerprinting.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| 1. Repository roots and ownership collisions | The matcher admits events and lanes from the primary root and known worktrees. Tests exclude a nested foreign repository and its joined verdict, and verify that a colliding stored grade stays with its foreign owner. |
| 2. Mapped role admission | An empty-registry fixture admits `backend-developer` and its mixed-case spelling. The same fixture excludes `general-purpose`, `Explore`, `unknown`, and a case mismatch against the exact registry slug. |
| 3. CLI executors | Tests exercise both `cli` and `ptah-cli` roles with null session IDs. The original executor kind follows the attribution into the grade. |
| 4. Missing phase | The role attribution carries `reason: 'no-phase'` and its grade stores SQL NULL for `phase_kind`. |
| 5. Registered and mapped role deduplication | Registering an already mapped role leaves the attribution list unchanged. |
| 6. Default root | Omitting `repositoryRoots` uses the supplied workspace as the single known root. The worktree fixture verifies that an external root requires explicit admission. |
| 7. Fingerprint | The fingerprint changes when a mapped CLI role arrives and stays stable when rows are inserted in the opposite order. It also reflects the requested repository scope. |
| 8. Unique grade keys | Writing the same attribution set twice in one call leaves a single grade per key. The existing phase scorecard tests still cover counting roles and phases together without inflating totals. |

## Checks

- `npx.cmd jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts` passed all 26 tests.
- Scoped `ptah_get_diagnostics` was unavailable because the compiler exceeded its 1024 MB memory limit.
- `npx.cmd tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json` passed.
- `npx.cmd eslint libs/backend/skill-synthesis/src/lib/skill-task-grade.store.ts libs/backend/skill-synthesis/src/lib/skill-task-grade.store.spec.ts` passed.

## Decisions

- `writeGrades` returns the number of distinct refused keys. The acceptance criteria explicitly require counting refused collisions. A successful write uses the requested workspace root so existing scorecard reads can find the grade. Ownership checks allow a grade from an explicitly admitted worktree to move under the requested root. The SQL write guards against a concurrent change of ownership. These choices are reversible before downstream callers depend on them.
- The `no-phase` reason is exposed on role attribution. Grade persistence keeps the existing evidence source and schema and writes a null phase. This is an additive contract that the harvester can consume independently of the persisted evidence.

## Deviations and open questions

- None in the Batch 11 write set. The harvester will consume the new APIs in Batch 12.
