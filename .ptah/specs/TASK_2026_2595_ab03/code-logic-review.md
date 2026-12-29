REVISE

## Findings

### Serious — Routing can report confirmed room after an explicit sign-out

`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:376-388,416-418,672-702`

After a successful read, let the 30 s cache expire and let the next background read finish with a failure. The transient failure branch records `failingSince` and returns a stale snapshot to the flight. It leaves the cached reading marked `available`. The background caller discards that result. Every later route within the 15-minute window serves the success again, even after repeated failures.

Kimi provides a concrete case. Its owner key follows the CLI directory across sign-out (`lane-owner.resolver.ts:163-164`, `provider-owner.resolver.ts:740-748`). A parsed `cli-not-signed-in` becomes `service-unavailable` (`readers/kimi-cli-usage.source.ts:300,511-514,561`). Antigravity also maps an explicit sign-out this way (`readers/antigravity-cli-usage.source.ts:223,378-380,577`). Decision D4 accepts an undetected switch. Here the source has already reported the failure.

With low usage, a future provider reset and no exhaustion evidence, the restored status lets the window pass as current and the lane return `confirmed-room` (`libs/shared/src/lib/utils/plan-limits/window-state.ts:250-278`, `lane-state.ts:318-321,342,442-445`). Preserve stale status and the first failure time on subsequent cache hits until recovery. Invalidate the success on explicit sign-out. Test a second route after the failed flight settles.

### Moderate — A lower-level cache hit restarts the 15-minute clock

`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:416-418,632,702`

The age check uses insertion time even when the reader supplies an earlier observation time. Antigravity retains successful results for 60 s and returns their original timestamp (`readers/antigravity-cli-usage.source.ts:75,542,578-579`, `readers/fallback-usage.runner.ts:135-139`). A route at 45 s can therefore recache the initial result. With no intervening calls, a route at 15 min 20 s immediately gets that original reading because the outer entry is only 14 min 35 s old. The window classifier ages it independently, so the route can get unknown capacity when it should wait for a new reading. Use the original read or fetch time for background eligibility, falling back to insertion time only when missing.

### Moderate — Kimi can launch after disposal during directory creation (pre-existing)

`libs/backend/auth-providers/src/lib/quota/readers/kimi-cli-usage.source.ts:475-477,542-550` and `readers/fallback-usage.runner.ts:117-120,167-174,195-202,221-223`

Kimi passes only the waiter signal. If Electron disposes the service during `mkdtemp`, abort resolves the waiter and disposal stops only handles already in `liveRuns`. Once directory creation resolves, the runner checks only `runSignal`, which Kimi omitted, and starts the process after disposal. This race exists on main and also affects background refreshes. It requires a still-running host during shutdown. Give pending launches a shutdown signal and check it before spawn.

### Minor — Explicit refresh can still pin a flight

`libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:188-193,409-413,504-511`

The option contract says background is ignored with refresh. Passing both bypasses the cache but pins the flight, so aborting the sole waiter leaves the provider running. Guard pinning with `!options.refresh`. I found no current route that sets both options.

## Review coverage

- Reviewed `main...HEAD`, context and decisions. The route options reach the snapshot service through the agent namespace and lane lookup. Named Claude routes and usage directories bypass the cache. Grok keys include the session. Snapshot assembly consults the live ledger, and active exhaustion and passed resets precede ordinary freshness classification.
- Checked every reader, the Codex source chain and Claude session and idle probes. No confirmed permanently pending provider command, unhandled flight rejection, replacement or eviction leak. Credential resolution before the reader has no service-level timeout (`plan-usage.service.ts:540-541`, `plan-credential.source.ts:116`). A never-settling secret store would retain a pinned flight. I did not establish such a hang on a host. No general increase in provider launches was established.
- No shorter gate timeout found in the reviewed callers. MCP and spawn use the stage constant, pre-flight has its own 4 s path without gather, child handoff allows 30 s, chat admission RPC allows 120 s and execute-code defaults to 15 s. `routing-constants.ts:61-64,164-165,182,207-224` computes a descriptive 11,500 ms overall budget versus the enforced 11,000 ms gate. The same 500 ms gap existed on main. The 250 ms return reserve leaves 5,750 ms after a full gather, before other overhead. The comment promising 6 s overstates usable time. No runtime consumer of the overall constant was found.
- Focused Jest passed 407 tests in nine suites covering plan usage, accounts, rejections, lane lookup, MCP routing and compaction, route namespace, gate and spawn ranking. Findings are based on code paths. I did not reproduce shutdown timing or provider sign-outs live.
