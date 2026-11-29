# Context — TASK_2026_2354_d7a8

## User request (2026-11-29)

The main agent must use the decision matrix, the installed CLI lanes and the provider
resources automatically, from the user message, with no `/orchestrate` command and no skill.

User constraints for this task:

- Implementors: `codex` ("astra mode") and `antigravity` (Opus model). Other lanes review.
- The result must be scored and verified.

## Measurements (read-only, main checkout at 9882cd032)

### Recent sessions (9 transcripts, 2026-11-28 and 2026-11-29)

- 173 `ptah_agent_spawn` calls.
- `Routing:` reminder in 1 of 9 sessions (2 reminders). It had `depth=undetermined`, no lane
  list and 4 subagents.
- `ptah_route_decide` called in 1 of 9 sessions (1 call).
- In the 3 largest sessions (105 spawns): 0 spawns with `route` or `routingSource`.
  Lane mix: codex 48, antigravity 31, opencode 2, Kimi Code 0.

### Decision model

- Setting: `agentOrchestration.decisionModel = { kind: "ollama", model: "d3:4b" }`,
  `decisionModelTimeoutMs = 15000`. `hostRouting` and `performanceRouting` are unset (on).
- Ollama: `d3:4b` is 5.8 GB (qwen35, 4.8B, Q8_0), capabilities `decision`, `vision`.
  It answers only on `POST /v1/systemone`.
- `GET /api/ps` returned `{"models":[]}`: the model is not loaded.
- Real call `ptah_route_decide {stage: pre-flight}`: both answers `source: skill-table`,
  `fallbackCause: model-cold`, `usage.requests: 0`.
- Code: `route-decide.service.ts:468` returns `model-cold` when the residency probe is not
  positive. No production code loads the model.
- `routing-reminder.format.ts:37` returns `null` for a fallback-only result, and
  `host-routing.coordinator.ts:471` then discards the reminder (`fallback-only`).
- Machine: 13.9 GB RAM, 1.9 GB free during the test. Two direct requests to
  `/v1/systemone` started a model load and the Ptah session ended each time. Latency was
  not measured. Do not send that request again on this machine.

### Correction after the incident analysis (Ollama `server.log`, Electron log)

- The host itself sends `POST /v1/systemone` on user turns: 17 requests today that this
  session did not send, each aborted by the client at about 15.5 s (the saved
  `decisionModelTimeoutMs`). Each one starts a cold load of the 5.8 GB model. Ollama logs
  `client connection closed before llama-server finished loading, aborting load` each time.
  The load never completes in 15 s. A 68 s load also did not complete.
- Sender (confirmed by the Electron log): the host routing scope check. The log shows
  `system one call failed: timeout, request timed out after 15000 ms` and then
  `Host routing step failed ... stage: scope` at 13:39:59, 13:40:33, 13:41:12, 13:42:19.
- Mechanism: `SystemOneClient.requestBudgetMs` (`system-one.client.ts:251-258`) probes
  residency, but the probe only selects the time budget (`system-one.residency.ts:55-64`).
  It never skips the request. A cold model gets the 60 s load budget only when no
  `decisionModelTimeoutMs` is saved. With the saved 15000, the cold load gets 15 s and
  the POST is still sent. The abort cancels the load, so the next call is cold again.
  `route-decide.service.ts:468` is the only path that skips with `model-cold`.
- Requirement: the client must not send the POST when the probe gives
  `resident === false` and the budget is less than the load time. It must skip and back
  off, as route-decide does.
- So the decision model never answers: the scope check times out, and gate 0.1 skips.
  This is the main reason for the missing `Routing:` reminders.
- Both session stops were crashes of the Claude Code process with exit code `0xC0000409`.
  `llama-server` failed with the same code at 13:20:24 during the load, and a second
  session crashed at 13:20:40. Ollama logged `startup-oom-retry` and 2.8 GiB of GPU memory.
- New requirements from this: no model load without a residency or memory check, back-off
  after a failed or aborted load, and a visible state for "decision model cannot load".
- The user plans to use an Ollama server on a second machine (Ubuntu, local network) for
  the decision model. The `custom` selection (`decision-model.types.ts`) accepts an
  `http://` base URL. An API key is allowed only over `https:` or loopback.

### Cloud decision model (user changed the setting during the task)

- The user moved the decision model to a cloud model. The local load problem no longer
  occurs in this setup, but the load-safety requirements stay for local models.
