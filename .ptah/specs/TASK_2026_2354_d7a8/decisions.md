# Decisions — TASK_2026_2354_d7a8

| # | Decision | Evidence | By |
| --- | --- | --- | --- |
| D1 | Task type FEATURE, depth Full. | Pre-flight returned `source: skill-table`, `fallbackCause: model-cold`, confidence null, `usage.requests: 0`, no model proposal. Skill table: "implement/add" and 4 libraries. | orchestrator |
| D2 | Lanes `enabled`, approval mode `lane-review`. | Current user instruction: "orchestrate a solid fix ... with codex and agy as main implementors, others as reviewers". | user |
| D3 | Implement phases pinned to `codex` and `antigravity`. | Same user instruction. Gate 0.1 `source: pin` for both rows. | user |
| D4 | antigravity model `claude-opus-5-5-medium`, not the roster value `gemini-4-hydrogen-high`. | User asked for the Opus model. The id is the saved `agentOrchestration.antigravityModel`. | user |
| D5 | codex model `gpt-6.2-astra` ("astra mode"), not the saved `gpt-6.2-sol`. | User asked for Astra and confirmed "astra 6.2". The id is in the live Codex cache `~/.codex/models_cache.json` (slugs `gpt-6.2-astra`, `gpt-6-astra`). | user |
| D6 | `plan` on Kimi Code (roster, total 62). `plan-review` on a subagent, not the roster lane. | Document review must be cross-side. The roster chose Kimi Code for both. | orchestrator |
| D7 | `architecture` on the `software-architect` subagent. `architecture-review` on Kimi Code (roster, total 79). | Subagent reason: the design crosses 4 libraries and needs this session's measurements. The review stays cross-side. | orchestrator |
| D8 | Code review and tests on Kimi Code (roster). codex and antigravity are excluded by `reviewer-family`. grok is AT LIMIT. | Gate 0.1 roster, `ptah_agent_list`. | orchestrator |
| D9 | No request to Ollama `/v1/systemone` on this machine. | Two requests ended the session (1.9 GB free, 5.8 GB model). | orchestrator |
| D10 | Gate 1 first review: REVISE (2 blocking, 7 serious). One revision round to the author lane. | `task-description-review.md`. | orchestrator |
| D11 | The saved preferred agent order is a ranking boost only (12, 8, 4, 2), never a pin. An at-limit lane never wins. | User answer, 2026-11-29. | user |
| D12 | Record the task type and depth that a session used next to the model proposal, for later calibration. Record only, no tuning in this task. | User answer, 2026-11-29. | user |
| D14 | Gate 1 passed (`lane-review` mode). Author Kimi Code (CLI lane), reviewer team-leader subagent (in-process, cross-side). Rounds: review, revise 1, re-review, revise 2, final check APPROVED. | `task-description-review.md`, `task-description-review-2.md`. | reviewer |
| D15 | Architecture split into three parallel parts after a budget handoff: `plan-part-ab.md` (A+B, lane-1 codex), `plan-part-ce.md` (C+E, lane-2 antigravity), `plan-part-df.md` (D+F, lane-3 seed). The orchestrator merges them into `implementation-plan.md` and reconciles the Batch 0 contracts. | First architect stopped at 127,974 of 150,000 context tokens with most sections TODO. | orchestrator |
| D16 | The existing status prober's `POST {}` probes stay. R19 "never POSTs" means: a status probe never sends a POST that names a model (a body with `model`). A body without `model` cannot start a load. | Ollama `server.log` 2026-11-29: `12:36:34 | 400 | 1.31ms | POST "/v1/systemone"` (two times), no load lines. Model-named POSTs took 15 s and started loads. Reversible: the plan can drop the probes later. | orchestrator |
| D17 | Part CE split again after a second budget stop: CE-1 writes `plan-part-c.md` (classifier, coordinator, reminder). CE-2 completes `plan-part-ce.md` (guard, badge, Batch 0 contracts of CE). The orchestrator writes the lane-2 batches and token counts during the merge. | Part CE stopped at 120,534 of 150,000 context tokens. | orchestrator |
| D18 | Part AB completed by the orchestrator, not a third subagent: batch sizes estimated (chars / 3.6 + 10%), large files edited with range reads only, `rankForSpawn` keeps lanes only, the three checks closed. | Two budget stops in this lineage. The handoff rule: finish in the parent. `candidate-tools.ts:107-127`, `agent-spawn-dedupe.ts:26`. | orchestrator |
| D19 | Part DF open points closed by the orchestrator: no seed symbol is public, so removal is internal; the store gets lane families through a new optional `MatrixLoadInput.catalogLanes`. | `lane-routing/src/index.ts` (no seed export), git grep outside the library (no use), `capability-matrix.store.ts:89-99`. | orchestrator |
| D20-D23 | Plan merged: shared-file ownership per wave, all shared contracts in B0 (lane-1), lane-2 batches written by the orchestrator, `catalogLanes` filled in `gather.ts` by D3. | `implementation-plan.md` § Reconciliation. | orchestrator |
| D24 | The user approved the D16 exception: status probes may send `POST {}` with no `model`; R19 amended. | User answer, 2026-11-29, after Gate 2 review open item. | user |
| D25 | Gate 2 first review: REVISE (4 blocking, 7 serious). Revision round 1 of 2: AB fixes and CE fixes by two architect subagents; index and DF fixes by the orchestrator. | `implementation-plan-review.md`. | orchestrator |
| D26 | Lane-2 batches rebuilt from the revised CE wiring steps (E1 to E7b, C1, C2, M1). The W1 types stay in B0, the `index.ts` export stays with the orchestrator, `expected-resolvable.ts` is edited once (E3), `guard` is optional until E7b. | `plan-part-ce.md` § Wiring steps; Gate 2 serious 1 and 6. | orchestrator |
| D27 | Gate 2 revision round 2 (last) made by the orchestrator as a bounded correction: registry `store` into AB2a and AB3 after AB2b; `TaskType` in the calibration types; `task` and prior calibration in every resolver call; D2 split into D2a and D2b; C2 owns reminder record cleanup. | `implementation-plan-review-2.md` new defects 1-4 and partial Blocking 1. | orchestrator |
| D28 | Gate 2 passed (`lane-review` mode). Reviewer Kimi Code (CLI lane); authors in-process. Rounds: review, revise 1, re-review, revise 2 (orchestrator bounded correction), final check APPROVED. Guard types moved out of B0 into E1b. | `implementation-plan-review.md`, `implementation-plan-review-2.md` § Round 2 check. | reviewer |
| D29 | lane-3 (seed, D1-D4) runs on a second codex instance (`gpt-6.2-astra`), file-disjoint from lane-1. Kimi Code stays the reviewer, so its family differs from every implementer. | User: "codex and agy as main implementors, others as reviewers". Write sets of D1-D4 are `matrix/*` only. | orchestrator |
| D30 | D4 split into research (researcher-expert subagent with web search, writes `research-seed-evidence.md`) and encoding (codex lane writes the asset from that file only). | Codex lanes have no Ptah MCP today (`rejected:forbidden`), so no `ptah_web_search`. Evidence stays separate from code and reviewable. | orchestrator |
| D31 | Ship the derived Terminal-Bench 4.1 rank-band labels in the packaged seed with license `NOASSERTION`, source URL and row label; no raw score table. | User answer, 2026-11-29. | user |
| D32 | A seed row applies only to its exact effort (codex rows: `max`). No any-effort inference. | User answer, 2026-11-29. | user |
| D33 | Research open questions: keep the antigravity `gemini-4-hydrogen-high` alias (the id is in the live antigravity list, gate 0.1 result); drop the two Kimi aliases (live ids not confirmed, R15) and record them as a gap; accept the GPT-5.6 stale date (2026-12-23). | `research-seed-evidence.md` § Open questions; `decisions.md` gate 0.1 table (antigravity model). | orchestrator |
| D34 | Follow-up for E2 and the wave review: a `loads: true` ticket sets `loadInFlight` with no expiry (`decision-guard.ts:308`, cleared only in `settle` at :189). E2 must call `settle` in a `finally` for every ticket. The reviewer checks it; if it is not provable, E2 adds a reservation expiry of `SYSTEM_ONE_LOAD_TIMEOUT_MS` plus margin. | Orchestrator read of `admitGuarded` and `settle`. | orchestrator |
| D35 | Network outage on this machine about 15:10-15:16Z: E2 (antigravity) failed two times at ACP `session/new`, AB2a (codex) and the wave 1 review (Kimi Code) made 0 tool calls. Not a task or limit failure. After the network returned: E2 respawned on its pinned lane, review resumed. | curl to api.openai.com, googleapis.com, google.com timed out at 12 s; Electron log: `KimiCodeAuth ECONNABORTED`, `CodexAccountUsage service-unavailable`, agy `/usage` killed 3 times; another session's lane also failed at 15:13. | orchestrator |
| D36 | Kimi Code review resumed with `force: true`. Its "at limit" state was error-derived from the outage; the same row showed 5-hour 5% and monthly 22%. Host defect to report: network errors are classified as a usage limit. | `ptah_agent_spawn` refusal text, 15:17Z. | orchestrator |
| D37 | Two one-line corrections by the orchestrator after the wave 2 related tests (3 failures in 1,250): the E2 "guard not registered" note logs at `debug`, not `info` (the route summary is the only `info` line per decision; its spec updated); the gate spec expects `calibration: null` in stored facts (AB2a writes it by design). The wave 2 review covers these lines. | `.ptah/tmp/w2-fix2.log`: 139 of 139 pass in the three affected specs. Reason for no lane resume: two lines, two lanes. | orchestrator |
| D38 | Follow-up for the modernization step: `pipeline/phase-plan.ts` (706 lines) and `route-decide.service.ts` (725 lines) now pass the 700-line lint warning. Not split in this task. | AB2a report, eslint `max-lines` warnings. | orchestrator |
| D39 | Wave 1 code review (Kimi Code, family kimi-code; implementers codex and antigravity): REVISE, 1 serious (antigravity seed alias has no effort, so a `*` profile breaks D32), 1 moderate (D34 confirmed). Fix round 1: serious sent back to the D4 lane. Moderate: closed for `DecisionCaller` by E2's single `finally` settle (`batch-E2-report.md` § Settle paths); every later guard caller must prove the same. | `code-logic-review-wave1.md`. | reviewer |
| D40 | The user authorized the coordinator to merge this task's pull requests with the admin flag (`gh pr merge --admin`), only when (1) the independent code reviews are complete with no open blocking or serious finding, and (2) every CI check of the PR head is green. Not authorized: force push, history rewrite, branch deletion, worktree removal, or a merge with a failed, pending or cancelled check. | User message, 2026-11-29 ~15:35Z: "you have full authority to merge prs when they are reviewed and ci is green with admin flag". Scope recorded as this task (the session's PRs); a broader standing rule needs the user to say so. | user |
| D41 | antigravity hit its Claude/GPT quota (reset about 16:43Z). The user moved the remaining lane-2 batches (E4, C2, E5, E6, E6b, E7a, E7b, M1) to codex `gpt-6.2-astra`. Reviews stay on Kimi Code, a different family from every implementer. Batches already done on antigravity (E1, E1b, E2, E3, C1) stay as they are. | User answer, 2026-11-29 ~15:41Z; `context.md` § Lane limits. | user |
| D42 | One-test fix by the orchestrator after the wave 3 related tests (1 failure in 1,292): `score-choice.spec.ts` "uses the seed prior until local evidence moves it" now passes its glm-5 seed-80 profile to `deriveChoiceEvidence`, as the store does in production. Its assertions are unchanged (expects 16). Cause: D2a made the no-profile fallback the packaged seed, which has no glm-5 row. | `.ptah/tmp/score-choice.log`: 22 of 22 pass. | orchestrator |
| D13 | The benchmark seed does not fix the `null` pre-flight value. The seed scores executors; pre-flight classifies the message. The fix is a rule-based host classifier. | `preflight-answer.ts:147-149`; review blocking 1. | orchestrator |

