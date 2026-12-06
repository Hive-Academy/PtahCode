# Research Landscape - Routing decision brief (TASK_2026_2404_442d)

Method note: `ptah_web_search` had no configured provider (missing API key), so all findings come from `WebSearch` snippet summaries plus one `WebFetch` of the OpenRouter page. Only the OpenRouter page was read in full. Everything else rests on search-result summaries and is labelled **[snippet]**. Anything not found is labelled **[unverified]**. No repository file was read for this report, so claims about Ptah's current behaviour come only from the task prompt.

## 1. Comparison table

| Product | Routing unit | Signals used | What it returns | Learns locally? | Plan-limit aware? | Review independence? |
|---|---|---|---|---|---|---|
| Not Diamond | per request (prompt) | prompt content, candidate list, optional custom router (`preference_id`) | `providers[{provider,model}]` + `session_id` (used for feedback); no reasons, no confidence **[snippet]** | Partly: custom router trained from your feedback, but hosted, not local **[snippet]** | No | No |
| RouteLLM (open source) | per request | query features -> win probability of strong model vs weak; threshold | strong/weak decision (a number vs threshold) | Trained offline on Chatbot Arena preference data; no local-outcome loop | No | No |
| OpenRouter Auto Router | per request | prompt classified to task type; ranking by community 7-day spend share per task type; caller constraints `cost_tier`, `allowed_models` | executes the call; `model` field in the response says which model answered; reasons and fallback use not documented | No (global market data) | No (provider availability only) | No |
| Martian | per request | **[unverified]** - could not find current routing docs; one source says the site now presents an interpretability lab | **[unverified]** | **[unverified]** | No | No |
| Requesty / Bifrost / LiteLLM-style gateways | per request | cost, latency, health, rate-limit failover | proxied completion; failover is invisible to the caller **[snippet]** | No | Provider rate limits only (API tier, not consumer subscription) | No |
| GitHub Copilot Auto (chat, CLI) | per request, at cache boundaries | task complexity, system health/utilization, user's plan and admin policy | the answering model is shown per response; 10% discount on paid plans | No | Yes, within Copilot's own plan and policy only | No |
| Cursor Auto (Balance / Intelligence) | per request ("can vary between turns") | "task fit and performance"; algorithm not disclosed | UI shows only "Auto"; forum requests for per-step model metadata (open) | No | Falls back to Composer 2.5 when premium usage runs out (known issue per staff) - own plan only | No |
| Claude Code subagents | per delegation, chosen by parent LLM from subagent `description` | subagent frontmatter `model`: alias or `inherit`; env var override | subagent's final text; no decision record | No | No | Not enforced |
| Cursor subagents | per delegation | frontmatter `model`, default `inherit`; built-ins pick a model per subtask | subagent text | No | No | Not enforced |
| Aider architect/editor | per phase, fixed 2-phase (plan vs edit) | user-configured two models | edit output | No | No | No (same session) |
| Amp Oracle | per delegation (hard reasoning subagent) | main agent decides when to ask | text advice | No | No | Partial: second opinion from a different model **[snippet, anecdotal]** |
| Conductor and similar parallel-agent apps | per workspace/session (user picks agent + model) | user choice | PR/diff, review state | No | No **[unverified]** | No **[unverified]** |
| tasuki, quota-axi, 9Router, Seher (OSS) | per session/task | priority order and remaining quota windows (Claude 5h/weekly, Copilot monthly, others) | switch decision or a quota report, no reasons | No | Yes (the only group that is) | No |
| LangGraph supervisor / CrewAI hierarchical / AutoGen selector | per step; an LLM supervisor/manager picks the next agent | LLM judgment over agent descriptions | handoff Command + shared state / next speaker | No (state only within a run) | No | No |
| OpenHands, Cline/Roo modes, Devin, Factory, Augment (product) | **[unverified]** - no source retrieved | Roo/Cline modes are known to be user-selected per mode, not verified here | - | - | - | Augment publishes a guide on adversarial verification (see 2b) |

