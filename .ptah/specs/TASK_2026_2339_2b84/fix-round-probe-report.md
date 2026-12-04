# Codex probe fix round

1. `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:179` rechecks closure and cancellation after executable selection. `libs/backend/codex-runtime/src/lib/codex-app-server-process.spec.ts:172` closes during a deferred lookup and asserts that spawning never occurs.
2. `apps/ptah-electron/src/di/codex-lane-composition.ts:358` injects an App Server credential probe for the canonical selected or default home with no quota request. Signed-in maps to fresh, signed-out to missing, and all unavailable stages and timeouts to unreadable. The adapter retains the empty-home detection path and its existing guard messages.
3. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:165` requires a successful quota read for quota cache coverage on a signed-in result. `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:130` verifies an exhausted quota on the retry after a failed read.
4. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:171` gives each flight a per-home sequence. Only the newest start can publish. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:262` publishes and removes the completed flight before closing the child. `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:281` and `:304` cover out-of-order read completion and refresh during teardown.
5. `apps/ptah-electron/src/di/codex-lane-composition.ts:229` passes the lane executable after validating the resolved path against the selection. `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:135` resolves the default under the probe deadline, and `:154` scopes cache and flight reuse by normalized home and executable path. `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:235` and `:260` cover explicit and default selections. Readiness still requests the default selection at `apps/ptah-electron/src/di/codex-login-composition.ts:64`.

## Decisions

- Resolve the default executable before cache lookup so readiness can reuse compatible lane answers and follow default selection changes. A separate default cache key could return an answer produced by a previous selection. The lookup consumes the same timeout budget as the App Server read. This ordering is reversible without changing the lane contract.

## Verification

All checks started after `.ptah/tmp/deps-ready` appeared. PowerShell blocked the `npx.ps1` launcher, so the logged runs used `npx.cmd --no-install`.

| Check | Result | Log under `.ptah/tmp/` |
| --- | --- | --- |
| Codex runtime focused Jest | Pass, 95 tests across both changed specs | `probe-codex-jest-rerun.log` |
| CLI agent runtime focused Jest | Pass, 95 tests in the Codex lane adapter spec | `probe-lane-jest.log` |
| Codex runtime TypeScript | Pass | `probe-codex-tsc.log` |
| CLI agent runtime TypeScript | Pass | `probe-lane-tsc.log` |
| Electron TypeScript | Pass | `probe-electron-tsc.log` |
| ESLint on six changed TypeScript files | Pass with warnings about the missing Nx project graph and the process file exceeding 700 lines | `probe-eslint.log` |
| Scoped Ptah diagnostics | Unavailable after two calls | `probe-diagnostics.log` |

The initial Codex Jest run failed to compile the new selection timer. The callback fix passed the rerun. Tail of `probe-codex-jest.log` with terminal escapes removed:

```text
TS2322: Type 'number' is not assignable to type 'Timeout'.
140  timer = setTimeout(resolve, this.timeoutMs);
TS18048: 'timer' is possibly 'undefined'.
141  timer.unref?.();
Test Suites: 1 failed, 1 passed, 2 total
Tests:       75 passed, 75 total
```

The diagnostics log ended with `TypeScript check still running after 45s. It was not cancelled — retry shortly and the completed result is served from cache.` The three focused TypeScript commands above returned exit code 0.

## Proposed Removals

- Remove `FileCodexLaneCredentialProbe` after remaining hosts supply an App Server credential probe. The compatibility default is documented and retained at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane-auth.ts:20`.
