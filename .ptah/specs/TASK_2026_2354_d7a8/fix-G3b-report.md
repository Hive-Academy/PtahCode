## Changes

Implemented D50. Lane completion writes the gate value to `proposalConfidence` and the pre-flight value to `calibrationProposalConfidence`. Each defaults independently to null. The record schema accepts finite calibration confidence values from 0 through 1. The SQLite store maps the field to the nullable REAL column added to migration 0079.

## Tests

All 82 tests passed across the five requested suites. The completion regression checks a gate confidence of 0.75 alongside a pre-flight confidence of 0.5. A second case preserves a null gate confidence alongside a zero pre-flight value. Store tests cover unequal values, omitted calibration and range validation. The migration test verifies the new column type and preserves a pre-0079 row.

## Verification

All four requested TypeScript projects passed. ESLint passed on all ten changed TypeScript files. The encoding checker reported zero missing or new non-ASCII lines in those files. The runtime Jest invocation emitted a module-loading warning for its config and passed all 14 tests.

## Not done

No outstanding G3b work. Ptah tools and skill discovery were unavailable. Native file search and reads supplied the repository evidence.
