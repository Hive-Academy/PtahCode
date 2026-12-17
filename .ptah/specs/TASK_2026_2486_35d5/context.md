# TASK_2026_2486_35d5 — Context

## Request
User: Antigravity sessions in the last 2–3 h look like they never use Ptah MCP tools. Investigate,
fix, open a PR, test with Antigravity, and probe every available CLI lane (codex, grok, claude,
llama code, antigravity) to confirm each can call the Ptah MCP server and receives the same Ptah
tool guidance / system instructions that Claude gets.

## Findings (investigation, 2026-12-14)
- agy DOES call Ptah tools: transcripts under `~/.gemini/antigravity-cli/brain/*/.system_generated/logs/transcript.jsonl`
  show `call_mcp_tool { ServerName: "ptah_lane", ToolName: "ptah_*", Arguments }` (e.g. session ba6e52a9: 72 Ptah calls).
- Ptah records each such call as segment
  `{ type:'tool-call', toolName:'MCP Tool ptah_search_files', toolInput:{ Arguments:{...}, ServerName:'ptah_lane', ToolName:'ptah_search_files' } }`
  (source: `~/.ptah/state/sessions/827a5686-.../agent-output.b34b6cd2-....json`). Result segment: `type:'command'`, same toolName.
- `classifyToolCall` (`libs/shared/src/lib/tool-guidance/tool-call-classify.ts:368`) does not parse the `MCP Tool <name>` title,
  the `call_mcp_tool` envelope, PascalCase `ServerName`/`ToolName`, or server `ptah_lane` → `toolCallSummary.ptahCalls: 0`,
  counted as `native:other`.
- agy's schema reads `read_file ~/.gemini/antigravity-cli/mcp/ptah_lane/<tool>.json` (title `File ../../.gemini/antigravity-cli/mcp/ptah_lane/<tool>.json`)
  count as substitutable native `fileRead`. They are tool discovery, not workspace reads.
- `isPtahLaneTool` (`libs/backend/acp-runtime/src/lib/profiles/antigravity-acp-profile.ts:199`) expects `name`
  `mcp_ptah_lane_<tool>` or title `Run mcp_ptah_lane_<tool>`; real agy calls carry title `MCP Tool <tool>` with rawInput
  `ServerName: ptah_lane`. plan/auto-edit lanes may refuse Ptah tools (yolo unaffected).
- Lane policy (`ptah-lane-policy-v2`) reaches agy in the first user turn, not the system prompt; agy lists all 81 ptah_lane tools as Lazy.

## Gate 0.1
- Lanes: enabled (user asked for lane tests). Approval mode: lane-review.
- Lanes available: codex, antigravity (Gemini), grok, claude, llama code (ptah-cli). kimi AT LIMIT.

## Plan
1. Implementer lane (codex): fix classifier + agy permission matcher + real-payload tests.
2. Parallel parity probes (antigravity, codex, grok, claude, llama code): live Ptah MCP call + guidance audit.
3. Offline re-classification of real agy agent-output blobs with the fixed code.
4. Independent review (different family), scoped verify, PR.
