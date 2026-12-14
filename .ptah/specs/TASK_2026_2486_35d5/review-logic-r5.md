# Code Logic Review — TASK_2026_2486_35d5, round 5

**REVISE** · 5/10 · 1 blocking, 0 serious, 2 moderate findings.

The three original examples now pass. That puts the fixes above 3–4. A remaining path from generic input into persisted metadata prevents a 7–8. All short file references are relative to `libs/shared/src/lib/tool-guidance/`.

## Blocking

**1. A sibling tool field bypasses the legacy name guard.** For either `use_tool` or `tool_call`, record `toolInput = { name: 'mcp__secret.env__x', tool: 'grep', server: 'github' }`. Classification prefers `name` over `tool` at `tool-call-classify.ts:421-425,482-489` and parses `mcp:secret.env` at lines 465–466. The summary lookup skips `name` and resolves `grep`. That differs from the wrapper, so `tool-call-summary.ts:124-139,236` persists **mcp__secret.env__grep**. Dropping the explicit server produces the same leak. The new tests at `tool-call-summary.spec.ts:98-115` omit `tool`.

Keep legacy precedence for classification. Compute the summary namespace from permitted fields independently of any legacy-derived server. Test both wrappers with both fields, with and without the explicit server, and assert that serialized output excludes the marker.

## Moderate

**2. A literal tool named call_mcp_tool loses its Antigravity namespace.** At `tool-call-summary.ts:124-131`, equality cannot distinguish an absent tool from a valid tool with the wrapper's name. For `{ ServerName: 'github', ToolName: 'call_mcp_tool' }`, the envelope produces `call_mcp_tool` while the equivalent title `MCP Tool call_mcp_tool` produces `mcp__github__call_mcp_tool`. Two servers using the envelope share calls and errors at lines 261 and 326–327. Track whether a permitted field supplied a value. Keep the bare wrapper only on fallback. Extend `tool-call-summary.spec.ts:117-144` with this literal.

**3. A parsed server still wins over an explicit Ptah server.** For `classifyToolCall({ name: 'mcp__github__search', server: 'ptah' })`, `tool-call-classify.ts:464-467` returns `mcp:github` before testing the explicit server. Main's explicit Ptah check at lines 382–384 returned `ptah` for this conflicting input. This changes Ptah totals. To match main, check explicit Ptah alongside the Ptah prefixes before returning a parsed server. Retain the separate Antigravity branch. Add the opposite direction of the conflict covered at `tool-call-classify.spec.ts:165`.

## Data flow and five logic questions

1. **How can failure look successful?** The key passes ASCII validation and enters a normal summary even when its prefix came from generic input (finding 1).
2. **Which action exposes it?** Recording the same literal through title and envelope splits one tool across keys (finding 2).
3. **Which input gives a wrong answer?** A parsed third-party qualifier paired with explicit Ptah changes attribution (finding 3).
4. **What if a dependency fails?** Resolution is synchronous. Missing permitted fields now keep the bare wrapper at `tool-call-summary.ts:128`. The fallback conflates absence and equality.
5. **What was unspecified?** A tool may share its wrapper's name. The identifier validator at `tool-call-summary.ts:100-105` accepts that spelling.

## Decisions and verification

I used the requested main behavior for parenthesized names. Parsed case is preserved, and `MCP(ptah_lane)` stays third-party `mcp:ptah` under the existing underscore rule (`tool-call-classify.ts:179-186,465-466`, `tool-call-classify.spec.ts:61-68`). No parser expansion is required for that case.

Reviewed only the three fixes and their tests in the current files, ignoring formatting. Used round 4's main comparison without running Git. Both focused Jest runs passed, 129 shared tests and 20 agent-usage tests. The additional counterexamples are static traces outside those assertions. No source changes.
