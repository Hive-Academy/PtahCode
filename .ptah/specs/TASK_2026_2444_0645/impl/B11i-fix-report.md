# B11i review fixes and B11l

## Changes

- `libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts:236` checks that replay rejects invalid references before the store opens or the repository writes. The test still checks usage rows, account rows, and the cursor.
- `libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts:163` writes an `sdk-owner` placeholder with no reference. A named revision replaces the same turn at revision 2. The account table stays empty, as required by D-21.
- `libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts:176` adds an optional account reference of 1 to 128 characters. The schema stays strict. The parser returns the validated object at line 196. It returns `null` for invalid input without logging.
- `libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.spec.ts:34` covers account references at the SDK parser boundary.

The SDK owner, native checkpoint, provider session, and CLI lane pass the parsed object directly to the sink. No caller needed a mapping change.

## Cases

- Replay refuses lengths 0 and 129 before calling `store.ready` or `writeEventsInTransaction`.
- The live sink stores the SDK placeholder and then revision 2. Both writes leave the event without an account row.
- The SDK parser keeps named and scoped ambient references. It accepts lengths 1 and 128. It returns `null` for lengths 0 and 129.
- The SDK parser keeps a contribution with no reference and still rejects unknown fields.

## Checks

The shared lock ran Jest, TypeScript, and ESLint through `node scripts/verify.mjs --exec --task b11i-fix-<name> -- <command>`. Logs are in `.ptah/tmp/b11i-fix-*.log`.

```sh
npx jest --config libs/backend/persistence-sqlite/jest.config.ts \
  --runInBand --coverage=false --runTestsByPath \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts
npx jest --config libs/backend/agent-sdk/jest.config.ts \
  --runInBand --coverage=false --runTestsByPath \
  libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.spec.ts
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.lib.json
npx tsc --noEmit --project libs/backend/agent-sdk/tsconfig.spec.json
npx tsc --noEmit --project libs/backend/persistence-sqlite/tsconfig.spec.json
npx eslint \
  libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts \
  libs/backend/persistence-sqlite/src/lib/session-store/usage-cursor-repository.spec.ts \
  libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.ts \
  libs/backend/agent-sdk/src/lib/session-stats/session-usage-sink.spec.ts
npx prettier --check libs/backend/persistence-sqlite/src/lib/session-store/sqlite-session-usage-sink.account-ref.spec.ts
```

| Check | Result |
| --- | --- |
| SQLite Jest | 2 suites passed. 40 tests passed. 0 failed. |
| SDK Jest | 1 suite passed. 11 tests passed. 0 failed. |
| SDK TypeScript library | Exit 0. 0 errors. |
| SDK TypeScript specs | Exit 0. 0 errors. |
| SQLite TypeScript specs | Exit 0. 0 errors. |
| ESLint | Exit 0. 4 files checked. 0 errors and 0 warnings. |
| Prettier | Exit 0. 1 new source file checked. |

Node printed a module-loading warning for the SDK Jest config. Jest ran the suite and exited 0.

## Checks outside this round

The SDK parser spec was the only spec that imports `parseSessionUsageContribution`.
Prettier covered the new B11i live sink spec.
Workspace-wide checks, CI, and build targets were outside this round.
