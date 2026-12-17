# TASK_2026_2486_35d5 — Code Logic Re-review (fix round 1)

Reviewer: code-logic-reviewer (Claude, cross-family; Codex wrote the code).
Scope: the current uncommitted diff of the 6 task files, `fix-round-1.md`, and the coordinator change to `isSchemaRead` (`instructions.md`). I also checked the callers of the changed public function `normalizeToolSummaryKey`.

## Verdict: REVISE

Score: 5/10. The fixes for M2, M3, m1, m2, m3, m4 and m5 are correct. The permission grant still fails closed for every spoof in the first security table. But the M1 fix changed the behavior of the public function `normalizeToolSummaryKey` for every caller. A second caller, `scripts/agent-usage/tool-call-share.ts:85`, uses it to validate MCP **server** names. Two of its existing tests now fail. CI runs `nx affected` on `test`, so this blocks the PR.

The score is not 6 or higher because a confirmed test failure and a report-key corruption are in the diff. The score is not 4 because the defect has a one-line fix and the security boundary is correct.

## Evidence

- Focused Jest (the commands from the brief): shared `2 suites, 120 passed`. acp-runtime `1 suite, 83 passed`. Log: `.ptah/tmp/review-logic-r2-jest.log`.
- Caller check: `npx jest --config scripts/jest.config.ts --runInBand --coverage=false --runTestsByPath scripts/agent-usage/tool-call-share.spec.ts scripts/agent-usage/agent-output-blob.reader.spec.ts` → `1 failed, 1 passed`, `2 failed, 18 passed`. Log: `.ptah/tmp/r2-scripts-jest.log`. The `agent-output-blob.reader` suite passes.
- Throwaway probe specs in the two lib `src` trees. I ran them, then deleted them. `git status --short` shows only the 6 task files and the task folder. Probe logs: `.ptah/tmp/r2-probe-acp.log`, `.ptah/tmp/r2-probe-shared.log`.

## Finding status

| Finding | Status | Evidence |
| --- | --- | --- |
| M1 bare MCP keys collide | Fixed for `byTool`, but **new defect S1** | `tool-call-summary.ts:101-102` composes `mcp__<server>__<tool>`. Probe: `MCP Tool read_file` + `ServerName: gh` → `mcp__gh__read_file`. The spec at `tool-call-summary.spec.ts` "separates github tools" passes. |
| M2 lane MCP with kind `read` refused | Fixed | `antigravity-acp-profile.ts:240-245`. Probe: lane + `read` → grant, github + `read` → refuse, generic MCP + `edit` → refuse in both modes. |
| M3 serverless MCP counted as native | Fixed | `tool-call-classify.ts:426-432`. Probe: `MCP Tool search_files` → `mcp:unknown`/`native-other`. `call_mcp_tool {ToolName:'ptah_grep'}` stays `ptah`. |
| M4 synthetic test shapes | Fixed (as labels) | Synthetic rows have the comment `defensive shape; not observed live`. The coordinator added the live `instructions.md` row. No verbatim `session/request_permission` payload exists in the task evidence, so it is correct not to invent one. |
| m1 wrapper `name` becomes a key | Fixed, with a side effect (n2) | `tool-call-classify.ts:390`. Probe: `call_mcp_tool {ToolName:'grep', name:'leak'}` → `mcp__gh__grep`. `tool_call {name:'secret.env'}` → `tool_call`. |
| m2 server precedence | Fixed | `resolveServer` (`tool-call-classify.ts:407-411`) prefers `parseMcpServer(name)`. Spec row `mcp__ptah__ptah_grep` + `codex` → `ptah`. |
| m3 schema pattern too broad | Fixed | Pattern limited to `.gemini/antigravity-cli/mcp/<server>/<file>.json`. Spec rows reject `~/.gemini/tmp/mcp/...`, `.gemini/mcp/...`, `.gemini/cli/mcp/...`, `.txt`, `notes.md`. |
| m4 title precedence JSDoc | Fixed | JSDoc above `resolveMcpToolName` (`tool-call-classify.ts:384-387`). |
| m5 `mcp_ptah_lane_<tool>` | Fixed | `tool-call-classify.ts:410` (`/^(ptah_\|mcp_ptah_lane_)/i`). Spec row `mcp_ptah_lane_execute_code` → `ptah`. |

## Security check (M2 must fail closed)

Probe result as `plan/auto-edit`:

| Case | Result | Correct |
| --- | --- | --- |
| `MCP Tool ptah_search_files`, `ServerName: ptah_lane`, kind `other` / no kind | grant/grant | yes |
| same, `ServerName: github` | refuse/refuse | yes |
| no `ServerName`, kind `other` or `read` | refuse/refuse | yes |
| `ptah_lane_evil`, `"ptah_lane_evil"`, `PTAH_LANE` | refuse/refuse | yes |
| `rawInput` as a JSON string, kind `other` or `read` | refuse/refuse | yes |
| `rawInput: {}` + `input.ServerName: ptah_lane` | refuse/refuse | yes |
| kind `execute`, `delete`, `move`, `switch_mode` | refuse/refuse | yes |
| generic MCP + kind `edit` (lane or github, title or `call_mcp_tool`) | refuse/refuse | yes |
| `call_mcp_tool` + kind `read` + github | refuse/refuse | yes |
| title with extra words | refuse/refuse | yes |
| `Edit foo.ts`, kind `edit` | refuse/grant | yes (unchanged) |

No spoof grants a non-lane or mutating MCP call. See n1 for two shapes that the generic-MCP check does not detect. They are granted only because their kind is `read`, which was the rule before this task.

