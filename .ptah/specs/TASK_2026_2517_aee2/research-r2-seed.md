# Research R2: Capability Seed & Base-Knowledge Audit

## Executive Summary

The lane router's "base knowledge" is a **11-row, hand-curated TypeScript constant** sourced from a single leaderboard (`terminal-bench-4.1`, snapshot `2026-11-29`), covering **only `implement`** for **10 Codex models and 1 broken Antigravity entry**, with **no model-strength taxonomy**, **no multi-benchmark ingestion**, **no refresh pipeline**, and **exact-string matching** that breaks on model churn and Antigravity's effort-suffixed IDs. Even where a seed row does match, three runtime mechanics prevent it from driving routing: (1) `scoreChoice` skips prior-only alternatives once any lane baseline has local runs, (2) a family-bucket shadowing bug replaces a seeded fallback model's `80` prior with a `family/*` cell blended against `50`, and (3) the decision model never sees benchmark provenance or model-strength metadata.

---

## 1. Seed Asset Location, Schema, Sources & Coverage

- **Packaged asset (not an `assets/*.json`):** `libs/backend/lane-routing/src/lib/matrix/seed/capability-seed.asset.ts:1-365` (`export const CAPABILITY_SEED_ASSET`). Imported directly as a TS literal (`seed-layer.ts:2,8`).
- **Runtime override file:** `{ptahHomeDir}/routing/capability-seed.json` (`capability-matrix.store.ts:233-235`; `seed-layer.ts:5,29-54`). Precedence: user `capability-seed.json` (or last valid user copy on bad edit) → packaged `CAPABILITY_SEED_ASSET` → empty matrix.
- **Schema:**
  - Envelope (`seed-document.ts:12-18`): `schemaVersion: 1`, optional `generatedAt` (ISO date), `rows[]`, `aliases[]`, optional `gaps[]` (`GapSchema`, lines 5-10).
  - Row (`seed-source.ts:19-41,69-74`): strict object with `sourceId`, `licenseId` (SPDX or `NOASSERTION`), `fetchedAt >= asOf`, `sourceRow`, `benchmarkModel`, `benchmarkEffort` (nullable string), `taskKind` (exactly one of `OUTCOME_TASK_KINDS`: `plan | implement | review | research | tests | docs`, `libs/shared/src/lib/types/lane-outcome.types.ts:28-35`), `asOf`, `note`, `sourceRef`, and `value` (`{ label: 'strong' | 'good' | 'weak' }` or `{ score: 0..100 }`).
  - Label mapping (`routing-constants.ts:67-71`, `seed-source.ts:124-125`): `strong = 80`, `good = 65`, `weak = 35` (vs `NEUTRAL_SCORE = 50`, `routing-constants.ts:21`).
  - Alias (`seed-source.ts:45-64,68`): `[sourceId, benchmarkModel, benchmarkEffort]` + `evidenceRef` → `targets: [{ family, model, effort? }]` (1..16).
  - Cross-task copy ban (`seed-source.ts:175-187`): rejects `copiedTaskKind` if the same `[sourceRef, sourceRow]` appears under two task kinds.
  - Staleness (`routing-constants.ts:239-240`, `seed-source.ts:103-106`): `now - Date.parse(asOf) > 180 days`.
- **Rows & benchmark sources:** **11 rows**, **11 aliases**, **6 gap records** (`capability-seed.asset.ts:4-364`; asserted in `capability-seed.asset.spec.ts:12`). **One source only:** `terminal-bench-4.1` (`https://www.tbench.ai/leaderboard`, `licenseId: 'NOASSERTION'`). Every row maps rank/54 by tercile (`strong`: 7, `good`: 2, `weak`: 2). Six other boards checked during manual research (SWE-bench Verified, Aider polyglot, LiveCodeBench, Code Arena WebDev, Terminal-Bench 2.0, Snorkel mirror) were all rejected (`.ptah/specs/TASK_2026_2354_d7a8/research-seed-evidence.md:27-40`).

