# B1b: a failed history load must not block a send

Read `context.md`, `lane-rules.md`, `b1-report.md`. Follow `lane-rules.md`.

Fault: B1 changed a send-first open of a stored session from `resume` to `load`, so that the old
transcript exists when a turn runs. A failed or slow `session/load` now rejects the send. On `main`
the send used `resume` and could succeed.

Required behavior (`provider-session-pool.ts`, `provider-live-history.ts`):
1. Only the Antigravity profile (Antigravity CLI and Gemini API) uses `load` on a send-first open.
   Copilot and every other profile keep the attach method that they have on `main`.
2. Send-first `load` has its own limit of 20 s. On failure or on this limit, close that process, wait
   for its cleanup, and open ONE time with `resume`, `onFailure: 'error'`. The prompt is sent once
   only, after the open succeeds. Never retry after a prompt was sent.
3. No fallback for: caller cancellation, pool disposal, authentication failure, a changed key
   revision or connection, or a missing CLI. These reject as on `main`.
4. An entry opened by the fallback has no old transcript. While its turn runs, `acquireForHistory`
   returns the recorded turns with the gap marker first. While it is idle, `acquireForHistory`
   reopens with `load`, as on `main`. Log the fallback once, without paths or content.
5. Each open mints, revokes and records its own credential, slot and pid. The failed open leaves none.
6. `ProviderSessionHistoryPort.read` keeps its contract. No new event type.

Failing-first specs in `provider-session-pool.spec.ts`: load fails then resume succeeds and the
prompt is sent once; the 20 s limit; no fallback for each case in 3; Copilot uses `resume`; history
of a fallback entry while running and while idle; credential, slot and pid cleanup.
Report: `b1b-report.md`.

## Second part: totals of a reopened session

`provider-session-history-port.ts` returns `stats: null` for every provider except Pi. Connect the
reader that B2 exported (`readProviderSessionStats`, see "Coordinator handoff" in `b2-report.md`).
1. Call it after the history is acquired, with the Ptah session id. Pass the usage sink through the
   port dependencies from the composition that builds the port. Reuse the sink that the chat uses.
2. Apply it only to the profiles whose usage B2 changed (Antigravity CLI and Gemini API). Pi and
   Copilot results do not change.
3. A failed or slow stats read must not fail or delay the transcript by more than 2 s: return
   `stats: null`. Observe `signal`.
4. Specs: stats returned, no stored data, failed read, slow read, abort, Pi and Copilot unchanged.

Extra write set: `provider-session-history-port.ts` and spec, and the composition file that builds it
(`apps/ptah-electron/src/di/provider-session-composition.ts`) and spec. If the `platform-cli` or
`cli-engine` libraries build the same port, keep them compiling.
