# TASK_2026_2379_60cb — Host-enforced decision routing hooks

## User request

Make sure the decision router is called at the right workflow points, through host hooks and
not only through skill text. While the task runs, use the router for our own phases and lanes
to find other routing issues ("dogfood").

## Evidence that started the task (2026-12-01 investigation)

- `lane_outcome_records` today: 12 lane spawns, all `codex`, `routing_source=pin`,
  `model=gpt-6.2-sol` (`model_source=setting`), `decision_model` null on all.
- App log: 8 `gate-0.1` spawn rankings with `caller=unset`, `requests=0`. Ranking chose
  antigravity 6 times; the agent's `cli: codex` pin won every time.
- Only 1 decision-model call (an explicit `ptah_route_decide` pre-flight at 17:04Z).
- Transcripts: 15 "scope does not look settled" nudges, 1 `Routing:` roster reminder.
- `capability matrix load timed out` and `lane limit evidence timed out` on every ranking.

## Scope (this PR)

- **A. Spawn-time routing policy** in `resolveSpawnRoute`
  (`libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/spawn-route-resolver.ts`).
  A `cli`/`ptahCliId` pin with no `route` gets a setting-driven mode: `advise` (default:
  spawn, return `routingBypass` and the ranked alternative) or `enforce` (reject unless
  `pinReason`). Off mode keeps today's behavior.
- **F. Bypass audit**: record per-session counts of pinned-without-route spawns and
  unrouted Agent-tool subagent runs, and expose them in the decision-matrix dashboard RPC data.
- **C. Host-run Gate 0.1** at plan approval: on ExitPlanMode approval, a task status change to
  an approved state, or a Write of `implementation-plan.md` / `batches.md` in a task folder,
  the host calls `route_decide` stage `gate-0.1` with the planned phases and queues a next-turn
  `Routing:` roster reminder with the `routeId`.

## Out of scope (separate PRs)

- B. `PreToolUse` routing on the `Agent` tool.
- D. Scope-check nudge changes. E. Failure re-routing.

## Gate 0.1

- Preference source: none stored (memory search: no execution preference). Lanes: `enabled`.
- Approval mode: `lane-review`.
- `ptah_agent_list` (17:42Z): spawnable codex (confirmed room, weekly 13%), antigravity
  (Claude/GPT 5h window 90%, unconfirmed), opencode, grok, kimi, Anubis Code - CC (ptah-cli).
  Not installed: copilot, cursor, pi. Disabled: claude.
- Route: `routeId 55371de6-ccb5-4a25-8d95-c5b833eb3718` (see decisions.md for the roster).

## Phase table

| Phase | Executor (router) | Executor (used) | State |
| --- | --- | --- | --- |
| plan | subagent:plan opus/xhigh | | pending |
| plan-review | subagent:document-review | | pending |
| architecture | subagent:architecture | | pending |
| architecture-review | subagent:document-review | | pending |
| batch | codex lane-default | | pending |
| implement | antigravity lane-default | | pending |
| review | child-session | | pending |
| tests | antigravity lane-default | | pending |
| completion | codex lane-default | | pending |