### Coverage Table (`lane family` × `taskKind`)

Lane families come from `SYSTEM_CLI_TYPES` (`libs/shared/src/lib/types/agent-process.types.ts:102-112`), `SUBAGENT_FAMILY = 'claude'` (`libs/shared/src/lib/utils/lane-family.ts:23`), and `ptah-cli` providers grouped by `providerId` (`lane-family.ts:32-42`).

| Lane Family | `implement` | `plan` | `review` | `research` | `tests` | `docs` | Notes |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `codex` | **10 models** (`*` effort) | 0 | 0 | 0 | 0 | 0 | `gpt-6.2-{astra,sol}`, `gpt-6.1-{sol,terra}`, `gpt-6-{astra,sol,luna}`, `gpt-5.6-{sol,terra,luna}` |
| `antigravity` | **1 model** (`high` effort) | 0 | 0 | 0 | 0 | 0 | `gemini-4-hydrogen-high/high` — **broken by empty native efforts** (§3) |
| `claude` (CLI + subagents) | 0 | 0 | 0 | 0 | 0 | 0 | Gap logged for `opus`/`sonnet`/`haiku` (`capability-seed.asset.ts:332-343`) |
| `kimi` / `kimi-code` | 0 | 0 | 0 | 0 | 0 | 0 | Gap logged (`capability-seed.asset.ts:297-322`) |
| `opencode` | 0 | 0 | 0 | 0 | 0 | 0 | Gap logged (`capability-seed.asset.ts:323-331`) |
| `copilot`, `cursor`, `pi`, `grok` | 0 | 0 | 0 | 0 | 0 | 0 | Not even in `gaps[]` |
| `ptah-cli` providers (`z-ai`, etc.) | 0 | 0 | 0 | 0 | 0 | 0 | Zero packaged rows |

