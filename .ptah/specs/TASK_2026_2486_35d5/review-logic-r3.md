# TASK_2026_2486_35d5 — Code Logic Re-review (post-cap correction, round 3)

Reviewer: code-logic-reviewer (Antigravity / Gemini, cross-family; post-cap fixes applied by coordinator after r2).
Scope: full `git diff` of all 6 changed files (`libs/shared/src/lib/tool-guidance/tool-call-summary.ts`, `tool-call-summary.spec.ts`, `tool-call-classify.ts`, `tool-call-classify.spec.ts`, `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts`, `antigravity-acp-profile.spec.ts`), full reads of all 6 files plus every caller of `normalizeToolSummaryKey` (`scripts/agent-usage/tool-call-share.ts`, `scripts/agent-usage/agent-output-blob.reader.ts`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/tool-call-summary.ts`), and `review-logic-r2.md`.

## Summary

| Metric | Value |
| --- | --- |
| Overall score | 8/10 |
| Verdict | APPROVED |
| Blocking issues | 0 |
| Serious issues | 0 |
| Moderate issues | 0 |
| Minor issues | 2 (1 new edge case, 1 carried over from r2) |
| Failure modes found | 0 |

Score justification: 8/10 (sound). Not 9 because `normalizeToolSummaryKey` still invokes `resolveMcpToolName` on bare server-name callers (m1 below), the latent r2 `n2` wrapper behavior remains, and no live `session/request_permission` payload for generic `MCP Tool` calls exists in the task evidence. Not 7 or lower because there are zero blocking, serious, or moderate defects: S1 and n1 are cleanly resolved, every caller keeps its contract, every permission boundary fails closed, all 5 focused Jest suites (226 tests) pass, and TypeScript diagnostics are clean.

## Verification evidence

- `ptah_get_diagnostics` on the 3 changed production files + 2 script callers: `0 errors, 0 warnings`, coverage `clean`.
- `npx jest --config scripts/jest.config.ts --runInBand --coverage=false --runTestsByPath scripts/agent-usage/tool-call-share.spec.ts scripts/agent-usage/agent-output-blob.reader.spec.ts` -> `2 passed, 20 passed`.
- `npx jest --config libs/shared/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/shared/src/lib/tool-guidance/tool-call-summary.spec.ts libs/shared/src/lib/tool-guidance/tool-call-classify.spec.ts` -> `2 passed, 121 passed`.
- `npx jest --config libs/backend/acp-runtime/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.spec.ts` -> `1 passed, 85 passed`.
- Throwaway probe (`.ptah/tmp/r3-probe.ts`, run via `ts-node` and deleted after execution): exercised caller contracts, `byTool` namespacing and secret non-leakage, `mcp:other` guard, every combination of `isGenericMcpCall` x (`read`/`search`/`fetch`/`think`/`edit`/`execute`/`delete`/`move`/`switch_mode`/`other`/`undefined`) x (`ServerName` variants), and `Run mcp_ptah_lane_*` / `mcp_ptah_lane_*` regressions. All assertions passed.

## Review check status

| Check | Status | Evidence |
| --- | --- | --- |
| (1) S1: `normalizeToolSummaryKey` contract & `toolSummaryKeyForCall` | Verified fixed | `libs/shared/src/lib/tool-guidance/tool-call-summary.ts:93-114,206`. `ptah_grep` and `ptah_lsp_references` confirm only 3 external sites reference `normalizeToolSummaryKey`: `scripts/agent-usage/tool-call-share.ts:85` (`addOtherMcpCount`), `scripts/agent-usage/agent-output-blob.reader.ts:69` (`parseToolCallSummary`), and `libs/backend/cli-agent-runtime/src/lib/cli-agents/tool-call-summary.ts:6` (re-export only). Bare server names (`docs`, `my_server`, `toString`) stay unprefixed; `tool-call-share.spec.ts:250,365` pass. `recordToolCall` calls `toolSummaryKeyForCall`, which namespaces `mcp:*` tools as `mcp__<server>__<tool>`, guards `key === 'mcp:other'` and `/^mcp__.+?__/i` (`tool-call-summary.ts:111`), and re-validates the composed key with `SAFE_TOOL_NAME_RE` (`tool-call-summary.ts:113`) so unsafe server names or >80-char compositions collapse to `mcp:other` and arguments never enter keys. |
| (2) n1: `isGenericMcpCall` widening & fail-closed permission grants | Verified fixed | `libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:194-250`. `isGenericMcpCall` now matches `/^call_mcp_tool$/i` and `/^MCP Tool \S+$/i` (`antigravity-acp-profile.ts:209-210`), matching `tool-call-classify.ts:381-382,420`. For `READ_ONLY_KINDS` (`read`, `search`, `fetch`, `think`, line 243-245), widening only narrows grants to `isLaneServer(toolCall)`. For `EXTRA_KINDS` (`edit` in `auto-edit`, line 246-248), `!isGenericMcpCall(toolCall)` refuses even when `ServerName === 'ptah_lane'`. For `isPtahLaneTool` (`kind` is `undefined` or `'other'`, line 219-227), grants require exact `ServerName === 'ptah_lane'` or `'"ptah_lane"'` in `rawInput` or fallback `input` (`antigravity-acp-profile.ts:194-201`). All mutating kinds (`edit`, `execute`, `delete`, `move`, `switch_mode`) are refused in both `plan` and `auto-edit` for every generic MCP shape, including `MCP Tool \S+` with a lane `ServerName`. |
| (3) No regression for `Run mcp_ptah_lane_*` titles and `mcp_ptah_lane_*` names | Verified clean | `antigravity-acp-profile.ts:184-186,219-227` and `tool-call-classify.ts:410,423,426`. Neither `Run mcp_ptah_lane_*` nor `mcp_ptah_lane_*` matches `isGenericMcpCall`, so `PTAH_LANE_TOOL` and `PTAH_LANE_TITLE` govern them as before (granted for `other`/`undefined`/`read`, refused for `execute`). Classifier continues to map both (including `mcp_ptah_lane_execute_code`) to `{ server: 'ptah', operation: 'ptah', nativeClass: null }`. |

## Findings by severity

### Blocking issues

None.

### Serious issues

None.

### Moderate issues

None.

### Minor issues

1. **m1 (new, non-blocking) — `normalizeToolSummaryKey` applies `resolveMcpToolName` to bare server names.**
   - File: `libs/shared/src/lib/tool-guidance/tool-call-summary.ts:98` (caller: `scripts/agent-usage/tool-call-share.ts:85`).
   - Scenario: If an MCP server were literally named `"MCP Tool foo"` (contains spaces), `classifyToolCall` sets `server: 'mcp:mcp tool foo'`; `addOtherMcpCount` passes `'mcp tool foo'` to `normalizeToolSummaryKey`, where `resolveMcpToolName` matches `/^MCP Tool (\S+)$/i` and returns `'foo'` instead of collapsing the invalid server name to `'mcp:other'` -> `'other'`. Confirmed in the runtime probe (`EDGE_CASE_WEIRD_SERVER_NAME: foo`).
   - Impact: Negligible in practice; real MCP server keys are identifiers without spaces.
   - Suggestion (optional): Leave as-is or move `resolveMcpToolName` into `toolSummaryKeyForCall` if `normalizeToolSummaryKey` is not needed to unwrap `MCP Tool ...` directly (note `tool-call-summary.spec.ts:51,105` currently tests that behavior on `normalizeToolSummaryKey`).

2. **n2 (carried from r2, non-blocking) — Wrapper `name` fallback dropped from classification.**
   - File: `libs/shared/src/lib/tool-guidance/tool-call-classify.ts:390`.
   - Scenario: A `use_tool`/`tool_call` wrapper that supplies only `{ name: 'grep' }` (without `ToolName`/`toolName`/`tool`) now classifies as `native-other` instead of `text-search`. No producer in the repository emits this shape (verified in r2).

## Five logic questions

### 1. How does this fail silently?
No silent security or telemetry regression found in the reviewed scope. Invalid or overlong composed MCP keys (`tool-call-summary.ts:113`) fall back explicitly to `mcp:other`. Non-lane or malformed `ServerName` payloads (`antigravity-acp-profile.ts:194-201`) fail closed (`false`). The only silent edge case is m1 above (`ServerName: "MCP Tool foo"` normalizing to `otherMcp['foo']` in `tool-call-share.ts:85`), which requires a contrived server name containing spaces.

### 2. What user action produces unexpected behaviour?
None observed in the changed paths. Narrower lane permissions (`plan`, `auto-edit`) continue to grant read-only calls and `ptah_lane` MCP calls while refusing mutating MCP calls (`edit`, `execute`, `delete`, `move`, `switch_mode`) and non-lane MCP servers (`antigravity-acp-profile.ts:235-250`).

### 3. What input data produces a wrong answer rather than an error?
Only the contrived `ServerName: "MCP Tool foo"` case in `addOtherMcpCount` (`scripts/agent-usage/tool-call-share.ts:85` -> `tool-call-summary.ts:98`). For `recordToolCall`, `toolSummaryKeyForCall` (`tool-call-summary.ts:112-113`) rejects spaces in `server.slice(4)` via `SAFE_TOOL_NAME_RE`, producing `mcp:other`.

### 4. What happens when a dependency fails, times out, or returns a shape it should not?
All changed functions are pure synchronous classifiers/matchers with no external I/O. Malformed JSON strings in `decodeInput` (`tool-call-classify.ts:363-370`) are caught and returned unchanged; non-object/null/array `toolCall` or `rawInput` payloads in `recordField` (`antigravity-acp-profile.ts:188-192`) return `undefined`, causing `isLaneServer` to fail closed (`false`).

### 5. What is missing that the requirements never mentioned?
- `antigravity-acp-profile.spec.ts` does not have an explicit row for a punctuated `MCP Tool gh:search` or `CALL_MCP_TOOL` with `ServerName: 'ptah_lane'` and `kind: 'edit'` (though `MCP Tool edit` on `search` is tested at line 301 and our probe verified all mutating kinds).
- No verbatim live `session/request_permission` capture for `MCP Tool <name>` exists in the task folder; defensive spec rows are properly labeled as not observed live.
- Historical telemetry discontinuity (`m6` from round 1) remains a PR-description note as decided in round 1.

## Failure modes

None found within the reviewed scope.

Scope examined: full text of all 6 modified files, `git diff`, all callers of `normalizeToolSummaryKey` across the workspace (`scripts/agent-usage/tool-call-share.ts`, `scripts/agent-usage/agent-output-blob.reader.ts`, `libs/backend/cli-agent-runtime/src/lib/cli-agents/tool-call-summary.ts`), 5 focused Jest suites (226 tests), `ptah_get_diagnostics`, and an end-to-end edge-case probe covering S1, n1, and `mcp_ptah_lane_*` regressions.

Residual uncertainty: Exact wire fields of `session/request_permission` for generic `MCP Tool` calls under newer `agy` versions have not been recorded live; if `agy` ever sends `rawInput` as a JSON string instead of an object, `isLaneServer` (`antigravity-acp-profile.ts:194-201`) will fail closed (refuse) rather than over-grant.

## Data flow

1. **Tool call summary (`recordToolCall` -> `classifyToolCall` -> `toolSummaryKeyForCall`)**: `segment.toolName` is trimmed (`tool-call-summary.ts:200`), `input` prefers `toolInput` over `toolArgs` (`:201`), `classifyToolCall` resolves server/operation (`tool-call-classify.ts:418-449`), `toolSummaryKeyForCall` normalizes the tool key via `normalizeToolSummaryKey` (`tool-call-summary.ts:110`), skips namespacing when `!server.startsWith('mcp:') || key === 'mcp:other' || /^mcp__.+?__/i.test(key)` (`:111`), composes `mcp__<server>__<key>` (`:112`), and validates the final key with `SAFE_TOOL_NAME_RE` (`:113`). **OK** — arguments never enter keys; other-server tools cannot collide with Ptah or native keys.
2. **Server counter (`tool-call-share.ts:83-88`)**: `server.slice('mcp:'.length)` -> `normalizeToolSummaryKey(rawServer, server)` -> maps `'mcp:other'` to `'other'`. **OK** for all standard server identifiers (minor contrived edge case m1 noted).
3. **Persisted summary reader (`agent-output-blob.reader.ts:69`)**: `normalizeToolSummaryKey(name, classifyToolCall({ name }).server)`. **OK** — existing `mcp__<server>__<tool>`, `ptah_*`, and `*:other` keys round-trip unchanged.
4. **Antigravity permission grant (`antigravityGrantsWithoutAutoApprove`)**: `permission` checked against `EXTRA_KINDS` (`antigravity-acp-profile.ts:239-240`) -> `READ_ONLY_KINDS` requires `!isGenericMcpCall || isLaneServer` (`:243-245`) -> `EXTRA_KINDS` (`edit` in `auto-edit`) requires `!isGenericMcpCall` (`:246-248`) -> `isPtahLaneTool` rejects any `kind` other than `undefined`/`'other'` (`:221`), routes `isGenericMcpCall` strictly to `isLaneServer` (`:222`), and otherwise validates `PTAH_LANE_TOOL` / `PTAH_LANE_TITLE` (`:223-226`). **OK** — fails closed on every spoof and mutating kind.

## Verdict

- Recommendation: **APPROVED**
- Confidence: **HIGH**
- Top risk: If a future `agy` release sends `session/request_permission` with `rawInput` serialized as a JSON string rather than an object, `isLaneServer` will fail closed and refuse `ptah_lane` calls in `plan`/`auto-edit` modes rather than granting them.
- What a robust implementation would add (optional follow-up): Capture a live `session/request_permission` payload for `MCP Tool` in a future probe if `plan`/`auto-edit` lanes hit it, and optionally add a spec row for `MCP Tool gh:search` + `ServerName: 'ptah_lane'` + `kind: 'edit'`.
