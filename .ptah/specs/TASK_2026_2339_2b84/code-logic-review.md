# Code Logic Review — `TASK_2026_2339_2b84`

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 5/10 |
| Assessment | NEEDS_REVISION |
| Blocking issues | 2 |
| Serious, non-blocking issues | 4 |

The OpenCode route, OpenCode argv construction and Pi command follow the intended integration paths. Codex still reads CLI bearer material, and an App Server can spawn after the probe has already returned and closed. Cache and error-handling defects also affect routine retries. The official replacements and the narrow scope of the required fixes support 5/10.

## Five logic questions

1. **How does this fail silently?** One failed quota RPC suppresses subsequent attempts for the cache TTL. The lane sees signed-in with no quota and emits no quota-specific warning. See finding 3.
2. **What user action produces unexpected behaviour?** Starting a lane while a readiness read is in flight can leave the home cache with the older readiness result. See finding 4.
3. **What input produces a wrong answer?** A per-provider Pi result set containing both a definite negative and an infrastructure failure is reduced to signed-out when no candidate returns ready. See finding 6.
4. **What happens when a dependency fails?** An outstanding executable selection can resume after shutdown and start a child outside the teardown lifecycle. A synchronous Pi spawner throw rejects the entire check. See findings 1 and 6.
5. **What did the requirements leave unspecified?** A cache shared by readiness and lanes needs a policy for executable changes and explicit binary overrides. See finding 5.

## Failure modes and findings

### 1. Blocking — A slow executable lookup can spawn an App Server after timeout

- Evidence: `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:220`, `:228`, `:233`; `libs/backend/codex-runtime/src/lib/codex-app-server-process.ts:175`, `:177`, `:213`, `:651`, `:687`.
- The probe starts a process whose initializer awaits executable selection. If the 10-second deadline wins during that await, close completes with no child and memoizes its result. When selection eventually resolves, initialization continues to spawn and attach listeners. Later failure handling calls the memoized close, so the newly spawned child can retain its open stdin, listeners and subprocesses.
- Recheck closure and cancellation after executable selection, immediately before spawn. Cover this with a deferred executable lookup through the real process wrapper and assert that the spawner stays untouched after the deadline. The existing test at `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:167` only asserts that the fake close method was called.

### 2. Blocking — Active Codex auth checks still extract CLI credentials

- Evidence: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane-auth.ts:29`, `:43`, `:47`; `libs/backend/auth-providers/src/lib/providers/codex/codex-home-auth.service.ts:193`, `:218`, `:340`, `:458`, `:472`; `libs/backend/auth-providers/src/lib/providers/codex/codex-readiness.reader.ts:135`, `:145`.
- The lane freshness check still reads and inspects the bearer token from the selected CLI home's `auth.json`. Usage eligibility still depends on that token being present. The exported auth service can still form a bearer header using that token and still exposes a private default endpoint. The scoped search did not establish an active HTTP request through those header and endpoint methods. Separately, Electron readiness falls back to auth-file classification after an App Server start failure. This leaves the official-surfaces-only requirement incomplete and can make valid server-reported auth depend on the format of a local credential file.
- Move active lane and eligibility classification to the official account result, remove remaining bearer extraction and private endpoint accessors in scope, and define readiness for a failed App Server start explicitly. A filesystem watch for invalidation can use file events alone.

### 3. Non-blocking, serious — Failed quota reads are cached as successful quota coverage

- Evidence: `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:133`, `:148`, `:152`, `:279`, `:285`; `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:374`.
- A transient rate-limit RPC error yields signed-in without quota. The cache records `includedQuota: true` from the request option, so later lanes skip their quota checks for up to 30 seconds and proceed without a definitive limit decision. Preserve signed-in independently and mark quota coverage only on successful quota reads or signed-out results. The test at `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:130` checks only the first result. Add a second lane probe after a recoverable error and assert that it picks up an exhausted quota.

### 4. Non-blocking, serious — Concurrent probe completions can overwrite newer results

- Evidence: `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:133`, `:140`, `:143`, `:150`, `:157`, `:161`; `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:177`, `:206`, `:216`.
- A readiness-only flight and a later quota flight run in parallel and capture the same generation. The earlier request can receive its answer, wait in child teardown, then overwrite the later flight's cache entry when teardown completes. The identity check protects the flight pointer alone. A delayed signed-out answer can replace a later signed-in result and make the lane guard block for the cache TTL. With two signed-in answers, the overwrite can strip usable quota. Also, explicit refresh can join a compatible flight that already read account state and is closing.
- Define which overlapping flight may publish, and make refresh semantics explicit once a flight has finished reading. Test controlled completion order, a third cached read, and a refresh during teardown. The current overlap spec pins the child count only.

### 5. Non-blocking, serious — The guard probes an independently selected binary

- Evidence: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/codex/codex-app-server-lane.adapter.ts:389`, `:395`; `apps/ptah-electron/src/di/codex-lane-composition.ts:228`; `apps/ptah-electron/src/di/codex-account-probe-composition.ts:71`; `libs/backend/codex-runtime/src/lib/codex-account-probe.ts:129`.
- The adapter passes the resolved path and selection, but Electron discards them. Its probe independently resolves the current default, and a home-only cache can also return a result produced by a different executable. A failure from the default binary makes a lane with a working explicit binary proceed unchecked. A definitive result from a different version can block the selected lane. Pass the resolved executable through to the probe and scope cache/flight reuse to compatible executable selections.

