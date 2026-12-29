# Code Logic Review — TASK_2026_2499_234f

**Verdict:** `CHANGES_REQUIRED`

Reviewed uncommitted changes under `libs/backend/lane-routing` against `.ptah/specs/TASK_2026_2499_234f/context.md` and `implementation-report.md`, plus downstream spawn consumption in `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-spawn-policy.ts`.

---

## Findings

### 1. [High] `routedEffort` is omitted at spawn when a model's seed is shadowed by `local`/`user` layers or when a top-tier model has no seed cell

- **Location:**
  - `libs/backend/lane-routing/src/lib/ranking/score.ts:219` (`legacyEfforts`)
  - `libs/backend/lane-routing/src/lib/ranking/score.ts:226-228` (`ownSeed`)
  - `libs/backend/lane-routing/src/lib/ranking/score.ts:374-376` (`scoreChoice`)
- **Problem:**
  `scoreChoice` only emits `routedEffort` when `selected.pairProfile || parts.evidence === 'pair' || ownSeed(selected.resolved, selected.model.id)` is true, and `legacyEfforts` only emits it for non-pair picks when `ownSeed(chosen.resolved, chosen.model)` is true. `ownSeed` checks `cell.cell.kind === 'value' && cell.cell.source === 'seed'`. This drops `routedEffort` in two common production cases even when the model's native effort list supports the selected effort:
  1. **Seed shadowed by `local` or `user` layer:** In `choiceScoreCell` (`score.ts:416`) and `capability-matrix.store.ts:549`, `value = user ?? local ?? seed`. Once a model with a model-wide seed (such as `codex / gpt-6.2-astra` on `implement`) has prior model-wide local outcomes (`parts.evidence === 'model'`, `cell.source === 'local'`) or a user matrix override (`cell.source === 'user'`), `ownSeed` returns `false` (even though `layers.seed` is present), `selected.pairProfile` is `undefined`, and `parts.evidence === 'pair'` is `false`.
  2. **Unseeded top-tier models / phases:** `CAPABILITY_SEED_ASSET` contains `implement` rows for Codex and Gemini only — no rows for Claude and no rows for `plan`, `review`, `architecture`, `completion`, `tests`, `docs`, or `research`. When `policyEffortForModel` lowers `high -> medium` or `xhigh -> high` for `claude-opus-5-5`, `opus`, `claude-fable-*`, or `gpt-6.2-astra` on any non-`implement` phase, `ownSeed` is `false` and `routedEffort` is omitted in both performance-routing modes.
- **Concrete failure scenario:**
  - **Scenario A (Codex Astra with existing outcome history):** `codex` lists `gpt-6.2-astra` with native efforts `['low', 'medium', 'high', 'xhigh']` and has its packaged model-wide `implement` seed plus prior `implement` outcomes at `high`/`max` (so `ChoiceEvidence` has a model-level `local` cell for `effort: '*'`, but 0 runs at `medium`). On `implement` (`shape: 'logic'`, `policy.effort = 'high'`), `scoreChoice` selects `{ model: 'gpt-6.2-astra', effort: 'medium' }` with `parts.evidence = 'model'` and `cell.source = 'local'`. `ownSeed` returns `false`, so `routedEffort` is `undefined`. When spawned via `rankForSpawn` or `ptah_agent_spawn` using `route: { routeId, phaseId }` without an explicit `effort` argument, `resolveLaneEffort` (`lane-spawn-policy.ts:463`) receives `routedEffort: undefined` and falls through to the user's `codexReasoningEffort` setting (e.g. `'high'`) or CLI default instead of sending `'medium'`.
  - **Scenario B (Claude Opus or Codex Astra on `review` / `plan`):** Phase is `review` (`policy.effort = 'high'`). `claude` lists `claude-opus-5-5` with native efforts `['low', 'medium', 'high', 'max']` (or `codex` lists `gpt-6.2-astra`). Neither has a `review` seed. `score` / `scoreChoice` picks `effort: 'medium'`, but omits `routedEffort`. Spawning via `rankForSpawn({ task: 'Review PR', phaseKind: 'review' })` never sends `'medium'`, leaving the lane at its setting or CLI default.

---

### 2. [High] Legacy scoring emits contradictory `effort` vs `routedEffort` for pair profiles on top-tier models and lets tied pair profiles override policy effort

- **Location:**
  - `libs/backend/lane-routing/src/lib/ranking/score.ts:164-171` (`resolveListed`)
  - `libs/backend/lane-routing/src/lib/ranking/score.ts:211-224` (`legacyEfforts`)
