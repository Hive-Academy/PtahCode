# TASK_2026_2486_35d5 — Code Logic Review

Reviewer: code-logic-reviewer (Claude, cross-family; the implementation came from Codex).
Scope: the uncommitted diff of 6 files.

- `libs/shared/src/lib/tool-guidance/tool-call-classify.ts` (+ spec)
- `libs/shared/src/lib/tool-guidance/tool-call-summary.ts` (+ spec)
- `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts` (+ spec)

## Verdict: APPROVED

Score: 7/10. I found no Blocking or Serious defect. The permission matcher fails closed for every spoof that I tried. The classifier now counts the real Antigravity (agy) payloads correctly.

The score is not 8 because of four Moderate items. Three of them are telemetry items: `byTool` keys from other MCP servers collide with bare names, an MCP call without a server counts as a substitutable native call, and some test shapes are synthetic. The fourth is a permission regression: a lane MCP request with kind `read` is now refused. The score is not 6 because the main behavior, the security boundary and the argument exclusion are correct and have tests.

## Evidence

- Focused Jest: shared `2 suites, 110 passed`. acp-runtime `1 suite, 81 passed` (log: `.ptah/tmp/review-logic-jest.log`).
- Throwaway probe specs: I put them in the two lib `src` trees, ran them, then deleted them. `git status` shows only the 6 task files and the task folder. Results are cited below.
- Callers: `rg classifyToolCall|normalizeToolSummaryKey|resolveMcpToolName` outside specs gives the following.
  - `libs/shared/src/lib/tool-guidance/tool-call-summary.ts:194,198`
  - `libs/backend/cli-agent-runtime/src/lib/cli-agents/tool-call-summary.ts:6` (re-export only)
  - `scripts/agent-usage/agent-output-blob.reader.ts:69`
  - `scripts/agent-usage/tool-call-share.ts:85,94`
  - The new third parameter `input?` is optional, so all callers compile unchanged. `resolveMcpToolName` is now public through `libs/shared/src/index.ts:137` (`export *`).

## Five logic questions

1. **Does it do what was asked?** Yes. `MCP Tool ptah_*` + `ServerName: ptah_lane` → `ptah`. `call_mcp_tool` (object, quoted strings, or JSON string) → `ptah`. Schema reads under `.gemini/antigravity-cli/mcp/...` → native `discovery`, not `fileRead`. In plan/auto-edit lanes, `isPtahLaneTool` grants a generic MCP request only when its `ServerName` is `ptah_lane` or `"ptah_lane"`.
2. **What happens on failure or odd input?** The ACP matcher fails closed. These cases are all refused in plan and auto-edit: a missing server, `github`, `"ptah_lane_evil"`, `PTAH_LANE`, a JSON-string `rawInput`, a title with extra words, kind `execute`/`edit`/`delete`. The classifier does not throw: `decodeInput` catches `JSON.parse` errors.
3. **What is not handled?** An MCP call without a server identity is classified as native. A lane MCP request with kind `read` is refused (M2). Other-server MCP tool keys are not namespaced (M1).
4. **Are the data flows correct?** Yes. Arguments never enter keys: `SAFE_TOOL_NAME_RE` still guards every key, and `MCP Tool ptah_x secret` → `ptah:other`. One exception is a wrapper `name` field (m1).
5. **Were requirements left out?** The requirement does not say how to count Antigravity MCP calls whose `ServerName` is absent. The implementation treats them as native (M3).

## Security check (question 1 of the brief)

| Case | plan | auto-edit | Result |
| --- | --- | --- | --- |
| `MCP Tool ptah_search_files`, `rawInput.ServerName: ptah_lane`, kind `other` | grant | grant | correct |
| same, `ServerName: github` | refuse | refuse | correct |
| same, no `rawInput` / no `ServerName` | refuse | refuse | correct |
| `"ptah_lane_evil"`, `PTAH_LANE`, `" ptah_lane"` | refuse | refuse | correct (strict `===`) |
| `rawInput` as a JSON string | refuse | refuse | fail-closed |
| kind `execute`, `delete`, `move`, `switch_mode` | refuse | refuse | correct |
| kind `edit` + generic MCP title | refuse | refuse | correct: the auto-edit shortcut now excludes generic MCP (`antigravity-acp-profile.ts:238-240`) |
| kind `edit`, not MCP (`Edit foo.ts`) | refuse | grant | unchanged, correct |
| title `MCP Tool ptah_grep now` (extra words) | refuse | refuse | fail-closed |
| `rawInput: {}` + `input.ServerName: ptah_lane` | refuse | refuse | fail-closed: `??` stops at the empty `rawInput` object |

