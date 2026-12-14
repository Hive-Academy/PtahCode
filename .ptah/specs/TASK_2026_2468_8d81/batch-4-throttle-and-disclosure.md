# Batch 4 — bound the refusal log, close the review findings, disclose the wrong address

Three accepted changes, all inside `libs/backend/remote-access`: the Moderate and Minor
findings of `batch-1-code-logic-review-codex.md`, and the user's decision that a scope
mismatch may name the wrong address.

## Change per file

- **CREATED `libs/backend/remote-access/src/lib/http/refusal-log.ts`** — `RefusalLog`, the
  per-stage throttle for the `pair-refused` diagnostic, plus the `RefusalStage` union and
  `REFUSAL_WINDOW_MS = 60_000`.
  `RefusalStage` moved here from `pairing-endpoint.ts` rather than being exported from it:
  `pairing-endpoint.ts` has to import `RefusalLog` for `Pick<RefusalLog, 'record'>` anyway,
  so the only cycle-free direction is `pairing-endpoint -> refusal-log`. `refusal-log.ts`
  imports nothing but `../log` and `../ports`.
- **CREATED `libs/backend/remote-access/src/lib/http/refusal-log.spec.ts`** — five cases on a
  movable clock: the immediate first emit, silence for the rest of the window (500 records
  and a step to `window - 1`), the `count` summary on the first emit after the window, no
  `count` when it would be 1, per-stage independence under a 200-record burst, and two
  stages counted separately across one window boundary.
- **MODIFIED `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts`** — `PairingDeps`
  drops `log: Pick<RemoteLog, 'event'>` and gains `refusals: Pick<RefusalLog, 'record'>`;
  `reply()` calls `deps.refusals.record(stage)`; the local `RefusalStage` declaration and the
  now-unused `RemoteLog` import are gone. The `reply()` justification comment is rewritten to
  the truth (see below). A scope mismatch answers `wrong-address`.
- **MODIFIED `libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts`** — `setup()`
  now holds a movable clock (`nowMs` + `advance`) and builds a **real** `RefusalLog` over the
  `{ event: jest.fn() }` sink, so every pre-existing stage assertion still reads the emitted
  event. The setup code is created with `PAIRING.codeTtlMaxSec` so a test that steps the
  clock past a refusal window still holds the live code the real flow has. Two tests step the
  clock so a repeated stage is emitted rather than counted. Added the `forbidden-host` case.
  The scope case now expects the `wrong-address` body.
- **MODIFIED `libs/backend/remote-access/src/lib/http/http-host.ts`** — one `RefusalLog` per
  listener, built beside `HostObservation` from `options.clock` and `options.log`, passed into
  the pairing deps in `respond()`. `HttpHostOptions` omits `'refusals'` instead of `'log'`
  from `PairingDeps`; its public surface is byte-for-byte the same as before, because `log:
  RemoteLog` was already declared explicitly on `HttpHostOptions`. That is why
  `service/remote-access.service.ts` (`hostOptions()`) and `service/remote-access-status.ts`
  needed no change — confirmed by `tsc` over both `tsconfig.lib.json` and `tsconfig.spec.json`.
- **MODIFIED `libs/backend/remote-access/src/lib/http/http-host.spec.ts`** — one added test
  proves the wiring end to end over a real socket: 20 consecutive 415s produce exactly one
  `pair-refused` line, and the single 413 after them is still emitted, not buried.
- **MODIFIED `libs/backend/remote-access/src/lib/remote-access-host.integration.spec.ts`** —
  `refusalStages()` tolerates the optional ` count=<n>` tail; the two scope-mismatch tests
  assert the `{"reason":"wrong-address"}` body as well as the `scope` stage; the
  repeated-mismatch burst test now expects the single throttled line (its status assertions,
  which are what prove the code survives and the host never pauses, are untouched).

## Throttle behavior

