# Evaluation of the smaller MCP fix

Status: evaluation only. No code changed for this document. PR #1867 is closed
without a merge; the branch `fix/mcp-untokened-file-read` and its worktree stay.

The owner's decision: folder limits on the Ptah tools protect nothing from a
caller that already holds a token, because that caller also holds `Read` and
`Bash`. The replacement is a smaller change in three items. This document
evaluates each item against the code.

---

## How a caller gets its capability today

Two facts decide most of what follows.

1. **The in-process and stdio path is always privileged.**
   `requestCapability` (`mcp-core/protocol-dispatcher.ts:985`) reads
   `request._callerCapability`. Only the HTTP transport sets it. Any other
   value, absent included, is `privileged`. So every item below touches the
   HTTP transport alone.
2. **`lane-report` is a capability no production caller asks for.**
   `issueLaneMcpToken` (`cli-agents/cli-adapters/lane-mcp-credentials.ts:65`)
   takes `capability` with the default `'privileged'`, and both call sites pass
   a privileged value: `agent-process-manager.service.ts:1587` passes
   `laneMcpTokenCapability(cli)`, which returns `'privileged'` or `null`
   (`lane-mcp-token-rule.ts:24`), and
   `ptah-cli-spawn-options.service.ts:323` passes the literal `'privileged'`.
   The only `read-only` holders are the legacy untokened binding and a
   persistent `workspace` or `home` record clamped by
   `mcp.externalCallerAccess` (`mcp-caller-token-registry.ts:201-218`).

---

## Item 1 — require a token for every MCP caller

Change `MCP_LEGACY_UNTOKENED_READ_ONLY` to `false`
(`mcp-core/mcp-caller-policy.ts:23`).

### The threat it closes

An untokened HTTP POST to the local MCP port is accepted today as a `read-only`
caller (`mcp-caller-token-registry.ts:222-227`). Any local process, and any web
page that can reach `localhost` on that port, reads the read class: the file
readers, the search and index tools, the task and worktree listings, and
`ptah_session_read` and `ptah_agent_read`, which return conversation and lane
output. Requiring a token closes the whole class at the gate, before any tool
name is read. This is a stronger measure than the closed PR, which only limited
which paths that caller could name.

### Production lines

| File | Lines |
| ---- | ----- |
| `mcp-core/mcp-caller-policy.ts:23` | 1 code line, plus the comment block at `:13-22` |

No other production line changes. Both readers of the constant already carry
the `false` branch: `mcp-caller-token-registry.ts:223` returns
`authRequiredFailure()`, and `mcp-http-gate.ts:119`
(`authenticateWithoutRegistry`) does the same.

Optional cleanup, not required: `legacyReadOnlyBinding` and `noteLegacy` become
unreachable, about 30 lines across `mcp-http-gate.ts` and the registry.

Documentation, required for honesty: `apps/ptah-docs/src/content/docs/mcp-and-skills/external-callers.md`
and the MCP setup page describe a flow that stops working. The
`mcp.externalCallerAccess` setting keeps a meaning only for the persistent
records already on disk.

### Callers that Ptah starts, and where each one gets its token