- Real call `ptah_route_decide {stage: pre-flight}` with the task request: the model
  answered (`usage.requests: 1`, 463 input tokens), but both answers fell back:
  `taskType` proposal `o3` with confidence 0.2606, `depth` proposal `o2` with confidence
  0.3012, `fallbackCause: low-confidence`, `source: skill-table`, value `null`.
- So a reachable model still gives a fallback-only result for this request, and the
  current code still discards the reminder. Requirement R9 (reminder on a fallback-only
  result) is necessary with a cloud model too.
- The pre-flight tool returns `value: null` on fallback. The rule-based value must come
  from the host, not from the calling agent.

### Lane limits hit during the task

- antigravity (family `antigravity`), model `claude-opus-5-5-medium`: confirmed usage limit at
  about 15:39Z. Lane output: "Third-party quota reached. Please switch to Gemini models or
  upgrade your subscription to increase your limits. Resets in 1h3m50s." (reset about
  16:43Z, the "Claude and GPT models" 5-hour window). Batch E4 did no work (skeleton report
  only; the completion verdict "delivered" was wrong because the skeleton counted).

### Worktree environment

- The worktree had no `node_modules`. 37 `vscode-lm-tools` suites failed to start because
  its jest config maps `marked` to `<worktree>/node_modules/marked/lib/marked.umd.js`.
- Fixed 2026-11-29 14:20 with a junction `node_modules` -> `D:\projects\PtahCode\node_modules`
  (git ignores it). CLEANUP RULE: before any `git worktree remove`, delete only the junction
  (PowerShell: LinkType is Junction, then `.Delete()`), then confirm the main `node_modules`
  still exists. Removing the worktree with the junction in place can empty the shared folder.
- The worktree creation tool did not make this link (also reported by the child-session
  start investigation).

### Overlap with other tasks (2026-11-29)

- TASK_2026_2354_c0a1 (Copilot ACP, branch `fix/copilot-acp-official`) may edit
  `libs/shared/src/lib/types/rpc/rpc-agents.types.ts` (batch A) and
  `cli-agent-runtime/.../agent-process-manager.service.ts` (batch B: Copilot lane
  registration and rate-limit seam). The PR that merges second resolves conflicts.
- The child-session-start fix (branch `fix/child-session-start`) marked this task's
  file list as do-not-edit.

### Capability matrix

- `seed-matrix.ts`: one seed row, `GLM-5 high` / `implement` / `strong`, `asOf` 2026-02-17,
  mapped to family `z-ai`. No installed lane uses that family. The row is older than
  `STALENESS_AGE_DAYS` (180).
- Scores therefore come from `NEUTRAL_SCORE` (50) blended with local outcomes of 90 days
  (`BLEND_PRIOR_WEIGHT` 10).
- `~/.ptah/routing/` does not exist: no user matrix and no matrix view were written.

### Reminder delivery

- `host-routing.coordinator.ts`: `admitUserTurn` runs the scope check in the background and
  queues the reminder for the next turn. Turns that start with `/` are ignored.
- The reminder text says `Executor choice stays with gate-0.1 at plan approval`, and gate 0.1
  runs only inside the orchestration skill.
- `ptah_agent_spawn` accepts a `cli` with no `route`.

### Lanes at measurement time (`ptah_agent_list`)

| Lane | State | Limit |
| --- | --- | --- |
| codex | installed | confirmed room (weekly 0%) |
| antigravity | installed | unknown (Gemini weekly 68%, Claude and GPT weekly 6%) |
| opencode | installed | no usage source |
| grok | installed | AT LIMIT until 2026-12-03 |
| Kimi Code (ptah-cli) | available | confirmed room |
| claude | disabled | not tracked |
| copilot, cursor, pi | not installed | - |

## Gate 0.1

- Preference source: current explicit user instruction (wins over memory).
- Mode: lanes `enabled`. Approval mode: `lane-review`.
- Pins: implement phases to `codex` and `antigravity`. Reviewers chosen by the orchestrator
  from a different family (Kimi Code, opencode, subagents).

## Design constraints from the measurements

1. No part of the fix may need a loaded local decision model.
2. Spawn-time routing must be deterministic: ranking, limit state, seed, exploration.
3. A fallback-only pre-flight result must still produce a reminder (rule-based values).
4. A cold decision model must be visible to the user, not only in a debug log.
5. Memory: at most one heavy check at a time on this machine. Lanes run focused checks only.
