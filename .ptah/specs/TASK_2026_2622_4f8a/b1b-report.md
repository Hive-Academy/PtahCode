# Batch B1b

## Files changed

- `libs/backend/rpc-handlers/src/lib/chat/provider-session-host/` — `provider-session-pool.ts`, `provider-session-pool.spec.ts`, `provider-live-history.ts`, `provider-session-history-port.ts`, `provider-session-history-port.spec.ts`
- `apps/ptah-electron/src/di/` — `provider-session-composition.ts`, `provider-session-composition.spec.ts`
- `.ptah/specs/TASK_2026_2622_4f8a/b1b-report.md`

## Part 1 — Send-first open

1. A stored Antigravity thread with load support tries load on a cold send. This covers Antigravity CLI and Gemini API. Copilot and other profiles request resume. A fresh conversation still opens without attach.
2. A 20-second timer covers the runtime open for the speculative load. The pool aborts that attempt at the deadline, requests process cleanup via `waitForProcessExit`, awaits a reported process exit and closes any late session before retry. One independent open requests resume of the same native id with `onFailure: 'error'`. Prompt dispatch stays outside the retry path.
3. Admission, build and CLI detection failures bypass retry. Cancellation, disposal, authentication errors, missing binaries and stale connection or key checks prevent fallback. Timeout cancellation from the pool itself permits resume. A concurrent authentication rejection takes priority.
4. While a resumed entry lacks native replay, running reads show the existing `provider-history-gap:<sessionId>` message with text `… [Provider history truncated]` before recorded turns. Idle reads close and reload the entry. The fallback logs one fixed warning without identifiers, paths, payloads or exception text.
5. Each attempt uses the existing tracked open with its own credential subject, slot and PID ledger row. The tests exercise delayed exit, delayed close, revocation, capacity and failed resume.
6. History keeps the same events and stats contract. The marker uses the existing three rows.

## Part 2 — Reopened totals

1. After pool acquisition, the history port calls B2's `readProviderSessionStats` with the Ptah session id and Electron's `PLATFORM_TOKENS.SESSION_USAGE_SINK`. Hosts without usage dependencies can still construct the port.
2. Only Antigravity CLI and Gemini API on the Antigravity profile read totals. Gemini API uses API-key billing, consistent with the required key in `provider-session-open-request.ts:392–447`. Pi retains local journal results and Copilot keeps null totals.
3. Missing data, read failure or a two-second deadline yields null stats with the acquired events. Caller cancellation interrupts the wait and propagates the signal reason.
4. Specs exercise both connections, empty and failed reads, timeout, abort, Pi and Copilot, and Electron sink wiring.

## Verification

Focused logs are under `.ptah/tmp/b1b-*.log`. Jest ran via `node scripts/verify.mjs --exec` with each project's Jest config, `--runInBand --coverage=false --runTestsByPath`.

- Failing first — `red0` had 12 failures in the pool and port specs. `red1` failed the Electron sink assertion. A follow-up race test in `auth` failed when authentication rejection during deadline cleanup incorrectly retried.
- Two failing cases in `api` confirmed that the generic Gemini authentication errors also needed to bypass fallback.
- Final Jest runs — `final0` passed all 190 tests in all nine provider-session-host suites. Node warned about ES module loading for the Jest config before Jest ran successfully. `final1` passed all 46 tests in the Electron composition suite.
- Scoped Ptah diagnostics found no errors in the seven requested files. The tool reported 18,617 external sibling diagnostics, including missing `Thenable` declarations in agent-generation. Direct project TypeScript results are listed separately below.
- `npx tsc --noEmit --project` exited 0 for `libs/backend/rpc-handlers/tsconfig.lib.json`, `libs/backend/rpc-handlers/tsconfig.spec.json`, `apps/ptah-electron/tsconfig.app.json` and `apps/ptah-electron/tsconfig.spec.json` (logs `lib`, `spec`, `app`, `espec`). No errors surfaced from the parallel analytics work in these checks.
- Prettier formatted the seven TypeScript files. `npx eslint` on those files exited 0 with two max-lines warnings in the pool and Electron composition (`lint`).

## Open risks

- The 20-second budget starts at the runtime open, after request construction and slot admission. Cleanup and the separate resume can take additional time. A runtime that never settles after abort or never reports exit can hold the retry. The ACP runtime aborts its child and supports waiting for teardown in `acp-provider-session-runtime.ts:201–228`.
- ACP can negotiate the other attach method if the requested one is unavailable. Some authentication failures surface under generic codes. The guard recognizes the runtime's fixed messages from `acp-session-runtime.ts:1135–1138,1206–1208,1319–1322,1714–1719,1743–1747`. If these messages change, the guard and specs should change with them.
- The two-second bound stops the port waiting. The sink exposes no cancellation signal, so an outstanding read can finish later under B2's own timeout. Saved usage gives partial coverage and cannot restore live context fill.
- Tests used fake sessions, recorded replay and Electron DI. No live provider process, Electron window or user database was used.