| Caller | Code path | Binding and capability | Token can be missing? |
| ------ | --------- | ---------------------- | --------------------- |
| Chat session, Claude | `agent-sdk/.../sdk-query-options-builder.ts:2767` | `session`, `privileged`, bearer header | No. The builder throws `Session ended before its Ptah MCP credential was issued` instead of attaching an untokened server. |
| Chat session, Codex host | `rpc-handlers/.../codex-host/codex-chat-host-ports.ts:460` | `session`, `privileged` | No. The token is parsed against a 43-character pattern before use. |
| Chat session, every provider session (Cursor, OpenCode, Antigravity, Grok, Copilot, Kimi) | `rpc-handlers/.../provider-session-host/provider-session-pool.ts:617` | `session`, `privileged`, TTL `INTERACTIVE_MCP_CREDENTIAL_MAX_AGE_MS` = 7 days | Returns `undefined` when the credential service is absent; the lane then attaches no server. |
| Command Center child session (`ptah_session_start`) | The same two session paths above. A child session is an ordinary Ptah chat session with its own tab. | `session`, `privileged` | Same as its parent kind. |
| Claude CLI lane and Ptah CLI lane, including a local or custom model | `ptah-cli-spawn-options.service.ts:323`, gated on `mcpServerRunning`; the server block is written only when `mcpServerRunning && mcpToken` | `agent`, `privileged`, TTL `LANE_MCP_TTL_MS` = 4 hours | The lane spawns with no `ptah` server at all. It never spawns with an untokened one. |
| Codex lane | `agent-process-manager.service.ts:1587`, then `codex/codex-lane-profile.ts:131` with `attach = validPort && mcpToken !== undefined` | `agent`, `privileged`, 4 hours | Same: no token, no attachment. |
| Cursor lane | `cursor-cli.adapter.ts:476`, `if (options.mcpPort && options.mcpToken)` | `agent`, `privileged`, 4 hours | Same. |
| OpenCode lane | `opencode-cli.adapter.ts:798` with `laneMcpAuthUrl(...)`, and `:904` gated on `mcpPort && mcpToken`. The token rides in the URL `/auth/{token}` prefix, not a header. | `agent`, `privileged`, 4 hours | Same. |
| Antigravity and Grok lanes (ACP) | `cli-adapters/provider-session/lane-mcp-attachments.ts:20`, `if (!options.mcpPort || !options.mcpToken) return []` | `agent`, `privileged`, 4 hours | Same: an empty attachment list. |
| `pi` lane | `lane-mcp-token-rule.ts:17` maps `pi` to `null`, and `pi-cli.adapter.ts:913` passes `mcpToken: undefined` | None | A `pi` lane reaches no Ptah MCP tool today, with or without this change. |
| Background Electron job (setup analysis) | `apps/ptah-electron/src/di/background-mcp-attachment-factory.ts:32` | `agent`, `privileged`, TTL 4 hours | Throws and attaches nothing on failure. |
| One-shot internal query and cron job | `agent-sdk/.../sdk-query-runner.service.ts:1019` and `cron-scheduler/.../job-runner.ts`, both through `internalQueryGatewayScope` | `internal-query`, `privileged`, TTL 15 minutes | Throws `MCP caller credentials are unavailable for internal query`. |
| Plan lane and any phase-restricted lane | The same lane paths. A plan phase adds `phaseKind` and `disallowedTools` to the binding; it does not lower the capability. | `agent`, `privileged` | Same as its vendor row. |
| Worker runtime | `worker-runtime/src/lib/connection.ts:314` | Issued per connection | Awaited; a failure stops the attachment. |

**Conclusion for item 1: no caller that Ptah starts breaks.** Every path either
carries a credential or omits the whole `ptah` server. There is no path that
attaches a token-free Ptah server to a live lane.

### Where a token can still be missing, expire, or not reach the caller

These are the cases to test, because each one changes from "degraded to
read-only" to "refused".

1. **A lane that outlives its 4-hour TTL.** `LANE_MCP_TTL_MS` is 4 hours and
   `lookup` drops an expired record (`mcp-caller-token-registry.ts:262`). A
   long lane already loses its credential today; after the change the refusal
   arrives as an auth failure rather than a read-only downgrade. A resumed lane
   (`resume_session_id`) re-enters `agent-process-manager.service.ts:1587` and
   gets a fresh token, so a resume is safe; a lane that keeps running past 4
   hours is not.
2. **An app restart.** `revokeEphemeral()` (`:152`) drops every lane and session
   record when the server stops. Persistent `workspace` and `home` hashes stay
   on disk. A lane process that survives the restart, or a CLI the user keeps
   open, holds a dead token.
3. **A background run.** `BACKGROUND_MCP_TTL_MS` is 4 hours, and
   `revokeSubject(jobId)` revokes the token when the job ends. A retry after
   the revoke holds a dead token.
4. **A one-shot query or a cron job over 15 minutes.** The internal-query TTL is
   15 minutes, the shortest in the system.
