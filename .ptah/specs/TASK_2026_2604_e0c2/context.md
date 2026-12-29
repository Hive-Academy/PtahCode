# Delegate-first mode

Type: FEATURE. Depth: Full. Host: Electron first. Base: main d923f5ff9b.

## User request (2026-12-23)

- "how to force our main agent to call decision routing and be smart about delegations and reduce
  the work it do by hand, whenever possible?"
- The user approved the proposal below and asked if it makes heavy use of decision routing.

## Approved proposal

1. Small work stays direct: answers, a few reads, one small edit.
2. Larger hands-on work is refused with a message that tells the agent to start a lane. Ptah then
   chooses the lane.
3. Coordination stays allowed: review, checks, commit, push, pull requests, task documents.
4. A "Hands-on" switch turns the limit off for one chat.
5. Ptah shows how much work was delegated and how much was done by hand.

Rollout: on by default for child sessions, opt-in for normal chats. First version catches common
shell writes, not all of them.

## Known facts (read on main)

- Command Center already has a hard gate: `libs/backend/agent-sdk/src/lib/helpers/command-center-tools.ts`
  (deny list, 5 lookups per turn), wired by `sessionRole` in `sdk-query-options-builder.ts` near line 1851.
- The 60-call notice from TASK_2026_2503_4792 is advisory only.
- `spawnRoutingPolicy` defaults to `enforce`. A lane start without a user-named lane is ranked by the
  host, also when the agent does not call `ptah_route_decide` (`spawn-route-resolver.ts`).
- Built-in subagents (Agent/Task) are recorded as `subagent` in the routing bypass audit
  (`lane-outcomes/src/lib/bypass/subscribe-routing-bypass.ts`).
- PR #2000 (child sessions follow the parent permission) changes `sdk-query-options-builder.ts`,
  `sdk-permission-handler.ts`, `session-child-contract.ts` and `spawn-route-resolver.ts`. Keep the new
  logic in new files and the wiring small. Report conflicts; do not change that branch.

## Requirements to design

- R1 No dead end: when no lane can take work (all at limit, not installed, or a spawn failed), the
  gate must allow direct work and say so. On 2026-12-23 Grok and Kimi were at their limits and Codex
  was at 97%.
- R2 The gate must count the main thread only, not subagents or lanes.
- R3 A session that has no delegation tool is never gated. Lanes and nested children are not gated.
- R4 Decide what counts as one small edit, and exempt task documents under `.ptah/specs/**`.
- R5 Fixing a merge conflict, a commit hook failure or a lane's failed result must stay possible.
- R6 Routing: state exactly which delegation paths reach the router (lanes, subagents, child
  sessions). Propose how a refused edit leads to a routed lane, and whether subagent use needs a
  route too.
- R7 A gate defect fails open and is logged.
- R8 Settings, the per-chat switch and the delegated/by-hand numbers: smallest useful version, reuse
  existing surfaces (Hands-on switch, routing bypass evidence).
- R9 Privacy: no prompt, path or file text in stored numbers.
- R10 Split into batches with disjoint files. Backend gate for child sessions first.
