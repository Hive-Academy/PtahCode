# Plan Review — TASK_2026_2500_a379

**Verdict: CHANGES_REQUIRED**

The plan correctly identifies real bugs in window/pool burn selection (§3A) and system-CLI configured fallback (§4), and rightly defers §5 (Ollama). However, §1, §2, and §3B add substantial multi-package complexity that is mostly dead code on the actual burning lanes or misses the root cause. Trim this PR to §3A + a cache-clean §4 and defer the rest.

## Findings

1. **[HIGH] §1 API-key dollar-cost term is dead code on burning lanes and broken for `codex-api`/`gemini-api`**
   - **Evidence:** `libs/backend/lane-routing/src/lib/ranking/score.ts:592-596` & `libs/shared/src/lib/utils/lane-billing.ts:8-25` limit `api-key` billing away from subscription Codex/Claude/Antigravity, where all recorded burn occurs (`.ptah/specs/TASK_2026_2484_b68b/context.md:40-43,65-66`). Even for `codex-api` and `gemini-api`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/limits/lane-limit-lookup.service.ts:243-259` returns `{ owner }` with `snapshot: undefined`, so `libs/backend/vscode-lm-tools/src/lib/code-execution/namespace-builders/route-namespace.builder.ts:211` classifies them as `unknown`, never `api-key`. Requiring all spawned runs measured and delivered over 90 days (`libs/backend/lane-routing/src/lib/matrix/choice-evidence.ts:197-198`, `libs/backend/lane-routing/src/lib/routing-constants.ts:271`) disables the term on any single failed/stopped run; coverage is unverified (`implementation-plan.md:31,38`).
   - **Required change:** Cut/defer §1 (`ScoreParts.cost`, `score.ts`, `spread.ts`, `compile-reasons.ts`) from this PR. Only add a cost term in a follow-up once coverage is verified on real outcomes (and snapshot-less API-key billing is fixed) or a subscription-applicable token/effort proxy is designed.

2. **[HIGH] §3B 0–120s Antigravity cache peek misses the timeout root cause and fires only in a 60–120s sliver**
   - **Evidence:** `libs/backend/lane-routing/src/lib/pipeline/gather.ts:151-157,250,411` & `libs/backend/lane-routing/src/lib/routing-constants.ts:196` cap limit reads at `GATHER_BUDGET_MS = 2000ms` (~1975ms inner deadline), while `agy -p /usage` takes 3–4s (`libs/backend/auth-providers/src/lib/quota/readers/antigravity-cli-usage.source.ts:53-54`). On timeout, `lane-limit-lookup.service.ts:231` -> `libs/backend/auth-providers/src/lib/quota/plan-usage.service.ts:475-478` -> `antigravity-cli-usage.source.ts:503` aborts and kills `agy`, so routing never populates the cache. When an external caller populates it, ages 0–30s hit `plan-usage.service.ts:88,366` and ages 30–60s hit `antigravity-cli-usage.source.ts:75,542` without timing out; ages >120s miss the peek. Thus this 5-file change + `-2` soft-unknown state only triggers in a 60–120s window and violates `score.ts:574-576` (R16: uniform `unknown` limit part).
   - **Required change:** Cut/defer §3B from this PR. Keep **§3A only** (burn-pressure-first window selection in `route-namespace.builder.ts:124-143` + per-pool window/burn recomputation in `libs/backend/lane-routing/src/lib/pipeline/phase-pool.ts:41-52,73-84`). Solve Antigravity timeouts in a separate quota-caching task (e.g., detached background refresh or cache TTL aligned with `FRESHNESS_MS` in `libs/shared/src/lib/utils/plan-limits/evidence-precedence.ts:14`).

3. **[MEDIUM] §2 Cold-lane trial boost is over-engineered, rarely triggers, and hides synthetic boost from the decision model**
   - **Evidence:** Restricting to `phase.kind === 'tests'` (`libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts:662-663`), `confirmed-room`, and gap `<= 30` excludes `unknown`-limit cold lanes (50), excludes confirmed cold lanes (55) vs 86–95 leaders (`context.md:10-12`), and never warms `implement`/`plan` cells (`choice-evidence.ts:26-31`). Boosting to `leader - 5` also fails to rotate whenever `lastId` is null (any fresh `phaseId`, `routing-constants.ts:123`) or a multi-leader band rotates to another leader (`libs/backend/lane-routing/src/lib/ranking/spread.ts:89-91,175-184`). Finally, `phase-plan.ts:698-709` (`toOption`) passes only the boosted `score` with no explore marker, misleading the decision model.
   - **Required change:** Cut/defer §2 (`lane-exploration.ts`) from this PR.

4. **[MEDIUM] §4 Workspace setting inside `LaneModelListingAdapter` suffers 10-minute catalog cache lag and drops alternates**
   - **Evidence:** In choice mode (`gather.ts:252,591-594`), `LaneCatalogStore` persists listing results for `CATALOG_REFRESH_AGE_MS = 10 min` (`libs/backend/lane-routing/src/lib/catalog/lane-catalog.types.ts:34-37`, `routing-constants.ts:182`), so edits to `agentOrchestration.<cli>Model` stay stale for up to 10 minutes and across restarts. Also, `phase-plan.ts:520` (`alternateOptions`) skips `listed.provenance !== 'reported'`, dropping a configured model as an alternate during exploration turns.
   - **Required change:** Keep §4, but overlay the live workspace setting at gather time (`gather.ts:705-722`) or invalidate the catalog on setting change instead of caching setting provenance for 10 minutes, and allow `provenance === 'configured'` in `phase-plan.ts:520`.

5. **[LOW] Precedence and §3A burn-toggle invariant**
   - **Evidence:** Pins, routing rules, effort floors, and decision-model authority remain intact (`phase-plan.ts:205-259,304-361`), and §5 deferral is well-justified (`libs/backend/lane-outcomes/src/lib/write/report-effect.ts:85-100`, `libs/backend/cli-agent-runtime/src/lib/ptah-cli/helpers/ptah-cli-stream-loop.service.ts:758-764`).
   - **Required change:** In §3A, recompute `limitAdjustment(candidate)` in `phase-pool.ts:79-84` only after replacing pool burn, and keep `burnRatePenalty: false` (`gather.ts:295-310`) honored across pool switches.

## Smallest Useful PR

- **Ship now:** §3A (pressure-first `laneLimitWindow` + per-pool window/burn in `phase-pool.ts`) + cache-clean §4 (live system-CLI `configuredModel` fallback + `alternateOptions` fix).
- **Cut / defer:** §1 (API-key dollar cost), §2 (`tests`-only cold-lane boost), §3B (Antigravity 0–120s cache peek / `-2` soft-unknown), and §5 (Ollama live repro — already deferred).