`RefusalLog` keys a `{ openAt, suppressed }` window by the stage string in a `Map`.
`RefusalStage` is a closed union of thirteen literals and the key is always one of them, so
the map holds at most thirteen entries and cannot grow without bound — stated as a comment on
the field. `record()` is synchronous bookkeeping: no `await`, no timer, nothing that can
delay or alter the response `reply()` is about to send.

| stage (any of the 13) | first `record` | repeat inside the 60 s window | first `record` after it |
| --- | --- | --- | --- |
| `unsupported-media-type` | `pair-refused reason=unsupported-media-type` | nothing; `suppressed++` | `pair-refused reason=unsupported-media-type count=<suppressed+1>` |
| `too-large` | `pair-refused reason=too-large` | nothing; `suppressed++` | `... count=<suppressed+1>` |
| `forbidden-host` | emitted immediately | counted | counted summary |
| `paused` | emitted immediately | counted | counted summary |
| `code` | emitted immediately | counted | counted summary |
| `scope` | emitted immediately | counted | counted summary |
| `store-failed` | emitted immediately | counted | counted summary |
| `admission-closed` | emitted immediately | counted | counted summary |
| `admission-generation` | emitted immediately | counted | counted summary |
| `unavailable` | emitted immediately | counted | counted summary |
| `code-generation` | emitted immediately | counted | counted summary |
| `epoch` | emitted immediately | counted | counted summary |
| `response-destroyed` | emitted immediately | counted | counted summary |

Two properties the table does not show, both pinned by tests:

- **Per-stage isolation.** Each stage carries its own window and its own counter, so a flood
  of the cheapest refusal (415) can never suppress a different stage. That is the point of the
  change: the rare post-exchange evidence (`epoch`, `admission-generation`,
  `response-destroyed`) must survive a burst on the unauthenticated path.
- **`count` is omitted when it would be 1.** An isolated refusal keeps the exact one-field
  line shape the existing tests and the integration harness match,
  `[remote-access] pair-refused reason=<stage>`. `count` is already allowlisted in
  `log.ts`, so the summary form needs no new field.

The rewritten `reply()` comment now states the truth: at most one record per refused request,
and the volume is bounded by `RefusalLog`'s per-stage throttle, **not** by the pairing attempt
budget — 415, 413, the re-check 403, the early 503s and an already-paused 429 all refuse
before `attempt()` is ever called, so `PAIRING.attemptsPerCode` and the global pause bound
none of them.

## Review findings closed

