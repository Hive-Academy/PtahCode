# Fix round FA report (findings 1, 2, 6, 7)

Base paths: `libs/backend/vscode-lm-tools/src/lib/code-execution` (VLT), `libs/backend/lane-routing/src/lib/pipeline` (LR).

## Finding 1 (pool-aware spawn gate) - clean pool-aware fix, no fallback
- `VLT/namespace-builders/agent-limit-evidence.ts` `laneEvidence`: a model-scoped row (`row.model` maps to a pool via `modelPoolKeyForModel`) with no `poolAlternatives` now filters outcomes/stops with `inPool` and returns `pools[poolKey]`; `lane` is that pool verdict.
- `VLT/mcp-core/agent-spawn-limit-gate.ts` `scopedToModel` (new, used by `spawnGateVerdict`): the model-reclassified state keeps `poolKey`/`label`, so `evidenceVerdict` (agent-limit.state.ts, unchanged) reads `evidence.pools[poolKey]` instead of the worst-pool lane verdict.
- Tests: `agent-spawn-limit-gate.spec.ts` "F1: a failure in the claude-gpt pool does not block a gemini-model spawn" and "F1: the same failure still blocks a spawn on the failed pool"; `agent-namespace.limits.spec.ts` "FA F1: a model-scoped row reads only its own pool for the verdict".
- Refusal text: unchanged; the retry hint now agrees with the gate (see 6b).

## Finding 2 (router keeps pool at-limit)
- `VLT/namespace-builders/route-namespace.builder.ts` `poolState` (new) + `modelLimits.pools[].state`: now `effectiveLaneState({...entry, state: pool-tagged state})`, so per-pool local evidence is included.
- `LR/phase-pool.ts` `poolStateOf`: uses `modelLimits.pools` entry for the model's pool before falling back to re-classification. `laneForModel` and the `neutral` copy in `scoreModelPool` now keep `facts.limitState` in sync with `limitState`.
- Tests: `route-namespace.builder.spec.ts` "FA F2: a pool with an error-derived recent-failure verdict reaches the router as at-limit"; `recent-limit.spec.ts` "laneForModel keeps a pool at-limit from local evidence ... reads the adapter pool state ... and syncs facts".

## Finding 6 (refusal alternatives)
- `VLT/mcp-core/agent-limit.formatter.ts`: `alternativeState` moves an unhealthy lane with room out of "Confirmed room" (listed as At limit); `alternativeLine` adds `UNHEALTHY (detail), a spawn is refused unless forced`; `formatSpawnLimitBlock` appends the unhealthy warning independently of `notice` (6c).
- `VLT/mcp-core/agent-spawn-limit-gate.ts` `formatSpawnRefusal`: no sibling-pool retry hint when `block.kind === 'health'` (6b).
- Tests (gate spec): "F6: an unhealthy lane with room is not listed under Confirmed room and is labelled", "F6: no sibling-pool retry hint for an unhealthy refusal", "F6: a forced spawn of an unhealthy near-limit lane still warns about health".

## Finding 7
- `libs/shared/src/lib/utils/lane-billing.ts`: `owner.identityKind === 'credential'` also gives `api-key` (small, local; the parameter type gained an optional `owner`). Test: `lane-billing.spec.ts` "is api-key for a credential owner with no spend ledger".

## Checks (worktree root)
- jest vscode-lm-tools (gate spec, agent-namespace.limits.spec, route-namespace.builder.spec, agent-limit.formatter.spec): exit 1 first run (spec TS error in my test), fixed; re-run gate spec + `agent-spawn-limits.transport.spec.ts`: exit 0, 104 tests; limits/route/formatter specs passed in the first run (132 tests, 3 suites).
- jest lane-routing (recent-limit.spec, phase-plan.spec): exit 0, 57 tests.
- jest shared (lane-billing.spec): exit 0, 6 tests.
- `npx tsc --noEmit --project libs/{backend/vscode-lm-tools,backend/lane-routing,shared}/tsconfig.lib.json`: exit 0 for all three.
- `npx eslint` on all changed files (tree includes other fixers' files): exit 0, 0 errors, 34 warnings (existing any/non-null in specs).

## Round 2 (N1, N3, N5)
- N1: `lane-routing/.../pipeline/phase-pool.ts` `poolStateOf` returns the worst `limits.pools` state (via `POOL_SEVERITY`) when the model has no pool key and pools exist. Test: `recent-limit.spec.ts` "laneForModel with no pool for the model (R2 N1)" (`lane-default`, `o3-mini`).
- N3: `mcp-core/agent-limit.state.ts` `evidenceVerdict` falls back to `evidence.lane` when the pool-tagged state has no pool verdict (covers `scopedToModel`). Test: `agent-spawn-limit-gate.spec.ts` "R2 N3 ...".
- N5: `mcp-core/agent-spawn-limit-gate.ts` `formatSpawnRefusal` skips the sibling retry hint when `laneHealthBlock(limit, now)` is set. Test: "R2 N5 ..." (also asserts the hint still appears for a healthy lane).
- Checks: jest vscode-lm-tools (gate, transport, formatter, limits specs) exit 0, 205 tests; jest lane-routing (recent-limit, phase-plan) exit 0, 58 tests; tsc `tsconfig.lib.json` for both libs exit 0; eslint on changed files exit 0.
