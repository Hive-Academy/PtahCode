# Requirements - TASK_2026_2404_442d

Program: Routing Decision Brief (epic). This task is P1. P2-P4 are described here in enough detail to
become their own tasks (`relatesTo: TASK_2026_2404_442d`).

Research inputs (all in this folder): `research-data-flow.md` (RDF), `research-output-contract.md`
(ROC), `research-landscape.md` (RL), `context.md`, `decisions.md` (D5 full program, D6 contract).
All `file:line` references below are relative to the worktree root and were read at HEAD
`61f80b5169`; `LR/` = `libs/backend/lane-routing/src/lib/`, `MCP/` =
`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/`.

## Context

`ptah_route_decide` `stage:'gate-0.1'` returns the roster an orchestrating agent staffs a task
from: one row per phase with the chosen executor, a prose `reason`, a prose `explanation`, a
`candidates[]` trace of every scored executor, plus top-level `excluded[]`, `reasons[]`,
`overallSource`, `overallConfidence` and `usage` (`LR/contracts/route-decide-result.schema.ts:201-349`,
assembled by `LR/pipeline/assemble-gate.ts:85-173`, serialized after budget compaction in
`MCP/route-tool-handlers.ts:137-242`). `stage:'pre-flight'` returns a task-type and depth
classification (`route-decide-result.schema.ts:322-331`, `LR/pipeline/preflight-answer.ts:120-173`).

A real 9-phase gate-0.1 result reviewed in this session (context.md findings 1-9) showed the
problem in both what is decided and what is returned. Decided: the final code review was starved
because every earlier executor family is forbidden for a review, ignoring `phase.reviews`
(`LR/ranking/hard-constraints.ts:126-135`, RDF F1); the two decision-model questions went to early
cheap phases (`LR/route-decide.service.ts:805-812`, RDF F2); 6 samples of `low` effort overrode the
policy `xhigh` for plan/architecture (`LR/ranking/score.ts:250-264`, RDF F3); codex at 91% weekly
received plan, architecture and implement with no route-level load signal (RDF F4). Returned: the
result was ~40 KB (ROC §3 estimates 52-65 KB for 9 phases x 12 candidates against a 64,000-char
ceiling, `MCP/tool-result-budget.ts:99-102`), one exclusion fact appears up to 4 times, the
chosen candidate can also appear in `excluded[]` (RDF F6), the row `score` disagrees with the
candidate `total` (RDF F5), `modelProposal.option` is an opaque `"o3"` label (ROC §2), and the agent
gets no ordered fallbacks, no warnings channel, no load view, no route lifetime, no review coverage,
no ready-to-use spawn arguments and no decision-model identity (ROC §4 gaps G1-G8). The agent has to
hand-assemble spawn arguments from prose skill rules (`lane-assignment.md:55-69`,
`agent-lanes/SKILL.md:44-83`).

The user asked for the returned data to be "a piece of art and our actual moat, a feature that does
not exist in similar apps". The landscape scan (RL §1-2) found no competitor that routes per phase
from local cross-vendor outcomes, enforces review independence, accounts for consumer plan limits
across vendors, or returns an explained, agent-actionable decision — competitors return a model id
(RL §2e). The user chose the full program (D5) and the contract shape (D6): a compact **Decision
Brief** is the default result, today's candidate trace moves behind `detail:'trace'`, the
orchestration / agent-lanes / lane-assignment skills change in the same PR, and the
`route{routeId, phaseId}` spawn path stays unchanged.

## Classification

- Type: FEATURE — the program adds a new default result contract and its selection fixes; it is not
  a pure bugfix even though P1 carries six bug fixes, because the deliverable the user judges is the
  new brief (D1).
- Estimate: XL (program); P1 alone is L — P1 touches the result schema, the assembler, five scoring
  and selection modules, the MCP tool definition and compaction, three skill files in two copies,
  and their specs; it adds no new storage and no new learning model, which keeps P1 below XL.
- Priority: not defined here (the repository defines no priority scale for tasks).

## Problem statement (evidence)

1. **The result is too large and redundant to act on.** ~40 KB observed, ~52-65 KB estimated for
   9 x 12 (ROC §3); one exclusion fact in up to 4 places, the chosen candidate's numbers in 4,
   limit state in 3, policy in 3 (ROC §3 "Duplication"). Under budget pressure compaction cuts the
   `explanation` — "the one-sentence brief" — first (ROC §1b, `MCP/route-tool-handlers.ts:124-130,197-207`).
2. **The agent cannot act on it without re-deriving it.** No spawn-ready arguments (G5), no ordered
   fallbacks (G1), no structured warnings (G6), effort-not-sent only in prose (G7), no route lifetime
   (G2), no route-level load (G3), no review coverage (G4), no decision-model identity (G8).
3. **Some of what it says is wrong or undecodable.** `score` != `total` (RDF F5a); score parts do
   not sum alike for lanes and subagents (F5b); `priorSource: neutral` when the prior is local
   evidence (F5c); a chosen candidate listed as `pruned/option-cap` (F6); `modelProposal.option`
   `"o3"` is never decoded and is persisted that way (ROC §2, §5); `usage.outputTokens: 0`
   (context.md finding 8, RDF §4.4).
4. **Some picks are wrong for structural reasons.** Review starvation (F1), question budget spent
   on cheap phases (F2), effort chosen by 1-2 samples below policy (F3), limit penalty asymmetry
   (F4: unknown+no-usage-source 0, unknown+available -5, confirmed-room 0, subagents always -5,
   `score.ts:494-505`).
