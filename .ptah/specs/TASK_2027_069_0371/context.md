# Honor or reject explicit lane pins in ptah_agent_spawn

## Goal

An explicit lane pin must be honored or refused with a clear error. The router must never send a run to a lane that is at its limit.

Evidence (2 Jan 2027):

- The front desk pinned grok with a pinReason. The host returned the routing warning pin-not-user-named and started Codex.
- The front desk pinned codex with a pinReason. The run went to the Ollama "llama code" lane.
- Child sessions cannot pin: codex and grok pins were routed to Antigravity, which was at its limit.

Note: the spawn tool states that only the user can name a lane in their latest message. The fix must keep or deliberately change that rule, and must not apply it as a silent fallback.

## Source

Goal register session, 2 Jan 2027 (registered in PR #2292). Related: TASK_2027_052_cb3e (child sessions and the workspace provider) and TASK_2027_002_cec9 rule R14 (a dropped pin must be reported as a warning in the spawn reply).

## Acceptance

- A grok or codex pin with a pinReason starts that lane, or the spawn is refused with a clear error.
- The same holds for spawns from a child session.
- An at-limit lane is never selected.
- Tests cover pin handling, limit checks and child session routing.

## Next step

Trace the pin and limit checks in the lane routing library (warning code pin-not-user-named).
