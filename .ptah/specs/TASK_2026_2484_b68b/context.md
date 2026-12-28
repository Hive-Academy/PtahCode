# TASK_2026_2484_b68b — Cut agent token burn (program)

## User request (2026-12-14)

Weekly usage reached 74% with four days left. The user wants to know why the CLI lanes
do not lower the cost, and to fix it. The user decisions:

- Focus on context economics and handoff first. The model choice is not the main cost.
- Keep automatic model and effort choice by the router and the decision model.
- Do not hold effort at high or above for top-tier models (gpt-6.3-astra, Opus 5.5).
- Scope: all three areas, one phase and one PR each (AskUserQuestion answer).

## Evidence (read-only investigation, 2026-12-14)

Sources: `~/.ptah/state/ptah.sqlite` (`lane_outcome_records`, `routing_bypass_events`),
`~/.ptah/state/sessions.sqlite` (`session_usage_turns`), Claude transcripts under
`~/.claude/projects`, Codex rollouts under `~/.codex/sessions`, a `ptah_route_decide`
trace (routeId f062b95d-b68b-43c9-b188-846fc2192f4a).

### Claude main sessions (largest cost)

- Per-call context p50 about 200k–240k, maximum about 366k, then compaction.
- 70–77% of cache reads happen on calls with more than 200k context.
- Seven top sessions crossed 8M weighted tokens (80% of `sessionBudget.tokens` = 10M)
  near call 300, after 1–2 compactions. The automatic handoff request arrived
  1.6–4.3 h later, a few calls before the session ended. 32–79% of each session's
  weighted spend came after the handoff point.
- `session-auto-handoff-coordinator.service.ts:163` fires only at stage `limit`.
  Line 67: the advisory waits in `FollowUpQueueService` for an idle session with no
  live work. Coordinators with lanes, CI watches or subagents are never idle.
- `sessionBudget.tightenWindowTokens` default `null`; `A1_DEFAULT_WINDOW` is `null`
  for both classes (`auto-compact-control.ts:65`). No earlier compaction.
- One session reported "used 14.0M tokens"; the transcript gives about 38M weighted
  (weights in `weighted-tokens.ts:12`). Not traced yet.
- User setting `agentBudget.handoffContextTokens = 600000` (default 150000). This is a
  user setting. Do not change it in code.

### Codex lanes

- Per-call context p50 49k, maximum 143k. Context is well managed.
- Cost driver: 275 runs in 3 days × about 37 calls per run.
- `gpt-6.2-sol` costs about 1/5 of the Astra price (`codex-rate-card.ts:46`). The
  `max` effort raised tokens per run (2.46M against 1.39M for Astra medium).

### Effort policy

- `tier-effort-policy.ts:43-155`: plan, review and completion phases have an effort
  floor of `high` (`xhigh` at weight >= 8000). `contract`/`logic` implement is `high`.
  The policy does not look at the model tier.
- All Codex seed rows are benchmarked at `max` (`capability-seed.asset.ts`).

### Lane routing

- Score is quality only: `prior + learned + exploration + preference + limit`
  (`score.ts:512`). No cost or plan-headroom term.
- Cold lanes start at neutral 50, +5 exploration, −5 unknown limit. Codex and Claude
  cells are 74–95 with 30–170 runs. The route card offers `evidence.next`, but nothing
  acts on it.
- Limit inversion: Antigravity Gemini pool 12–13% used, but the limit read timed out in
  routing → `unknown` −5. Codex 74% with 4 days left → `confirmed-room` 0.
- System-CLI model listing never marks a `configured` model
  (`lane-model-listing.adapter.ts:123-143`, only Ptah CLI at `:233`).
- Ollama ("llama code"): 7/7 review runs `no-deliverable` / `bad-output`, score 29;
  usage unreported (0 tokens, 667 requests).
- Most spawns are pins (`routing_bypass_events`): codex ~150, claude ~85,
  antigravity 12, ollama 3. Antigravity gets only reviews (reviewer-family rule).

## Phases