No spoof path grants a non-lane or mutating call. `ServerName` is the field that agy uses to route `call_mcp_tool`, so it is the correct proof of ownership. A grant covers every `ptah_lane` tool, mutating ones included (for example `ptah_agent_spawn` and `execute_code`). That rule existed before this diff ("tools enforce their own access") and is out of scope.

## Findings

### Blocking

None.

### Serious

None.

### Moderate

**M1 — Bare `byTool` keys from other MCP servers collide with Ptah and native keys.**
`tool-call-summary.ts:98` → `resolveMcpToolName` drops the server for `MCP Tool <x>` and for wrapper envelopes. Probe result: `MCP Tool ptah_search_files` on `ServerName: github`, plus the real lane call, gives `byTool.ptah_search_files.calls = 2`. `MCP Tool read_file` on `github`, plus native `read_file`, gives `byTool.read_file.calls = 2`. Before this diff the key had the `mcp__github__…` form or was the full title (bucket). Then `scripts/agent-usage/agent-output-blob.reader.ts:69` reclassifies a stored `ptah_search_files` key as `ptah`, so reports attribute github calls to Ptah.
*Fix:* in `recordToolCall`, when `classification.server` starts with `mcp:`, compose the key as `mcp__<server>__<tool>`. If the result fails `SAFE_TOOL_NAME_RE`, use the `mcp:other` bucket. Use the bare name only for the `ptah` and `native` servers. Add a spec for the github case above.

**M2 — A generic lane MCP request with an allowed kind (`read`/`search`/`fetch`/`think`) is now refused.**
`antigravity-acp-profile.ts:238-240` returns `!isGenericMcpCall(toolCall)`, which is `false` for every generic MCP request. The request does not go on to the `ServerName` check. Probe result: `{kind:'read', title:'MCP Tool ptah_grep', rawInput:{ServerName:'ptah_lane'}}` → refused in plan and auto-edit. Before this diff, any `read` kind was granted. This is fail-closed, not a security problem. But if agy labels a Ptah read tool as `read`, a plan lane loses that tool, which is the opposite of the goal of this task. The live evidence shows kind `other` only, so I rate this Moderate.
*Fix:* `if (allowedKind) return isGenericMcpCall(toolCall) ? isLaneServer(toolCall) : true;`. Extract the `ServerName` comparison from `isPtahLaneTool` into `isLaneServer`. Keep kind `edit` refused for generic MCP calls even on the lane (`extra.has(kind) && kind === 'edit'` → false), or decide explicitly that it is allowed. Add a spec row: lane + kind `read` → grant, github + kind `read` → refuse.

**M3 — An Antigravity MCP call without a server identity is counted as a substitutable native call.**
`tool-call-classify.ts:419-424`: with no `ServerName`, `resolveServer` returns `native`, then `nativeClass` matches the bare tool name. Probe results:
- `MCP Tool search_files` → `native-substitutable/text-search`
- `MCP Tool read_resource` → `file-read`
- `call_mcp_tool {ToolName:'read_file'}` → `file-read`

These are MCP calls, and they inflate the `substitutableNative` counters that the guidance metrics use.
*Fix:* when `antigravityMcp` is true and the server resolves to `native`, return `{ server: 'mcp:unknown', operation: 'native-other', nativeClass: null }`. Do not do this when the name has a `ptah_` prefix: that case stays `ptah`, as the tests expect for a title-only call.

**M4 — Some test rows use synthetic shapes, and the ACP spec does not cover the M2 case.**
- `antigravity-acp-profile.spec.ts:272-276` ("generic MCP wrapper with quoted lane server") uses `name: 'call_mcp_tool'` + `input` (not `rawInput`). The live evidence (`context.md`) shows agy permission requests with `title` + `rawInput`, so this row tests an unobserved shape.
- `tool-call-classify.spec.ts` row `{ name: 'mcp tool search_files', input: { serverName: 'ptah_lane' } }` is also synthetic.
- The main rows (`MCP Tool ptah_search_files` + `{Arguments, ServerName, ToolName}`, `File ../../.gemini/antigravity-cli/mcp/ptah_lane/…json` + `{Path}`) match the captured payloads. That is good.

*Fix:* label the synthetic rows as defensive. Add one row copied verbatim from a captured agy `session/request_permission` `toolCall` (with its real `kind`, `title`, `rawInput` and `toolCallId`), and add the kind-`read` rows from M2.

