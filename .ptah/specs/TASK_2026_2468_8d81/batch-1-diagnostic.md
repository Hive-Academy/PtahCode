# Batch 1 — host-side pairing refusal diagnostic

`POST /api/pair` now names the refusal path in the host log. No HTTP status code and no
response body changed.

## Stage list implemented

The event is always `pair-refused`, and the stage travels in the allowlisted field
`reason` (`stage` is not in the allowlist in `libs/backend/remote-access/src/lib/log.ts`,
so it would have been dropped silently).

| Stage (`reason` value)  | HTTP reply                        | Condition                                                          |
| ----------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `unsupported-media-type`| 415 `unsupported-media-type`      | `content-type` is not `application/json`                            |
| `too-large`             | 413 `too-large`                   | both paths: `content-length` over the cap, and the oversized stream |
| `store-failed`          | 503 `store-failed`                | all five: the two settle loops, the two `unavailable()` pre-checks, and the `createDevice` failure |
| `forbidden-host`        | 403 `forbidden`                   | the authority re-check after the body read                          |
| `paused`                | 429 `paused`                      | both `manager.paused` and `attempt.paused`                          |
| `code`                  | 400 `rejected`                    | `manager.attempt()` returned `ok: false` and not paused             |
| `admission-closed`      | 400 `rejected`                    | `store.createDevice()` threw `AdmissionClosedError`                 |
| `admission-generation`  | 400 `rejected`                    | post-exchange re-check 1: `!admission.isCurrent(generation)`        |
| `unavailable`           | 400 `rejected`                    | post-exchange re-check 2: `unavailable()`                           |
| `code-generation`       | 400 `rejected`                    | post-exchange re-check 3: `manager.generation !== attempt.generation` |
| `epoch`                 | 400 `rejected`                    | post-exchange re-check 4: `store.epoch !== epochAtCompare`          |
| `response-destroyed`    | 400 `rejected`                    | post-exchange re-check 5: `res.destroyed`                           |

Twelve distinct stages cover every `reply()` call in the endpoint. Every `reply()` call in
this file is a refusal — the 200 path writes its response directly — so threading the stage
through `reply()` guarantees exactly one event per refused request and none on success.

## Diff summary per file

### `libs/backend/remote-access/src/lib/http/pairing-endpoint.ts` (+87/-29)

- `import type { RemoteLog } from '../log';` added.
- `PairingDeps` gained `log: Pick<RemoteLog, 'event'>`.
- New local union `type RefusalStage` listing the twelve stages above.
- `reply(status, reason)` became `reply(status, reason, stage)`. It emits
  `deps.log.event('pair-refused', { reason: stage })` as its first statement, then behaves
  exactly as before. The comment at that emit site states that the stage goes only to the
  host log, that the status and body are unchanged so an unauthenticated client learns
  nothing new, that the event carries the fixed stage string alone (no code material,
  token, device id, authority, header value or label), and that the per-request count is
  already bounded by `PAIRING.attemptsPerCode` plus the global pause, so no extra rate
  limit is needed.
- Every `reply()` call site passes its stage. The two `too-large` sites and the five
  `store-failed` sites share one stage value each, as specified.
- `rejectExchange()` became `rejectExchange(stage)`. The `onExchangeRejected` guard and the
  `reply(400, 'rejected')` are byte-for-byte unchanged apart from the stage argument.
- The single five-way `||` post-exchange re-check was replaced by
  `const supersededBy: ReadonlyArray<readonly [RefusalStage, () => boolean]>` holding the
  five conditions in their original order, evaluated by a `for` loop that returns on the
  first match. Each condition is a thunk, so nothing after the first match is evaluated —
  `unavailable()` and `res.destroyed` still read live state at most once, in order. The
  `void store.revokeDevice(...).catch(...)` revoke and the `rejectExchange` call are
  unchanged.
- Both `degradation-audit:` comments are preserved verbatim. No `any`, no new helper beyond
  the stage union and the check table.

### `libs/backend/remote-access/src/lib/http/http-host.ts` (+1/-1)

- `'log'` added to the `Omit<PairingDeps, ...>` key union of `HttpHostOptions`, so its own
  `log: RemoteLog` member stays the single declaration and no member conflict appears.
  `HttpHost.respond` already spreads `...options` into the pairing deps, so `log` flows
  through with no other change.

### `libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts` (+120/-35)

- `setup()`'s `deps` gained `log: { event: jest.fn() }`; it is re-exported through the
  existing `...deps` spread.
- The response double in `request()` gained `destroyed: false`.
- Extended existing cases with a stage assertion: media/content-length/streamed-oversized
  (`unsupported-media-type`, `too-large`, `too-large`, asserted by call index so the order
  is pinned), the malformed-body/wrong-code loop (`code` for the first nine requests,
  `paused` for the last two, asserted by call index), the `AdmissionClosedError` case
  (`admission-closed`) and the failed-save case (`store-failed`).
- `it.each` for the superseded save grew from three to five rows, each now carrying its
  expected stage: `generation` → `admission-generation`, `closing` → `unavailable`,
  `replacement` → `code-generation`, plus the two new rows `epoch` → `epoch` and
  `a destroyed response` → `response-destroyed`. The two new rows use the same `deferred()`
  pattern (resolve `started` inside `createDevice`, mutate state, then resolve `saved`) and
  assert status 400, `revokeDevice` called with `'device'`, `onPaired` not called, and
  exactly one logged event.
- New case `names the first matching stage when several re-checks would refuse`: a manual
  sign-out moves the admission generation and bumps the store epoch (asserted:
  `store.epoch` becomes 1), so re-checks 1 and 4 both match; exactly one event is logged
  and it names `admission-generation`.
- New case `never carries the stage in the response body`: a wrong code gives 400 and
  `res.end` is called exactly once, with exactly `JSON.stringify({ reason: 'rejected' })`,
  while the log carries `code`.

## Verification

Run from the worktree root, each once.

1. `npx jest --config libs/backend/remote-access/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts libs/backend/remote-access/src/lib/http/http-host.spec.ts`
   → exit 0. `Test Suites: 2 passed, 2 total` / `Tests: 22 passed, 22 total` / `Time: 3.315 s`.
   (`http-host.spec.ts` passes unchanged.) Log: `.ptah/tmp/pairing-jest.log`.
2. `npx tsc --noEmit --project libs/backend/remote-access/tsconfig.lib.json`
   → exit 0, no diagnostics. Log: `.ptah/tmp/pairing-tsc.log`.
3. `npx eslint libs/backend/remote-access/src/lib/http/pairing-endpoint.ts libs/backend/remote-access/src/lib/http/pairing-endpoint.spec.ts libs/backend/remote-access/src/lib/http/http-host.ts`
   → exit 0, no errors and no warnings on the files. The only output is three
   `No cached ProjectGraph is available` notices, which skip `@nx/enforce-module-boundaries`
   when eslint runs outside `nx`; that rule is therefore not covered locally and is left to
   CI. Log: `.ptah/tmp/pairing-eslint.log`.

No `npm run verify`, no `nx`, and no build was run. No git command other than a read-only
`git diff --stat` for the line counts above.

## Not done / out of scope

- The root cause is untouched. This batch only makes the refusing path identifiable.
- No stage assertion was added for `forbidden-host` or for the three pre-exchange
  `store-failed` sites; the spec file has no existing case that reaches them and the batch
  did not ask for new coverage there. Their stages are wired and type-checked.
- `libs/backend/remote-access/src/lib/log.ts` was not modified, so `pair-refused` reaches
  the host log through the existing redaction and allowlist path.
