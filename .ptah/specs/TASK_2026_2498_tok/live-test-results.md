# Live test results — TASK_2026_2498

## How each run proves a token

The lane runs ran against the Ptah app the user has open, which still carries
the old build. A lane that calls only `ptah_grep`, `ptah_read_symbol` and
`ptah_json_validate` therefore proves nothing on its own: the old build accepts
an untokened caller as `read-only`, and all three tools are in the read class of
that build.

Each run adds a fourth call, `ptah_agent_report`. That tool is refused for a
`read-only` caller (`LANE_REPORT_TOOLS` in `mcp-caller-policy.ts`). A run whose
report is accepted therefore held a real credential, not the untokened binding.
A caller that presents a valid token is accepted identically by the new build,
because the new build changes only the untokened path and the class of three
tools that no privileged caller loses.

The untokened refusal itself is proved separately, against a server built from
this worktree. See "Gate probe" below.

## Lane and session runs

| Caller | Token path | ptah_grep | ptah_read_symbol | ptah_json_validate | ptah_agent_report | Cost |
| ------ | ---------- | --------- | ---------------- | ------------------ | ----------------- | ---- |
| Claude CLI lane | SDK assembly, bearer header | pass, 19 matches | pass, lines 194-213 | pass, 1 trailing comma fixed, file overwritten | accepted | US$0.0114 |
| Codex lane | `codex-lane-profile.ts`, auth reference | pass, 19 matches | pass, body returned | pass, file overwritten | accepted | subscription |
| Antigravity lane (ACP) | `session/new` credential | pass, 19 matches | pass, lines 194-213 | pass, 1 trailing comma fixed | accepted | subscription |
| Ptah CLI lane, Ollama Cloud (`llama code`) | SDK assembly, bearer header | not run, see note 1 | not run | not run | not run | US$0 |
| Command Center child session (this session) | `sdk-query-options-builder.ts` bearer, re-issued each turn | pass | pass | pass | n/a, it is the parent | session |

## Second round: the three low-price models the user asked for

Run on 2026-12-16, after the hold was lifted. Each lane made the same three
tool calls plus `ptah_agent_report`. The model of each lane is the exact
vendor id, confirmed in `capability-seed.asset.ts` before the spawn.

| Caller | Model id | ptah_grep | ptah_read_symbol | ptah_json_validate | ptah_agent_report | Authorization error |
| ------ | -------- | --------- | ---------------- | ------------------ | ----------------- | ------------------- |
| Claude CLI lane | `haiku` tier | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |
| Codex lane | `gpt-6-luna` | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |
| Antigravity lane | `gemini-4-hydrogen-low` | pass, lines 13 and 32 | pass, lines 194-213 | pass, file overwritten | accepted | none |

Cost of this round, from `ptah_lane_usage` over the three hours that contain
it: Claude US$0.028, Codex and Antigravity on their subscriptions at US$0.
The ceiling for the benchmark and this round together was US$5.

The first attempt of each lane gave `ptah_json_validate` an absolute path and
was refused with "Absolute paths are not allowed. Use workspace-relative paths
only." That rule is on `origin/main` as well, so it is not from this branch,
and the brief was wrong, not the server. Each lane repeated the call with the
relative path and passed.

Each probe file in `.ptah/tmp/probe-<caller>.json` carried a trailing comma. The
file on disk is valid JSON after the run, so the write path of
`ptah_json_validate` really ran for every caller above.

The Command Center child session row is this session itself. Every `ptah_*` call
in this task went over the session credential, and `ptah_agent_spawn`, which is
`agent-control` and privileged only, was accepted. That proves the session token
is live and privileged.

Note 1: the Ollama Cloud lane started and then failed to reach its model
provider: `API Error: Connection refused ... (ECONNREFUSED)`, 0 input and 0
output tokens, US$0.00. The refused connection is the model API of the provider,
not the Ptah MCP port, so the lane never made a tool call. The only other Ptah
CLI on this machine is the Unsloth intern lane, which this task must not use, so
**the Ptah CLI token path was not proved live.**

Two facts limit what that leaves open. `lane-mcp-token-rule.ts` gives both
`claude` and `ptah-cli` the value `sdk-assembly`, so they share the token rule,
and the Claude CLI lane passed. The assembler differs, though:
`ptah-cli-spawn-options.service.ts` writes the Ptah CLI server block, gated on
`mcpServerRunning && mcpToken`. That gate is read, not run, evidence.

## Callers not run, and why

| Caller | Reason |
| ------ | ------ |
| Cursor lane | The CLI is not installed on this machine |
| OpenCode lane | The CLI is not installed on this machine |
| Copilot lane | The CLI is not installed on this machine |
| `pi` lane | The CLI is not installed, and `pi` gets no token by design |
| Kimi lane | At its monthly provider limit until 2026-12-25 |
| Grok lane | Started and reached the provider, which refused the turn: "Grok is rate limited: Weekly usage limit reached." No Ptah MCP call ran. The Grok attachment shares `lane-mcp-attachments.ts` with Antigravity, which passed |

## Gate probe, built from this worktree

Ran the real `curl` binary against a real `startHttpServer` with a real
`McpCallerTokenRegistry`, both compiled from this branch.

| Probe | Result |
| ----- | ------ |
| No token, `/workspace/{root}` | HTTP 401, `Authentication required` |
| No token, `/agent/{id}` | HTTP 401, `Authentication required` |
| Well-formed 43-character token that is not live | HTTP 401, `Ptah MCP credential is unknown, expired or was revoked...` |
| Real lane token | HTTP 200, tool list served |
| Real lane token on another lane identity | HTTP 403, `Caller is not allowed to use this resource` |

## The same probe against the old build, for contrast

The user's running app, before this change:

| Probe | Result |
| ----- | ------ |
| No token, `tools/list` | HTTP 200, the full read-class catalog |
| No token, `tools/call ptah_json_validate` on `.ptah/tmp/probe-untokened.json` | HTTP 200, `File overwritten with clean, formatted JSON` |

The second row is the concrete hole. An untokened local caller overwrote a file
on disk through a tool that the policy called a read.

## Expiry checks

| Check | Method | Result |
| ----- | ------ | ------ |
| Lane past `LANE_MCP_TTL_MS` | Fake clock in `mcp-caller-token-registry.spec.ts`, rather than a build with a one-minute TTL. The clock is exact and costs nothing | A lane that calls a tool every hour keeps its token for 15 hours and more. An idle lane loses it one window after its last call |
| Ceiling on the idle window | Fake clock | Live through hour 23, refused at 24 hours from issue, whatever the polling |
| Session and one-shot windows do not slide | Fake clock | A `session` token still expires 7 days after issue. An `internal-query` token still expires 15 minutes after issue |
| Token revoked with its subject | Unit test | A slid `agent` token stops authorizing as soon as `revokeSubject` runs |
| Server with no registry | `mcp-http-gate.spec.ts` | Every request refused. The error names the cause, is logged once, and carries no token |
| App restart (`revokeEphemeral`) | **Skipped.** The instruction was not to quit or restart the user's app, and a second built instance was not worth the build for this one check | Not run. The mechanism is covered by the existing `revokeEphemeral` unit test |