| Phase | Scope | Task ID | Pull request | State |
| --- | --- | --- | --- | --- |
| A | Handoff at the handoff stage; delivery to busy sessions; compaction window default; budget count mismatch | TASK_2026_2485_8cda | #1831 | merged |
| A2 | In-turn budget accounting and in-turn handoff notice (backend) | TASK_2026_2489_25d5 | #1834 | merged |
| B | Effort floor depends on model tier; seed effort not fixed at max | TASK_2026_2499_234f | #1885 | merged |
| C | Cost and headroom in the score; real exploration; limit-read fallback and burn penalty; configured model for system CLIs; Ollama bad-output | TASK_2026_2500_a379 (follow-ups TASK_2026_2501_7d45) | #1899 | merged |
| D | Workflow: coordinator and child sessions delegate edits; per-turn call ceiling | TASK_2026_2503_4792 | #1900 | merged |

Each phase runs in its own worktree from `main` and opens its own PR. Order: A, A2, B, C, D
(B, C and D do not depend on A2 and can start in parallel worktrees if lanes allow).

## Added scope (user approval, 2026-12-14): A2 and D

Evidence (session 9bd117e9, transcript + 8 subagent files, `.ptah/tmp/turn-analyze.js`,
`floor-analyze.js`, `subagent-turns.js` in the Phase A worktree):

- The +6.79M "turn" is one SDK turn of 01:54–02:32 (38 min) that spans an auto-compaction:
  transcript turns 26 (81 calls, max ctx 366k, 2.97M) and 27 (136 calls, max ctx 304k, 3.46M),
  plus 0.24M subagent usage. 223 API calls in one turn. No large message: the largest tool
  result is ~12k chars; the compaction summary is 35–44k chars (~10k tokens).
- Context floor: 53k at session start, 75–87k after each compaction. Growth inside a turn to
  300k+ comes from tool results (Read×33, Bash×43, Edit×24 in turn 27).
- The session is a child session that receives "Parent here ... Fix them: 1. 2. ..." prompts
  and implements the fixes itself (Edit×24–29 per turn) instead of delegating to a narrow lane.

### A2 — in-turn budget (backend, agent-sdk)

1. Update the session-budget snapshot from per-assistant-message usage during a turn, not only
   on the SDK `result`. Keep the stage monotonic and keep `result` as the authoritative total.
2. When the stage reaches `handoff` inside a turn, post one short in-turn notice through
   `MainThreadNoticeQueue` (research-report.md Q3/D5), so the agent can wrap up at its next
   milestone without waiting for the turn to end. Notices are cleared at turn end
   (`session-budget.service.ts:268-275`): decide if the notice must persist into the next turn.
3. Optional: a per-turn advisory when one turn exceeds N calls or X weighted tokens.

### D — delegation and per-turn ceilings (workflow)

1. Orchestration skill and child-session prompt: a coordinator or child session that receives
   fix instructions delegates edits to a lane with a narrow brief (write set, read set), unless
   the fix is one bounded edit. Measure: Edit/Read/Bash counts per turn in coordinator sessions.
2. A per-turn tool-call ceiling advisory for coordinator sessions (for example 60 calls), with a
   hint to delegate or hand off.
3. Parent-to-child instructions ("Parent here ...") carry a write set and a verify command, so
   the child does not re-explore the workspace.
4. Review the session-start context floor (53k): system prompt, tool schemas and skills list.

## Follow-up 1: effect of #1900 (measured 2026-12-17)

- The installed app (`/opt/Ptah` 2.1.3, `app.asar` built 2026-12-15 15:52) predates #1885, #1899
  and #1900. Only the skill text of Phase D (orchestration `SKILL.md`, `lane-assignment.md`) was
  live. The 60-call notice, the child contract and Phases B and C were not installed.
- After b5d02ec22d: 3 turns with 60 or more tool calls (140, 125, 95; all child sessions), 0 with
  the notice. Cause: build not installed, not a code defect.
- Turns before / after (3.8 days / 0.96 day): tool calls per turn mean 9.6 / 6.6, weighted tokens
  per turn mean 0.25M / 0.13M, lane spawns per turn 0.17 / 0.08, turns with 60 or more tool calls
  3.2% / 1.3%. Fix turns with 10 or more tool calls: n = 54 / 4. The sample after the merge is too
  small. The drop follows a lighter workload, not Phase D.
- Next: measure again after a build from `main` runs (dev instance or new release) for 1-2 days.
- Follow-up 2 (context at session start): TASK_2026_2516_6255.