## M1 keys never contain arguments

Probe: `MCP Tool ptah_grep` + `ServerName: "my server"` + `Arguments: {q:'SECRET'}` → key `mcp:other`. `MCP Tool read_file` + `Arguments: {path:'SECRET.env'}` → key `mcp__gh__read_file`. `toolArgs` as a JSON string with `Arguments` → key `ptah_grep`. The key comes only from the title tool name, `ToolName`/`toolName`/`tool`, and `ServerName`. `Arguments`, `arguments` and `input` never enter it. `SAFE_TOOL_NAME_RE` checks the full composed key. A `ToolName` value is model-controlled (probe: `ToolName: 'SECRET.env'` → `mcp__gh__SECRET.env`), but it is the tool identifier, not an argument. The first review accepted that.

## Coordinator change: `instructions.md` schema read

`tool-call-classify.ts:401` accepts `.gemini/antigravity-cli/mcp/<server>/instructions.md`. Probe: the live title `File ../../../../.gemini/antigravity-cli/mcp/ptah_lane/instructions.md` → `native`/`discovery`. A nested `mcp/a/b/instructions.md` stays `file-read`. `notes.md` stays `file-read` (spec row). Correct. A workspace file at `proj/.gemini/antigravity-cli/mcp/x/instructions.md` also counts as `discovery`. That path is unlikely and affects telemetry only. I do not raise it as a finding.

## New findings

### Blocking

None.

### Serious

**S1 — The M1 change breaks the MCP server counters in `tool-call-share.ts`, and two existing tests fail.**
`tool-call-summary.ts:101-102` now prefixes every name whose server is `mcp:*`. `scripts/agent-usage/tool-call-share.ts:83-87` (`addOtherMcpCount`) calls `normalizeToolSummaryKey(rawServer, server)` to validate a **server** name, not a tool name. The server `mcp:docs` now gives the key `mcp__docs__docs` instead of `docs`. The `otherMcp` report keys change for every MCP server.
Failed tests (`scripts/agent-usage/tool-call-share.spec.ts`):
- `:250` "preserves total = ptah + native + sum(otherMcp) …" → received `mcp__docs__docs`, `mcp__my_server__my_server`.
- `:365` "uses own-key counters for MCP server names colliding with Object.prototype" → received `mcp__toString__toString`.

The fix round did not check the callers of the public function (the first review listed `tool-call-share.ts:85,94`).
*Fix (recommended):* keep `normalizeToolSummaryKey(rawName, server)` unchanged for callers without the composition need. Do the `mcp__<server>__<tool>` composition only in `recordToolCall` (`tool-call-summary.ts:197`), or behind an explicit option. Then run the `scripts/agent-usage` suites above. Alternative: in `addOtherMcpCount`, validate the server with `normalizeToolSummaryKey(rawServer, 'native')` and map `native:other` → `other`. The first option keeps the public contract stable.

### Moderate

None.

### Minor

**n1 — The matcher detects generic MCP calls more narrowly than the classifier.**
`antigravity-acp-profile.ts:203-209`: `isGenericMcpCall` needs `name === 'call_mcp_tool'` (case-sensitive) or a title that matches `^MCP Tool [\w.-]+$`. The classifier uses `/^call_mcp_tool$/i` and `^MCP Tool (\S+)$`. Probe: kind `read` + `title: 'MCP Tool gh:search'` + `ServerName: github` → grant/grant. Kind `read` + `name: 'CALL_MCP_TOOL'` + github → grant/grant. Before this task, every `read` kind was granted, so this is not a regression and not a bypass of a new rule. But the M2 rule "a generic MCP read needs the lane server" does not hold for these shapes. *Fix:* use `/^call_mcp_tool$/i` and `^MCP Tool \S+$`, and add the two probe rows.

**n2 — A wrapper that names its tool only in `name` is no longer classified by that tool.**
`tool-call-classify.ts:390`: the m1 fix removed `name` from the classification as well as from the key. Before this diff, `use_tool {name:'grep', arguments}` → `text-search`. Now → `native`/`native-other`, key `use_tool`. The first review asked to drop `name` for the key only. No producer in `libs`, `apps` or `scripts` emits `use_tool`/`tool_call` with only `name` (I searched), so the effect is latent. *Fix (optional):* use `name` for classification only, or record the decision in the JSDoc.

## Five logic questions

1. **Does it do what was asked?** Yes for the Antigravity classification, the lane grant and the `byTool` keys. No for the public contract of `normalizeToolSummaryKey` (S1).
2. **What happens on failure or odd input?** The matcher fails closed for every spoof in the table. `decodeInput` catches bad JSON. Invalid composed keys go to `mcp:other`.
3. **What is not handled?** The second caller of `normalizeToolSummaryKey` (S1). Case and punctuation variants of the generic MCP shape in the matcher (n1).
4. **Are the data flows correct?** The arguments never enter keys. The server-name flow in `tool-call-share.ts` is now wrong (S1).
5. **Were requirements left out?** No new gap. m6 (history discontinuity) stays a PR note, as decided in round 1.

## Decisions

- Verdict REVISE, not APPROVED. Options: APPROVED with S1 as a follow-up, or REVISE. Evidence: two existing tests fail at `scripts/agent-usage/tool-call-share.spec.ts:250,365`, and CI runs `nx affected -t test`, so the PR cannot pass as it is. Reversible: yes. After the S1 fix and a green run of the two `scripts/agent-usage` suites, the remaining items (n1, n2) do not block approval.