- **Problem:**
  1. In `legacyEfforts`, when `chosen.routedEffort` is already set by `resolveListed` (because a pair profile won), line 218 still computes `effort = effortFor(chosen.model, choice)`, skips line 219, and at line 223 returns `{ routedEffort: chosen.routedEffort, effort }` whenever `effort !== choice.policyEffort`. For a top-tier model whose policy was lowered (`high -> medium` or `xhigh -> high`), `effort` is set to the lowered policy effort while `routedEffort` holds the pair profile's effort (`high`, `max`, `low`, etc.).
  2. In `resolveListed` (`score.ts:166`), the tie condition `(resolved.total === best.resolved.total && best.routedEffort === undefined)` still lets a pair profile at a non-policy effort (e.g. `low` or `max`) overwrite a tied model-wide cell (which applies at the model's policy effort), contradicting `betterConcrete` in `scoreChoice` (`score.ts:242`).
- **Concrete failure scenario:**
  - **Scenario A (Contradictory `effort` / `routedEffort` and false `effort-not-sent`):** Performance routing is OFF (`evidence === undefined`). Phase is `implement` (`shape: 'logic'`, `policy.effort = 'high'`, `effortFixed = false`). `codex` lists `gpt-6-astra` with native efforts `['high']` (or `['low', 'medium', 'high', 'max']`) and a user matrix pair profile `(codex, gpt-6-astra, implement, high)` scored 92. `resolveListed` returns `routedEffort: 'high'`, and `legacyEfforts` returns `{ effort: 'medium', routedEffort: 'high' }`. `assembleGateResult` (`assemble-gate.ts:133-134`) sets `roster[0].effort = 'medium'` and runs `effortCheckOf(..., 'medium', ...)`: if `supported` is `['high']`, `effortCheck` marks `not-in-native-list` and the brief emits a false `effort-not-sent` warning and omits `effort` from `do.args` even though `routedEffort: 'high'` is supported and sent; if `supported` includes `'medium'`, `do.args` advertises `effort: 'medium'` while `spawnFacts` records `routedEffort: 'high'`.
  - **Scenario B (Tied pair profile selects `low` or `max` in legacy mode):** Performance routing is OFF, phase is `implement` (`shape: 'logic'`, no floor). `gpt-6-astra` has a model-wide seed of 80 and a user pair profile at `'low'` (or `'max'`) also scored 80. `orderedEfforts('medium')` skips `'medium'` (no pair profile), then hits `'low'` (or `'max'`), where `80 === 80 && best.routedEffort === undefined` is true, selecting `routedEffort: 'low'` (or `'max'`) instead of keeping policy effort `'medium'` — and `legacyEfforts` then emits `{ effort: 'medium', routedEffort: 'low' }`.

---

### 3. [Medium] `rankForSpawn` pins pass `effortFixed: false`, lowering pinned top-tier efforts unlike `gate-0.1` pins

- **Location:**
  - `libs/backend/lane-routing/src/lib/route-decide.service.ts:342-345, 365-370`
  - `libs/backend/lane-routing/src/lib/pipeline/phase-plan.ts:218-228`
- **Problem:**
  `rankForSpawn` runs `this.runGate(args, ...)` without `args.pins` so held-pin alternatives can be computed independently (`route-decide.service.ts:342`). Consequently `plan.choice` always has `effortFixed: false` (and `exploreTurn: true` on non-review phases). Because `plan.choice` is now always populated even when performance routing is OFF, both `ranked` (`line 365`) and the pinned model rescore `scoreCandidate(..., plan.choice)` (`line 369`) apply `policyEffortForModel` when `input.pin` is set, lowering pinned top-tier effort from `high` to `medium` (and allowing non-policy effort selection/exploration when performance routing is ON).
- **Concrete failure scenario:**
  Calling `service.rankForSpawn({ task: 'Review changes', phaseKind: 'review', pin: 'codex', requestModel: 'gpt-6-astra' }, source)` (or `pin: 'codex'` when `gpt-6-astra` is ranked for `codex`) produces `facts.effort = 'medium'` (and `routedEffort = 'medium'` when seeded) in both performance-routing modes. By contrast, pinning the same executor and model through `gate-0.1` (`pins: [{ phaseId, executor: 'codex', model: 'gpt-6-astra' }]`) sets `effortFixed: true` (`phase-plan.ts:218`) and keeps `effort: 'high'` (as tested in `route-choice.spec.ts:374-378`). If `rankForSpawn` pins are meant to obey the same invariant ("A pin or a rule effort stays unchanged"), the pinned score should pass `{ ...plan.choice, effortFixed: true, exploreTurn: false, effortFloor: undefined }`.

---

### 4. [Low] `policyEffortForModel` does not match digit-adjacent top-tier model ids

- **Location:**
  - `libs/backend/lane-routing/src/lib/pipeline/tier-effort-policy.ts:22-26`
- **Problem:**
  The boundary check `/(?:^|[^a-z0-9])(?:astra|opus|fable)(?:$|[^a-z0-9])/i` treats digits as part of the token. Model ids with a version digit directly adjacent to the tier word (e.g., `claude-opus5`, `opus4`, `gpt-astra2`, `fable2`) do not match, whereas `childModelTier` (`child-model-tier.ts:24`, tested with `'sol2'` in `child-model-tier.spec.ts:48`) splits on `/[-_./:\d]+/`.
- **Concrete failure scenario:**
  A provider reporting `claude-opus5` or `astra2` on a `plan`/`review` phase (`policy.effort = 'high'`) fails the regex and remains held at `'high'` instead of lowering to `'medium'`. Using `[^a-z]` on the boundaries matches digit-adjacent versions while still rejecting non-matching words such as `astral`, `octopus`, and `fables`.

---

## Checked & Verified OK

- **Seed asset (`capability-seed.asset.ts`):** All 10 Codex alias targets no longer carry `effort: 'max'`; `benchmarkEffort: 'max'` provenance is preserved; `antigravity / gemini-4-hydrogen-high` keeps `effort: 'high'`.
- **`scoreChoice` tie-breaking (`score.ts:234-243, 300-314`):** `orderedEfforts(policyEffort)` evaluates the model's policy effort first; `betterConcrete` prevents same-model non-policy efforts from winning ties on `concrete`, and strict `>` prevents them from winning ties on `exploit`.
- **`gate-0.1` pins & routing-rule efforts (`phase-plan.ts:218`, `score.ts:159, 231, 303`):** `effortFixed` keeps pinned and rule-set efforts unchanged and disables exploration.
- **Brief warnings & explanations (`brief/warnings.ts`, `brief/why.ts`):** Both compare against `policyEffortForModel(chosen.model, facts.policyEffort)` when `facts.effortFloor` is true, avoiding false `effort-below-policy` warnings for top-tier `medium`/`high` picks while still warning when chosen effort or highest supported effort falls below the adjusted floor.
- **Focused Jest check:** 9 changed/related suites (201 tests) passed via `--runTestsByPath`.
