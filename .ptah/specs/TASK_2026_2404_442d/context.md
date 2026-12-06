# Context — TASK_2026_2404_442d

## User request (verbatim intent)
"How is initial data being used and how do we populate the initial decision matrix? How does ours work?
The data we return to the agent is what matters — give it your all to make this a piece of art and our
actual moat, a feature that does not exist in similar apps."

Preceded by a review (same session) of a real `ptah_route_decide` gate-0.1 result. Findings from that review:

1. reviewer-family over-exclusion — `forbiddenReviewerFamilies` (`libs/backend/lane-routing/src/lib/ranking/hard-constraints.ts:126-135`)
   forbids every earlier executor's family (incl. earlier reviewers), ignoring `phase.reviews`. Final code review starves.
2. question-cap spends model questions on early cheap phases — `route-decide.service.ts:805-812` sorts only by option count.
3. learned effort (6 samples, `low`) overrides policy effort (`xhigh`) on plan/architecture; reason text shows both.
4. limit asymmetry: unknown+no-usage-source = 0, unknown+available = -5, confirmed-room = 0; no route-level load on a near-limit lane (codex got plan+architecture+implement at 91% weekly).
5. top-level `score` != candidate `total`; parts don't sum consistently (exploration inside `learned` for subagents, separate for lanes); `priorSource:"neutral"` while prior is model evidence.
6. chosen candidate also listed in `excluded[]` (antigravity design-review option-cap); antigravity at-limit vs unknown from same readAt (cause: per-model windows — Claude/GPT window at limit, Gemini unknown — not labelled in output).
7. taskKind mislabels (architecture→plan, design→docs) pollute learning; stale seed catalog (gpt-5.6 vs live gpt-6.2).
8. usage `outputTokens: 0`; pre-flight returns opaque `modelProposal.option: "o3"`.
9. payload ~40KB, triple-redundant (candidates / excluded / reasons); missing per-phase fallbacks, warnings, load, route TTL.

## Gate 0.1 (CLI lanes)
- Preference source: memory (`host-enforced-lane-routing`, `automatic-lane-routing-preference`) — user wants host-decided routing; no explicit lane opt-out. Mode: `enabled`.
- Approval mode: `lane-review` for Gate 1/2, BUT Gate 1 and Gate 2 escalate to the user because the returned-data shape is product-defining (user said "this is our moat").
- `ptah_agent_list` (2026-12-05 17:05Z): codex installed near-limit (weekly 91%); antigravity installed — Claude/GPT window AT LIMIT, Gemini unknown (36%); kimi installed confirmed room; grok, opencode installed no usage source; claude disabled; Anubis Code (ptah-cli, anthropic-api) available; copilot/cursor/pi not installed.

## Phase table
| Phase | Kind | Executor | State |
|---|---|---|---|
| research-data | research | subagent researcher-expert (runId subagent:a36baa7a90841a2ec) | done → research-data-flow.md |
| research-contract | research | lane kimi (agent d98022fb-a9e4-455e-bfe0-5b9659707b09, route b21a837c) | done → research-output-contract.md |
| research-landscape | research | subagent researcher-expert web (runId subagent:a7d4d67da6048653f) | done → research-landscape.md |
| plan | plan | project-manager subagent | running |

## Program (epic) phases — user chose full program (D5)
| Program phase | Scope | Task ID | PR | State |
|---|---|---|---|---|
| P1 | Decision Brief contract (default) + `detail:'trace'`; selection fixes: reviewer-family scoped to `reviews`, question budget by stakes, effort floor, score/parts consistency, limit symmetry, F6 excluded/chosen contradiction, opaque option labels, skills update | TASK_2026_2404_442d | #1684 | in_review |
| P2 | Roster-level optimizer + per-lane load ledger (phases per lane, window, reset, projected burn) + route expiry | TBD | — | backlog |
| P3 | Learning loop: review catch-rate per author×reviewer family, phaseKind in matrix key, evidence-quality fixes (revise-only, unverified, null taskKind), calibrated confidence from data | TBD | — | backlog |
| P4 | Seed refresh + coverage for every task kind/family; stale-seed handling; catalog alias for new model ids | TBD | — | backlog |

## Live observations of the router while running this task (dogfooding evidence)
- Pre-flight returned null taskType/depth with opaque `modelProposal.option` "o3"/"o2", outputTokens 0.
- `ptah_agent_spawn` (kimi pin) response did not include the new agentId; had to call `ptah_agent_status` to find it.
- Spawn routing offered `alternative: codex gpt-6.1-terra total 80` although codex is near-limit (weekly 91%) and other sessions already run 4+ codex lanes — no machine-wide load signal.
- Spawn `calibration.depth: Partial` although this task was classified Full — the spawn's calibration is not the task's.
- Grok document-review spawn (pinned, route c0d78def) resolved `effort: "low"` for a review lane — the effort floor (R14) must also cover the bare-spawn ranking path (`rankForSpawn`), not only gate-0.1. Alternative again offered codex gpt-6.2-astra/max at 91% weekly.
- Grok re-review spawn with explicit `effort: "high"` returned routing facts `effort: "medium"`, `model: "lane-default"` (earlier spawn reported grok-4.7) and `routingBypass.reason: "at-limit"` although grok has no usage source — spawn facts disagree with the requested args and with the limit state. Verify which effort actually reached the CLI (agent status / lane log) during P1 implementation.
- That grok lane then failed in 7 s with stop-reason `usage-limit`. So the spawn router *knew* grok was at limit (bypass reason `at-limit`) and still let the pin proceed with only an advisory, while `ptah_agent_list` showed grok as "no usage source". The brief must surface limit evidence learned from recent `usage-limit` failures (P1 warning; P3 evidence), and a pin onto a known-at-limit lane should warn loudly before spawning.
