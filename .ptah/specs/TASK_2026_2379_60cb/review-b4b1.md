# Code Logic Review: TASK_2026_2379_60cb B4b part 1

Verdict: **APPROVE** (no blocking or serious issues; 3 moderate, 3 minor).
Confidence: MEDIUM-HIGH. Part 2 (dispatcher wiring) is not in scope, so the "refuses before admission" claim is verified at resolver level only.

Checks run: the 7 touched/related specs (resolver, limit gate, schema, tool-description, effective-tool-list, agent and route namespace builders) pass, 424 tests and 4 snapshots. I did not run tsc or eslint (lane-routing is being edited concurrently).

## Findings

| # | Sev | File:line | Finding | Fix |
|---|-----|-----------|---------|-----|
| 1 | Moderate | `mcp-core/tool-description.builder.ts:916-920`, `agent-spawn-args.schema.ts:119` | `routingSource` is still advertised on `ptah_agent_spawn` as an input ("Source that selected this lane route") and accepted by the schema, but `resolveSpawnRoute` (`spawn-route-resolver.ts:115`) and the namespace (`agent-namespace.builder.ts:805,873`, `:685`) now drop it in every mode. A caller gets a silent no-op. | Either reword the description and schema comment to "accepted for compatibility, ignored; host derives it", or remove the field in a later breaking change. If the description changes, the snapshot hash changes, so approve that explicitly. |
| 2 | Moderate | `spawn-route-resolver.ts:157-168`, `:239` | HTTP unpinned in advise/enforce with a ranker present: a watchdog timeout, throw, or no-ranking is turned into `unavailable`, and the call then throws `Spawn ranking is unavailable.` (as HEAD did for unavailable). A transient ranker stall hard-fails every unpinned HTTP spawn. Gate-2 only exempts off and stdio. This matches the plan, but the message is generic. | Cause-specific message (timeout vs no-ranking) plus advice to pin a lane. No behavior change needed. |
| 3 | Moderate | `spawn-route-resolver.ts:158` | HTTP resume with no record, no named lane, advise/enforce, and no `rankForSpawn` (host without route services) now throws `No resume record`. HEAD returned the input unchanged because it returned early on `!rankForSpawn`. This is a regression for hosts lacking route services. | Skip the throw when `deps.route.rankForSpawn` is absent, which keeps the HEAD early-return semantics. |
| 4 | Minor | `spawn-route-resolver.ts:182-186` | `heldAlternative` returns null when the same-lane sibling is in the same pool or an unlisted pool. `held` is then undefined and `pinHeld` is false even though the ranker said `pin-held`. This is correct for "never an unlisted model" but loses the ranker's `reason`. | Optionally keep `reason` in the bypass when dropped. |
| 5 | Minor | `spawn-route-resolver.ts:289-293` | `routingBypass.pinReason` carries the raw reason to the dispatcher. The plan allows this in the bypass (shared type) but forbids logging it or sending it to runtime. Part 2 must not log it or forward it to `SpawnAgentRequest`. The resolver itself is clean (`audit` has only `hasPinReason`; `spawnArgs` is stripped). | Add a part-2 test asserting that logs and the runtime request never contain it. |
| 6 | Minor | `ptah-api-builder.service.ts:795` | `this.container?.resolve(AgentSpawnEnvironment)` is unguarded. Resolution throws if the token is unregistered, and that throw happens mid-spawn. The token is registered in `cli-agent-runtime/di/register.ts`, so this is latent only. | Wrap in try/catch and fall back to `request.model`. |

## Judged items

1. **Policy matrix: correct.**
   - `off` never calls the ranker (`rank` returns NO_RANKING at `:158`).
   - stdio off, unpinned, never throws (`:190-200`, `:239`).
   - HTTP off, unpinned or pinned, returns native-fallback or pin (`:211`).
   - `enforce` unjustified pins refuse in the resolver before any admission (`:221-227`). The resolver never sees `force`, so force cannot bypass it.
   - A real unknown-lane is preserved only when `installed === false` or no `hasSpawnLane` port exists (`:215-217`, `:198-199`). An inconclusive identity check proceeds to normal admission.
   - Unavailable ranking gives `ranking: 'unavailable'` and `pinHeld: false` (`:229-231`).
   - Route-plus-pin in `enforce` needs no `pinReason`, consistent with "route or pinReason".
2. **Raw `routingSource` discarded in `off`: required, and I accept it.**
   - HEAD resolver: with a ranker, `resolve()` always overwrote `routingSource` with `facts.source`. The client value survived only when `rankForSpawn` was absent (`return { spawnArgs: input }`).
   - The stdio dispatcher forwarded `p.routingSource` (`agent-tool.dispatcher.ts:495`), and HEAD's namespace used `routeFacts?.source ?? request.routingSource`. So HEAD honored a client claim on stdio and ranker-less hosts.
   - Dropping it is a real but small off-mode behavior change. It is required by the carry-over "client args can never produce trusted routingSource", and the namespace now emits source only from host-verified `routeFacts`. The outcome falls back to the `not-routed` default.
   - Fix the contract wording (finding 1).
3. **Watchdog: correct.**
   - The timer is cleared in `finally`.
   - Late rejection is observed (`() => fallback`).
   - Late success is ignored (`performance.now() < deadlineAtMs`).
   - The timer fires `abort()` on the identity port's signal. `readyRows` capture is guarded by `!signal.aborted`.
   - The identity port honours `signal` only after the await. Registry calls are not truly cancelled, but their results are suppressed.
4. **Dogfood cases: covered.**
   - 34: non-lane refusal (`:171-187`) keyed on executor kind, with a legacy `subagent:` / `child-session` fallback. An explicit lane override still works.
   - 14: original `routeId` and `phaseId` are preserved on override facts (`:201-208`).
   - 15: rank is called with `phaseId`, `phaseKind` and `earlierAuthors` (`:191-194`).
   - 35: installed pin with unavailable ranking starts with source `pin` and `lane-default` model and effort.
5. **I6 gate: correct.**
   - Same-owner classification goes through the shared `classifyOwnerModelLimits` (`agent-spawn-limit-gate.ts:76-80, 218`).
   - A sibling is suggested only when both pool keys resolve and differ, and the sibling is `confirmed-room` (`:214-224`). An unlisted model gives no pool key and no suggestion.
   - The sibling retry text precedes the other-lane alternatives.
   - Resolver-level production of a same-lane sibling depends on the documented lane-routing gap. That gap is not counted as a finding.
6. **Snapshot:** only the three `ptah_agent_spawn` hashes changed (`85ee227e59ef35f0` to `373e875bf4f6ec99`). This is correct.

## Five logic questions (brief)

- **Silent failure:** `routingSource` is dropped without notice (finding 1). Policy read failure falls back to advise with a fixed log string (`:121`, `ptah-api-builder.service.ts:925-930`). That is acceptable and does not leak the exception.
- **Unexpected user action:** a route with a pin to a different lane in `enforce` starts without `pinReason` (by design).
- **Wrong answer from input:** none found. Route facts must match routeId, phaseId and lane (`agent-namespace.builder.ts:225-229, 595`).
- **Dependency failure:** ranker, registry or list timeout and throw degrade to unavailable. HTTP unpinned throws (finding 2).
- **Missing:** a cause-specific unavailable message, and part 2's dispatcher handling of typed refusals and bypass.
