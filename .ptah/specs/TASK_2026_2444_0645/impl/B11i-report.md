# B11i SQLite usage account references

## Changes

Code paths below are relative to `libs/backend/persistence-sqlite/src/lib/session-store/`.

- `sqlite-session-usage-sink.ts:25` accepts an optional account reference of 1 to 128 characters. The schema stays strict. The sink rejects invalid input through the existing validation path at line 92. It logs the validation error.
- `usage-cursor-repository.ts:85` applies the same bounds to replay. Line 109 copies the reference to the model rows and the no-model fallback. The residual row inherits it at line 125. Line 215 validates and maps the full chunk before opening the transaction.
- `sqlite-session-usage-sink.account-ref.spec.ts:42` tests the live sink with an in-memory SQLite ledger.
- `usage-cursor-repository.spec.ts:201` adds replay account cases and checks account rows in the rollback tests.

The account reference stays an opaque ID. The repository applies D-21. The first write fixes the account for the event key.

## Live sink write paths

| Path | Account reference |
| --- | --- |
| Model rows, line 254 | Each row carries the source event reference. |
| No-model row, line 288 | The unattributed row carries the source event reference. |
| Residual cost row, line 327 | The residual row carries the source event reference. |
| Placeholders and later revisions, line 92 | They use the same write path and carry any reference on the source event. The SDK owner emits its `aborted-before-result` checkpoint without a reference (`libs/backend/agent-sdk/src/lib/session-stats/session-stats-owner.service.ts:893`). The CLI lane uses `sink-unavailable` to count capture failures (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts:198` and line 290). The sink creates no fallback contribution. |
| Finalization request and resume, lines 128 and 138 | The input is a session ID. Both paths update session status. |
| Startup scan, periodic finalization, and shutdown flush, lines 178, 193, and 226 | These paths reconcile session status using stored state. They have no source event. Flush also waits for queued contributions with their original references. |
| Invalid input, queue overflow, and write failure, lines 93, 98, and 110 | The sink rejects or reports the failure. It has no separate retry write path. |

## Tests

- Live sink covers named and scoped ambient references on model, unattributed, and residual rows. It checks every outgoing row and the stored account row.
- Live sink covers explicit ambient, an absent reference, both placeholder reasons, a later revision with a different reference, and one account row for a multi-model event.
- Live sink accepts lengths 1 and 128. It rejects lengths 0 and 129, leaves both tables empty, and checks the logger for input disclosure.
- Replay covers a named reference on every row kind. It also covers explicit ambient, an absent reference, and rejection of lengths 0 and 129 before writing the chunk.
- Replay checks rollback of usage rows, account rows, and cursor state after a later replay write fails or the cursor update fails.

## Checks

The shared verification lock ran the exact focused commands below via `node scripts/verify.mjs --exec --task b11i-<name> -- <command>`. Logs are in `.ptah/tmp/b11i-*.log`.

```sh
npx jest --config libs/backend/persistence-sqlite/jest.config.ts \
  --runInBand --coverage=false --runTestsByPath \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/ledger-workspace-key.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/session-stats-repository.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/session-aggregate-rebuild.spec.ts
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
npx eslint \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts
npx prettier --check \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts
```

| Check | Result |
| --- | --- |
| Jest | 6 suites passed, 0 failed. 222 tests passed, 0 failed. |
| TypeScript library | Passed. Exit 0, 0 errors. |
| TypeScript specs | Passed. Exit 0, 0 errors. |
| ESLint | Passed. 4 files checked, 0 errors, 0 warnings. |
| Prettier | Exit 1. The new spec passed. Whole-file formatting flagged 3 files. |

Prettier flagged `sqlite-session-usage-sink.ts`, `usage-cursor-repository.ts`, and
`usage-cursor-repository.spec.ts`. These files already use layouts that differ from
the current Prettier settings. This batch kept the existing file layouts to limit
the diff.

## Checks outside this batch

Workspace-wide checks, build targets, and CI were outside this batch.

## Open questions

None.
