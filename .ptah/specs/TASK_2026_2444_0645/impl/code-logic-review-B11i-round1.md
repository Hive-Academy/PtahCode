# Code logic review, round 1: B11i fixes and B11l

## Verdict

**APPROVED. Score: 9/10.**

This round closes X1, L1 and L2. I found no new defect. A score of 10 needs a test that sends `accountRef` from a writer to a stored account row. No writer sends the field yet.

## Defects

None.

## Checks requested

### L1: replay validation before the transaction (closed)

- The test is at `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts:236`.
- It expects no call to `store.ready` and no call to `writeEventsInTransaction`.
- The spy is effective. `openStore` gives the same `store` object to `SqliteUsageCursorRepository` (line 40).
- `commit` runs `events.map(toRows)` before `store.ready()` (`usage-cursor-repository.ts:215-216`).
- If validation moves into the transaction, `ready` runs first. The test then fails.
- I found this result from the source. I did not change the source to run it.

### L2: SDK placeholder without a reference (closed)

- The case uses producer `sdk-owner`, `source: 'estimated'`, `billable: false` and `aborted-before-result`.
- These values agree with `writeCheckpoint` (`session-stats-owner.service.ts:893-903`). That writer sends no reference.
- The case then writes revision 2 with a named reference. It expects no account row, as D-21 requires.
- The test keeps a priced total of 5. The real placeholder sends `null` and `unpriced`. This difference does not change the account rule, so it is not a defect.

### B11l / X1: parser schema (closed)

- `session-usage-sink.ts:176` adds `accountRef: z.string().min(1).max(128).optional()`.
- The schema keeps `.strict()` (line 185).
- The specs accept lengths 1 and 128. They refuse lengths 0 and 129, and an unknown field.

### Path from parse to sink

The parsed object keeps the field on each path. No code builds a new object between the parse and the sink.

| Writer | Location | Result |
| --- | --- | --- |
| Checkpoint capture | `session-metadata-store.ts:2062-2070` | Passes `contribution` unchanged |
| CLI lane | `lane-completion-outcome.ts:273-282` | Passes `contribution` unchanged |
| Provider session | `provider-session-usage-capture.ts:121-131` | Passes `contribution` unchanged |
| SDK owner | `session-stats-owner.service.ts:781-787`, `893-906` | Passes `contribution` unchanged |

- `CompositeSessionUsageSink.recordUsage` gives the same object to each sink.
- The secondary spend ledger uses a schema that is not strict (`lane-spend-ledger.schema.ts:4`). It removes the unknown field and does not refuse the event.

### Logs

- `parseSessionUsageContribution` logs nothing.
- The rejection logs of the checkpoint and lane writers contain only `sessionId` or `runId`.
- The SQLite sink logs the `ZodError`. Its test shows that the log does not contain the value.
- I found no log that prints `accountRef`.

## Five logic questions

1. **Silent failure:** The round adds none. The silent drop of usage from X1 is gone.
2. **User action that causes a wrong result:** A first write without a reference still fixes the account as ambient. This is the known D-21 rule.
3. **Data that gives a wrong result:** A reference of 0 or more than 128 characters drops the full contribution with a warning. This agrees with the schema of the sink.
4. **Dependency failure:** The round changes no failure path.
5. **Missing requirement:** No writer sets `accountRef` yet. A later batch must send it on the first write of each key.

## Scope examined

- The diffs of the changed files and the new spec.
- The four writers, the composite sink and the spend ledger schema.
- I did not review `libs/backend/usage-analytics/**`.

## What I ran

| Check | Result |
| --- | --- |
| Jest, two `persistence-sqlite` specs | 2 suites passed, 40 tests passed |
| Jest, `session-usage-sink.spec.ts` | 1 suite passed, 11 tests passed |
| `tsc --noEmit`, `agent-sdk/tsconfig.lib.json` | Exit 0 |
| `tsc --noEmit`, `agent-sdk/tsconfig.spec.json` | Exit 0 |

Logs are in `.ptah/tmp/b11i-r1-review-*.log`. I did not run ESLint, `nx`, `npm run verify` or CI. I read no token file or keyring.
