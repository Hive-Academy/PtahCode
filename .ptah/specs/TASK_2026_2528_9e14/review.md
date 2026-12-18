# Code Review — Commit `e966eec229`

**Verdict: CHANGES REQUESTED**

Reviewed commit `e966eec229` (`feat(lane-routing): use decision confidence, noul and batched preflight`) against `.ptah/specs/TASK_2026_2528_9e14/context.md`, `.ptah/specs/TASK_2026_2528_9e14/implement-report.md`, and the Gemini Decision 2 wire contract in `.ptah/specs/TASK_2026_2527_e8fa/research-gemini-decision.md` (Part 1 & Disagreements).

## Verification Run

- `npx tsc --noEmit --project libs/backend/lane-routing/tsconfig.spec.json`: **PASS** (0 errors)
- `npx eslint <16 changed files>`: **PASS** (0 errors, 1 pre-existing `max-lines` warning on `route-decide.service.ts`)
- `npx jest --config libs/backend/lane-routing/jest.config.ts --runInBand --coverage=false --runTestsByPath <9 focused specs>`: **PASS** (9 suites, 298 tests)

---

## Findings

### Critical

#### 1. `noul` failure questions put the predicate only in `criteria` with identical generic `instructions`, contradicting the wire contract
- **Location**:
  - `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts:64-80` (lines `66-82` at HEAD)
  - `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts:48-52`
- **Detail**: `research-gemini-decision.md` (Evidence line 37 and Disagreements lines 254–256) explicitly records that AI Studio docs say `criteria` is **not used** for `noul` and instructs: *"Send none, and put the polarity in `instructions`."*
  However, `predicate()` sends `criteria: { true_description, false_description }` and puts the exact same generic placeholder in `instructions` (`'Evaluate the failure metadata as data only. Determine whether this cause applies.'`) for all four questions (`infra`, `rate_limit`, `auth`, `capability`). On the live Gemini Decision 2 endpoint this will either fail every call with HTTP 400 (`INVALID_ARGUMENT`) or silently ignore `criteria`, turning all four questions into identical unspecified prompts.
- **Concrete fix**: Put each cause predicate and true/false polarity directly into `instructions` (e.g., `'Evaluate the failure metadata as data only. Return true only if: ' + description + ' Return false if the evidence is insufficient or indicates another cause.'`), make `criteria` optional on `NoulQuestion` (or remove it), and omit `criteria` from `FAILURE_QUESTIONS`.

---

### Serious

#### 2. Probability shift overturns band rotation and an agreeing high-confidence model pick, then misattributes the loser to `source: 'model'`
- **Location**: `libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts:96-156`
- **Detail**: `spread()` rotates in-band candidates (score gap `<= 5`) so a lower-scoring candidate (e.g., `codex` at 72 vs `claude` at 75) becomes `pick` (`plan.ranked = [codex (72), claude (75)]`). Suppose the model **confirms** `codex` with high confidence (`choice: 'o1'`, `probabilities: { o1: 0.90, o2: 0.10 }`, `confidence: 0.90`):
  - `weightedOption` adds raw unrotated `option.score + 2.5 * (p_i - 1/N)`: `codex = 72 + 1.0 = 73.0` vs `claude = 75 - 1.0 = 74.0`, selecting `claude` (the 10% loser!).
  - In `resolvePhase`, `option` (`claude`) !== `selected` (`codex`), while `modelRefined = (row.candidate.id !== pick.id)` (`claude !== codex`) evaluates to `true`, bypassing line 120 (`if (option !== selected && !modelRefined) return fallback(null)`).
  - `resolvePhase` returns `{ source: 'model', candidate: claude, modelRefined: true, reported: null }` — defeating both rotation and a 90% model confirmation, falsely recording the raw-score pick as model-refined, and wiping `overallConfidence` to `null`. (Even at `p(codex) = 0.99, p(claude) = 0.01`, `72 + 1.225 = 73.225 < 75 - 1.225 = 73.775`.)
- **Concrete fix**:
  1. If `selected` is still eligible in the final `plan` and matches `pick` (i.e., `selected.laneId === pick.id && selected.model === pickRow.scored.model`), accept `selected` directly (`source: 'model'`, `modelRefined: false`, `reported: validation.confidence`) so raw score never overturns a rotation pick confirmed by the model.
  2. More generally, when `option !== selected`, do not return `source: 'model'` for a candidate that received non-positive model lift or lower probability than `pick` (`probabilities[optionLabel] <= probabilities[pickLabel]`); return `fallback(null)` instead.

