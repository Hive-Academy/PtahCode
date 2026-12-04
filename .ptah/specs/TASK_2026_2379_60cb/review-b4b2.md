# Review B4b part 2 + lane-routing I6 (TASK_2026_2379_60cb)

Verdict: APPROVE (no blocking or serious findings; 3 moderate follow-ups).

## Checks run (focused, scoped)
- `tsc --noEmit` on `platform-cli/tsconfig.spec.json` and `vscode-lm-tools/tsconfig.lib.json`: clean.
- platform-cli, whole project jest with modified config: 22 suites / 319 tests pass (incl. new `spawn-routing-compat.spec.ts`).
- vscode-lm-tools: all 10 changed specs: 1063 pass.
- lane-routing `route-decide.rank-for-spawn.spec.ts`: 31 pass.
- cli-engine, whole project: 30/31 suites pass. `session-store-migration.spec.ts` failed to run in the full run, then passed alone (3/3). It is unrelated to the diff (the diff only touches `harness-boot.spec.ts` and one jest option), so I treat it as a load-related flake; CI should confirm.

## Judged points
1. Dispatchers: both call `resolveSpawnRoute` inside the dedupe attempt with the same deps shape (http `protocol-dispatcher.ts:1425-1436`, stdio `agent-tool.dispatcher.ts:486-495`). `SpawnRouteRefusal` is thrown before `beginSpawn` and mapped to a tool error (http :1577, stdio :652). `spawnRouteContext.run` wraps the whole pipeline (limit-model preview, gate, execute), so namespace execution and `spawnLimitModel` see trusted facts. `routingBypass` is attached only when `status === 'running'`. `requestModel` comes from `spawnLimitModel` (the effective model) only when pinned (`resolver:177`). `pinReason` is not logged anywhere. It appears only in the caller's own `routingBypass` result. The namespace builder now drops caller-supplied `routingSource` and `routeFacts`; only context-matched facts are trusted (`agent-namespace.builder.ts:226`).
2. Off mode: http `policy==='off'` makes `rank` return NO_RANKING without calling the ranker. Stdio off is an early branch returning `native-fallback` or the pin. Stdio unpinned and unrouted never throws (resolver stdio branches, the `native-fallback` at the end).
3. I6 (`phase-pool.ts` `scoreSiblingPool`, `route-decide.service.ts:338-348`): the sibling must be promotable, in a different known pool (`poolSubstitutionReason` is undefined if either pool is unknown or both are the same), and `confirmed-room` or `unknown`. Near-limit and at-limit are skipped. The score is recomputed with `score()`. A same-pool candidate gives no alternative. `requestModel` absent gives the old path (`pinnedModel` undefined). The input is validated by `RequestModelSchema`.
4. Test config: the platform-cli `moduleNameMapper` and `transformIgnorePatterns` are additive. `tsconfig.spec.json` switching to commonjs/node10 plus `allowJs` did not break any existing platform-cli spec or tsc. The cli-engine `transformIgnorePatterns` change only transforms `marked`.
5. Tests: the `describe.each(http, stdio)` by `it.each(off, advise, enforce)` I6 matrix and the enforce tests (nested caller, refusal before admission) are meaningful. The dogfood-33 stdio resolver path is exercised via `stdio-mcp-server`, dispatcher and compat specs.

## Findings
| # | Severity | File:line | Finding | Fix |
|---|----------|-----------|---------|-----|
| 1 | Moderate | `protocol-dispatcher.ts:1510`, `agent-tool.dispatcher.ts:547` | When `admitAndRaceSpawn` returns the early `starting` reply, `routingBypass` is not in the reply, and the later `running` result is never delivered to the caller. In a slow-start case the bypass record (`pinHeld`, `pinReason`, alternative) is silently dropped. | Include `routingBypass` in the early-reply builder (it is known before start), or log a bounded audit line (never `pinReason`) when the bypass is not delivered. |
| 2 | Moderate | `spawn-route-resolver.ts:262-290` (part 1 logic, seen through the new dispatcher use) | Under `enforce`, route plus a different named lane (`route-plus-pin`) starts without a `pinReason`. It is flagged `pinOverride`, but the `policy-unjustified-pin` check applies only to the no-route branch. A caller with any valid route can override the lane. | Decide whether the override should also require `pinReason` under enforce. Record the decision in the plan if the current behavior is intended. |
| 3 | Moderate | `resolver.ts` `audit`, `SpawnRouteRefusal.audit` | `audit` (policy, intent, laneSelectedBy) is built but never logged by either dispatcher. Refusals and fallbacks are therefore unobservable. | Log `audit` at debug or info in both dispatchers (it contains no `pinReason`). |
| 4 | Minor | `agent-spawn-limit-gate.ts`, `protocol-dispatcher.ts:1480` | In `off` mode the gate now uses the effective model (`spawnLimitModel`), not `spawnArgs.model`. This is intended by I6 ("either transport"), but it is a small deviation from "off = today exactly". | State it in the plan or tool description. |
| 5 | Minor | `agent-tool.dispatcher.ts:550` | `gate === undefined` now also fails the ticket on any pre-gate error (a good leak fix). `gate` is a closure variable shared across dedupe attempts, so a stale non-undefined `gate` from an earlier attempt can skip `failSpawn`. | Use an attempt-local `let gate`. |
| 6 | Minor | `cli-engine` full run | `session-store-migration.spec.ts` flaked once under the full-project run. | Watch it in CI. |

## Residual uncertainty
I did not run the electron `container.smoke.spec.ts` or the snapshot spec outside the vscode-lm-tools set. I did not exercise real limit snapshots for I6, only the spec fixtures.

## Orchestrator resolution

- Finding 1 (routingBypass lost on slow start): fixed in both dispatchers; tests "includes the
  HTTP/stdio routing bypass in the admitted slow-start reply" (`b4b2-fix-report.md`).
- Finding 5 (shared stdio gate): fixed, gate is attempt-local; test "fails the second admitted
  ticket when a deduped retry throws before its gate".
- Finding 2: intended. plan-part-A §1: enforce "requires a route from `ptah_route_decide` or a
  `pinReason`"; a valid route satisfies it.
- Finding 3: intended. The audit object is consumed by F in B5 (plan-part-A §3, R4).
- Finding 4: accepted. I6 requires the gate to check the effective model in every mode.
- Finding 6 (cli-engine `session-store-migration.spec.ts` flake): watch in CI.
