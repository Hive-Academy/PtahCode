## Changes

The completion writer records calibrationTaskType, calibrationDepth, proposalTaskType and proposalDepth. Each string is trimmed and limited to 128 characters. Missing values become null. Route confidence takes precedence, with calibration confidence as the fallback. Host routing source retains precedence over the caller's routingSource.

## Tests

Updated "persists all routing and native facts, including a truncated decision model" to expect the four record fields in place of calibration, routeId and phaseId. It checks distinct host and caller sources and distinct route and calibration confidences. Added coverage for explicit null calibration fields with zero fallback confidence and extended the unrouted case to check all four nulls.

## Verification

- Focused Jest suite passed all 13 tests.
- Library TypeScript check and ESLint on both files exited 0.
- Encoding checker output for the two source files follows.

```text
libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts head non-ascii lines 3 missing now 0 new non-ascii lines 0
libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Not done

Lane instructions prohibit Git commands, so the initial inspection used native file reads in place of git diff. Ptah tools and skill discovery were unavailable.
