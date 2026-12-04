# Review B5c (TASK_2026_2379_60cb)

Verdict: APPROVE (no blockers, no majors; two minors to consider).

Scope: the 20 uncommitted files in the worktree, read in full for the logic paths (service, handler, formatter, lane-state, DI). I re-ran three Jest suites. routing-evidence.service.spec passed (9), routing-evidence-rpc.handlers.spec passed (14) and agent-limit.formatter.spec passed (68). I also ran mcp-response-formatter.spec with agent-spawn-limit-gate.spec, which passed (202 tests).

## Findings

| # | Severity | File:line | Evidence | Suggested fix |
| --- | --- | --- | --- | --- |
| 1 | minor | rpc-handlers/.../routing-evidence-rpc.handlers.ts `readPools` (about line 86-103) | `lookup.lookup(candidates)` runs before `service.read`, so the evidence RPC waits for the slowest lane. The per-lane deadline is 3 s, or 12 s for Codex and Antigravity (lane-limit-lookup.service.ts header). The report calls the quota evidence "bounded", but the RPC has no overall deadline of its own. A cold Antigravity read delays the whole evidence page by up to 12 s. A lookup failure degrades correctly: it returns undefined and the pools are omitted. | Run `readPools` in parallel with the service read, or pass a shorter `deadlineMs` or `AbortSignal`. If the 12 s wait is acceptable, document it in the handler. |
| 2 | minor | shared/.../rpc-routing-evidence.types.ts (`pools?`) | `pools` is omitted in three cases: a single pool, a lookup status other than `ok`, and a failed or timed-out lookup. A consumer cannot tell "single pool" from "pool data unavailable". This is acceptable for I8 ("single-pool omission"). | Add a one-line DTO comment saying that absence means "not multi-pool or not known". |

## Checks requested

- **Bypass read timeout** (routing-evidence.service.ts `readBypass`):
  - The timer is cleared in `finally` on all paths: resolve, reject, timeout and a synchronous throw.
  - `Promise.race` subscribes to the reader promise, so a later rejection after a timeout is handled and cannot become an unhandled rejection.
  - A timeout logs `{errorName: 'Timeout'}` and a rejection logs only `loggableErrorName`, so no secret or path leaks. Both return `null` and keep the catalog and outcome funnel. Nothing can throw into the RPC.
  - The spec covers all three paths: no reader, rejection, and a fake-timer timeout at 2 s.
- **Per-pool classification** (lane-state.ts, `poolEvidence` in the handler):
  - The `poolAlternatives` keys come from `Object.entries(MODEL_POOLS[providerId])`. `modelPoolKeys` is `Object.keys(providerPools(providerId))`, so the pool set is unchanged.
  - `classifyLaneState` still returns the worst pool for the top-level state, reasons and windows. The existing callers are unchanged and the lane-state specs pass.
  - Each pool's reset comes from its own blocking window, or from the highest-used current window of that same pool. There is no cross-pool pairing.
  - A `used` value with no percent never sets `current`, so the window stays undefined and the result is `usedPercent: null, resetAt: null`. That is safe.
- **Formatter regression**:
  - A single pool, or no `poolAlternatives`, still takes the original path: `[formatLimitColumnBase + source]`. The existing verbatim and pinned specs pass.
  - A multi-pool lane now shows one roster row per pool, labelled `label: state (resets)`. `formatLimitColumn` joins the same lines with ` · `, so spawn-block text stays a single string.
  - Grouped alternatives are now per pool, each with its own `effectiveLaneState`.
- **Encoding and line endings**:
  - The separator bytes are `C2 B7` (U+00B7), correct UTF-8. The only `?` characters in the changed formatter and spec lines are ternaries and regex syntax. No U+FFFD or double-encoded sequences were found.
  - All 20 changed files are 100% CRLF: line count equals CR count in every file. The HEAD files were CRLF, so the endings are preserved.
  - The `git diff` CRLF warnings are only git's autocrlf notice.
- **Electron DI** (`expected-resolvable.ts`, `routing-bypass-composition.ts`, register.ts):
  - `ROUTING_BYPASS_READER` is registered only when `registerRoutingBypassServices` returns true (SQLite present). `optional()` checks `isRegistered` before resolving, so a missing reader gives `bypass: null`.
  - `instanceCachingFactory` resolves the reader on the first RPC resolve. That is after phase 2 composition, so ordering is fine.
  - `RoutingEvidenceRpcHandlers` and `ROUTING_EVIDENCE_SERVICE` are added to the expected-resolvable inventory and the rpc-surface spec.
- **Tests against the claimed criteria**: every claimed criterion has a named test in the report. The end-to-end saturation test uses a real recorder and SQLite.

## R2-8 check (no silent audit loss)

PASS.

- `RoutingBypassReader.readBypass` merges `recorder.status()` into the DTO. The result carries `degraded` and `droppedCount`, and the evidence service passes it through unchanged.
- routing-bypass.types.ts now documents the saturation semantics on the DTO fields: "Queue saturation degrades the process-lifetime audit without dropping events" and "Saturation alone leaves this at zero". This matches the required `degraded: true, droppedCount: 0`.
- The RPC spec checks the sticky flag with zero losses before and after the drain, and the increment on an invalid write.

## R2-9 check (verify scope)

PASS, with caveats. The report shows tsc on platform-cli and cli-engine (lib and spec, exit 0) and Jest on `spawn-routing-compat.spec` and `harness-boot.spec`. Electron and the webview app typecheck passed.

- The DTO is not newly rendered: only fixtures gained `bypass: null`. No renderer feature was added, so no template typecheck or screenshot is needed. A required field on `AgentGetRoutingEvidenceResult` could break any other construction site. The webview app tsc passed, which covers the app, but CI should confirm there are no other fixtures or mocks.
- The chat and e2e-harness spec typechecks exit 2 on diagnostics the report calls pre-existing. I did not verify that claim against `main`.
- mcp-response-formatter.spec OOM'd in the lane's first run. I re-ran it with a 4 GB heap and it passes.

## Orchestrator resolution

- Verdict APPROVE accepted; no blocker or major findings.
- Minor "ambiguous missing `pools`": fixed. A doc comment on `AgentRoutingEvidenceLane.pools`
  states that absence covers both a single-pool lane and a failed or timed-out quota lookup.
- Minor "quota lookup can take up to 12 s on a cold lane": accepted as a follow-up and listed in
  the PR description. Each lane is bounded by its own deadline; the RPC is not unbounded.
- R2-9 caveat (chat and webview-e2e-harness spec typechecks exit 2): the B5c changes to those
  projects are one-line fixture additions; PR CI typecheck is the gate and will confirm.
