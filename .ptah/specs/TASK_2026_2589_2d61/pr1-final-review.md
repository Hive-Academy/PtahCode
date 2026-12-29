# PR 2003 final review — `TASK_2026_2589_2d61`

Reviewed HEAD: `ecb1055b6ee59f22d83856062ab29c296bc65d32`.
Delta: `git diff 80af2a7518 HEAD^1 -- libs`. `git show --cc HEAD` shows no conflict hunks.
Read-only; no tests or builds run. Lane test claims are not verified here.

## Verdict: APPROVED

0 Blocking, 0 Serious, 1 Moderate, 3 Minor. Score 8/10: the listed findings are closed; what
remains is reachable only with `remoteEngine` (dormant) or in an unconnected client.

## Findings closed

| Finding | State | Evidence |
| --- | --- | --- |
| S1 quarantine unreported | Closed | `serve.ts:387-401` wires `onError`; `SessionLogQuarantinedError` names the session and cause code. Socket errors reach the same sink. |
| M1 retryable attach disables auto-attach | Closed (see m-1) | `chat-connection.ts:1749` keeps `wantAutoAttach` for retryable codes. |
| M2 silent live replay stop | Closed | `work-watch.ts` `stop(error)` logs name and code through `deps.log`. |
| m1 ledger failures unreported | Closed | `logError` logs a fixed message and code. |
| Bot Major: second `serve` ran recovery | Closed | `EngineAdmission.open` takes `worker.lock` with `timeoutMs: 0` before the journal opens (see M-1 for the release order). |

## Checks on the changes

- Lock release: failed `open`, `admission.close()` (also when a signal or registry close fails),
  failed `WorkerService.start`, and the outer catch in `serve.ts` all release it. `close` is
  idempotent. A crash frees it: the lock is an abstract socket (Linux) or a named pipe (Windows).
- macOS: the mechanism throws `Worker file locks need Linux or Windows`, as it already does for
  token and workspace writes. Readiness already fails a non-Linux worker.
- Without `remoteEngine`, `EngineAdmission` is never opened, so no lock is taken.
- `onError` logs only error name, code and session id, never message, cause or path. It only
  writes to stderr and has no path that throws.
- No retry loop: a retry needs a new reconnect or gap event.
- Dormant state: `dispatch.ts` is the only production caller of `serveCommand` and passes no
  `remoteEngine`; no production code constructs `ChatConnection` or passes `protocolRange`.

## Moderate

### M-1. The directory lock is released before the session logs are closed

- File: `libs/backend/worker-runtime/src/lib/worker-service.ts:271-284`;
  `engine-admission.ts` `shutdown()`.
- Scenario (`remoteEngine` only): `WorkerService.shutdown` calls `admission.close()`, which frees
  `worker.lock`, and only then closes the writers and logs, releases driver locks and removes the
  endpoint record. The port is already closed. A replacement worker can take the lock in that
  window, open the same logs while the old process still flushes, and its endpoint record can be
  removed by the old process.
- Fix: release the lock as the last step of `WorkerService.shutdown` (in a `finally`), not inside
  `admission.close()` when a service owns the admission.

## Minor

- m-1. `chat-connection.ts:1698,1749`: after a retryable failure of a gap re-attach,
  `gapReattachFrom` stays set and the view stays detached, so later frames are ignored. Nothing
  retries until a reconnect, and `onError` does not say the error is retryable. Fix: schedule one
  bounded retry, or tell the caller to attach again.
- m-2. `dispatch.spec.ts:290` proves only that the dispatcher passes no `remoteEngine`. The range
  test proves only the worker side. Neither fails if a new caller sets `remoteEngine` or a client
  raises `protocolRange`; "no production caller" rests on a search. Fix: add a source-scan guard,
  or state the limit with the test.
- m-3. `createWorkWatch` does not close the admission if a step after `EngineAdmission.open`
  throws, so the lock stays until process exit. Fix: wrap those steps and close on error.
