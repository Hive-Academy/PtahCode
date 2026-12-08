# TASK_2026_2423_5bba: Remove the CLI lane repeat-call guard

## Request

The user saw "Ptah budget monitor advisory: the same tool call repeated 20 times in one turn" in
their main Claude CLI chat. They asked whether the mechanism helps, and recalled that budgets for
subagents and lanes are token-based, not tool-call-based. They chose: **remove the guard**
(AskUserQuestion answer "Remove it (Recommended)").

## Findings

- `LaneBudgetGuard` (`libs/backend/cli-agent-runtime/src/lib/cli-agents/lane-budget-guard.ts`)
  counts identical calls per lane with no time window. `reset()` runs only from
  `AgentProcessManager.continueConversation`. Messages steered into a live turn never reset it, so
  in a long-lived Claude CLI chat it counts over the whole session.
- At `laneRepeatCallStopAt` (20) it sends an ask that reads "in one turn" (wrong). At 2x (40) it
  pauses the lane: the tool gate denies every tool but Read/Grep/Glob/agent_report. This contradicts
  the agreed policy (memory `agent-budget-advisory-policy`: lanes are never paused or stopped for
  budget; budgets are token/duration-based and advisory).
- Real loops are still covered by the advisory token budget, the duration advisory and the
  inactivity timeout.

## Execution

- Gate 0.1: lanes `enabled` (no stored preference). codex AT LIMIT (weekly, resets 2026-12-10),
  kimi AT LIMIT (5 h), grok AT LIMIT. Implementation by in-process subagents (Subagent reason:
  routed implementer codex at limit). Code review: antigravity lane (different family).
- Approval mode: lane-review (no document gates in this Partial REFACTORING flow).
- Depth override: router said FEATURE/Full; orchestrator chose REFACTORING/Partial because the
  requirements are known and the removal was user-approved.

## Batches

| Batch | Scope | Executor |
| --- | --- | --- |
| B1 backend | cli-agent-runtime, rpc-handlers, platform-core, agent-sdk, shared, docs, skill | backend-developer subagent |
| B2 frontend | libs/frontend/chat settings + overview, ui-class-audit baseline | frontend-developer subagent |
