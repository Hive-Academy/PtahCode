# F1 decision guard

## Construction sites

Line numbers refer to the requested search before editing. Paths in this table are relative to `libs/backend/`.

| File | Matching lines | How the guard reaches the caller |
| --- | --- | --- |
| lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.ts | 13, 28, 29 | Required dependency in the constructor or forwarded dependency object. |
| lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts | 50 | Pass-through guard. |
| lane-routing/src/lib/scope/scope-check.service.ts | 4, 79, 83 | Required dependency in the constructor or forwarded dependency object. |
| lane-routing/src/lib/scope/scope-check.service.spec.ts | 67 | Pass-through by default, real guard with fake fetch for residency cases. |
| lane-routing/src/lib/di/register.ts | 29, 96, 123, 211, 290, 333, 359 | All five factories resolve the shared DI guard. |
| lane-routing/src/lib/di/register.spec.ts | 13, 24, 30 | The mock records the typed dependencies from DI. |
| lane-routing/src/lib/route-decide.service.ts | 31, 123, 160 | Required dependency in the constructor or forwarded dependency object. |
| lane-routing/src/lib/route-decide.reminder-roster.spec.ts | 21 | Pass-through guard. |
| lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts | 25 | Pass-through guard. |
| lane-routing/src/lib/route-decide.preflight.spec.ts | 104 | Pass-through guard. |
| lane-routing/src/lib/route-decide.gate.spec.ts | 242, 1649, 1704, 1959 | Pass-through by default, real guard with fake fetch for residency cases. |
| lane-routing/src/lib/pipeline/route-off-golden.spec.ts | 280 | Pass-through guard. |
| lane-routing/src/lib/pipeline/model-call.spec.ts | 615 | Pass-through guard. |
| lane-routing/src/lib/decision-model/decision-caller.ts | 31, 52 | Required dependency in the constructor or forwarded dependency object. |
| lane-routing/src/lib/decision-model/decision-caller.spec.ts | 29, 100, 145, 162, 287, 486 | Pass-through, recording, or real guard with fake transport. |
| lane-routing/src/lib/child-session/child-setting-router.service.ts | 41 | Required fourth argument forwarded to DecisionCaller. |
| lane-routing/src/lib/child-session/child-setting-router.service.spec.ts | 61 | Pass-through guard. |
| vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.spec.ts | 505 | Real guard with fake fetch. |

## Changes

All System One sends require admission. The route service delegates residency checks to the shared guard and propagates model-cold. The classifier and scope service already accept DecisionCallerDependencies. RouteDecideDependencies inherits its guard requirement. Child routing retains the existing DI argument order.

Changed files

- `libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts`
- `libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.service.ts`
- `libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts`
- `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts`
- `libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts`
- `libs/backend/lane-routing/src/lib/decision-model/__fixtures__/pass-through-guard.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-caller.ts`
- `libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts`
- `libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts`
- `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.spec.ts`
- `.ptah/specs/TASK_2026_2354_d7a8/fix-F1-report.md`

## Changed tests

- The timeout override test now checks the remaining 19750 ms after admission even with a 25000 ms call cap. A separate dispatch retains the 20000 ms configured ceiling when 25000 ms remains.
- DecisionCaller replaces the guardless-send and migration-log case with cold local and remote Ollama cases. Each exercises both dispatch modes with a saved 15000 ms timeout. A separate negative type test constructs a caller with only config and logger.
- Gate residency tests exercise the shared guard for warm and cold responses, malformed responses, rejection, HTTP error, timeout and custom loopback endpoints. The failure cases check the guard's diagnostics. The deleted private probe owned the former HTTP body cancellation assertion.
- Other changed specs supply a guard to their existing fixtures. The external unset-selection test uses the public DecisionGuard with a fake fetch.

## Verification

Jest passed all 223 tests in the ten changed lane-routing specs. Lane-routing library and spec typechecks both exited 0.

The vscode-lm-tools library typecheck exited 0. ESLint exited 0 across all 15 changed TypeScript files, with zero errors and one max-lines warning in route-decide.service.ts (729 counted lines, limit 700).

Encoding check output follows. The sole removed non-ASCII source line was the title of the replaced guardless test. The terminal replacement character in that title is represented below as U+FFFD.

```text
libs/backend/lane-routing/src/lib/task-kind/decision-model-task-kind-classifier.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/scope/scope-check.service.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.service.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.reminder-roster.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.rank-for-spawn.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.preflight.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/pipeline/route-off-golden.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/pipeline/model-call.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/decision-model/__fixtures__/pass-through-guard.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/decision-model/decision-caller.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/decision-model/decision-caller.spec.ts head non-ascii lines 1 missing now 1 new non-ascii lines 0
  MISSING: it('without a guard keeps today[U+FFFD]s path and logs once per caller', async () => {
libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/lane-routing/src/lib/child-session/child-setting-router.service.spec.ts head non-ascii lines 0 missing now 0 new non-ascii lines 0
libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/route-tool-handlers.spec.ts head non-ascii lines 1 missing now 0 new non-ascii lines 0
.ptah/specs/TASK_2026_2354_d7a8/fix-F1-report.md head non-ascii lines 0 missing now 0 new non-ascii lines 0
```

## Decisions

The external spec uses the public guard constructor with fake I/O because the pass-through fixture is private to lane-routing. This choice is confined to the test.

## Not done

No live server requests, builds, Nx commands or full test suites. Ptah tools and skill discovery were unavailable. Used native rg and PowerShell reads.
