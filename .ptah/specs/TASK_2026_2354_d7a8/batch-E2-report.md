# Batch E2 report - DecisionCaller uses the guard (TASK_2026_2354_d7a8, CE-W2)

## Changes

- [decision-caller.ts](file:///D:/projects/PtahCode/.claude-worktrees/auto-lane-routing/libs/backend/lane-routing/src/lib/decision-model/decision-caller.ts)
  - `DecisionCallerDependencies.guard?: DecisionGuard` (optional, CE2-3).
  - `dispatchFor` (system-one branch): if a guard is present, both paths wrap each `decide` in `guardedDecide`:
    - non-budget path: `admit({ selection, target, warmMs: defaults.timeoutMs ?? SYSTEM_ONE_TIMEOUT_MS, coldMs: defaults.coldTimeoutMs })`; on `send` the client is built with `timeoutMs: budgetMs, coldTimeoutMs: undefined`.
    - budget path: `admit({ ..., warmMs: min(maxTimeoutMs, floor(timeoutCapMs ?? remainingMs())), coldMs: undefined, signal: budget.signal })`; on `send` the client is built with `timeoutMs: min(budgetMs, floor(remainingMs()))` (re-capped after the probe, per plan E2) and `coldTimeoutMs: undefined` (CE2-4).
    - `skip` returns `SystemOneCallFailure { ok: false, cause: 'unreachable' | 'model-cold', detail, notFound: false, skipped: <guard cause> }`, and the client factory is never called, so no POST is sent.
  - If there is no guard, the code path is unchanged. `noteUnguarded()` logs one `info` line per `DecisionCaller` instance the first time a system-one dispatch is built.
  - New helpers: `guardedDecide` (admit, then send, then settle in `finally`), `skippedFailure`, `settlementOf`, `isAbortError`.
- [model-call.ts](file:///D:/projects/PtahCode/.claude-worktrees/auto-lane-routing/libs/backend/lane-routing/src/lib/pipeline/model-call.ts)
  - A failure with `skipped` set returns `emptyOutcome(result.cause, 'guard:' + skipped)`: `sent: false`, empty `offered`, `requestReason` `guard:<cause>` (:225-227).
  - A skipped call makes no `measure` call: no rate sample and no input-token log (:212). The rate-store reservation is still released by the existing `finally` blocks.

## Tests

- `decision-caller.spec.ts`: new `describe('DecisionCaller with a decision guard (CE-W2, D34)')`. Its `FakeGuard` extends `PassThroughDecisionGuard`, records each `admit`, and reuses the fixture's `settlements`.
  - 5 skip causes (it.each): typed failure, `cause` mapping, `skipped` set, 0 client builds (0 POST), 0 settles.
  - Budget-path send: admit request (warm 3000, coldMs undefined, signal); 1 client with `timeoutMs` 2500 (guard budget) and `coldTimeoutMs` undefined; settled `succeeded` once.
  - Non-budget send with a `loads: true` ticket: admit gets `coldMs = defaults.coldTimeoutMs`; client `timeoutMs` 60000 and `coldTimeoutMs` undefined; `succeeded` once.
  - Client failures (it.each): `provider-error`, `bad-output`, `unreachable` -> `failed`; `timeout` -> `aborted`; each settles once.
  - Route signal aborted during the request -> `aborted` once.
  - Thrown error in the request -> rejects, settled `failed` once. Thrown `AbortError` with an aborted signal -> `aborted` once. Client factory that throws -> settled once.
  - Reused dispatch: 2 requests -> 2 admits and 2 settles, one per ticket.
  - Guard absent: non-budget client options equal `systemOneClientOptions(target)` (today), budget path unchanged, 1 `info` line over two dispatches, 0 `warn`.
- `model-call.spec.ts`: a `skipped: 'backoff'` failure -> `sent: false`, `requestCause: 'model-cold'`, `requestReason: 'guard:backoff'`, empty `offered`, no rate sample, no debug token log, target released. A `skipped: 'unreachable'` failure -> `requestCause: 'unreachable'`, `guard:unreachable`.
- All existing tests in both specs pass, unchanged.

## Verification

1. `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath .../decision-caller.spec.ts .../model-call.spec.ts`
   ```
   PASS lane-routing libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts
   PASS lane-routing libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts
   Test Suites: 2 passed, 2 total
   Tests:       46 passed, 46 total
   ```
2. `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.lib.json`: no output, exit 0. No errors were reported in the other lane's files.
3. `npx eslint` on the four files: no output, exit 0.

No request was sent to Ollama or any other server. All tests use fakes (`seams.systemOne` and `FakeGuard`).

## Settle paths

All in `DecisionCaller.guardedDecide` ([decision-caller.ts:277-300](file:///D:/projects/PtahCode/.claude-worktrees/auto-lane-routing/libs/backend/lane-routing/src/lib/decision-model/decision-caller.ts#L277-L300)). There is exactly one `guard.settle` call site, at :298, in a `finally` block that wraps everything after a `send` decision.

| Path | Ticket? | Settle |
| --- | --- | --- |
| `admit` returns `skip` (:283-285) | none issued | none; returns before the `try`, and nothing is sent |
| `admit` throws (the real guard never throws) | none issued | none needed |
| send, client returns `ok` | yes | `finally` :298, outcome `succeeded` (set at :289) |
| send, client returns failure with `cause: 'timeout'`, or signal aborted | yes | `finally` :298, `aborted` |
| send, client returns any other failure | yes | `finally` :298, `failed` |
| send, factory or `decide` throws while the signal is aborted, or an `AbortError`/`TimeoutError` is thrown | yes | `catch` sets `aborted` (:291-296), rethrows; `finally` :298 |
| send, any other throw (including a synchronous factory throw) | yes | `failed` (initial value / catch), rethrows; `finally` :298 |

The `try` starts immediately after the `skip` check, with no `await` between them. `finally` runs exactly once per invocation, so every ticket is settled exactly once. Each `decide` call creates its own ticket, so a reused dispatch never settles a ticket twice. This makes D34 provable, so no reservation expiry is needed.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| The migration log line is `info`, not `warn` | `warn` (plan E2 wording) | Unchanged specs that build `DecisionCaller` without a guard assert `logger.warn` not called or an exact warn list (`decision-model-task-kind-classifier.spec.ts:130`, `route-decide.gate.spec.ts:1113-1129`). `warn` would break them before W7a. The task text says "one log line". | yes. W7b deletes the line |
| `timeout` cause -> `aborted`; a signal aborted during the request also -> `aborted`; thrown `AbortError`/`TimeoutError` -> `aborted` | timeout -> failed | Plan E2: "`cause === 'timeout'` -> `aborted`". Task: "aborted on an abort". | yes |
| Budget-path send `timeoutMs` = `min(budgetMs, floor(remainingMs()))` after the probe | use `budgetMs` as is | Plan E2: "re-capped by `remainingMs()` after the probe". The guard probes spend part of the route budget. | yes |
| Skipped outcome keeps `offered` empty | keep the fitted `offered` | `ModelRequestOutcome.offered` doc: "Empty when the request was not sent" | yes |
| No `measure` for a skipped call (no token log either) | log the estimate | Plan E2: "passes `measure` no rate sample for a skipped call". Nothing was sent, so there are no input tokens to log. | yes |
| Unguarded note is logged once per instance, at the first system-one `dispatchFor` | once per process; at construction | Plan E2: "one warn per instance"; structured/unset callers never reach the system-one path | yes |

## Not done

- Plan table row "three DecisionCallers sharing one real guard, shared backoff" (AC7) is not added. It needs a real `DecisionGuard` with a fake fetch, which goes past the batch test list. It suits E3/W4, where the guard is registered and shared.
- `onProviderSubmit` in `callSystemOne` still fires before `decide`, so it also fires for a call the guard then skips. That was out of scope for this batch. W4 may want to move the admit ahead of the submit hook.
- The skip at `route-decide.service.ts:468` is unchanged, as required. DI registration (E3) and the required `guard` (E7b) are not part of this batch.