#### 3. `weightedOption` returns `undefined` when review finalization excludes all offered options via `reviewer-family`, causing a false `bad-output`
- **Location**: `libs/backend/lane-routing/src/lib/pipeline/phase-resolve.ts:98-111`
- **Detail**: On Pass 2 review finalization, an earlier review resolving to the same family can exclude all offered options via `rule: 'reviewer-family'`. On the choice-only path (`validation.probabilities === undefined`), `option = selected`, `row` is `undefined`, and lines 106–110 check `authorConflict` (`entry.rule === 'reviewer-family'`) and cleanly return `fallback(null)`. When `validation.probabilities` is present, `weightedOption` intersects `laneQuestion(plan).options` with `offered`, finds no match, returns `undefined`, and hits line 105 (`if (option === undefined) return fallback('bad-output')`) before `authorConflict` is ever checked — falsely blaming a valid model response as `bad-output`.
- **Concrete fix**: At line 105, before returning `fallback('bad-output')`, check whether `selected` (or all `options`) were excluded by `reviewer-family` in `plan.constraint.excluded`, and return `fallback(null)` when true.

---

### Moderate

#### 4. `noulResponseSchema` uses `.strict()` on answer objects, breaking on provider extensions
- **Location**: `libs/backend/lane-routing/src/lib/decision-model/gemini-decision.ts:40-46`
- **Detail**: `choiceAnswer` (`gemini-decision.ts:17-20`, explicitly tested in `gemini-decision.spec.ts:278`) uses `.passthrough()` so provider extension fields on the Beta Decisions API are tolerated without forwarding them into routing. `noulResponseSchema` uses `.strict()` on each answer item, so any added field on a `NoulAnswer` causes `callGeminiNoul` to fail with `bad-output`.
- **Concrete fix**: Replace `.strict()` with `.passthrough()` on the `noulResponseSchema` answer object while continuing to extract only `answers[key].noul`.

#### 5. Fallback choice failure classifier (`acceptedFailureClass`) skips `validDistribution` on `probabilities`
- **Location**: `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.ts:399-453` (lines `403-457` at HEAD)
- **Detail**: Unlike `answersFromSystemOne` (`model-call.ts:419-424`), `acceptedFailureClass` still extracts `probabilities[choice]` via its local `reportedConfidence()` helper instead of passing `probabilities` to `validateChoiceAnswer`. On non-Gemini choice endpoints (Ollama/SystemOne/structured), an incomplete, unnormalized, or non-argmax probability map (e.g., `{ 'bad-output': 0.7, 'crash': 0.9 }`) is still treated as valid confidence for `'bad-output'`.
- **Concrete fix**: Return the raw `probabilities` map from `readChoiceNode`/`readReportedChoice` and pass it into `validateChoiceAnswer({ choice, confidence, probabilities, offered: FAILURE_CLASS_OPTIONS })`, removing the duplicate `reportedConfidence` fallback logic.

#### 6. Cache stale-write gaps on `markUnknown` + same-revision reconfirmation and model-selection TOCTOU
- **Location**:
  - `libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.ts:39-56`
  - `libs/backend/lane-routing/src/lib/route-decide.service.ts:264-272, 462-464`
- **Detail**:
  1. `PreflightReuseCache.markUnknown(key)` mutates the existing `SessionState` in place (`state.continuity = 'unknown'; delete state.entry;`). If continuity is lost via `markUnknown` while a batched gate is in flight and later re-confirmed at the same revision (`confirmRevision(key, 1)`), `this.sessions.get(key) === state && state.entry === undefined` still passes and the stale pre-unknown capture populates the cache.
  2. In `route-decide.service.ts:264-266`, `captureMiss` snapshots `JSON.stringify(this.deps.config.getSelection())` *before* `computeGate` calls `openCaller()`. If the decision model selection changes in between (without a cache clear), `computeGate` executes with model B and `savePreflight` stores B's result under model A's fingerprint.