5. **A server started with no registry.** `authenticateWithoutRegistry`
   (`mcp-http-gate.ts:117`) refuses every tokened request already; with the
   switch off it refuses every request, so a dependency-injection failure turns
   the MCP server from "read-only" into "unusable". This is the one
   availability risk of item 1 and it deserves a log line.
6. **An external caller.** The registry mints no persistent token any more
   (`mcp-caller-token-registry.ts:10`, TASK_2026_979 decision row 10). A
   persistent record from an older Ptah version keeps working; a new external
   caller has no way to obtain a credential. So item 1 ends external-caller
   support for anybody who did not already have a record on disk. That is the
   product decision in this item, not a defect.
7. **Dead code to delete or finish.** `codex/codex-lane-config.builder.ts:144`
   builds a Ptah MCP URL with no token. It has no production caller. Leaving it
   in place invites a future regression that item 1 would then refuse.

---

## Item 2 — move `ptah_json_validate` to the file-write group

Keep the classification from the closed PR.

### The threat it closes

`ptah.json.validate` reads the file it is given, repairs the JSON and writes it
back with `fileSystemProvider.writeFile`, then reports `fileOverwritten: true`
(`namespace-builders/json-namespace.builder.ts:144-146`). The name reads like a
check, so it sat in `READ_TOOLS` (`mcp-caller-policy.ts`). A caller limited to
the read class could therefore overwrite a file. The fix moves it to
`file-mutation`, which `isToolPermitted` refuses for `read-only` and for
`lane-report`.

Both entry points are covered: `tools/list` through `effective-tool-list.ts:112`
and `tools/call` through `protocol-dispatcher.ts:939`. `ptah.json.validate` is
also reachable through `execute_code`, which is privileged only.

### Production lines

About 14 lines, all in `mcp-core/mcp-caller-policy.ts`: remove one name from
`READ_TOOLS`, add the `FILE_MUTATION_TOOLS` set with its comment, and add one
`if` to `toolClass`.

### What could break

- **No caller that Ptah starts.** Every lane and session token is `privileged`
  (see the table above), and `isToolPermitted` returns `true` for `privileged`
  before it reads the class.
- **A `read-only` caller loses the tool.** With item 1 in place, the only
  `read-only` holders left are persistent `workspace` or `home` records from an
  older Ptah version, clamped by `mcp.externalCallerAccess`. Such a caller can
  call `ptah_json_validate` today and cannot afterwards. This is the intended
  effect.
- **A `lane-report` caller would lose it too**, but no production path issues
  that capability today.
- **The tool stays in `tools/list` for a privileged caller**, so no model
  prompt changes.
- Worth one line in the tool description: it writes the file. A caller that
  reads only the name cannot tell. Watch the 395-character budget of that
  description.

---

## Item 3 (optional) — move the two harness search tools to the network group

Move `ptah_harness_search_skills` and `ptah_harness_search_mcp_registry` out of
`READ_TOOLS` into the class that already holds `ptah_web_search`.

### The threat it closes

`searchMcpRegistry` reaches
`GET https://registry.modelcontextprotocol.io/v0.1/servers?search=<caller query>`
(`harness-namespace.builder.ts:910-925`, `mcp-registry.provider.ts:251`), and
`ptah_harness_search_skills` reaches the skills API
(`skills-sh-api-client.ts:266`) for any non-empty query. A caller in the read
class can therefore make the host send an outbound HTTPS request that carries a
string the caller chose. `ptah_web_search` is deliberately `network`, and
`ptah_lane_usage` was moved to `agent-control` for the same reason, so the two
search tools are the remaining exceptions.

### Production lines

About 13 lines in `mcp-core/mcp-caller-policy.ts`: remove the two names from
`READ_TOOLS`, add a `NETWORK_TOOLS` set with its comment, and point the existing
`ptah_web_search` check at that set.

### What could break

The same answer as item 2: no privileged caller, so no lane and no session. A
`read-only` caller from an older Ptah version loses both tools.

### Recommendation

Take item 3 with item 1. Once a token is required, the read class holds only the
legacy persistent records, so the move costs almost nothing and removes the last
network reach from a class whose name says "read". If the owner prefers the
smallest possible change, item 3 can wait; it closes the weakest of the three
threats.

---