### Minor

**m1 — A wrapper `name` field can now become a `byTool` key.** `resolveMcpToolName` (`tool-call-classify.ts:385-389`) reads `ToolName|toolName|name|tool` from `use_tool`/`tool_call`/`call_mcp_tool` input. Probe result: `tool_call {name:'secret.env'}` → key `secret.env`. Before this diff the key was `tool_call`. Only identifier-shaped values pass `SAFE_TOOL_NAME_RE`, so the leak is small. *Fix:* for the key, accept only `ToolName`/`toolName`/`tool`, or require `^[A-Za-z0-9_]+(__[A-Za-z0-9_]+)*$` (no `.`) for wrapper-derived names.

**m2 — The rules for case and server precedence differ between the classifier and the matcher.** The classifier lowercases the server (`/^(ptah|ptah_lane)$/i`, `:405`), so `PTAH_LANE` → `ptah`, but the ACP matcher compares exactly. That is acceptable (telemetry is lenient, the grant is strict). But the explicit `server` now overrides the name. Probe results: `mcp__ptah__ptah_grep` + `server:'codex'` → `mcp:codex`, and `ptah_grep` + `server:'github'` → `mcp:github`. Before this diff, both were `ptah`. No production caller passes `ToolCallInput.server` today (only the envelope supplies it), so the effect is latent. *Fix:* in `resolveServer`, prefer `parseMcpServer(name)` over `server` for `mcp__`-qualified names, or document the precedence in the JSDoc.

**m3 — The schema-read pattern is broader than Antigravity.** In `tool-call-classify.ts:399`, the second alternative accepts any `.gemini/**/mcp/<x>/<y>.json`. Probe results: `~/.gemini/tmp/mcp/a/b.json` and a workspace file `proj/.gemini/settings/mcp/a/b.json` are both counted as `discovery`. *Fix:* restrict the pattern to `(?:^|/)\.gemini/antigravity-cli/mcp/[^/]+/[^/]+\.json$`, unless another real agy path is in evidence. If so, add that path as a spec row.

**m4 — For `MCP Tool <x>`, the key comes from the title and ignores `ToolName`.** If the title and `rawInput.ToolName` differ, the key follows the title (probe: `MCP Tool ptah_a` + `ToolName: ptah_b` → `ptah_a`). This is harmless today. Note it in the JSDoc of `resolveMcpToolName`.

**m5 — `mcp_ptah_lane_execute_code` and `mcp_ptah_lane_approval_prompt` still classify as `native`.** In `tool-call-classify.ts:406`, the pattern needs `mcp_ptah_lane_ptah_`. This existed before the diff. The `MCP Tool execute_code` + `ServerName: ptah_lane` form is now correct. *Fix (optional):* match `^mcp_ptah_lane_` as `ptah`.

**m6 — The telemetry history is not continuous.** Stored summaries from before the fix keep `ptahCalls: 0` and `native:other` keys for agy calls. New summaries use `ptah_search_files`. The reader at `agent-output-blob.reader.ts:69` re-normalizes stored keys with no input, so old keys stay stable (`use_tool` → `use_tool`) and nothing breaks. Mention this in the PR so that nobody reads the change as a sudden increase in Ptah adoption.

## Regression check of the existing forms

| Form | Before | After |
| --- | --- | --- |
| `mcp__ptah__ptah_grep`, `ptah_grep`, `ptah__x` | ptah | ptah |
| `Run mcp_ptah_lane_ptah_grep` | ptah | ptah |
| `use_tool {toolName:'grep', arguments}` | text-search | text-search |
| `use_tool {toolName, server:'ptah'}` | ptah | ptah |
| `mcp__github__list_tools` | discovery | discovery |
| `File src/x.ts` | file-read | file-read |
| `shell cat ~/.gemini/antigravity-cli/mcp/...json` | file-read | file-read (not reclassified; acceptable) |
| `MCP Tool list_tools` + `ServerName: github` | native-other (title) | native-other. It is not `discovery`, although `mcp__github__list_tools` is. The spec asserts this inconsistency (`tool-call-classify.spec.ts:30-37`). |

## Decisions

- Verdict APPROVED rather than REVISE. Options: APPROVED or REVISE. Evidence: no grant bypass, the arguments stay out of the keys, and all focused tests pass. M1-M4 affect telemetry accuracy, test fidelity, or fail-closed permission scope only. Reversible: yes. The coordinator can apply M1-M3 before the push. I recommend M1 and M2.