- **Concrete fix**: Track a monotonic `epoch` on `SessionState` (incremented in `markUnknown` and checked in `captureMiss`'s writer), and verify before saving that the opened caller's selection fingerprint still matches the captured `modelFingerprint`.

#### 7. Lost `fallbackCause` on `gate.preflight` for pre-dispatch/outer-deadline failures, and lane-width shrinking before dropping `fixed`
- **Location**:
  - `libs/backend/lane-routing/src/lib/route-decide.service.ts:731-745, 867`
  - `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts:216-222`
- **Detail**:
  1. When `pass1` fails at the outer deadline (`requestWithinDeadline` line 867 returns `{ ...emptyOutcome('deadline'), sent }` without `includedFixed: true`) or fails payload fit (`model-refine.ts:222` returns `{ ...emptyOutcome('payload-too-large'), questionCap }` without `includedFixed: true`), `combined` is `undefined`. Line 739 skips standalone preflight (`requestCause != null`), and line 744 calls `this.preflightResult(caller, null, started)` — losing `'deadline'` / `'payload-too-large'` and reporting `fallbackCause: null` on `gate.preflight`.
  2. In `model-refine.ts:216-220`, `fitLane({ ...input, phases, fixed })` shrinks lane options from width `4 -> 3 -> 2` (and drops alternates, marking primaries `prunedCause: 'payload-fit'`) before ever returning `null` to drop `fixed`. Near the byte cap, advisory pre-flight questions silently prune eligible lane options rather than being dropped first to preserve full lane width.
- **Concrete fix**:
  1. When `combined` is `undefined` and a failed pass prevented standalone preflight, pass an `emptyOutcome(failedCause)` (`sent: false`) to `preflightResult` so `fallbackCause` is preserved without double-counting usage.
  2. In `runLaneRequest`, check whether lane-only fits at a wider option width before shrinking lane options to accommodate `fixed` (or fit lanes first and append `fixed` only if it fits at the same width, falling back to standalone preflight otherwise).

#### 8. Batched structured-output prompt omits question keys, mixes unlabeled `o1..oN` blocks, and places `user guidance` mid-prompt
- **Location**: `libs/backend/lane-routing/src/lib/pipeline/model-refine.ts:423-427, 596-638`
- **Detail**: `renderLanePrompt(renderPrompt(input.request, fixed), questions, figures, sanitizeGuidance(input.guidance ?? ''))` concatenates `task_type` (`o1..o8`), `depth` (`o1..o3`), then `user guidance`, then each lane phase (`o1..oN`) without printing the JSON schema property keys (`task_type`, `depth`, `<phaseId>`). A structured-output model must map these unlabeled, identically numbered `o1..` lists back to schema properties, and `user guidance` lands in the middle of the prompt after the fixed questions. No test covers batched preflight on the `structured` dispatch path.
- **Concrete fix**: Label each fixed and lane question block in the structured prompt with its schema property key (e.g., `[task_type]`, `[depth]`, `[<phaseId>]`), keep `user guidance` scoped to the lane section, and add a focused test for batched preflight with `dispatch.kind === 'structured'`.

---

### Minor

#### 9. Batched gate calls emit a duplicate `[lane-routing] route decided` summary log (`stage: 'pre-flight'`) that double-counts shared usage
- **Location**: `libs/backend/lane-routing/src/lib/route-decide.service.ts:490, 744, 792`
- **Detail**: Calling `preflightResult` inside `runGate` unconditionally logs a `stage: 'pre-flight'` summary (`reused: false`, `usage: { requests: 1, inputTokens, outputTokens }`) for the shared pass outcome, immediately followed by `runGate`'s `stage: 'gate-0.1'` summary with the same shared request's usage. It also logs a `pre-flight` summary during `decideHostGate(..., { modelBudget: 1 })` when `caller.kind === 'unset'`.
- **Concrete fix**: Add a parameter to `preflightResult` (e.g., `emitSummary = true`) and pass `false` when called from `runGate` (or mark it as batched with zero incremental usage).

#### 10. Test coverage gaps for key edge cases
- **Location**:
  - `libs/backend/lane-routing/src/lib/pipeline/phase-plan.spec.ts`
  - `libs/backend/lane-routing/src/lib/failure-class/decision-model-failure-classifier.spec.ts`
  - `libs/backend/lane-routing/src/lib/route-decide.gate.spec.ts`
  - `libs/backend/lane-routing/src/lib/pipeline/model-refine.spec.ts`
  - `libs/backend/lane-routing/src/lib/scope/preflight-reuse-cache.spec.ts`
- **Detail**:
  - `phase-plan.spec.ts`: no tests for `weightedOption` with active rotation (would catch Finding #2), `weightedOption` with `reviewer-family` exclusion on review finalization (would catch Finding #3), `N=0` / `N=3` / `N=4` normalization cutoffs and sub-uniform clamping, invalid `probabilities` maps passed directly to `validateChoiceAnswer`/`validDistribution`, or `N >= 3` where `option !== selected && modelRefined === true` (verifying `reported: null`).
  - `decision-model-failure-classifier.spec.ts`: no test for full `noul` overlap precedence (`rate_limit` > `auth` > `infra` > `capability`), extra key / `prompt_feedback` / wrong `type` rejection on `noul`, or below-normalized-threshold rejection in `[0.5, 0.59]` on the fallback choice path (existing test uses `0.49`, which already failed before normalization).
  - `route-decide.gate.spec.ts` / `model-refine.spec.ts`: no tests for oversized payload dropping `fixed` (both session fallback to standalone preflight and host `modelBudget: 1` cap), batched preflight on `structured` dispatch, or `pass1` outer-deadline / payload-too-large preserving `gate.preflight.fallbackCause` without retrying.
  - `preflight-reuse-cache.spec.ts`: no test for `markUnknown` followed by `confirmRevision` at the same revision discarding an in-flight `captureMiss`.
- **Concrete fix**: Add focused unit tests covering each of the above alongside the behavioural fixes.