- **Moderate — "Pairing limits do not bound refusal logging".** Closed by `RefusalLog` and the
  corrected comment. Proven by `refusal-log.spec.ts` ("emits the first refusal of a stage
  immediately and stays silent for a minute": 501 records of one stage produce one event) and,
  at the wired level over a real socket, by `http-host.spec.ts` "TASK_2026_2468_8d81 throttles
  pairing refusals per stage under a flood" (20 × 415 plus one 413 produce exactly two lines).
  The acceptance bar's "no flood" item (#5) is now satisfiable: the per-caller log volume for
  N refusals is at most one line per stage per minute, 13 lines a minute in the worst case,
  independent of N.
- **Minor — "The authority re-check stage is untested".** Closed by
  `pairing-endpoint.spec.ts` "refuses an authority that stops matching during the body read":
  the request matches normally, then `jest.spyOn(allowed, 'matchHost').mockReturnValueOnce(null)`
  makes the endpoint's own post-body re-check miss. It asserts status 403, the exact body
  `{"reason":"forbidden"}`, that `manager.attempt` was never called, that the code survived,
  and exactly one `pair-refused` event with `reason: 'forbidden-host'`. All thirteen stages
  now have a test.

## Response contract

Nothing but the scope row changed. The stage still never appears in any body.

| condition | before | after |
| --- | --- | --- |
| non-JSON content type | 415 `{"reason":"unsupported-media-type"}` | unchanged |
| `content-length` over 4096, or a streamed body over 4096 | 413 `{"reason":"too-large"}` | unchanged |
| admission unsettled, listener closing, or a device-store write failure | 503 `{"reason":"store-failed"}` | unchanged |
| the authority stops matching during the body read | 403 `{"reason":"forbidden"}` | unchanged |
| manager paused before the attempt, or paused by it | 429 `{"reason":"paused"}` | unchanged |
| wrong or malformed code | 400 `{"reason":"rejected"}` | unchanged |
| **correct code at the wrong authority scope** | **400 `{"reason":"rejected"}`** | **400 `{"reason":"wrong-address"}`** |
| exchange superseded after compare (`admission-closed`, `admission-generation`, `unavailable`, `code-generation`, `epoch`, `response-destroyed`) | 400 `{"reason":"rejected"}` | unchanged |
| success | 200 `{token, deviceId, expiresAt}` | unchanged |

The status for a scope mismatch stays 400 and the host-log stage stays `scope`. The
disclosure is safe because reaching that branch requires the caller to already hold the
correct live code — `PairingCodeManager.attempt` returns `mismatch: 'scope'` only after the
digest matches an active code — so the reply tells the caller nothing it does not have. A
plain guesser still learns only `rejected`. The comment at the site now records that reason
in place of the "pending product decision" note. `apps/ptah-electron/src/assets/remote-access/pair.js`
already branches on `reason === 'wrong-address'`; rendering it belongs to the other agent and
`apps/` was not touched.

## Verification

Focused checks only, from the worktree root, each run once after the implementation was
final. No `npm run verify`, no `nx`, no build.

| command | result |
| --- | --- |
| `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath .../refusal-log.spec.ts .../pairing-endpoint.spec.ts .../http-host.spec.ts .../remote-access-host.integration.spec.ts` | **PASS** — `Test Suites: 4 passed, 4 total`, `Tests: 67 passed, 67 total` (exit 0). Log: `.ptah/tmp/b4-jest.log` |
| `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json` | **PASS** — no output, exit 0. Log: `.ptah/tmp/b4-tsc.log` |
| `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.spec.json` | **PASS** — no output, exit 0 (run in addition, because `tsconfig.lib.json` excludes the specs and the `PairingDeps` change lands in two of them). Log: `.ptah/tmp/b4-tsc-spec.log` |
| `npx eslint <the seven changed files>` | **PASS** — no output, exit 0. Log: `.ptah/tmp/b4-eslint.log` |

Every pre-existing test in the four suites still passes; the 67 include the 5 new
`refusal-log.spec.ts` cases, the new `forbidden-host` case and the new `http-host.spec.ts`
flood case.

**Construction-site sweep.** `grep -rn "PairingDeps\|HttpHostOptions\|pairingEndpoint" libs apps`
found five sites besides the endpoint itself: `http/http-host.ts` (updated),
`http/http-host.spec.ts` and `http/pairing-endpoint.spec.ts` (updated),
`service/remote-access.service.ts:700` and `service/remote-access-status.ts:177`. The two
`service/` sites consume `HttpHostOptions`, whose shape is unchanged, so they need no edit —
nothing outside the write set had to be touched, and both `tsc` projects confirm it.

## Left undone

- The counted summary form (`reason=<stage> count=<n>`) is proven only in
  `refusal-log.spec.ts`. Neither `http-host.spec.ts` nor the integration spec can produce it:
  both drive the host on a clock that never leaves the first minute (real `Date.now()` for a
  sub-second test, a frozen `now` for the integration suite). `refusalStages()` accepts the
  tail so a future test that moves the clock will read it.
- `remote-access-host.integration.spec.ts` "repeated scope mismatches neither destroy the code
  nor pause the host" no longer proves one log line per refusal — that is exactly what the
  Moderate finding asked to stop. Its real claim, that the code survives a full attempt budget
  plus the global failure limit of mismatches and the right address still pairs, is unchanged
  and still asserted per request.
- The pairing page copy for `wrong-address` is another agent's batch; `apps/` was not touched.
- Not run here, by instruction: `npm run verify`, any `nx` target, any build, lint or
  typecheck outside the four files' projects, and the full e2e suite. No git command was run;
  the working tree is left dirty for the coordinator.