## 2. Findings: do any of them ...

### (a) Route per phase rather than per request?
- No product in the table scores candidates per engineering phase (plan, review, design, implement, tests) from outcome data.
- Closest: Aider architect/editor is a fixed two-phase split with two user-chosen models (search summary, [Aider docs via docsearch](https://docsearch.algolia.com/mcp/docs/repo/aider-ai/aider)). Claude Code and Cursor subagents let a human set `model` per subagent file, so phase to model is a static mapping ([Claude Code subagents](https://code.claude.com/docs/en/sub-agents), [Cursor forum on subagent model inheritance](https://forum.cursor.com/t/subagent-task-tool-ignores-model-specific-subagent-type-routing-all-subagents-inherit-parent-model-instead-of-using-their-designated-models-opus-codex/151917)).
- Copilot's docs say switching models mid-session raised cost without clear quality gains, so it routes only at cache boundaries ([Copilot auto model selection](https://docs.github.com/en/copilot/concepts/models/auto-model-selection)). That is a counterpoint: phase boundaries are natural cache boundaries, so per-phase routing avoids that penalty.
- Subagent model defaults are inconsistent across versions (docs say `inherit`, issues report Sonnet default and env-var precedence confusion; [issue 26179](https://github.com/anthropics/claude-code/issues/26179), [issue 5456](https://github.com/anthropics/claude-code/issues/5456)). A routing layer that states the executor explicitly removes that ambiguity.

### (b) Enforce cross-family review independence?
- None found enforcing it as a constraint. Only guidance and research exist.
- Self-preference evidence: models recognise and favour their own outputs, with self-recognition linearly correlated to bias ([Panickssery et al., arXiv 2404.13076](https://arxiv.org/abs/2404.13076), NeurIPS 2024 oral). Counter-evidence: much self-preference matches objectively better performance on verifiable tasks, but harmful self-preference persists when the evaluator errs as a generator ([arXiv 2504.03846](https://arxiv.org/abs/2504.03846)).
- Cross-model review value is contested **[snippet only]**:
  - A controlled study reports a top-tier cross-model reviewer is not significantly better in F1 than same-model review in a fresh session, but the two find partly different errors (Jaccard 41.2%) ([arXiv 2610.01471](https://arxiv.org/pdf/2610.01471)).
  - A single-team field report claims 56.5% of confirmed defects (87/154) were found by exactly one model ([Zenodo record](https://zenodo.org/records/20519585/files/LLM_Code_Reviews.pdf); one author, one corpus).
  - [Augment's guide](https://www.augmentcode.com/guides/adversarial-code-review) recommends a verifier with different context and often a different model.
  - [CrossReview](https://pypi.org/project/crossreview/) argues context isolation matters more than model identity.
- Implication: the defensible claim for Ptah is "different family AND fresh context, with measured catch rate", not "different family is always better". Ptah's outcome data can settle this empirically per task type.

### (c) Account for the user's own subscription/plan limits across vendors?
- Gateways handle API-tier rate limits and failover ([Bifrost / getmaxim](https://www.getmaxim.ai/articles/claude-code-usage-limits-how-teams-manage-them.md)), not consumer subscriptions.
- Single-vendor: Copilot excludes models outside the user's plan; Cursor degrades to Composer after the premium allowance ends ([Cursor forum](https://forum.cursor.com/t/auto-model-is-overridden-to-composer-2-5-fast-on-new-agent-chats-via-usagelimitpolicybanner/162703.md)).
- Cross-vendor but crude **[snippet]**: [quota-axi](https://cdn.jsdelivr.net/npm/quota-axi@0.1.33/README.md) reports Claude/Codex/Cursor/Copilot/Grok/Kimi/Antigravity quota windows (notes Claude quota can be stale without macOS Keychain access); tasuki rotates between Claude Code, Codex and Copilot CLIs by window length ([DEV post](https://dev.to/0xkohe/built-tasuki-an-ai-cli-orchestrator-that-seamlessly-hands-off-between-tools-519o)); 9Router tracks per-account quota and falls back subscription -> cheap -> free ([GitHub](https://github.com/decolua/9Router)); Seher waits for reset ([docs.rs](https://docs.rs/crate/sehercode/0.0.27)).
- These are quota-aware switchers with no quality model, no phase concept, no reasons. Not verified: provider terms of service for routing across subscriptions.

### (d) Learn from local outcome history?
- None found. Not Diamond has feedback via `session_id` and custom routers, but hosted and keyed to a per-request prompt ([Not Diamond model router reference](https://docs.notdiamond.ai/reference/model-router)). RouteLLM learns from public Arena preferences ([arXiv 2406.18665](https://arxiv.org/abs/2406.18665)). OpenRouter uses global spend share as the quality proxy, i.e. popularity, not outcome ([OpenRouter](https://openrouter.ai/blog/insights/model-routing/), updated 2026-09-24).
- Cursor and Copilot have outcome telemetry internally but expose neither it nor a local learning loop, and cover only their own models.

### (e) Return an explained, agent-actionable decision?
- No. Observed return shapes: model id (+ session id) (Not Diamond); executed answer plus the `model` field (OpenRouter); a label in the UI (Copilot, Cursor); a threshold boolean (RouteLLM); a handoff command (LangGraph, **[snippet]**).
- Users are asking for more: Cursor forum requests per-step model visibility ([forum](https://forum.cursor.com/t/show-which-model-handled-each-step-when-using-auto-mode/164163.md)). OpenRouter docs do not state whether fallbacks used or reasons are reported.

## 3. How agents best consume structured decisions

Evidence quality is mixed. Items marked **[snippet]** were not read in full. Direct experiments on routing-decision payloads were not found; the guidance below is transferred from tool-design literature.

- **Compact vs verbose.** Anthropic recommends tools return high-signal, token-efficient output, and suggests a `response_format` concise/detailed switch. A secondary write-up gives 72 vs 206 tokens in the Slack example and a 25k-token response ceiling (the ceiling is not confirmed against the original) ([Writing tools for agents](https://www.anthropic.com/engineering/writing-tools-for-agents); [context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents), which cites "context rot"). Design: a default compact card with IDs the agent needs, plus an optional `detail` expansion.
- **Names over opaque IDs and actionable errors.** The same article and practitioner posts on self-healing errors recommend returning explicit recovery steps (an `agent_action`-style key) rather than "invalid input" ([DEV: error messages are an API now](https://dev.to/talon_agent/your-error-messages-are-an-api-now-m81)). Practitioner posts say the quantified gains are directional only.
- **Instructions inside results.** Next-step hints are endorsed for error recovery (above). The risk side (indirect prompt injection via tool output) was **not retrieved in this pass [unverified]**; the safe design is hints limited to a fixed, schema-defined `next_action` enum from a trusted tool, with no free-text imperative copied from third-party content.
- **Ranked fallbacks.** OpenRouter's auto router treats ranked candidates as primary plus fallbacks **[snippet]**. No study found on whether LLM agents follow ranked lists better than a single choice. Practical inference **[inferred]**: give 1 primary + at most 2 fallbacks, each with an explicit trigger condition ("use if primary is at limit / returns error X").
- **Calibrated confidence.** LLM verbalised confidence is overconfident; consistency or hybrid methods calibrate better ([Xiong et al., arXiv 2306.13063](https://arxiv.org/abs/2306.13063), ICLR 2024; [ConfTuner arXiv 2508.18847](https://arxiv.org/abs/2508.18847)). Implication **[inferred]**: Ptah's confidence should be computed from data (sample size, win rate interval, margin between top candidates), not asked of a model, and presented as a coarse band plus the evidence count so the agent can calibrate itself.
- **Decision cards.** No academic source found for the term in this context **[unverified]**; the closest guidance is the compact, structured, evidence-bearing return above.

## 4. White space (ranked by defensibility)

Defensibility = needs local cross-vendor outcome data that gateways and single-vendor tools cannot see.

1. **Phase x vendor x task-type outcome priors from the user's own runs** (accept/reject, review findings caught, test pass, rework, time). Nobody learns per phase; vendors see only their own models.
2. **Measured reviewer-independence value**: per author-family x reviewer-family catch rate, so the hard rule "different family" becomes data-backed, and can say when a fresh-context same-family review is nearly as good (contested research above).
3. **Subscription-aware cost model across consumer plans**: remaining 5h/weekly/monthly quota per vendor, predicted burn of this phase (from history), and "spend the quota that expires first" scheduling. Existing tools only switch on exhaustion, with no quality or phase model.
4. **Explained decision with counterfactuals and evidence counts**: why the winner, what the runner-up loses on, n of supporting outcomes, which constraint eliminated whom. Competitors return a model id.
5. **Triggered, ranked fallbacks with risk flags**: e.g. "Codex is at 92% of weekly limit; if it stops mid-phase, hand off to X with this checkpoint". Gateways fail over invisibly; none tell the orchestrator in advance.
6. **Roster-level optimisation across a whole task**: choose the set of phases together so author and reviewer families differ, quota is spread, and parallel lanes do not hit one vendor's limit. Everyone routes one step at a time.
7. **Closed-loop outcome reporting API** (`ptah_outcome_report`-style) that the orchestrating agent calls after each phase, with failure taxonomy (stalled, wrong, limit hit, tool unavailable). Not Diamond has feedback but not typed outcomes per phase.
8. **Local, private moat**: data and routing stay on the desktop; enterprises that will not send prompts to a hosted router (Not Diamond, OpenRouter) can use it. (Not Diamond states its data and keys do not pass through its servers for the recommendation API **[snippet]**, so privacy is a lesser differentiator for that vendor than for OpenRouter.)

## 5. Recommended differentiators for Ptah (top 7)

1. **Per-phase routing learned from local cross-vendor outcomes** - defensible because no vendor sees rivals' results and gateways see requests, not whether the work was accepted.
2. **Enforced, data-backed review independence (family + fresh context) reported on every roster** - defensible because it requires knowing the author's family across vendors and logging which reviewer actually caught defects; the research is contested, so Ptah's own measurement is the tie-breaker.
3. **Plan-limit-aware scheduling across consumer subscriptions (burn forecast per phase)** - defensible because quota state lives in each vendor's CLI on the user's machine; OSS tools only react after exhaustion, with no quality model.
4. **Decision card, not a model id: primary, up to 2 triggered fallbacks, risks, data-derived confidence band with n** - defensible because the evidence behind it is the local history; the form follows tool-design guidance (compact default, expandable detail, data-derived rather than self-reported confidence).
5. **Constraint explanations ("excluded: at limit / same family as author / not installed") with the runner-up delta** - defensible because only an orchestrator that knows installed state and limits can say it, and it lets the agent override sensibly.
6. **Whole-task roster optimisation (author/reviewer split, quota spread, parallel-lane contention)** - defensible because it needs cross-vendor state at once; per-request routers cannot see sibling phases.
7. **Typed outcome feedback loop returned to and from the agent (closing the data flywheel)** - defensible because each user's accumulated history compounds locally and cannot be bought or scraped; seed matrix is replaceable, history is not.

## 6. Gaps to close before relying on this
- Not retrieved: OpenHands, Cline/Roo, Devin, Factory, Augment product docs, Conductor internals, Martian routing docs, Cursor's multi-model parallel run feature, indirect-prompt-injection evidence, LangGraph/CrewAI/AutoGen from official docs (only secondary comparisons, e.g. [Arize comparison](https://arize.com/blog/orchestrator-worker-agents-a-practical-comparison-of-common-agent-frameworks.md)).
- Re-verify with full text: arXiv 2610.01471 and the Zenodo report (single-source numbers), Anthropic's 25k-token figure.
- Re-run searches with a working provider; `ptah_web_search` was unavailable this session.
