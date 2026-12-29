# Decisions - TASK_2026_2474_1631

## Decisions

| # | Decision | Options | Evidence | Reversible |
| - | -------- | ------- | -------- | ---------- |
| 1 | Add the cases to the three existing spec files instead of new files | new spec files / existing files | The issue names the files (`chat-session.follow-up-queue.spec.ts`, `chat-session-parent-delivery-activation.spec.ts`) and the broadcaster spec already hosts the `#1577` describe at `chat-stream-broadcaster.service.spec.ts:1541`. Keeping the cases beside the ones they complement preserves the suite's structure. | Yes |
| 2 | The positive end-record test completes the stream first, then calls `noteTabClosed` | keep a live run / complete the stream | With a live run, `stopped` is written by the run path (`chat-stream-broadcaster.service.ts:164`) and copied into the end record at finalization (`:579`), so the test would pass without the end mutation `:166`. After completion only the end record remains, so the assertion pins `:166` alone. | Yes |
| 3 | Split the same-session/different-tab guard into two negative cases | one case / completed-end case + live-run case | The two cases exercise different comparisons: the end case pins `end?.tabId === tabId` (`:166`), the live case pins the tab-keyed run lookup (`:163`). One test cannot see both because a live run has no end record yet and a completed stream has no run. | Yes |
| 4 | The delegation test uses the harness broadcaster double with a `noteTabClosed` mock | spy on the real broadcaster / mock | `chat-session.follow-up-queue.spec.ts` passes an object literal as the broadcaster (`:189`). Adding one jest.fn to that double is the smallest change that can assert the exact argument order, and it fails when the call is removed (M4). | Yes |
| 5 | The parent-delivery decline test asserts `reason: 'stopped'` exactly | assert only `activated: false` / exact reason | Without the broadcaster call the same close still clears the tab binding, so activation declines with `not-owned` (M4). Only the exact reason distinguishes the stopped end record from the cleared binding, which is the delegation outcome the issue asks to lock in. | Yes |
| 6 | The eligibility test runs twice (`it.each`): another tab for the session, another session on the tab | one variant / both variants | Each variant fails under a different over-broad match: session-keyed stopping fails the first, tab-keyed stopping fails the second (M2, M5). | Yes |
| 7 | No production code change | fix something found / leave code alone | Every mutation of the production code made the intended tests fail; the restored code passes all 106 tests. No real bug was found. | n/a |

## Mutation evidence

Each mutation was applied to the production file, the listed specs were run
with `npx jest --config libs/backend/rpc-handlers/jest.config.ts --runInBand
--coverage=false --runTestsByPath <specs>`, and the file was restored with
`git checkout -- <file>` before the next mutation. Logs: `.ptah/tmp/m*.log`.

### M1 - end mutation removed

`chat-stream-broadcaster.service.ts` `noteTabClosed`: commented out
`if (end?.tabId === tabId) end.stopped = true;`.

- Run: broadcaster spec. Result: 1 failed, 57 passed.
- Failed: `marks the matching end record stopped directly, with no active run left`
  - `Expected: true`, `Received: false` at `expect(...getStreamEnd(SESSION_ID)?.stopped).toBe(true)`.
- The pre-existing active-run test still passed, which is exactly the gap the new
  positive test closes.

### M2 - end guard dropped (`if (end) end.stopped = true;`)

- Run: broadcaster spec + parent-delivery spec. Result: 2 failed, 73 passed.
- Failed: `leaves the end record alone when the same session is reported closed on another tab`
  (`Expected: false`, `Received: true`).
- Failed: `keeps recovery eligible when the close names another tab for the same session`
  (expected `{ activated: true }`, received `{ activated: false, reason: 'stopped' }`).

### M3 - run looked up by session id instead of tab id

`const run = [...this.streamRunsByTab.values()].find((r) => r.sessionId === sessionId);`

- Run: broadcaster spec. Result: 1 failed, 57 passed.
- Failed: `leaves a live run alone when the same session streams on a different tab`
  (`Expected: false`, `Received: true`).

### M4 - broadcaster delegation removed

`chat-session.service.ts` `noteTabClosed`: commented out
`this.streamBroadcaster?.noteTabClosed?.(params.tabId, params.sessionId);`.

- Run: follow-up-queue spec + parent-delivery spec. Result: 2 failed, 46 passed.
- Failed: `delegates the closed tab/session pair to the stream broadcaster`
  (`Expected: "6c1a...", "0d4c..."`, `Number of calls: 0`).
- Failed: `declines a parent delivery into a tab reported closed`
  (expected `reason: 'stopped'`, received `reason: 'not-owned'` - the cleared
  binding alone).

### M5 - broad tab-or-session end match (the pre-#1577 shape)

```ts
for (const [id, record] of this.streamEnds) {
  if (id === sessionId || record.tabId === tabId) record.stopped = true;
}
```

- Run: broadcaster spec + parent-delivery spec. Result: 4 failed, 71 passed.
- Failed: `leaves the end record alone when the same session is reported closed on another tab`.
- Failed: the pre-existing `does not touch a different session's stream-end record once the tab has been reused`
  (expected - this is the regression #1577 fixed, so the suite now pins it at both levels).
- Failed: both `keeps recovery eligible when the close names ...` variants.
- Note: a first M5 attempt kept the `if (end)` session gate, so the
  `another session on the closed tab` variant still passed; the gate was removed
  and the run repeated to model the actual broad-match regression.

### Restore check

After every mutation `git status --short` listed only the three modified spec
files; `git diff` shows no production change.