## Gate 0.1 result (routeId 89b97653-1dae-4704-a48f-292f875b0d25)

| Phase | Executor | Model | Total | Source | Fallback cause |
| --- | --- | --- | --- | --- | --- |
| plan | Kimi Code | lane-default (opus, high) | 62 | ranking | model-cold |
| plan-review | Kimi Code | lane-default (opus, high) | 79 | ranking | - |
| architecture | Kimi Code | lane-default (opus, high) | 62 | ranking | model-cold |
| architecture-review | Kimi Code | lane-default (opus, high) | 79 | ranking | - |
| implement-a | codex | gpt-6.2-sol (high) | 78 | pin | - |
| implement-b | antigravity | gemini-4-hydrogen-high (high) | 64 | pin | - |
| review | Kimi Code | lane-default (opus, high) | 79 | ranking | - |
| tests | Kimi Code | lane-default (sonnet, medium) | 69 | ranking | - |

`overallSource: ranking`, `overallConfidence: null`, `usage.requests: 0`.

## Defects seen in the gate result (inputs for the plan)

1. Every candidate has `limit: -5` and the result says `limits unavailable`, but
   `ptah_agent_list` knows that codex has confirmed room and grok is AT LIMIT.
   grok was the runner-up for the review phases with total 71.
2. Every `priorSource` is `neutral`. No seed value reached any candidate.
3. The antigravity row reported `gemini-4-hydrogen-high` while the saved setting is
   `claude-opus-5-5-medium`.
4. The gate result for 8 phases is about 25,000 tokens. That is too large to run for each
   user message.