5. **Deeper weaknesses need their own phases** (RDF "Top 10"): no route-level optimizer (#6), task
   kind pooling and review verdicts stored on the author row (#3, #9), a seed covering only
   `implement` at `max`/`high` for two families (#1, #10).

## Program overview (P1-P4)

| Program phase | Goal | Depends on |
|---|---|---|
| P1 (this task) | Decision Brief default contract + `detail:'trace'`; selection fixes F1-F6, opaque labels, usage flag; skills updated | — |
| P2 | Roster-level optimizer + full lane load ledger + route expiry in the registry | P1 (brief fields `lanes`, `expiresAt`, `fallbacks`) |
| P3 | Learning loop quality: review catch-rate per author x reviewer family, `phaseKind` in the matrix key, evidence-quality fixes, calibrated confidence | P1 (`reviews`, `learn`, confidence inputs) |
| P4 | Seed refresh and coverage for every task kind and family; stale-seed handling; catalog aliases | P1 (evidence-health warnings name the cold cells P4 fills) |

### P1 — Decision Brief contract and selection fixes (this task)
Goal: every gate-0.1 call returns, by default, a compact per-phase card the agent can act on
without re-deriving anything, and the picks behind it are free of the defects F1-F6. Scope: the
brief schema and assembler; the `detail` input; trace mode = brief + today's trace; reviewer-family
scoped to covered authoring phases; question budget ordered by stakes; policy effort floor for
plan/architecture/review kinds; score/parts consistency and `priorSource:'local'`; uniform unknown
limit treatment with a confirmed-room advantage; chosen never in `excluded`; decoded proposal
labels; usage token flag; a descriptive lane ledger (counts, state, window, reset) with
`projectedBurn: null`; tool description and skills (both copies). Out of scope: cross-phase
optimization, burn forecasting, learning-model changes, seed content, outcome-store schema.
Dependencies: none.

### P2 — Roster-level optimizer, load ledger, route expiry
Goal: choose the phases of one route together instead of one at a time, so quota is spread, author
and reviewer families split, and parallel lanes do not exhaust one vendor (RL white space #3, #6;
RDF F4 "no route-level load"; RDF Top-10 #6). Scope: (a) a route-level assignment pass after
per-phase scoring that accounts for phases already assigned to a lane in the same route and for
machine-wide running lanes (context.md live observation: 4+ codex lanes in other sessions);
(b) `projectedBurn` per lane from historical token/cost aggregates already computed but unused
(`choice-evidence.ts:48-55,119-157`, RDF §6.3), with "spend the window that expires first"
preference; (c) a clock on route records so `expiresAt` becomes enforced, not advisory
(`route-record.registry.ts:48-137` has no clock, ROC G2), and spawn errors name the expiry;
(d) spawn-time re-check of a near-limit primary that switches to the card's fallback and reports it.
Out of scope: learning changes (P3), seed (P4). Acceptance themes: given a lane at near-limit and
≥2 eligible alternatives within the band, the optimizer assigns it at most a configured number of
phases per route; `projectedBurn` is non-null for every lane with ≥ the evidence threshold of
token history; a spawn with an expired route fails with a message naming `expiresAt`.
Dependencies: P1 `lanes[]`, `fallbacks[]`, `expiresAt`.

### P3 — Learning loop quality
Goal: make the evidence the router learns from mean what it claims, and turn review independence
from a fixed rule into a measured one (RL white space #1, #2, #7; RDF F7, §6.2, Top-10 #3, #9).
Scope: (a) review catch-rate per author-family x reviewer-family, using review verdicts already
paired (`libs/backend/lane-outcomes/src/lib/lane-outcome-recorder.service.ts:345-400`), surfaced in the brief `reviews` block;
(b) `phaseKind` added to the matrix key so architecture/design/batch/completion/visual-review stop
pooling with plan/docs/review (`choice-evidence.ts:21-31`, `phase-plan.ts:645-664`,
`task-kind-mapping.ts:21-41`); (c) evidence fixes: revise-only runs no longer counted as review
failures (`local-derivation.ts:207-211`), `unverified` and `taskKind:null` rows recovered or
classified (`local-derivation.ts:189-190`, `choice-evidence.ts:254`), capacity failures counted
against reliability (`local-derivation.ts:46-49`); (d) confidence bands calibrated against observed
outcomes (P1 defines the band rule; P3 measures whether `high` cards deliver more often than `low`
and adjusts thresholds); (e) a distinct `fallback` routing source in outcome rows (today a fallback
spawn on the same route records as a pin override, `spawn-route-resolver.ts:282-296`); (f) whether
the builtin design/visual-review override (`spread.ts:131-141`) should yield to evidence. Out of
scope: seed content (P4), optimizer (P2). Dependencies: P1 `reviews`, `learn`, confidence inputs.

### P4 — Seed refresh and coverage
Goal: a fresh install starts from a defensible prior for every task kind and family, and new model
ids do not silently fall to 50 (RDF §1, F8, Top-10 #1, #10). Scope: seed rows for
plan/review/tests/docs/research and for Claude tiers, Kimi, Grok, OpenCode where public evidence
exists (gaps listed at `capability-seed.asset.ts:294-374`); effort-agnostic seed cells so subagents
and non-`max` efforts reach the seed (RDF §1.4 consequence A); stale-seed decay instead of a flag
only (`capability-matrix.store.ts:593-603`); catalog aliases for new model ids in a known family
(e.g. a `gpt-6.2-terra` sibling, `seed-source.ts:141-145`); a reproducible generator for the asset
(none exists, RDF §1.2). Out of scope: learning (P3), optimizer (P2). Dependencies: P1
`evidence.cold` and `seed-stale`/`seed-unmatched` warnings, which name the cells P4 fills.

## Scope (P1)

In scope:

- The Decision Brief as the default `gate-0.1` result, with the fields in the schema sketch below.
- A `detail` input on `gate-0.1` (`'brief'` default, `'trace'`); trace = brief + today's traces.
- Pre-flight: decoded proposal values and a usable fallback when a value is null.
- Selection fixes F1 (reviewer family), F2 (question budget), F3 (effort floor), F4 (limit
  symmetry), F5 (score/parts/priorSource), F6 (chosen never excluded).
- Usage: output-token reporting investigated and flagged.
- The MCP tool description/input schema and budget handling for both modes.
- Skill text in `.claude/skills/orchestration/SKILL.md`,
  `.claude/skills/orchestration/references/lane-assignment.md`, `.claude/skills/agent-lanes/SKILL.md`
  and their copies under `plugins/ptah-core/skills/` (the `agent-lanes` copies already differ and
  both must be updated).

Out of scope:

- Cross-phase assignment, quota spreading, projected burn, enforced route TTL — P2.
- Task-kind/phaseKind keying, review catch-rate, evidence-quality fixes, calibration, a
  `fallback` routing source in outcome rows, the design/visual-review override behaviour — P3.
- Seed content, aliases, stale decay — P4.
- The spawn result missing the new `agentId` (ROC G9) and spawn `calibration.depth` differing from
  the task's depth (context.md live observations) — spawn-result contract, not the gate result;
  file as a separate bugfix task.
- Changes to the `route{routeId, phaseId}` spawn path, route-record contents used by spawn, or the
  outcome-store schema — user decision D6 keeps the spawn path unchanged.
- Any UI — no UI consumer of the route result exists (ROC headline).

## Requirements (P1)

Terminology: a **card** is one per-phase entry of the brief; **spawn args** are the exact argument
object for the tool the card names; the **reference fixture** is the 9-phase route in the worked
example with the lane states of context.md (17:05Z).

### R1. Default brief and the `detail` input

Requirement: the orchestrating agent — receives the Decision Brief from every gate-0.1 call unless
it asks for the trace — so the default result is small and directly actionable.

1. When `gate-0.1` is called without `detail`, the result shall be the brief (`detail:'brief'`) and
   shall contain no `candidates`, `explanation`, `reason`, top-level `excluded` or top-level
   `reasons` fields.
2. When `gate-0.1` is called with `detail:'trace'`, the assembled result before budget compaction
   shall contain every brief field with the same values as a brief call on the same inputs and
   state, plus per phase today's `candidates[]`, `explanation`, `reason`, and top-level
   `excluded[]`, `reasons[]`, `overallSource`, `overallConfidence` (see `parity-inventory.md`).
   After compaction (R1.4) trace fields may be absent; when any is, the result shall carry
   today's `traceOmitted` marker (`MCP/route-tool-handlers.ts:116-121,184`). (Revised for review
   finding S5.)
3. When `detail` has any other value, or is passed with `stage:'pre-flight'`, the call shall fail
   input validation with a message naming the allowed values and stage.
4. When the result exceeds the tool-result budget in trace mode, compaction shall cut only trace
   fields (today's ladder, `MCP/route-tool-handlers.ts:137-213`); no brief field shall be removed or
   shortened. When the result still exceeds the budget after every trace field is cut, the call
   shall return the existing over-budget tool error, not a brief with fields removed.
5. When the reference fixture is decided in brief mode, the minified UTF-8 JSON result shall be at
   most 12,288 bytes. The size oracle is the assembler's output for the reference fixture in a
   spec (unabbreviated, full route ids, complete fallback `do`), not the worked example in this
   document. (Today ~40 KB observed; see Decisions for the measurement behind 12,288. Revised from
   8,192 after findings B1/B2 added `args` and `report`; finding M4.)
6. Size bounds beyond the reference fixture (finding M4; measured with `JSON.stringify` on
   synthetic briefs with phase ids of 32 characters, `why` of 160 characters, lane `do` objects
   and a 36-character route id):
   a. When a brief has at most 40 phases, phase ids of at most 32 characters and 2 fallbacks per
      phase, the result shall fit the 64,000-char / 25,600-token budget
      (`MCP/tool-result-budget.ts:99-102`) with nothing truncated (measured 53,676 chars).
   b. When a brief exceeds the budget, the host shall drop fallbacks and then warnings from the
      last card backwards, and each card so cut shall carry `truncated` naming what was cut; `do`,
      `why`, `confidence`, `reviews` and `report` shall never be cut. A 75-phase brief with the
      same id bounds shall fit this way (measured 60,556 chars).
   c. When a schema-legal brief (up to 100 phases, `route-decide-args.schema.ts:75-94`, ids up to
      64 characters) still exceeds the budget after b, the call shall return the existing
      over-budget tool error; the host shall not return a card with `do` cut.

### R2. Card `do` — routing arguments for the named tool

Requirement: the agent — copies `do.args` into the call of the tool named by `do.tool` and adds
only the phase prompt (and, for a child session, the branch) — so it never hand-assembles
`cli/ptahCliId/model/modelTier/effort/taskKind/route` from prose rules (ROC G5).

`do` is `{tool, args}` (revised for review finding B1). `args` holds only routing keys that the
target tool's schema accepts; it never contains `tool`, the phase prompt (`task` / `prompt` /
`description`) or `branch`. The orchestrator adds `task` from the phase handoff for
`ptah_agent_spawn` (required by `AgentSpawnArgsSchema`, `.strict()`,
`MCP/agent-spawn-args.schema.ts:87-138`), `task` and `branch` for `ptah_session_start` (required by
`SessionStartArgsSchema`, `.strict()`, `MCP/session-tool-args.schema.ts:45-73`), and `description`
and `prompt` for the Agent tool. The phase prompt stays out of the brief because a gate request
alone can carry up to 8,000 characters, which would break R1.5.

1. When a chosen executor is a CLI lane or Ptah CLI agent, `do` shall be
   `{tool:'ptah_agent_spawn', args:{cli|ptahCliId, model?, modelTier?, effort?, taskKind, route:{routeId, phaseId}}}`
   with only keys that `AgentSpawnArgsSchema` accepts and that the skills tell the agent to send
   today for that executor kind (`lane-assignment.md:55-69`, `agent-lanes/SKILL.md:44-83`).
   Acceptance test: for every lane card and lane fallback of the reference fixture,
   `AgentSpawnArgsSchema.safeParse({...do.args, task:'x'})` succeeds.
2. When the executor is a subagent, `do` shall be `{tool:'Agent', args:{subagent_type, model}}`
   with `model` set to the tier alias. When it is a child session, `do` shall be
   `{tool:'ptah_session_start', args:{model?, effort?}}` (the route record stores no selector for a
   child session, `LR/route/route-record.registry.ts:16`), and
   `SessionStartArgsSchema.safeParse({...do.args, task:'x', branch:'feat/x'})` shall succeed. No
   `route` key shall appear for non-lane executors (the spawn path refuses them with
   `non-lane-executor`, `spawn-route-resolver.ts:264-271`).
3. When `do.args` plus `task` is passed to `ptah_agent_spawn` (lane executors) on the same host
   process before `expiresAt`, and `cli`/`ptahCliId` names the route's lane, the spawn shall
   resolve through the existing route path (`spawn-route-resolver.ts:262-279`) with `source` equal
   to the card's `source` and no refusal. When a lane fallback's `args` names a different lane on
   the same route, the spawn shall resolve as a pin override with `source:'pin'`
   (`spawn-route-resolver.ts:282-299`) and no `policy-unjustified-pin` refusal.
4. When the lane does not accept the chosen effort natively, `do.args` shall omit `effort` and the card
   shall carry the `effort-not-sent` warning (ROC G7) instead of prose.
5. `modelTier` shall appear only for executors whose spawn uses it (Claude CLI and Ptah CLI); the
   tier shall not appear on other system CLI cards (ROC §1b `tier` verdict).

### R3. Card `why`

Requirement: the agent and the user — read one sentence that states the decisive factor, the margin
over the runner-up and the evidence count.

1. Every chosen card shall have `why` of at most 160 characters naming: the chosen executor, the
   runner-up (or "no eligible runner-up"), the margin in total points, the decisive factor (one of
   the enum `evidence | seed | preference | limit | policy-override | pin | model-choice | rotation |
   tie-break | only-eligible`), and the evidence count `n`.
2. The decisive factor in `why` shall equal `confidence.decidedBy` (R4) for the same card, and
   `why` shall contain that enum value as a literal token (a test checks
   `card.why.includes(card.confidence.decidedBy)`; finding M4).
3. Every unavailable card shall have `why` naming the exclusion reason and the number of candidates
   excluded per rule.

### R4. Card `confidence` — derived from data, never model self-report

Requirement: the agent — knows how much to trust each pick from numbers it can audit — so it can
decide when to review harder or reroute (RL §3 "Calibrated confidence").

1. Every chosen card shall carry `confidence:{band, n, margin, limit, decidedBy}` where `band ∈
   {high, medium, low}`, `n` is the evidence sample count used for the chosen pair
   (`parts.sampleCount`), `margin` is chosen total minus best eligible runner-up total (or `null`
   when none), `limit ∈ {room, near, unknown}`.
2. The band shall be computed only from `n`, `margin`, `limit` and `decidedBy` using repository
   constants: `low` when `n < EXPLORATION_MIN_SAMPLES` (3) or `decidedBy ∈ {rotation, tie-break}`
   or `limit = near`; otherwise `high` when `n ≥ BLEND_PRIOR_WEIGHT` (10,
   `routing-constants.ts:236`) and `margin > CLOSENESS_BAND` (5); otherwise `medium`. `limit =
   unknown` does not lower the band (the quota fact travels in the `limit-unknown` warning, R6);
   `limit = near` forces `low` (revised for review finding S3: `no-usage-source` is a kind of
   unknown, `score.ts:494-505`, so requiring `room` made `high` unreachable for every lane without
   a usage source). Example: n=18, margin 8, limit `unknown`, decidedBy `evidence` → `high`.
3. A decision model's self-reported confidence shall not change the band; it shall appear only in
   trace mode (`modelProposal.confidence`, per-row `confidence`).
4. When the same inputs are decided twice with the same evidence store and lane states, the band,
   `n` and `margin` shall be identical.

### R5. Card `fallbacks`

Requirement: the agent — knows, before spawning, what to do when the primary cannot run — instead of
discovering it after a failure (ROC G1, RL white space #5).

1. When a phase has ≥2 eligible candidates, its card shall carry 1-2 fallbacks, ordered by total
   then the existing tie-breaks (`spread.ts:218-230`); with exactly 1 eligible candidate it shall
   carry none and a `no-fallback` warning.
2. Each fallback shall carry `on` (a non-empty subset of the enum
   `at-limit | spawn-failed | spawn-refused | run-failed | review-rejected`) and its own complete
   `do` per R2 (no merge with the primary needed).
2a. The agent shall try fallbacks in array order and take the first whose `on` contains the
   observed trigger (finding M3). The brief contract and the skills shall map each trigger to what
   the agent observes:
   - `at-limit` — the primary's lane is reported at limit when the agent spawns (the spawn's limit
     check or `ptah_agent_list`), which is separate from the route resolver;
   - `spawn-refused` — `ptah_agent_spawn` returns a route-resolver refusal with code
     `unknown-lane`, `non-lane-executor` or `policy-unjustified-pin`
     (`spawn-route-resolver.ts:62,268-317`);
   - `spawn-failed` — any other spawn error except an unknown or expired route
     (`spawn-route-resolver.ts:259`), which is answered by re-deciding (`refreshIf`), not by a
     fallback;
   - `run-failed` — the spawned run ends failed, timed out or stopped without a deliverable;
   - `review-rejected` — a review of this phase's work returns `rejected`.
2b. A lane fallback on the same route that names a different lane records as `source:'pin'`
   (`spawn-route-resolver.ts:292-299`); `learn.onFallback` (R11) states this.
3. A fallback for a review phase shall satisfy the same reviewer-family rule as the primary (R7).
4. A fallback's executor shall differ from the primary's executor, and the two fallbacks shall
   differ from each other by executor or model.
5. When a fallback's lane is near-limit, the fallback shall carry the `near-limit` warning.

### R6. Card and route `warnings` — typed enum

Requirement: every degradation the agent should know about — is a typed code, not prose (ROC G6).

1. Warnings shall be objects `{code, lane?, detail?}` with `code` from a closed enum containing at
   least: `lane-default-model`, `cold-evidence`, `tie-break`, `decided-by-rotation`,
   `model-list-timeout`, `limit-unknown`, `near-limit`, `near-limit-concentration`,
   `independence-weakened`, `effort-below-policy`, `effort-not-sent`, `question-cap`,
   `policy-override`, `no-fallback`, `seed-stale`, `seed-unmatched`, `usage-unreported`,
   `model-proposal-rejected`, `partial-limit` (R8.2), `reviews-ignored` (R7.2). `detail` shall be
   at most 120 characters of host-generated text.
2. When the chosen lane's model is `lane-default`, the card shall carry `lane-default-model`.
3. When `n < 3` for the chosen pair, the card shall carry `cold-evidence`.
4. When the pick was decided by rotation or a non-score tie-break inside the closeness band, the
   card shall carry `decided-by-rotation` or `tie-break` respectively.
5. When a lane's model listing timed out or failed during gather, the brief shall carry one
   route-level `model-list-timeout` warning with the lane, and only the cards whose chosen
   executor or a fallback names that lane shall also carry it (finding M1).
6. When a phase with ≥2 in-band options was not asked to the decision model because of the question
   cap, its card shall carry `question-cap`.
7. When the decision model proposed an option below the confidence threshold and ranking decided,
   the card shall carry `model-proposal-rejected` with the decoded proposal (R18).
8. When the builtin design/visual-review override set the total (`spread.ts:131-141`), the card
   shall carry `policy-override`.
9. Warning text shall never contain free text copied from user requests, model output or third-party
   content (RL §3 "Instructions inside results").

### R7. Reviewer family scoped to covered phases, and the `reviews` block (F1)

Requirement: a review phase — excludes only the families that authored the work it reviews — so the
final code review is not starved (RDF F1, `hard-constraints.ts:126-135`, `phase-plan.ts:524-537`).

1. When a review-kind phase (`REVIEW_PHASE_KINDS`, `hard-constraints.ts:47-50`) lists `reviews`, the
   forbidden reviewer families shall be exactly the families of the chosen executors of those
   phases.
2. When a review-kind phase has no `reviews`, it shall cover every earlier non-review phase whose
   status is `chosen`, and the forbidden families shall be all of their executor families (revised
   for review finding S1: a nearest-only rule let implement=codex review its own code when tests
   ran in between). Given plan=codex, implement=codex, tests=opencode and a code-review with no
   `reviews`, code-review shall forbid exactly {codex, opencode}.
2a. A `reviews` id that names a later phase or a phase that is not `chosen` (the args schema
   accepts any existing id, `route-decide-args.schema.ts:111-120`) shall add no family, and the
   card shall carry a `reviews-ignored` warning naming the id.
3. Families of earlier review phases and of non-covered phases shall not be forbidden.
4. When at least one candidate is eligible except for the `reviewer-family` rule (it passes the
   at-limit, disabled, not-installed, capability, `not-listed` and user-rule checks,
   `hard-constraints.ts:137-163,288-290`) and its family is outside the covered author families,
   the review phase shall not be `unavailable` with reason `reviewer-family` (revised for review
   finding S2). (Given plan=codex, implement=codex, tests=opencode, plan-review=grok and
   code-review `reviews:['implement','tests']`, code-review forbids exactly {codex, opencode} and
   grok stays eligible.)
5. Every review card shall carry `reviews:{covers:[phaseId], authorFamilies:[family],
   reviewerFamily}`.
6. When a review's executor family equals a covered author family (only possible by pin or the
   disclosed same-side fallback), the card shall carry `independence-weakened`; the existing
   `needsDisclosedFallback` invariant (`route-decide-result.schema.ts:278-285`) shall still hold.
7. Executors that run the same vendor's models shall count as one family for R7 and R5.3,
   whatever their executor kind (reviewer's differentiator note). Acceptance test: when the covered
   author is a Ptah CLI agent on `anthropic-api` (Anubis Code), a Claude subagent reviewer is
   forbidden; when the covered author is a Claude subagent, the Ptah CLI agent is forbidden. How
   family identity is derived is the architect's choice.

### R8. Route-level `unavailable` list

Requirement: the agent — reads once which executors cannot be used and why — instead of the same
not-installed/disabled fact repeated per phase (ROC §3 duplication 1).

1. The brief shall carry one top-level `unavailable[]` with one entry per executor excluded for a
   reason independent of the phase: `not-installed`, `disabled`, `at-limit`, `missing-capability`,
   `capability-unknown`; no such fact shall be repeated on cards. An executor shall be listed in
   `unavailable[]` only when no model of it can be selected for any phase; no card or fallback of
   the same brief shall name an executor listed there.
2. When a lane's limit applies only to some of its models (per-model windows — e.g. antigravity's
   Claude/GPT window at limit while Gemini is unknown, context.md finding 6), the lane shall not be
   listed in `unavailable[]`; its `lanes[]` entry (R9) shall carry `modelsAtLimit:{models, window}`
   (ids or patterns), the lane shall remain eligible for its other models, and every card whose
   chosen executor or fallback names that lane shall carry a `partial-limit` warning (revised for
   review finding S4).
3. Phase-dependent exclusions (`reviewer-family`, `pruned`, user rules) shall appear only in trace
   mode, except where they make a card `unavailable` (R3.3).

### R9. Route-level lane load ledger (descriptive in P1)

Requirement: the agent — sees how much of this route each lane carries and how close it is to its
limit — so a concentration on a near-limit lane is visible before spawning (RDF F4, ROC G3).

1. The brief shall carry `lanes[]` with one entry per lane that is a primary in this route or has
   a per-model limit (R8.2):
   `{lane, phases:[phaseId], limit, window?:{name, usedPct, resetsAt}, modelsAtLimit?, projectedBurn}`.
2. `window` shall be present when the host's usage source reports a used percentage or a reset time
   for that lane (the same source `ptah_agent_list` shows, e.g. "weekly 91%"), and absent otherwise;
   it shall never be estimated.
3. `projectedBurn` shall be `null` in P1 (P2 fills it); the schema shall reserve the field.
4. When a lane in `near-limit` holds ≥2 primaries in the route, the brief shall carry a route-level
   `near-limit-concentration` warning naming the lane and the phase count.

### R10. Evidence health

Requirement: the agent and the user — see which decisions rest on thin evidence and the cheapest
experiment that would improve them (RL white space #1, #7).

1. The brief shall carry `evidence.cold[]`: one entry `{lane, taskKind, n}` for each primary or
   fallback pair in this route with `n < 3`, deduplicated.
2. The brief shall carry `evidence.next`: one suggested experiment `{phase, try:{executor, model?},
   why}` choosing an eligible in-band candidate with the lowest `n` on a lane with `room` or
   `unknown` limit, or `null` when none exists; it shall never be a review phase (matching
   `score.ts:286-304`, which skips exploration for `review`).
3. Seed diagnostics already computed (`seed-catalog-unmatched`, stale flag; RDF §1.3-1.4) shall be
   surfaced as `seed-unmatched` / `seed-stale` route warnings instead of prose in `reasons[]`.

### R11. Learning contract

Requirement: the agent — reports outcomes in the exact shape the learning store expects — closing
the data loop that makes the router improve (RL white space #7; ROC §5 outcome consumers).

Revised for review finding B2. `OutcomeReportArgsSchema` is a strict discriminated union
(`libs/backend/lane-outcomes/src/lib/lane-outcome.schema.ts:15-44`): `deliverables` requires
`target` and `paths` and accepts `taskKind`, `taskId`, `routingSource`; `review` requires `target`
and `verdict`, accepts `reviewerRunId`, and accepts none of `taskKind`, `routingSource` or
`reviews`. The review `target` is the reviewed (author) run, not the review run
(`lane-outcome-recorder.service.ts:348-400`). P1 does not change that schema.

1. Every chosen card shall carry `report`, the part of the `ptah_outcome_report` arguments the host
   can fill before the run:
   - non-review cards: `{kind:'deliverables', taskKind, routingSource}` with `taskKind` equal to
     the routed outcome task kind and `routingSource` equal to the card's `source`;
   - review cards: `{kind:'review'}`.
2. The brief shall carry top-level `learn:{tool:'ptah_outcome_report', afterRun, onFallback}`
   where `afterRun.deliverables = ['target','paths','taskId']` and
   `afterRun.review = ['target','verdict','reviewerRunId']` list the fields the agent supplies
   after the run (`target` from the spawn result's `agentId` or `runId`; for a review, one call per
   phase in `reviews.covers` with `target` = that phase's run), and `onFallback.routingSource =
   'pin'` states the value to send when a fallback ran (matching `spawn-route-resolver.ts:292-299`).
   `reviews.covers` is a hint for which author runs a verdict targets; it is never an argument.
3. When the agent merges a card's `report` with the `afterRun` fields, the call shall pass
   `OutcomeReportArgsSchema`. Acceptance test: for every chosen card of the reference fixture,
   `OutcomeReportArgsSchema.safeParse({...card.report, target:{agentId:'a'}, paths:['x.md']})`
   (non-review) or `safeParse({...card.report, target:{agentId:'a'}, verdict:'approved'})` (review)
   succeeds, with no change to `lane-outcome.schema.ts`.

### R12. Route identity, lifetime and decision model

1. The brief shall carry `routeId`, `issuedAt`, `expiresAt` and `refreshIf[]` (enum: `expired`,
   `host-restarted`, `lane-state-changed`, `route-evicted`).
2. `expiresAt` in P1 is advisory: issuedAt plus a named constant in `routing-constants.ts`, capped by
   the earliest `resetsAt` of a chosen near-limit lane. The spawn path's acceptance of a route shall
   not change in P1 (D6); P2 enforces expiry.
3. The brief shall carry `decidedBy:{mode, decisionModel, asked:[phaseId], notAsked:[phaseId]}`
   where `mode ∈ {model, ranking, mixed}` and `decisionModel` is the id recorded in route records
   (`decisionModelIdOf`, `route-decide.service.ts:934-938`) or `null` (ROC G8).

### R13. Question budget ordered by stakes (F2)

Requirement: the decision model's limited questions — go to the phases where a better pick matters
most (RDF F2, `route-decide.service.ts:805-812`, `model-refine.ts:184-196`).

1. Sendable phases shall be ordered by: (a) stakes = the phase's own `weight`, or for a review
   phase the maximum of its own weight and the weights of the phases it covers, descending;
   (b) the gap between the top two in-band totals, ascending; (c) plan order.
2. Given a 2-question cap, a plan phase of weight 8000 and a code-review covering an implement
   phase of weight 12000, both with ≥2 in-band options, code-review shall be asked before plan.
3. The same ordering shall apply in `runLaneRequest`'s repeated slice so the two cuts agree.
4. Phases not asked shall be listed in `decidedBy.notAsked` and carry `question-cap` (R6.6).

### R14. Policy effort is a floor for plan, architecture and review kinds (F3)

Requirement: a high-stakes phase — never runs below the policy effort on thin evidence (RDF F3,
`score.ts:250-264`, `tier-effort-policy.ts:34-76`).

1. For phase kinds covered by policy rules R1 and R2 of `tier-effort-policy.ts` (plan, architecture,
   batch, review, document-review, visual-review, completion), the chosen effort shall be ≥ the
   policy effort (order `low < medium < high < xhigh < max`) unless the lower-effort pair has
   `n ≥ BLEND_PRIOR_WEIGHT` (10).
2. Learned evidence may raise effort above the policy effort without a sample threshold.
3. When a lower effort is chosen under the n ≥ 10 exception, the card shall carry
   `effort-below-policy` with the policy and chosen effort.
4. When the lane does not natively support any effort ≥ the floor, the card shall carry
   `effort-below-policy` and the highest supported effort.
5. Pins and routing rules with `set.effort` keep precedence (`phase-plan.ts:212`).
6. The floor applies to the effort of the pair that is returned, after exploration: the
   `effort` that `scoreChoice` returns (`LR/ranking/score.ts:203-320`; exploration can replace the
   exploit pair at `score.ts:284-304`) shall satisfy R14.1, so an exploration pair below the floor
   with `n < 10` shall not be selected (revised for review finding S6).
7. The floor shall apply on both ranking paths: the gate (`runGate`) and bare or pinned spawn
   ranking (`rankForSpawn`, `LR/route-decide.service.ts:300-400`, which stores `scored.effort` and
   `routedEffort` in the spawn facts at L363 and L374). Acceptance test: a `rankForSpawn` call for a
   `document-review` phase on a lane whose learned `low` effort has `n < 10` stores spawn facts with
   an effort ≥ the policy effort. (Dogfood evidence, context.md last observation: a pinned grok
   document-review spawn, route `c0d78def`, resolved `effort: "low"`.)

### R15. Score and parts are consistent (F5)

Revised for review finding S7. Today `scoreChoice` returns `model`, `effort`, `score` and
`parts` of the selected (possibly exploration) pair but `total` of the exploit pair
(`score.ts:306-316`).

1. In trace mode, a chosen row's `score` shall equal its candidate's `total`; the raw matrix cell
   score shall remain available as a separately named part.
2. For every candidate (lane, subagent, child session), `model`, `effort`, `parts`, `total` and
   the trace `score` shall all describe the one pair that is returned, and phase ranking shall
   order by that `total`.
3. For every candidate, `prior + learned + exploration + preference + limit + override` shall equal
   `total`, with exploration counted in exactly one part (`parts.exploration`; today non-blended
   totals fold it into `learned` too, `score.ts:473-490`). When exploration replaced the exploit
   pair, the difference between the exploit pair's total and the returned pair's own total shall
   appear only in `parts.exploration`, so an exploration turn does not change the phase's ranking
   order (today's effect of `total: exploit.resolved.total`, `score.ts:315`).
4. When the prior came from local evidence, `priorSource` shall be `local`
   (`score.ts:467-481` today emits only `user`, `seed` or `neutral`).

### R16. Limit states treated uniformly (F4)

1. Two candidates identical except for the cause of an `unknown` limit state (`no-usage-source`,
   `stale`, other non-`available` status, subagent, child session) shall receive the same limit part.
2. A `confirmed-room` candidate's limit part shall be strictly greater than any `unknown` candidate's,
   and `near-limit` strictly less than `unknown`.
3. The card's `confidence.limit` shall be `room` only for `confirmed-room`.

### R17. A chosen candidate is never excluded (F6)

1. For every phase, the chosen candidate shall not appear in that phase's excluded set with any rule,
   including when the decision model returned `low-confidence` or `bad-output` with ≥5 in-band lanes
   and when payload-fit narrowed options to 2 (`phase-plan.ts:471-481`, `assemble-gate.ts:284-289`).

### R18. Decoded proposal labels and a usable pre-flight fallback

1. Wherever a result carries a decision-model proposal (pre-flight `taskType`/`depth`, gate rows),
   it shall carry the decoded `value` (a `TASK_TYPES`/`DEPTHS` member or an executor id + model)
   alongside the confidence; the opaque `option` label shall appear only in trace mode.
2. When pre-flight returns `value: null`, the answer shall carry `source:'skill-table'`, the decoded
   proposal with its confidence and the threshold it missed, and a reason naming the fallback cause,
   so the agent can apply the skill tables without guessing.
3. Outcome rows already persisted with opaque labels shall remain interpretable: whatever is
   persisted for new rows, a reader shall be able to tell a label from a decoded value.

### R19. Usage token reporting

1. When a decision-model request was sent in this call and the provider reported `output_tokens: 0`
   for a non-empty answer, or reported no usage, the result shall report `outputTokens: null` and a
   `usage-unreported` route warning rather than `0`.
1a. When no request was sent (a reused pre-flight result, whose usage is zeroed on reuse,
   `route-decide.service.ts:221-226`, or a ranking-only gate) the result shall carry no
   `usage-unreported` warning, and `usage.requests` shall be `0` so the reuse stays
   distinguishable (finding M2; `tokenCount` already returns `null` for missing usage and `0` for a
   reported 0, `model-call.ts:435-440`).
2. The implementation plan shall record which provider path produced the observed `0` (RDF §4.4,
   `model-call.ts:249-250,435-440`) or state that it could not be reproduced and how it was tried.

### R20. Consumers, skills and backward compatibility

1. The orchestration, lane-assignment and agent-lanes skills (both copies) shall instruct the agent
   to read `phases[].do`, `why`, `confidence`, `fallbacks`, `warnings`, `reviews`, `unavailable`,
   `lanes`, `learn`, and to request `detail:'trace'` only to audit or dispute a pick; no skill shall
   reference a default-mode field that the brief no longer contains.
2. The `ptah_route_decide` tool description and MCP input schema (`MCP/route-tools.ts:43-129`) shall
   document `detail` and the brief, and the flattened input schema shall still validate through zod.
3. The host reminder (`routing-reminder.format.ts:21-43,68-98`), route records
   (`route-record.registry.ts:53-103`), the decision-summary log (`decision-summary.ts:14-62`),
   spawn resolution (`spawn-route-resolver.ts:254-296`) and outcome facts
   (`lane-completion-outcome.ts:103-115`) shall produce the same outputs for the same decision as
   before, except where R13-R17 change the decision itself.
4. Every capability in `parity-inventory.md` marked `keep` or `move` shall be reachable in brief or
   trace mode, with the test named there.

### R21. Recent usage-limit failures count as limit evidence (added by orchestrator after Gate-1 review)

Evidence: context.md live observations — a pinned grok spawn reported `routingBypass.reason:
"at-limit"` while `ptah_agent_list` showed grok as "no usage source", and the lane then failed in 7 s
with stop-reason `usage-limit`.

1. A lane whose most recent run in the last 6 hours ended with `failureClass: 'usage-limit'`, and
   which has no newer successful run, shall be treated as `limit: 'near'` with a
   `recent-usage-limit` warning (new `WarningCode`), even when its usage source is absent. The
   block this warning rides on is not a flat 60-minute window: a parsed, still-future reset
   overrides and the lane blocks until that reset; with no parse and a non-`unknown` engine state,
   that engine state stands and no extra block is added; with no parse and an `unknown` engine, the
   existing ~60-minute `RECENT_FAILURE_BLOCK_MS` bound applies. (Implemented/clarified by
   TASK_2026_2408_b61a.)
   Acceptance: given one `usage-limit` outcome 10 minutes old and no usage source, the card naming
   that lane carries `recent-usage-limit` and its confidence band is `low` (R4.2).
2. When a spawn is pinned to a lane the spawn ranking classifies as `at-limit`, the spawn result
   shall carry a structured warning `{ code: 'pinned-at-limit', lane, alternative }` in addition to
   today's advisory `routingBypass`. Acceptance: spawn-resolver spec asserts the warning for an
   at-limit pin. (Refusing the pin stays out of scope; pins win.)
3. Capacity failures still do not lower quality scores (memory: lane-routing-outcome-timeout-reasons);
   this requirement only affects limit state and warnings.

## Decision Brief schema sketch

Names and enums are the requirement; the zod layout and module placement are the architect's.

```ts
type Detail = 'brief' | 'trace';
type Band = 'high' | 'medium' | 'low';
type DecidedBy = 'evidence' | 'seed' | 'preference' | 'limit' | 'policy-override' | 'pin'
  | 'model-choice' | 'rotation' | 'tie-break' | 'only-eligible';
type FallbackTrigger = 'at-limit' | 'spawn-failed' | 'spawn-refused' | 'run-failed' | 'review-rejected';
type WarningCode = 'lane-default-model' | 'cold-evidence' | 'tie-break' | 'decided-by-rotation'
  | 'model-list-timeout' | 'limit-unknown' | 'near-limit' | 'near-limit-concentration'
  | 'independence-weakened' | 'effort-below-policy' | 'effort-not-sent' | 'question-cap'
  | 'policy-override' | 'no-fallback' | 'seed-stale' | 'seed-unmatched' | 'usage-unreported'
  | 'model-proposal-rejected' | 'partial-limit' | 'reviews-ignored';

// `args` never holds `tool`, `task`, `prompt`, `description` or `branch`; the orchestrator adds the
// phase prompt (and `branch` for a child session) before the call (R2, finding B1).
type SpawnArgs =
  | { tool: 'ptah_agent_spawn'; args: { cli?: string; ptahCliId?: string; model?: string;
      modelTier?: 'haiku' | 'sonnet' | 'opus'; effort?: Effort; taskKind: OutcomeTaskKind;
      route: { routeId: string; phaseId: string } } }
  | { tool: 'Agent'; args: { subagent_type: string; model: 'haiku' | 'sonnet' | 'opus' } }
  | { tool: 'ptah_session_start'; args: { model?: string; effort?: Effort } }; // child session

type ReportPrefill =                                          // R11, finding B2
  | { kind: 'deliverables'; taskKind: OutcomeTaskKind; routingSource: 'model' | 'ranking' | 'pin' }
  | { kind: 'review' };

interface Warning { code: WarningCode; lane?: string; detail?: string /* ≤120, host text */ }

interface Card {
  phase: string; kind: PhaseKind;
  status: 'chosen' | 'unavailable';
  source: 'model' | 'ranking' | 'pin';
  do: SpawnArgs | null;                                       // null only when unavailable
  why: string;                                                // ≤160
  confidence: { band: Band; n: number; margin: number | null;
                limit: 'room' | 'near' | 'unknown'; decidedBy: DecidedBy } | null;
  fallbacks: { on: FallbackTrigger[]; do: SpawnArgs }[];      // 0..2
  warnings: Warning[];
  reviews?: { covers: string[]; authorFamilies: string[]; reviewerFamily: string | null };
  report?: ReportPrefill;                                      // chosen cards only
  exclusion?: { reason: 'no-eligible-candidate' | 'reviewer-family' | 'pin-unavailable'
                | 'missing-capability'; needsDisclosedFallback: boolean };   // unavailable only
  truncated?: ('fallbacks' | 'warnings')[];
  // detail:'trace' adds: candidates[], explanation, reason, score, tier, effortCheck,
  // provenance, modelProposal{option,value,confidence}, fallbackCause, confidence(model), excludedBy
}

interface RouteBrief {
  stage: 'gate-0.1'; detail: Detail; routeId: string;
  issuedAt: string; expiresAt: string; refreshIf: ('expired' | 'host-restarted'
    | 'lane-state-changed' | 'route-evicted')[];
  decidedBy: { mode: 'model' | 'ranking' | 'mixed'; decisionModel: string | null;
               asked: string[]; notAsked: string[] };
  phases: Card[];
  unavailable: { executor: string; state: 'not-installed' | 'disabled' | 'at-limit'
                 | 'missing-capability' | 'capability-unknown' }[];  // whole executor only (R8.1)
  lanes: { lane: string; phases: string[]; limit: LaneLimitState;
           window?: { name: string; usedPct: number | null; resetsAt: string | null };
           modelsAtLimit?: { models: string[]; window: string };   // R8.2, finding S4
           projectedBurn: null /* P2 */ }[];
  warnings: Warning[];                                         // route-level
  evidence: { cold: { lane: string; taskKind: string; n: number }[];
              next: { phase: string; try: { executor: string; model?: string }; why: string } | null };
  learn: { tool: 'ptah_outcome_report';
           afterRun: { deliverables: ['target', 'paths', 'taskId'];
                       review: ['target', 'verdict', 'reviewerRunId'] };
           onFallback: { routingSource: 'pin' } };
  usage: { requests: number; inputTokens: number | null; outputTokens: number | null };
  // detail:'trace' adds: excluded[], reasons[], overallSource, overallConfidence, usage.costUsd;
  // after compaction a trace result may carry today's traceOmitted marker (R1.2, finding S5)
}
```

## Worked example — the reference 9-phase route

The raw JSON of the reviewed result is not in the task folder, so this example reconstructs the
route from context.md: lane states at 17:05Z (codex near-limit weekly 91%; antigravity Claude/GPT
window at limit, Gemini unknown; kimi confirmed room; grok and opencode no usage source; claude
disabled; copilot/cursor/pi not installed; Anubis Code Ptah CLI available) and the observed picks
(codex for plan, architecture and implement; antigravity Gemini for design-review). Totals, `n` and
model ids are **illustrative**; the structure, enums and rules are the requirement. Picks shown are
what P1 rules produce (reviewer family scoped, effort floor, stakes-ordered questions); P1 does not
spread load, so codex still carries three phases — but the agent now sees it.

The example is unabbreviated: full route ids and a complete `do` for every fallback. Minified
with `JSON.stringify` it measures 10,393 bytes (re-measured after the B1/B2/S3/S4/M4 revisions;
the earlier 7,407 B figure abbreviated route ids and most fallbacks). It illustrates the contract;
the size oracle for R1.5 is the assembler's spec fixture.

```json
{
  "stage": "gate-0.1", "detail": "brief",
  "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37",
  "issuedAt": "2026-12-05T17:20:04Z", "expiresAt": "2026-12-05T17:50:04Z",
  "refreshIf": ["expired", "host-restarted", "lane-state-changed", "route-evicted"],
  "decidedBy": { "mode": "mixed", "decisionModel": "system-one:claude-haiku-5",
                 "asked": ["code-review", "implement"], "notAsked": ["tests", "architecture-review"] },
  "phases": [
    { "phase": "plan", "kind": "plan", "status": "chosen", "source": "ranking",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "codex", "model": "gpt-6.2-sol", "effort": "xhigh",
              "taskKind": "plan", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "plan" } } },
      "why": "codex 63 vs kimi 55 (+8), evidence n=6; effort held at policy xhigh (learned low, n<10)",
      "confidence": { "band": "low", "n": 6, "margin": 8, "limit": "near", "decidedBy": "evidence" },
      "fallbacks": [
        { "on": ["at-limit", "spawn-failed", "spawn-refused"], "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi",
          "model": "kimi-k3", "effort": "high", "taskKind": "plan",
          "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "plan" } } } },
        { "on": ["at-limit", "spawn-failed", "spawn-refused", "run-failed"],
          "do": { "tool": "Agent", "args": { "subagent_type": "software-architect", "model": "opus" } } } ],
      "warnings": [ { "code": "near-limit", "lane": "codex" } ],
      "report": { "kind": "deliverables", "taskKind": "plan", "routingSource": "ranking" } },

    { "phase": "plan-review", "kind": "review", "status": "chosen", "source": "ranking",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "grok", "model": "grok-5", "effort": "high",
              "taskKind": "review", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "plan-review" } } },
      "why": "grok 68 vs kimi 60 (+8), evidence n=18; author family codex excluded",
      "confidence": { "band": "high", "n": 18, "margin": 8, "limit": "unknown", "decidedBy": "evidence" },
      "reviews": { "covers": ["plan"], "authorFamilies": ["codex"], "reviewerFamily": "grok" },
      "fallbacks": [ { "on": ["spawn-failed", "spawn-refused", "run-failed"], "do": { "tool": "ptah_agent_spawn", "args": {
        "cli": "kimi", "model": "kimi-k3", "effort": "high", "taskKind": "review",
        "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "plan-review" } } } } ],
      "warnings": [ { "code": "limit-unknown", "lane": "grok", "detail": "no usage source" } ],
      "report": { "kind": "review" } },

    { "phase": "architecture", "kind": "architecture", "status": "chosen", "source": "ranking",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "codex", "model": "gpt-6.2-sol", "effort": "xhigh",
              "taskKind": "plan", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "architecture" } } },
      "why": "codex 63 vs kimi 55 (+8), plan evidence n=6; effort held at policy xhigh",
      "confidence": { "band": "low", "n": 6, "margin": 8, "limit": "near", "decidedBy": "evidence" },
      "fallbacks": [
        { "on": ["at-limit", "spawn-failed", "spawn-refused"], "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi",
          "model": "kimi-k3", "effort": "high", "taskKind": "plan",
          "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "architecture" } } } },
        { "on": ["at-limit", "spawn-failed", "spawn-refused", "run-failed"],
          "do": { "tool": "Agent", "args": { "subagent_type": "software-architect", "model": "opus" } } } ],
      "warnings": [ { "code": "near-limit", "lane": "codex" } ],
      "report": { "kind": "deliverables", "taskKind": "plan", "routingSource": "ranking" } },

    { "phase": "architecture-review", "kind": "review", "status": "chosen", "source": "ranking",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi", "model": "kimi-k3", "effort": "high",
              "taskKind": "review", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "architecture-review" } } },
      "why": "kimi 60 vs grok 58 (+2), tie-break on confirmed room inside the band, n=4",
      "confidence": { "band": "low", "n": 4, "margin": 2, "limit": "room", "decidedBy": "tie-break" },
      "reviews": { "covers": ["architecture"], "authorFamilies": ["codex"], "reviewerFamily": "kimi" },
      "fallbacks": [ { "on": ["spawn-failed", "spawn-refused", "run-failed"], "do": { "tool": "ptah_agent_spawn", "args": {
        "cli": "grok", "model": "grok-5", "effort": "high", "taskKind": "review",
        "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "architecture-review" } } } } ],
      "warnings": [ { "code": "tie-break" }, { "code": "question-cap" } ],
      "report": { "kind": "review" } },

    { "phase": "design", "kind": "design", "status": "chosen", "source": "ranking",
      "do": { "tool": "Agent", "args": { "subagent_type": "ui-ux-designer", "model": "opus" } },
      "why": "ui-ux-designer 100 vs antigravity 55 (+45), policy-override for design; n=0",
      "confidence": { "band": "low", "n": 0, "margin": 45, "limit": "unknown", "decidedBy": "policy-override" },
      "fallbacks": [ { "on": ["spawn-failed", "run-failed"], "do": { "tool": "ptah_agent_spawn", "args": {
        "cli": "antigravity", "model": "gemini-4-hydrogen-high", "taskKind": "docs",
        "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "design" } } } } ],
      "warnings": [ { "code": "policy-override" }, { "code": "cold-evidence" },
                    { "code": "partial-limit", "lane": "antigravity" } ],
      "report": { "kind": "deliverables", "taskKind": "docs", "routingSource": "ranking" } },

    { "phase": "design-review", "kind": "review", "status": "chosen", "source": "model",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "antigravity", "model": "gemini-4-hydrogen-high",
              "taskKind": "review", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "design-review" } } },
      "why": "antigravity 60 vs grok 60 (0), model-choice; Gemini only, n=0",
      "confidence": { "band": "low", "n": 0, "margin": 0, "limit": "unknown", "decidedBy": "model-choice" },
      "reviews": { "covers": ["design"], "authorFamilies": ["subagent"], "reviewerFamily": "antigravity" },
      "fallbacks": [ { "on": ["at-limit", "spawn-failed", "spawn-refused"], "do": { "tool": "ptah_agent_spawn", "args": {
        "cli": "grok", "model": "grok-5", "effort": "high", "taskKind": "review",
        "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "design-review" } } } } ],
      "warnings": [ { "code": "cold-evidence" }, { "code": "limit-unknown", "lane": "antigravity" },
                    { "code": "partial-limit", "lane": "antigravity" }, { "code": "effort-not-sent" } ],
      "report": { "kind": "review" } },

    { "phase": "implement", "kind": "implement", "status": "chosen", "source": "model",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "codex", "model": "gpt-6.2-sol", "effort": "max",
              "taskKind": "implement", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "implement" } } },
      "why": "codex 80 vs backend-developer 62 (+18), evidence n=11 (seed + local); decision model agreed",
      "confidence": { "band": "low", "n": 11, "margin": 18, "limit": "near", "decidedBy": "evidence" },
      "fallbacks": [
        { "on": ["at-limit", "spawn-failed", "spawn-refused", "run-failed"],
          "do": { "tool": "Agent", "args": { "subagent_type": "backend-developer", "model": "opus" } } },
        { "on": ["at-limit", "spawn-failed", "spawn-refused"], "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi",
          "model": "kimi-k3", "effort": "high", "taskKind": "implement",
          "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "implement" } } } } ],
      "warnings": [ { "code": "near-limit", "lane": "codex" } ],
      "report": { "kind": "deliverables", "taskKind": "implement", "routingSource": "model" } },

    { "phase": "tests", "kind": "tests", "status": "chosen", "source": "ranking",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "opencode", "model": "lane-default",
              "taskKind": "tests", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "tests" } } },
      "why": "opencode 55 vs kimi 55 (0), rotation turn; tests n=1",
      "confidence": { "band": "low", "n": 1, "margin": 0, "limit": "unknown", "decidedBy": "rotation" },
      "fallbacks": [
        { "on": ["spawn-failed", "spawn-refused", "run-failed"], "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi",
          "model": "kimi-k3", "effort": "medium", "taskKind": "tests",
          "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "tests" } } } },
        { "on": ["spawn-failed", "spawn-refused", "run-failed"],
          "do": { "tool": "Agent", "args": { "subagent_type": "senior-tester", "model": "sonnet" } } } ],
      "warnings": [ { "code": "decided-by-rotation" }, { "code": "lane-default-model" },
                    { "code": "cold-evidence" }, { "code": "question-cap" } ],
      "report": { "kind": "deliverables", "taskKind": "tests", "routingSource": "ranking" } },

    { "phase": "code-review", "kind": "review", "status": "chosen", "source": "model",
      "do": { "tool": "ptah_agent_spawn", "args": { "cli": "grok", "model": "grok-5", "effort": "xhigh",
              "taskKind": "review", "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "code-review" } } },
      "why": "grok 68 vs kimi 60 (+8), evidence n=18; authors codex and opencode excluded",
      "confidence": { "band": "high", "n": 18, "margin": 8, "limit": "unknown", "decidedBy": "evidence" },
      "reviews": { "covers": ["implement", "tests"], "authorFamilies": ["codex", "opencode"],
                   "reviewerFamily": "grok" },
      "fallbacks": [
        { "on": ["spawn-failed", "spawn-refused", "run-failed"], "do": { "tool": "ptah_agent_spawn", "args": { "cli": "kimi",
          "model": "kimi-k3", "effort": "xhigh", "taskKind": "review",
          "route": { "routeId": "7f3c9a2e-5b1d-4e8a-9c6f-2d0b8e4a1c37", "phaseId": "code-review" } } } },
        { "on": ["spawn-failed", "spawn-refused", "run-failed"],
          "do": { "tool": "Agent", "args": { "subagent_type": "code-logic-reviewer", "model": "opus" } } } ],
      "warnings": [ { "code": "limit-unknown", "lane": "grok" } ],
      "report": { "kind": "review" } }
  ],
  "unavailable": [
    { "executor": "claude", "state": "disabled" },
    { "executor": "copilot", "state": "not-installed" },
    { "executor": "cursor", "state": "not-installed" },
    { "executor": "pi", "state": "not-installed" }
  ],
  "lanes": [
    { "lane": "codex", "phases": ["plan", "architecture", "implement"], "limit": "near-limit",
      "window": { "name": "weekly", "usedPct": 91, "resetsAt": "2026-12-08T00:00:00Z" }, "projectedBurn": null },
    { "lane": "grok", "phases": ["plan-review", "code-review"], "limit": "unknown", "projectedBurn": null },
    { "lane": "kimi", "phases": ["architecture-review"], "limit": "confirmed-room", "projectedBurn": null },
    { "lane": "antigravity", "phases": ["design-review"], "limit": "unknown",
      "modelsAtLimit": { "models": ["claude-*", "gpt-*"], "window": "Claude/GPT" }, "projectedBurn": null },
    { "lane": "opencode", "phases": ["tests"], "limit": "unknown", "projectedBurn": null }
  ],
  "warnings": [
    { "code": "near-limit-concentration", "lane": "codex", "detail": "3 primaries at weekly 91%" },
    { "code": "seed-unmatched", "detail": "codex gpt-5.6-sol/max, gpt-5.6-terra/max" },
    { "code": "usage-unreported" }
  ],
  "evidence": {
    "cold": [ { "lane": "antigravity", "taskKind": "review", "n": 0 },
              { "lane": "subagent", "taskKind": "docs", "n": 0 },
              { "lane": "opencode", "taskKind": "tests", "n": 1 } ],
    "next": { "phase": "tests", "try": { "executor": "kimi", "model": "kimi-k3" },
              "why": "kimi tests n=0 with confirmed room; one delivered run moves its cell 5 points" }
  },
  "learn": { "tool": "ptah_outcome_report",
             "afterRun": { "deliverables": ["target", "paths", "taskId"],
                           "review": ["target", "verdict", "reviewerRunId"] },
             "onFallback": { "routingSource": "pin" } },
  "usage": { "requests": 1, "inputTokens": 2140, "outputTokens": null }
}
```

What the agent can now do that it could not before: spawn every phase from `do.args` plus its phase
prompt; see that
codex holds three phases at 91% weekly before it spawns, and either accept or reroute architecture
to its kimi fallback; see that the final code review is staffed (grok) and independent of both
authors; know that tests and design-review rest on n≤1 and deserve a closer review; report outcomes
by merging `report` with the `learn.afterRun` fields; see that antigravity still has Gemini
although its Claude/GPT window is spent; trust the two grok reviews (`high`) more than the
codex plan (`low`, near limit); and know when to re-decide.

## Moat — what competitors cannot produce

From RL §1-5. Each element below needs local, cross-vendor state that per-request routers, gateways
and single-vendor tools do not have.

| Brief element | Why competitors cannot produce it | RL reference |
|---|---|---|
| Per-phase card with `confidence.n` from the user's own outcomes | Routers learn per request from global or hosted data (Not Diamond, RouteLLM, OpenRouter spend share); vendors see only their own models | §2a, §2d, white space #1 |
| `reviews` block with enforced author ≠ reviewer family (P3: measured catch rate) | No product enforces cross-family review; it needs the author's family across vendors | §2b, white space #2 |
| `lanes` ledger with consumer-plan windows across vendors (P2: burn forecast) | Gateways see API-tier rate limits; Copilot/Cursor see only their own plan; OSS quota switchers have no quality or phase model | §2c, white space #3 |
| `why` with runner-up margin and decisive factor; `unavailable` with named causes | Competitors return a model id or a UI label | §2e, white space #4, #5 |
| Triggered `fallbacks` with complete spawn args | Gateways fail over invisibly; none tell the orchestrator in advance | white space #5 |
| Data-derived confidence band (never model self-report) | Verbalised LLM confidence is overconfident; a band needs the local sample count | §3 "Calibrated confidence" |
| `learn` contract closing the loop per phase | Not Diamond has feedback but not typed per-phase outcomes; nobody else has a local loop | white space #7 |
| Whole-roster view (`lanes`, `reviews`, P2 optimizer; machine-wide running-lane load is P2, not P1) | Everyone routes one step at a time | white space #6 |

The defensible claim (RL §2b) is "different family and fresh context, with measured catch rate",
not "different family is always better"; P1 states the rule, P3 measures it.

## Consumers to update and backward-compatibility rules

From ROC §1-5. "Update" means the consumer must change in this PR; "verify" means it must keep
working unchanged and a test must prove it.

| Consumer | Location | Action |
|---|---|---|
| Result schema | `LR/contracts/route-decide-result.schema.ts` | update: brief schema; trace = brief + today's fields |
| Args schema | `LR/contracts/route-decide-args.schema.ts:66-97` | update: `detail` on gate-0.1 |
| Assembler / reasons | `LR/pipeline/assemble-gate.ts`, `LR/reasons/compile-reasons.ts`, `LR/reasons/confidence.ts` | update |
| Selection | `LR/ranking/hard-constraints.ts`, `LR/pipeline/phase-plan.ts`, `LR/ranking/score.ts`, `LR/route-decide.service.ts`, `LR/pipeline/model-refine.ts`, `LR/pipeline/preflight-answer.ts` | update (R13-R18) |
| MCP tool | `MCP/route-tools.ts`, `MCP/tool-description.builder.ts`, `MCP/route-tool-handlers.ts`, `MCP/tool-result-budget.ts` | update: description, input, compaction scope |
| Skills (agent-facing contract) | `.claude/skills/orchestration/SKILL.md`, `.../references/lane-assignment.md`, `.claude/skills/agent-lanes/SKILL.md` and the `plugins/ptah-core/skills/` copies | update (R20.1) |
| Host reminder | `libs/backend/rpc-handlers/src/lib/chat/host-routing/routing-reminder.format.ts`, `host-routing.coordinator.ts` | verify |
| Route records / spawn | `LR/route/route-record.registry.ts`, `MCP/spawn-route-resolver.ts` | verify (D6) |
| Outcome facts | `libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-completion-outcome.ts`, lane-outcome schema | verify; R18.3 for proposal labels |
| Log | `LR/reasons/decision-summary.ts` | update only if it reads moved fields from the serialized result; otherwise verify |
| UI | none (ROC headline) | — |

Backward-compatibility rules:

1. The default result shape changes (D6). Agents on an updated skill read the brief; an agent that
   needs the old trace asks for `detail:'trace'`, which contains every field it had before plus the
   brief.
2. Strict schemas cut both ways (ROC §5): every spec that parses results with `GateResultSchema`
   must parse with the schema of the mode it requested.
3. Internal consumers that read the in-process decision object (host reminder, route records, log,
   outcomes) must not depend on which mode was serialized.
4. Persisted outcome fields keep their meaning; no migration in P1.
5. Both skill copies ship in the same PR; the plugin copy must not lag the `.claude` copy.

## Non-functional requirements

- Size: R1.5 (≤ 12,288 bytes for the reference fixture) and R1.6 (40 phases untruncated, 75 with
  fallbacks and warnings cut, larger briefs the existing over-budget error, within the 64,000-char
  / 25,600-token budget).
- Latency: the brief shall add no network call and no decision-model call; the gate deadline
  (8 s, 250 ms return reserve, `routing-constants.ts:46-49`) is unchanged and still enforced.
- Determinism: R4.4 — identical inputs and state give identical bands and fallbacks.
- Security: warning `detail` and `why` are host-generated text only (R6.9); no request text, model
  output or tool output is echoed into them.
- Compatibility: Electron host first; the MCP tool behaves the same in every host that registers it.

## Stakeholders

| Stakeholder | What they need from this change | How they will judge it |
|---|---|---|
| Orchestrating agent (Claude Code / Ptah sessions) | Spawn-ready args, fallbacks, warnings, review coverage in a small payload | Spawns every phase from `do` with no hand assembly; never sees a starved final review when a non-author family exists |
| User | Trustworthy staffing, visible load and evidence, "a feature that doesn't exist elsewhere" | Reads `why`/`warnings` and recognises the decision; sees the codex concentration before it bites |
| Learning store (lane-outcomes) | Correct `taskKind`/`routingSource` reports | `report` + `learn.afterRun` fields pass `OutcomeReportArgsSchema` (R11.3); no new mislabels introduced |
| P2-P4 implementers | Reserved fields and stable enums | P2/P3/P4 fill `projectedBurn`, catch-rate and seed cells without a contract break |

## Risks

| Risk | Likelihood | Impact | Mitigation |
|---|---|---|---|
| Agents on stale skill text still read `candidates`/`explanation` by default and degrade silently (skills are prompt contracts, ROC §5) | MEDIUM | HIGH | Ship skills and tool description in the same PR (R20); reviewer greps both skill copies for every removed default-mode field name; owner: P1 implementer + code-style reviewer |
| Brief exceeds 12 KB on real routes with long phase ids and two full fallbacks, or a large route hits the over-budget error | MEDIUM | MEDIUM | Reference-fixture size test plus 40-phase and 75-phase tests and a 100-phase/64-char error test (R1.5-R1.6); owner: P1 tester |
| Reviewer-family narrowing (R7) lets a same-vendor-different-family pair through (e.g. Claude subagent reviewing Anubis Code / anthropic-api work) | MEDIUM | MEDIUM | R7.7 makes same-vendor executors one family with a test; architect documents how the family is derived; owner: architect + P1 tester |
| Effort floor (R14) raises cost/latency of plan and review phases on near-limit lanes | MEDIUM | MEDIUM | `near-limit` warning and fallbacks surface it; P2 optimizer weighs it; owner: P2 |
| Changing limit parts (R16) and question order (R13) shifts existing picks and rotation state | HIGH | LOW | Spec fixtures updated with explicit expected picks; parity test for routes without limit/weight differences; owner: P1 implementer |
| Fallback spawns on the same route record as pin overrides, mixing fallback runs into pin evidence | HIGH | LOW | `learn.onFallback` states it (R11.2); P3 adds a `fallback` source; owner: P3 |

## Open questions

- Briefs over the R1.6 bounds (more than ~75 phases with 32-character ids) return the existing
  over-budget error. Whether large routes should page or drop `why` to a shorter form is a P2
  question; no real route near that size has been observed. Owner: P2 architect.

- Should `expiresAt`'s advisory constant be the limit-evidence freshness window, or a fixed route
  lifetime? Evidence cannot settle it because the registry has no clock today (ROC G2). Architect
  picks; P2 makes it enforced.
- For `evidence.next`, should the experiment ever be suggested on a near-limit lane? R10.2 excludes
  it; the user may prefer to spend expiring quota (RL white space #3) — revisit in P2.
- Does the user want the decision model shown by vendor/model name in `decidedBy.decisionModel`, or
  only by id? Product wording; not blocking.

## Decisions

| Decision | Options considered | Evidence | Reversible |
|---|---|---|---|
| Size budget 12,288 bytes (revised from 8,192, finding M4) | 6 KB with fallbacks as deltas on the primary `do`; 8 KB as first drafted; 12 KB with complete, unabbreviated fallback `do` | The first 7,407 B figure abbreviated route ids and most fallbacks. The unabbreviated worked example, re-measured after `do` became `{tool,args}` (B1) and every card gained `report` (B2), is 10,393 B minified; 12,288 leaves ~15% for longer model and decision-model ids. Deltas need a merge rule the agent can get wrong, which re-creates hand assembly (ROC G5). Still ~70% below the observed ~40 KB | yes |
| Ledger is descriptive in P1 (`projectedBurn: null`) | Full ledger with burn now; stub only; descriptive counts + window | Counts and limit state exist at assembly; window/reset exist in the usage source `ptah_agent_list` shows; burn needs per-phase token history that is aggregated but never used (RDF §6.3) and an optimizer to act on it — that is P2 | yes |
| Confidence band thresholds from existing constants (n≥10, margin>5, n<3) | Invent thresholds; reuse `BLEND_PRIOR_WEIGHT`, `CLOSENESS_BAND`, `EXPLORATION_MIN_SAMPLES` | At n=k=10 local evidence weighs equal to the prior (`blend.ts:43-54`); 5 is the band inside which picks are "tied" (`closeness-band.ts:3-5`); n<3 is where exploration still applies | yes (P3 calibrates) |
| Effort-floor exception at n ≥ 10 | n≥3, n≥10, never | Same constant as above; RDF F3 shows n=2 beats an unsampled policy effort by 8 points | yes |
| `do` = `{tool, args}`; phase prompt added by the orchestrator (B1) | Flat `do` with `tool` key; `do` including `task`; `{tool, args}` without the prompt | `AgentSpawnArgsSchema` and `SessionStartArgsSchema` are `.strict()` and require `task` (and `branch`) (`MCP/agent-spawn-args.schema.ts:87-138`, `MCP/session-tool-args.schema.ts:45-73`); a flat `tool` key fails `.strict()`; the prompt can be 8,000 chars per phase and belongs to the phase handoff | yes |
| Outcome prefill per card, no outcome-schema change (B2) | Change `OutcomeReportArgsSchema`; one `bind` map; per-card `report` prefill + `learn.afterRun` | P1 excludes the outcome-store schema (D6); the review kind accepts no `taskKind`/`routingSource`, so the prefill must differ by kind (`lane-outcome.schema.ts:20-44`) | yes |
| `unknown` limit no longer blocks `high` (S3) | Keep `limit = room` for `high`; only `near` forces `low` | `no-usage-source` is a kind of unknown (`score.ts:494-505`); requiring `room` makes `high` unreachable for grok/opencode however strong their evidence; the quota fact stays in `limit-unknown` | yes (P3 calibrates) |
| Exploration credit in `parts.exploration` keeps ranking order (S7) | Rank by the explored pair's own total; keep exploit total but label the gap | Ranking by the lower explored total would end most exploration turns with a loss to another lane, which changes behaviour P1 does not set out to change; `score.ts:315` ranks by the exploit total today. Parts still sum and describe one pair | yes |
| Same-vendor executors are one family (R7.7) | Leave as a risk; require it now | Reviewer differentiator note; independence by string compare is what the risk doubted; acceptance is outcome-only, derivation left to the architect | yes |
| Trace = brief + today's fields (superset) | Trace as today's shape only; superset | An agent that asks for trace never needs a second call; compaction trims trace fields only | yes |
| Spawn-result `agentId` (ROC G9) out of P1 | Include; separate bugfix | Different contract (spawn result), not the gate result; D6 keeps the spawn path unchanged | yes |

## Handoff

- Next specialist: software-architect.
- Why: the requirements fix the contract names and the selection rules; the open shape questions are
  where the brief is assembled relative to the in-process decision object, how trace mode reuses
  today's assembler and compaction, and family identity for review independence.