**Effective coverage:** 2/9+ families × 1/6 task kinds = **3.7% of family×task slots** (and effectively **1 family** once Antigravity's broken match is counted).

---

## 2. How the Seed Is Built & Refreshed

- **100% manual.** No generator script, no CI/cron job, no runtime network fetch, and no RPC/UI write path exist:
  - `scripts/` contains only `scripts/routing-scoring-table.mjs` (formats Jest metrics) and `scripts/dev/seed-lane-outcomes.mjs` (dev outcome fixture). Zero scripts touch `capability-seed.asset.ts` or fetch leaderboards.
  - `seed-layer.ts:29-54` only calls `fileSystem.readFile` on local `{ptahHomeDir}/routing/capability-seed.json`; `capability-matrix-rpc.handlers.ts:31-38` exposes only read-only `agent:getCapabilityMatrix`.
  - Origin: one-off manual web research in `TASK_2026_2354_d7a8` (`.ptah/specs/TASK_2026_2354_d7a8/research-seed-evidence.md:1-68`, commit `9b2dca5fbc` on `2026-11-29`).
- **Last update date:**
  - Data snapshot (`generatedAt` and all `fetchedAt`): **`2026-11-29`** (`capability-seed.asset.ts:3,9`).
  - Row publication dates (`asOf`): `2026-06-26` (GPT-5.6 rows — turn stale on `2026-12-23`, `capability-seed.asset.spec.ts:87-98`) through `2026-11-17` (GPT-6.2).
  - Last git edit to `capability-seed.asset.ts`: **`2026-12-16`** (commit `2dc92a6fc0`, removed `effort: 'max'` from Codex aliases only; no new rows/models added).
- **Online leaderboard pipeline:** **None.**

---

## 3. Model Matching, `seed-unmatched` & `evidence` Levels

### Matching Pipeline (Exact-Only Throughout)

1. **Compile-time alias join (`seed-source.ts:76-78,141-231`):** Exact JSON-tuple match on `[sourceId, benchmarkModel, benchmarkEffort]` — *"no case folding, trimming or fuzzy match"*. Compiles into `MatrixProfile` entries keyed by `[family, model, effort ?? '*']` (`seed-source.ts:213-217`). The asset produces **zero** family-level (`model: '*'`) profiles.
2. **Runtime matrix lookup (`capability-matrix.store.ts:525-587,604-614`):** `resolveIndexed` checks exact `[family, model, effort]` (`pairKey`) then `[family, model, '*']` (`key`). There is **no version normalization, alias prefixing, or model-series fallback**. New releases (`gpt-6.3-astra`, `gemini-4-neon-high`) miss `hasProfile` (lines 539-540), fall back via `profileModelFor` (lines 574-583) to `FAMILY_PROFILE_MODEL = '*'` — which has no seed row — and resolve to `{ kind: 'unknown' }`, `score: 50`, `noProfile: true`.

### Why `seed-unmatched` Fires Today

`matchSeedToCatalog` (`seed-catalog-match.ts:19-39`, called via `gather.ts:318,738-760`) requires every seed profile to match an installed lane with `lane.family === family && lane.modelIds.includes(model) && effortMatches(lane, model, effort)`. Any miss sets `gathered.seedUnmatched` (`gather.ts:360`) and emits route warning `seed-unmatched` (`brief-input.ts:145`, `lanes-ledger.ts:108`). Three distinct causes explain today's trace (`codex/gpt-5.6-sol/max`, `codex/gpt-5.6-terra/max`, `antigravity/gemini-4-hydrogen-high/high`):

1. **Catalog churn (retired & new models):** Older `gpt-5.6-*` models dropped out of Codex's live catalog (`modelIds.includes` fails), while newer `gpt-6.3-astra` / `gemini-4-neon-high` are absent from the static seed.
2. **Legacy `/max` Codex alias effort:** Prior to commit `2dc92a6fc0` (`2026-12-16`), Codex aliases pinned `effort: 'max'`. Any build or user `~/.ptah/routing/capability-seed.json` predating `2dc92a6fc0` fails `effortMatches` whenever `max` is absent and prints `codex/<model>/max`.
3. **Structural mismatch bug on Antigravity (still broken on HEAD):** `capability-seed.asset.ts:276-281` pins `{ family: 'antigravity', model: 'gemini-4-hydrogen-high', effort: 'high' }`. However, `AntigravityCliAdapter.laneEfforts('gemini-4-hydrogen-high')` (`antigravity-cli.adapter.ts:479-485`) calls `acpProfileEfforts` (`provider-session-lane-handle.ts:245-252`), which deliberately returns `[]` for any model ID with an embedded effort suffix. `CliModelListService.effortSupport` (`cli-model-list.service.ts:61-68`) wraps `[]` as `{ provenance: 'ptah-fallback', supported: [] }` (`!== 'unknown'`), so `gather.ts:754-756` records `effortsByModel.set('gemini-4-hydrogen-high', [])`. `effortMatches` (`seed-catalog-match.ts:67-71`) then checks `[].includes('high') === false` — so `antigravity/gemini-4-hydrogen-high/high` **always** warns `seed-unmatched` even when installed! Worse, `supportsEffort` (`score.ts:118-120`) is `false`, so on default `implement` (`R5`, `policyEffort: 'medium'`, `tier-effort-policy.ts:154`), `resolvePair(..., 'medium')` misses the `effort: 'high'` seed cell completely (and `viewDocument`, `capability-matrix.store.ts:623`, hides all `effort !== undefined` profiles from `capability-matrix.view.json`).

### How `evidence: 'pair' | 'model' | 'family' | 'prior'` Works

In `scoreChoice` (active whenever `agentOrchestration.performanceRouting !== false`, default `true` in `performance-routing-setting.ts:13-18`, `route-decide.service.ts:586`), `choiceScoreCell` (`score.ts:392-433`, type at `choice.types.ts:19`) probes local `ChoiceEvidence` in strict order:
1. **`pair`:** `(family, model, effort, taskKind)` — exact model+effort runs (skipped for `lane-default`/`*`).
2. **`model`:** `(family, model, '*', taskKind)` — all-effort runs for that model (skipped for `lane-default`/`*`).
3. **`family`:** `(family, '*', effort, taskKind)` then `(family, '*', '*', taskKind)` — **only when `useFamily === true`**, i.e., `model.id === fallback.id` (`score.ts:285`, configured/default model only; never for candidate alternates).
4. **`prior`:** no local runs in the above buckets (`n = 0`); falls back to `user ?? seed ?? NEUTRAL_SCORE (50)`.

**Silent seed suppression (`score.ts:318,328-338`):** In the exploit loop, `if (pair.resolved.parts.evidence === 'prior' && !explicitUserOverride && !pair.pairProfile) continue;` skips every effort-agnostic seeded alternate (`codex/*` has `pairProfile === undefined`) whenever `hasEvidence === true` on the lane. Once the baseline model has `n >= 1`, a cold seeded alternate at `80` cannot be promoted until periodic exploration (`1` in `EXPLORATION_PERIOD = 5` runs, `score.ts:351`, `routing-constants.ts:191`) samples it!

---

## 4. Seed Prior vs. Local Evidence Blending

- **Numerically, it IS a Bayesian pseudo-count blend — when an exact seed matches:**
  - `deriveLocalCell` (`local-derivation.ts:182-191`) calls `priorScore(key, seedProfiles)` (`lines 300-313`, exact `(family, model, effort)` then `(family, model, undefined)` else `NEUTRAL_SCORE = 50`), then `blendedRate` / `blendedMean` (`blend.ts:38-97`):
    $$\text{score} = \operatorname{round}\!\left(100 \cdot \frac{s + k \cdot \text{prior}/100}{n + k}\right), \quad k = \texttt{BLEND\_PRIOR\_WEIGHT} = 10 \text{ (\texttt{routing-constants.ts:248})}$$
  - Effective seed weight at $n$ runs is $10/(n + 10)$: **$90.9\%$ at $n=1$**, **$66.7\%$ at $n=5$**, **$50\%$ at $n=10$**, **$20\%$ at $n=40$**.
  - When `performanceRouting` is **off** (`priorMode: 'capped'`, `score.ts:150,537-544`), `prior` stays `seed.score` and `learned = clamp(local.score - seed.score, -15, +15)` (`LEARNED_DELTA_CAP = 15`, `routing-constants.ts:24`).
- **Why it appears to (and in key cases DOES) replace the seed completely once `n >= 1`:**
  1. **Layer/trace replacement (`score.ts:286-288,422,537,550`, `confidence-band.ts:67-68`):** With `priorMode: 'blended'`, as soon as `local` exists (`n >= 1`), `value = user ?? local ?? seed` selects `local`, sets `parts.prior = local.score`, `parts.priorSource = 'local'`, `parts.learned = 0`, and `decidedBy = 'evidence'`. The seed's numerical contribution disappears from trace attribution.
  2. **Family-bucket shadowing bug (`score.ts:285,406-422` + `local-derivation.ts:300-312`):** If a configured fallback model (e.g., `codex/gpt-6.2-sol`, seed `80`) has `n = 0` on its own model/pair, `useFamily` is `true`, so `choiceScoreCell` grabs `(codex, '*', *, implement)` if any `lane-default` run exists. Because the seed has **no `*` profile**, that family cell was blended toward **`50`**, not `80`, and `user ?? local ?? seed` **replaces** the model's `80` seed with the `50`-anchored family local cell!
  3. **Unseeded models & non-`implement` kinds:** For ~96%+ of `(family, model, taskKind)` cells, `priorScore` returns `50`, so blending anchors to neutral rather than any benchmark prior.

---

## 5. Effort Representation in the Seed

- **Not per task kind** — only `implement` exists in the asset, with at most **one** benchmark effort per model:
  - All 10 Codex rows record `benchmarkEffort: 'max'` (`capability-seed.asset.ts:12..129`), and since commit `2dc92a6fc0` (`2026-12-16`) their targets omit `effort` (`lines 154-268`), smearing `max`-effort scores identically onto `low`, `medium`, `high`, `xhigh`, and `max` (`capability-seed.asset.spec.ts:68-73`).
  - The 1 Antigravity row records `benchmarkEffort: 'high'` and target `effort: 'high'` (`lines 142,278`), which is unreachable on default `medium` `implement` phases and dropped from `capability-matrix.view.json` (`capability-matrix.store.ts:623`).
- The schema (`seed-source.ts:27,49,57`) and `resolvePair` (`capability-matrix.store.ts:298-299,543-549`) can store multi-effort seed rows, but no data populates them. Effort selection is instead driven by hardcoded `R1..R5` rules + a top-tier model-name regex (`/(?:^|[^a-z])(?:astra|opus|fable)(?:$|[^a-z])/i`, `tier-effort-policy.ts:22-26,49-161`).

---

## 6. Model-Strength Taxonomy

**Plain answer: None exists.**

- The matrix stores only a flat 6-key `OutcomeTaskKind` integer (`0..100`) per `(family, model, effort?)` (`matrix.types.ts:32-85`, `matrix.schema.ts:118-127`). There are **no** category/dimension scores for coding, reasoning, review, frontend vs. backend, UI/visual, debugging, long-context, tool reliability, speed, or cost.
- Closest fragments (none are benchmark-backed base knowledge):
  - Hardcoded effort-step-down regex `astra|opus|fable` (`tier-effort-policy.ts:23`).
  - Binary `MachineCapability` (`'browser'`, `ranking/capability.ts:1-15`) and a builtin subagent `SCORE_MAX` override for `visual-review`/`design` (`phase-plan.ts:68-69,306-323`).
  - Observed `durationMs`, `inputTokens`, `outputTokens`, `costUsd` aggregates in `ChoiceEvidence` (`choice-evidence.ts:43-48,100`), **never read by `score.ts`** (analytics UI only via `routing-evidence.service.ts`).
  - Manual user `routingRules` and free-text `routingGuidance` (`scope/routing-rules-setting.ts`, `scope/routing-guidance-setting.ts`).
- The decision model (`decision-payload.ts:37-46,183-193`) receives only `{ laneId, family, model, effort?, limitState, score, facts }` — no strength tags, benchmark notes, or frontend/backend signals.

---

## 7. Ranked Gaps vs. User Intent & Design Direction

### Ranked Gaps

1. **Single-benchmark, single-task coverage (`implement` only, 2 families, 11 rows):** Five of six task kinds (`plan`, `review`, `research`, `tests`, `docs`) and 7+ families (`claude`, `kimi`, `opencode`, `copilot`, `cursor`, `pi`, `grok`, `ptah-cli`) have zero seed data — the router runs blind on `NEUTRAL_SCORE = 50` almost everywhere.
2. **Brittle exact-ID matching with no model-lineage fallback:** Any version bump (`gpt-6.2-astra` → `gpt-6.3-astra`, `gemini-4-hydrogen` → `gemini-4-neon`) immediately loses all prior knowledge and triggers `seed-unmatched`.
3. **No model-strength taxonomy or domain routing:** Cannot express frontend vs. backend, reasoning vs. mechanical speed, long-context, or cost/latency tradeoffs — neither in deterministic scoring nor in the decision-model payload.
4. **No refresh pipeline:** Hand-curated once (`2026-11-29`); GPT-5.6 rows go stale `2026-12-23` with no script or automated updater to track moving leaderboards and new releases.
5. **Effort model mismatch & Antigravity bug:** Codex smears `max` benchmark scores across all efforts; Antigravity's `effort: 'high'` conflicts with `laneEfforts() === []` so its single row always warns `seed-unmatched` and misses default `implement` scoring.
6. **Prior suppression & family-shadowing in `scoreChoice`:** `score.ts:318` blocks cold seeded alternates once a baseline has `n >= 1`, and `family/*` local evidence (blended against `50`) overwrites an un-sampled fallback model's `80` seed (`score.ts:406-422`).
7. **Decision model blind to base knowledge:** `DecisionOption` drops benchmark notes, strength profiles, and prior provenance, leaving System One to choose solely on an opaque scalar `score`.

### Design Direction: Durable Base-Knowledge Layer (No Code)

1. **Canonical Model Registry & Hierarchical Resolution:**
   - Separate **canonical model identities** (e.g. `openai/gpt-6-astra`, `anthropic/claude-opus-5.5`, `google/gemini-4-neon`, `moonshot/kimi-k3.1-pro`) from **lane-specific adapter aliases** (slug patterns + embedded-effort parsing, e.g. `gemini-4-hydrogen-(low|medium|high|xhigh)` → canonical model + implied effort).
   - Resolve priors hierarchically with confidence attenuation at each step: `(1) exact canonical model + effort` → `(2) canonical model (effort-adjusted)` → `(3) model series/tier lineage` (e.g. `gpt-6.x-astra` inherits prior from `gpt-6.2-astra` with lower prior weight $k$) → `(4) lane family prior` → `(5) neutral 50`. This eliminates silent cold-starts on minor model releases and fixes Antigravity's effort-suffixed IDs cleanly.
2. **Multi-Benchmark Normalization & Strength Taxonomy:**
   - Model each canonical entry with a **structured capability vector** (`agenticCoding`, `reasoningPlan`, `codeReview`, `frontendUi`, `testing`, `docsWriting`, `longContext`, `speed`, `costEfficiency`) derived from weighted, percentile-normalized scores across multiple public boards (e.g., Terminal-Bench, SWE-bench Verified/Pro, Aider Polyglot, LiveCodeBench, WebDev/Design Arena, reasoning/long-context leaderboards, plus provider price/speed specs).
   - Project that taxonomy onto `OUTCOME_TASK_KINDS` (`plan`, `implement`, `review`, `research`, `tests`, `docs`) plus phase-role/shape modifiers (e.g., `frontend-developer` / `design` / `visual-review` weighting `frontendUi`; `mechanical` weighting `speed`/`costEfficiency`), rather than copying one `implement` number or leaving 5 task kinds blank.
3. **Effort-Scaling Curves:**
   - Store measured multi-effort points where available, and apply calibrated **effort delta curves** per model tier & task kind (e.g., strong gain from `low→high` on `plan`/`review`, diminishing return `high→max` on `mechanical`/`docs`) instead of smearing `max` scores onto `*` or hardcoding regexes in `tier-effort-policy.ts`.
4. **Refreshable Offline + Runtime-Loadable Pipeline:**
   - Add a deterministic build/refresh script (`scripts/refresh-capability-seed`) that ingests versioned leaderboard JSON/CSV snapshots + provider pricing/spec catalogs, normalizes to percentiles, validates against the seed schema, and writes a versioned JSON artifact (`capability-seed.json`) bundled with the app and optionally refreshable (manual command or background fetch with signature/schema verification) into `{ptahHomeDir}/routing/capability-seed.json`.
   - Replace the binary 180-day stale cliff with **continuous age decay on prior weight $k$** (older priors gracefully yield faster to local outcomes instead of staying full-weight until day 180).
5. **Clean Bayesian Integration & Decision-Model Visibility:**
   - Always blend any local bucket (including `family/*` fallback) against the **specific candidate model's** resolved hierarchical prior (never let a `50`-anchored family bucket shadow an `80` model prior).
   - Scale prior pseudo-count $k$ by match specificity and freshness (e.g., $k=10$ exact fresh, $k=6$ series-lineage, $k=3$ aged), allow high-confidence seed priors to compete in `scoreChoice` against under-sampled baselines ($n < 3$), and expose concise strength tags (e.g. `strengths: ['agentic', 'frontend']`) to the decision model alongside `score`.
