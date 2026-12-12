# Code logic review: B11i (SQLite usage account references)

## Verdict

**APPROVED. Score: 8/10.**

The four files in B11i do what D-20 (a) and (b) require. I found no Critical, Serious or Moderate defect in them. I found two Low test or note gaps.

One **Serious** problem exists outside B11i (finding X1). It blocks the live path end to end. Resolve it before PR #1769 is ready.

A score of 9 or more needs a proof of validation order and a check of the full writer path. A score below 7 would need a lost or wrong account in the B11i code. I found none.

Paths below are relative to `libs/backend/persistence-sqlite/src/lib/session-store/` unless a path starts with `libs/`.

## Cross-batch finding (not a B11i defect)

### X1. Serious: the capture-boundary schema refuses `accountRef`

- **Location:** `libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts`, `sessionUsageContributionSchema` (ends with `.strict()`).
- **Evidence:**
  - The schema has no `accountRef` field. A search for `accountRef` in `libs/backend/agent-sdk/src` returns no match.
  - `parseSessionUsageContribution` returns `null` for an unknown key.
  - The checkpoint writer uses it (`libs/backend/agent-sdk/src/lib/session-metadata-store.ts`, `capture` path near line 2060).
  - The lane writer uses it (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`, near line 274).
  - The plan names these two writers as the live sources of `accountRef` (`implementation-plan.md`, "Writers"). The plan and D-20 do not name this schema.
- **Failure:** B11f or B11b adds `accountRef` to the built object. TypeScript passes, because the `platform-core` interface has the field. At run time the strict parse returns `null`. The writer logs a warning and drops **all usage** of that turn or lane.
- **Fix:** Add `accountRef: z.string().min(1).max(128).optional()` to this schema. Put the file and its spec in the write set of B11f, B11b or a new batch, before a writer sends the field. Add a test that sends the field through `parseSessionUsageContribution`.

## B11i defects

### L1. Low: no test proves that replay validation occurs before the transaction

- **Location:** `usage-cursor-repository.spec.ts`, test `rejects a replay reference of length %i before writing the chunk`.
- **Evidence:** The repository schema also refuses the value inside the transaction, and the rollback then leaves the same empty tables. If validation moved into the transaction, the test would still pass. The code is correct today: `events.map(toRows)` runs before `store.ready()` in `usage-cursor-repository.ts` `commit`.
- **Fix:** Spy on `stats.writeEventsInTransaction`. Expect no call. As an alternative, change the test name.

### L2. Low: no test records the first-write rule for a write without a reference

- **Location:** `sqlite-session-usage-sink.account-ref.spec.ts`.
- **Evidence:**
  - The test `keeps the first account...` covers named, then a different name. It does not cover no reference, then a named reference.
  - The placeholder test uses producer `codex-checkpoint` with `aborted-before-result`. The real writer of that placeholder is `sdk-owner`, and it sends no reference. The test proves row mapping only.
- **Fix:** Add one case. Write without a reference, then write revision 2 with a named reference. Expect no account row.

## Answers to the requested checks

1. **Same reference on all rows: yes.**
   - Live: the model, unattributed and residual rows each set `accountRef: event.accountRef`.
   - Replay: model rows and the no-model fallback set it. The residual row copies `rows[0]`, so it has the same value.
   - The repository also refuses different references in one event.
2. **Invalid references: correct.**
   - The sink refuses `''` and 129 characters before the queue. No row is written.
   - Replay throws in `toRows`, before the transaction. No row and no cursor advance occur.
   - The sink logs the `ZodError` only. It does not log the raw event. The installed zod is 4.6.7, and the issues have no `input` field. The sink test checks this with `inspect(..., showHidden)`.
3. **Replay order and rollback: correct.** Validation of the full chunk occurs first. Usage rows, account rows and the cursor use one transaction. Two tests check the rollback on the account table. The cursor-trigger test is a good proof.
4. **Paths that can lose the reference: none in B11i.**
   - The queue holds `parsed.data`, which keeps the field.
   - `flush` and the finalizer change session status only. They write no usage rows.
   - `CompositeSessionUsageSink` passes the same event to each sink.
   - The upstream loss risk is X1.
   - **Placeholder (N1): confirmed as a note.** `session-stats-repository.ts` writes the account row only if `prior.revision === null`. A first write without a reference therefore fixes `'ambient'`. Only the `sdk-owner` placeholder replaces rows in this way. No current or planned `sdk-owner` write sends a reference, so no planned path fails.
   - **Condition for B11f:** send the reference on the first write of each key. The attribution argument is optional, so a resumed session with no `usageRef` would get `'ambient'` for good.
5. **Test quality: good.** The tests read stored account rows from a real in-memory SQLite database. I found no tautology. The gaps are L1 and L2.
6. **Prettier:** `prettier --check` fails on the same three files as the stated baseline. The new spec passes. Some new lines in `usage-cursor-repository.spec.ts` are also not in Prettier layout (for example `accountRows`, `expectedAccountRow` and the new `it.each` blocks). They follow the compact layout of that file. I do not count this as a defect. I did not run Prettier on the `origin/main` text as a separate check, so the baseline statement comes from the task brief.

## Five logic questions

1. **Silent failure:** X1 drops usage with only a warning. B11i adds no silent failure.
2. **User action that causes a wrong result:** A resume without `usageRef` on the first write gives `'ambient'` (see check 4).
3. **Data that gives a wrong result:** An invalid replay reference makes the full chunk fail on each pass. The resolver supplies the value, so this is not probable. The refusal is what the brief requires.
4. **Dependency failure:** A later write failure or a cursor failure rolls back all three stores. Tests cover both.
5. **Missing requirement:** The plan does not list the `agent-sdk` schema (X1).

## Decisions

- X1 is outside the B11i write set, so it does not change the B11i verdict. Options: REVISE B11i, or report a follow-up. Evidence: D-20 and E-9 limit B11i to the sink and replay files. Reversible: yes.

## What I ran

| Check | Result |
| --- | --- |
| Jest, the 6 suites in the B11i report, `--runInBand`, under the verify lock | 6 suites passed, 222 tests passed |
| `tsc --noEmit`, `tsconfig.lib.json` | Exit 0 |
| `tsc --noEmit`, `tsconfig.spec.json` | Exit 0 |
| `eslint` on the 4 files | Exit 0 |
| `prettier --check` on the 4 files | 3 files flagged, new spec passed |

Logs are in `.ptah/tmp/b11i-review-*.log`. I did not run `nx`, `npm run verify` or CI. I read no token file or keyring. I ignored `libs/backend/usage-analytics/**` changes. X1 comes from a source read, not from a run.
