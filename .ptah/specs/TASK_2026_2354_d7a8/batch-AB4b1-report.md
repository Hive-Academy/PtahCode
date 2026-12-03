## Changes

Added four optional, nullable strings to `LaneOutcomeRecord`. The row schema accepts up to 128 characters per field, matching the adjacent decision model bound, and decodes absent values as null.

## Column map

| Record field | SQLite column planned for AB4b-2 |
| --- | --- |
| calibrationTaskType | calibration_task_type |
| calibrationDepth | calibration_depth |
| proposalTaskType | proposal_task_type |
| proposalDepth | proposal_depth |

## Tests

All 28 existing SQLite store tests passed. The migration-backed tests call `fixture(':memory:', true)`, which applies migrations 0054 and 0064, the phase column from 0075, and migration 0078. Those tests insert through the store. Adding the columns to its generated INSERT now would break that fixture.

## Verification

Both requested TypeScript projects passed `tsc --noEmit`. ESLint passed on both changed TypeScript files. Ptah tools and skill discovery were unavailable. Used native file search and reads.

Encoding check output:

```text
libs/shared/src/lib/types/lane-outcome.types.ts head non-ascii lines 7 missing now 0 new non-ascii lines 0
libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/batch-AB4b1-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Migration SQL needed

```sql
ALTER TABLE lane_outcome_records ADD COLUMN calibration_task_type TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN calibration_depth TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN proposal_task_type TEXT;
ALTER TABLE lane_outcome_records ADD COLUMN proposal_depth TEXT;
```

## Not done

The specified migration stop condition applies. Schedule the AB4b-2 migration first. Store mapping, fixture updates, and round-trip tests for populated and omitted fields are pending. This batch does not persist calibration across restarts.
