# Task Context - TASK_2026_2393_b8a9

## User Request
"we have some kind of a blocker and a cap we set on agent execution that causes undesired behaviors,
we need to check what could be forcing agent to stop what its doing" and then: "we agreed before to
make this as advisory and never as a limiter so the agent does gracefully stop in batches without
losing any work or stopping without finishing its task or milestone".

## Task Type
BUGFIX

## Complexity
Complex

## Strategy
BUGFIX, Full depth. Flow: research (done inline) -> batch -> implement -> review -> tests -> completion.

## CLI Lanes
Gate 0.1: lanes enabled (memory `orchestration-lane-role-preference`: codex and antigravity implement,
other lanes review). Approval mode: lane-review (no document gates in the BUGFIX flow).
Route f80607bf-d788-4e20-8116-d694d7b8f616: impl-shared-sdk -> antigravity (ranking, tie-break);
impl-runtime -> codex (model, 0.58); review -> subagent:review, claude family (model, 0.87);
tests -> Anubis Code - CC ptah-cli (ranking, rotation).
ptah_agent_list: codex installed, confirmed room (weekly 4%); antigravity installed, limit unknown;
opencode, grok, kimi installed, no usage source; claude disabled; copilot, cursor, pi not installed.

## Evidence (incident survey, 2026-12-03, five live sessions)
- 4 subagents asked to hand off at 25-39 requests (2.59M-3.12M weighted tokens, 124k-161k context);
  one delivered 0 of 2 files.
- Child session handed off at the 120 minute runtime cap while idle with its work done.
- 10.0M session budget handoff ended two in-flight subagents.
- Phantom "The user doesn't want to take this action right now" stops (2 sessions): separate bug.

## Root cause
1. `AgentBudgetPolicy.assessAdmission` (libs/shared/src/lib/utils/agent-budget-policy.ts) returns
   `paused` at 2x any limit; the subagent notes gate and the lane tool gate then deny work tools.
2. One request without usage telemetry asks for a handoff; three pause the agent.
3. The ask text says "Finish the current step ... then return normally", so agents return mid-task.
4. Subagent weighting is price based: each request costs about 100k weighted tokens at 150k
   context, so the 2.55M ask point arrives after about 25 requests.
5. Child sessions: wall-clock cap (120 min) + 15 min grace, then `pauseChild` denies tools.
