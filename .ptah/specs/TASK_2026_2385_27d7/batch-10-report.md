# Batch 10 report

## Files changed

- `libs/backend/skill-synthesis/src/lib/spec-extractor.ts` adds the corpus verdict parser, review discovery, per-spec counts, and filename-ranked work outcomes.
- `libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts` covers survey formats, provenance, extraction, and chronology.
- `.ptah/specs/TASK_2026_2385_27d7/batch-10-report.md` records verification and integration details.

## Acceptance mapping

| Criterion | Evidence |
| --- | --- |
| 1. Survey and synthetic formats | Parser cases cover survey fixtures 1–8, including the visual fail/pass pair and the ambiguous round suffix. Extraction cases cover the findings-only and fix-report cases in fixtures 9–10. Synthetic cases cover malformed JSON, emoji decoration and run/session provenance. |
| 2. Missing verdict | A readable review with no recognized verdict increments `reviewsWithoutVerdict` and produces no review verdict or warning. Empty, oversized, malformed JSON and wrong-task artifacts increment `reviewsUnparsed`. |
| 3. Discovery and exclusions | A read-only inventory against the previous selector reproduced the 203 omitted candidates. The new selector admits 183, excludes 17 fix reports and leaves out three unrelated artifacts: a preview-fixture fix report, a capability inventory and a UX brief. |
| 4. Chronology | Tests reverse mtimes, cover numbered and unnumbered suffixes, and exercise final reviews and judge rounds. A rejection from a superseded round has no effect. |
| 5. Conflict | Equal-ranked differing verdicts within a chain and independent approve/revise chains yield `conflicting-verdicts` and no task grade. A clear latest rejection in a chain yields a failed task. |
| 6. Planning reviews | Planning-document review records are excluded from the work outcome. Tests cover both planning filenames and work filenames that mention planning terms in their suffixes. |
| 7. Legacy fallback | A single unsuffixed terminal review keeps its prior grade. The carrier-based call still handles cancellation and unfinished tasks. |
| 8. Scope | The verdict helpers perform no I/O. Extraction uses the existing disk reader and computes completion from the carrier status. |

## Decisions

- Retained the existing carrier-based call and added the requested `taskVerdict(reviews)` overload. The existing harvester calls the carrier form and Batch 12 needs the review-array form after resolving completion. This compatibility overload can be removed after its callers migrate.
- Kept `pass` and `fail` as the terminal grade values on review records and used `null` for a recognized revision. `parseVerdict` exposes the three named verdicts. This keeps revisions available for chronology and preserves the existing terminal-grade consumers. The record representation can be changed with a caller migration if needed.
- Treated lettered batch suffixes with the same numeric round as ties. The corpus establishes numeric ordinals and gives no reliable ordering for the letters.

## Checks

```powershell
npx jest --config libs/backend/skill-synthesis/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/skill-synthesis/tsconfig.spec.json
npx eslint libs/backend/skill-synthesis/src/lib/spec-extractor.ts libs/backend/skill-synthesis/src/lib/spec-extractor.spec.ts
```

All four commands exited 0. Jest passed all 60 tests in one suite. Both TypeScript projects and ESLint completed without output. The initial Jest run caught three cases that were fixed before the final run. Scoped `ptah_get_diagnostics` timed out after 45 seconds on retry. The two direct TypeScript commands provided the typecheck results. All three deliverables were checked for UTF-8 encoding without a BOM.

## Deviations and integration notes

- The tests use the survey's quoted verdict lines and representative excerpts for fixtures whose full bodies were unavailable. The live `TASK_2026_1165_2766/review-fixes.md` contains remediation notes without a verdict. The test checks file selection and the missing-verdict count for that artifact.
- Batch 12 owns ledger completion and attribution-level selection. It can consume `reviewOutcome`, `reviewsWithoutVerdict` and `reviewsUnparsed` without deriving these from warning strings. The attribution-level harvester checks were outside this batch's focused commands.