## Combined size

| Item | Production lines |
| ---- | ---------------- |
| 1. Require a token | 1, plus its comment |
| 2. `ptah_json_validate` | ~14 |
| 3. The two search tools | ~13 |
| **Total** | **~28 production lines in two files** |

The closed PR carried 207 changed production lines in 8 files plus a new
216-line guard. The smaller change is about one fifteenth of that, and it
closes the untokened read class completely instead of narrowing it.

---

## Live test plan with real paid calls

The unit tests cannot prove item 1, because the thing under test is whether a
real CLI still receives and sends its credential. Each run below is one short
lane or session with a fixed prompt, capped at about three tool calls.

### Fixed prompt for every run

> Call `ptah_grep` for the pattern `TASK_2026_2497` in `libs/backend`, then call
> `ptah_read_symbol` for `toolClass` in
> `libs/backend/vscode-lm-tools/src/lib/code-execution/mcp-core/mcp-caller-policy.ts`,
> then call `ptah_json_validate` on `.ptah/tmp/probe.json`. Report the three
> results in one sentence each. Change nothing else.

`.ptah/tmp/probe.json` holds a small file with a trailing comma, so the write
path runs. Confirm the file is repaired, which proves the privileged caller
still reaches the tool after item 2.

### The runs

| # | Caller | How to start it | What it proves |
| - | ------ | --------------- | -------------- |
| 1 | Claude CLI lane | `ptah_agent_spawn { cli: 'claude', permission: 'yolo' }` | The SDK-assembly token path and `privileged` after items 2 and 3 |
| 2 | Ptah CLI lane, local or custom model | `ptah_agent_spawn { ptahCliId: <local model> }` | The second SDK-assembly path, with a non-Anthropic model |
| 3 | Codex lane | `ptah_agent_spawn { cli: 'codex' }` | `codex-lane-profile.ts` attachment |
| 4 | Cursor lane | `ptah_agent_spawn { cli: 'cursor' }` | Header credential |
| 5 | OpenCode lane | `ptah_agent_spawn { cli: 'opencode' }` | The `/auth/{token}` URL form, the one caller that does not use a header |
| 6 | Antigravity lane | `ptah_agent_spawn { cli: 'antigravity' }` | ACP `session/new` credential |
| 7 | Grok lane | `ptah_agent_spawn { cli: 'grok' }` | The second ACP caller |
| 8 | Chat session | Type the prompt in a new chat tab | `sdk-query-options-builder.ts` bearer |
| 9 | Command Center child session | `ptah_session_start`, then send the prompt | A child tab gets its own credential |
| 10 | Plan lane | `ptah_agent_spawn { cli: 'claude', permission: 'plan' }` | A phase binding keeps `privileged`; `ptah_json_validate` is refused by the plan denial list, not by the capability. Expect a refusal here and read its reason. |
| 11 | No token | `curl -s -o /dev/null -w '%{http_code}' -X POST http://localhost:<port>/workspace/<root> -H 'Content-Type: application/json' --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'` | Must be an auth failure, not a tool list. Run it before and after the switch. |

Run 11 twice more, once with `ptah_grep` in a `tools/call` body and once with a
43-character string that is not a live token, to confirm both refusals.

### Expiry checks, no extra model cost

- Start run 1, wait past `LANE_MCP_TTL_MS`, then send the lane another message.
  Expensive in wall-clock time, so instead lower `LANE_MCP_TTL_MS` to one minute
  in a local build and repeat run 1.
- Restart the app while a lane is live, then send that lane a message. This
  exercises `revokeEphemeral()`.
- Stop the registry in a local build and confirm the log names the refusal from
  `authenticateWithoutRegistry`.

### Cost estimate

Ten model-backed runs, each about three tool calls and a short reply. With a
small model per vendor the input is roughly 15,000 to 30,000 tokens per run and
the output a few hundred. That is about **US$0.05 to US$0.15 per run and under
US$1.50 in total**. Runs 4, 6 and 7 come from a subscription, so they add no
charge. Run 11 and the three expiry checks cost nothing. Keep the cap at three
tool calls per run and no retries, and the ceiling stays under US$2.
