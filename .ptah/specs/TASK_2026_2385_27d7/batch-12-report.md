# Batch 12 report

## Files changed

- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts` uses ledger completion, repository-scoped reconciliation and grade writes, strict CLI evidence matching, and aggregate diagnostics.
- `libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts` covers both harvest entry points, grade replay, review parsing through harvest, and repository boundaries using SQLite.

## Acceptance mapping

| Batch 12 criterion | Evidence |
| --- | --- |
| 1–3. Completion precedence and carrier fallback | The matrix covers merged `done`, `cancelled`, `in_progress`, `in_review`, and `backlog`. Empty and unavailable ledger tests exercise pending carriers and the legacy failed verdict for a cancelled carrier with an approval. |
| 4. Single-task harvest | The same in-progress task starts pending, writes a CLI grade after merge, and returns `already-harvested` on replay. |
| 5–6. Ledger availability | Bulk harvest reads the ledger once. Empty success reports availability with zero store completions. Timeout, thrown reads, and the unbound port report one fallback reason per scan. |
| 7. Carrier bytes | The carrier matrix compares the bytes before and after harvest. |
| 8. Repository isolation | The SQLite fixture reconciles an external worktree event and grades its mapped CLI role. A nested foreign repository contributes neither an event reconciliation nor a lane grade. |
| 9. Marker replay | The single-task test verifies zero additional grade writes. The bulk replay test checks the `alreadyHarvested` count. |
| 10. Strict CLI evidence | The match matrix covers exact run identity, mismatched run IDs with an otherwise matching session, unique and ambiguous session fallback, and missing review identity. An equal-ranked approval and revision produces no grade. |
| 11. Verdict fixtures | Both the Batch 10 extractor suite and the harvester suite passed. The harvester covers corpus verdict forms through reconciliation, plus malformed JSON diagnostics, emoji approval, and run-matched reviews. |
| 12. PR 1a replay path | Both entry points use the filesystem extractor and the existing v3 marker. |
| Failure isolation | An invalid merged record increments `unrecoverable` before any reconciliation or grade write. A throwing task appears by id in the bulk summary and the next task is harvested. |

## Checks run

- `npx.cmd jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts` passed both suites with 127 tests passed and one skipped.
- `npx.cmd tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json` passed.
- `npx.cmd eslint libs/backend/skill-synthesis/src/lib/spec-harvester.service.ts libs/backend/skill-synthesis/src/lib/spec-harvester.service.spec.ts` passed.
- `ptah_get_diagnostics` on both changed source files reported zero errors and warnings after the final edits.

## Decisions

- A review with a run ID requires an exact match. A review with only a session ID requires one matching attribution in the subject kind. Role and phase grades can therefore use the same uniquely identified lane independently. The alternative of accepting a task-wide review could grade unrelated CLI runs. The matching rule is local and reversible.
- CLI review verdicts use the extractor's chain ordering. If several matching artifacts carry the resolved grade value, the grade omits the file reference because the verdict helper returns the outcome without choosing a source artifact. The existing artifact digest still identifies the input set. The provenance choice is local and reversible.
- The grade writer batches the intended keys and records the refused count. Stale-grade pruning still operates on the requested root, using the intended keys because the store returns a count rather than the refused keys. The SQLite collision check confirms that foreign ownership is preserved.

## Deviations and open questions

- The existing marker-permission test is skipped on Windows. Marker replay, repository matching, and SQLite grade ownership tests ran.
- Corpus coverage uses the excerpts available to Batch 10. The full historical bodies were unavailable for some fixtures, as recorded in that batch's report.
- There are no blocking decisions.