### 6. Non-blocking, serious — Pi can turn incomplete checks into a negative verdict or reject outright

- Evidence: `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/pi-cli.adapter.ts:399`, `:403`, `:437`, `:448`, `:454`; `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/cli-adapter.utils.ts:400`, `:422`.
- A definite negative from one provider plus a timeout or spawn error from the user's actual provider becomes false. The implementation report explicitly chooses this boolean aggregation, but an independent provider failure leaves the user's credential state unresolved. Also, if the spawner throws synchronously, the Promise executor rejects. The adapter's uneven failure handling then skips both the environment fallback and the unknown path.
- Preserve infrastructure failures as unknown and settle each probe independently. Retain the documented exit-code mapping, and cover a mixed-result set and a rejecting spawn seam in the specs. [Pi CLI documentation](https://docs.pi.dev/latest/cli)

## Data flow and requirements

| Path | Static assessment |
| --- | --- |
| Codex catalog | The dynamic fetcher uses the App Server catalog at `libs/backend/rpc-handlers/src/lib/handlers/provider-rpc.handlers.ts:414`. The CLI model list consumes the adapter catalog at `libs/backend/rpc-handlers/src/lib/services/cli-model-list.service.ts:78`. |
| Codex account and quota | Electron selects an executable and builds a per-home profile. The probe verifies the reported home, calls `account/read` with `refreshToken: false`, optionally requests rate limits, and returns account type and plan without email. Findings 1–5 apply. |
| Codex readiness | Explicit empty home maps to unreadable home. Timeouts and home mismatches have distinct mappings. A request failure maps to unreadable auth file even when transport or RPC support is at fault. Start failures consult disk. |
| OpenCode Go | The reader uses the documented route with the Ptah-stored key. The scoped search found no old Go route in library TypeScript. [OpenCode Go documentation](https://opencode.ai/docs/console/go/) |
| OpenCode argv | `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.ts:755` builds the base argv and `:814` applies policy for each turn. The legacy yolo test counts occurrences at `libs/backend/cli-agent-runtime/src/lib/cli-agents/cli-adapters/opencode-cli.adapter.spec.ts:716`. |
| Pi | The check uses the documented command and consumes exit status without requesting credentials. Finding 6 covers failure semantics. |

## Edge cases

| Case | Handling |
| --- | --- |
| Account response includes an email | Probe projects account type and plan. The result spec covers email omission at `libs/backend/codex-runtime/src/lib/codex-account-probe.spec.ts:84`. |
| Account RPC rejects | The probe reports unavailable and retries on the next request. |
| Quota RPC rejects | Incorrect cache coverage. See finding 3. |
| Startup times out during selection | Late spawn can escape cleanup. See finding 1. |
| Distinct caller options overlap | Cache publication allows completion-order regression. See finding 4. |

## Decisions

- Reported retained bearer extraction as blocking under the explicit official-surfaces-only scope. The narrower interpretation would preserve Codex disk-based freshness and header accessors because earlier batch notes retained them. The task context identifies raw bearer fields as a proposed removal, and the review request specifically asks for remaining auth.json token use. The classification can be revised if the scope is narrowed explicitly.

## Verdict

**NEEDS_REVISION.** Resolve the late-spawn lifecycle and retained credential extraction before approval.

Static review only. No tests, builds, diagnostics, package operations, or source edits were performed. Git status confirmed the target branch and the three untracked implementation files. `git diff main --stat` includes 826 paths and substantial committed branch divergence. The review is scoped to the uncommitted provider changes identified by Git status and the five batch reports. Ptah source reads and scoped text searches supplied the file and line evidence. No host skill-loading mechanism or available-skills catalog was listed.
