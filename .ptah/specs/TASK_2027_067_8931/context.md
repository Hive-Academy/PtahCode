# Preserve Codex refusal reasons

## Goal

Keep the refusal reason on the Codex steer and continue paths and the message router. Fix how the Codex chat adapter rewraps a refusal, including the automatic steer case and continue() without a messageId. A related report: the steer catch in the agent message router hides the refusal reason.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Follow-up from PR #2252 (TASK_2026_2507_79f0). Related to TASK_2027_036_4bc7. Reported by review; not re-verified when this file was written.

## Acceptance

- A refusal reaches the caller with its original reason.
- The automatic steer and continue() without a messageId paths are covered by tests.
- Pull request CI passes.

## Next step

Reproduce on main after PR #2252 merges (codex-chat-adapter.ts, agent-message-router.service.ts).
