# Context — TASK_2026_2517_aee2

## User request (2026-12-17)

The routing decision (`ptah_route_decide`) must be the "second brain" of the main orchestrator:
an intelligent router that knows which model and effort to use per task. Today the orchestrator
calls it rarely, and when it does, it nearly always picks Codex and ignores the other CLI lanes.
The user asked earlier for routing priors built from public benchmarks and model categorizations
(which model, which effort, for which kind of task) and believed this already works. The system
must work without manual quick wins (pins, preferences). Re-investigate the architecture, find
why it goes wrong, and fix it.

## Evidence at start (trace route a0837255, 2026-12-17 18:33 UTC)

- implement phases: codex `gpt-6.2-sol` 96 (local, n=57) vs runner-ups 60–80. tests: codex 72,
  all other candidates pruned `below-band`. review: antigravity 81 (codex excluded by
  reviewer-family rule only).
- `learned` part is 0 for every lane, including codex with n=57.
- Non-codex lanes get `limit -5` (unknown limit state); exploration bonus only +5.
- Warning `seed-unmatched`: seed rows `codex/gpt-5.6-sol/max`, `codex/gpt-5.6-terra/max`,
  `antigravity/gemini-4-hydrogen-high/high` match no installed model.
- Excluded before scoring: kimi (at-limit), claude (disabled), copilot/cursor/opencode/pi
  (not installed).
- The UserPromptSubmit routing hook roster for this very request: plan=llama code,
  implement/research/tests/docs=codex, review=antigravity.

## Related memories

- lane-routing-seed-priors: seed priors keyed by exact model ID; stale IDs → seed-unmatched.
- capability-seed-model-priors: seed gives GPT-6.2 Sol a strong 80 prior; gap grows as it wins.
- capability-seed-benchmark-effort: seed rows are terminal-bench, effort `max`, implement only.
- lane-routing-configured-model-label: system CLI configured model not visible to router.
- lane-routing-score-ignores-cost: additive score has no cost term.

## Gate 0.1

- Preference source: memory `cli-lane-delegation-preference` (user wants heavy lane use).
- Lane mode: `enabled`. Approval mode: `lane-review`.
- Spawnable lanes (ptah_agent_list 18:3x UTC): codex (confirmed room), antigravity (unknown),
  grok (no usage source), llama code ptah-cli (confirmed room), unsloth intern ptah-cli
  (unknown). kimi at limit; claude disabled; copilot/cursor/opencode/pi not installed.

## Phases

| Phase | Kind | Executor | State |
| --- | --- | --- | --- |
| R1 scoring mechanics | research | codex lane cd0664ef (route f10820f5 p4) | delivered, accepted |
| R2 seed/benchmark data | research | antigravity lane f10e3772 (pin) | running |
| R3 adoption (why orchestrator skips router) | research | grok failed (limit) → llama code failed (ECONNREFUSED) → researcher-expert subagent (Claude) | delivered, accepted |

## Findings during setup

- grok lane e8c72422 failed at once: "Grok is rate limited: Weekly usage limit reached. It resets
  in 1 day." The router reported grok as limit `unknown` / `no-usage-source` and kept it ranked.
  So the router cannot see a lane's limit when the CLI has no usage source, and a usage-limit
  failure may not feed back into the limit state.
- llama code lane 65a93e76 (model kimi-k2.7-code:cloud) printed "API Error: Connection refused
  (ECONNREFUSED)", made 0 tool calls, and exited 0 as `completed` with verdict `no-deliverable`.
  An infrastructure failure looks like a normal non-delivery.
- Every spawn bypass result named codex `gpt-6.2-sol` effort `max` (total 91–96) as the
  alternative, also for pure read-only research.
| Synthesis | research | coordinator | done (research-synthesis.md) |
| Architecture (epic plan) | architecture | codex gpt-6.3-astra max (route 00c6b5a0) | revision 1 delivered |
| Plan review | document-review | antigravity gemini-4-neon-high (route 00c6b5a0) | r1 REVISE → r2 APPROVED (11/11 resolved) |
| Gate 2 | user | user | APPROVED (curated option A, local JSON import) |
| PR1 implement | implement | 4 batches, see batches.md (route dc0edbc6) | done; review APPROVED; PR #1919 |

## Epic PRs

| PR | Scope | Root causes | PR # | State |
| --- | --- | --- | --- | --- |
| PR1 | Failure classification + antigravity seed match | D1-D3, C5 | #1919 | merged (5ee414242f) |
| PR2 | Scoring: challenger slot, exploration, seed fixes (TASK_2026_2521_467a) | B1-B6 | #1920 | merged (86fcab6f5e) |
| PR3 | Base-knowledge layer + user sources + settings UI (TASK_2026_2533_90cd) | C1-C4, C6 | #1936 | in review |
| PR4 | Adoption: enforce pins, prompt, real-phase roster (TASK_2026_2522_1e32) | A1-A4 | #1926 | merged (2294c963ee) |
| Child | Gemini Decision 2 decision-model endpoint (TASK_2026_2527_e8fa) | - | #1928 | merged (87b32fed7e) |
| Child | Gemini scoring ideas 1, 2, 5 (TASK_2026_2528_9e14) | - | #1929 | merged (63dbb18b0a) |
| Child | PR4 finding 8: below-floor lane default (TASK_2026_2534_06e7) | - | #1935 | merged (c80d47ee45) |
