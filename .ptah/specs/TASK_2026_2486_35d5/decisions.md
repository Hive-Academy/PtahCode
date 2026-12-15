# Decisions — TASK_2026_2486_35d5

| # | Decision | Evidence | Source |
|---|---|---|---|
| D1 | Type BUGFIX, depth Partial (6 files, known cause). | Investigation in context.md. | orchestrator rules |
| D2 | Lanes enabled; approval mode lane-review. | User asked for lane tests; codex/antigravity/claude spawnable. | user request |
| D3 | Implementer codex; reviewer claude (opus) — cross-family. | Codex confirmed room. | agent-lanes |
| D4 | Authorized 6th file `tool-call-summary.ts`. | byTool keys derive from rawName; without it agy calls key as `ptah:other`. | implementer report |
| D5 | Fix round 1 covers M1, M2, M3, M4 (label only), m1, m2, m3, m5; m4 JSDoc; m6 PR note. | review-logic.md APPROVED; M1 misattributes other-server calls to Ptah; M2 can remove Ptah reads from plan lanes. | review rule 4 |
| D6 | Grok probe not retried. | `Weekly usage limit reached. It resets in 3 days.` | lane output |
| D7 | llama code probe not retried after 2 attempts. | ECONNREFUSED; ollama.com 200; local daemon 127.0.0.1:11434 refused. | curl |
| D9 | Coordinator added `instructions.md` to schema-read discovery. | Replay of session 938eb300 after fix round 1: agy reads `mcp/ptah_lane/instructions.md` before tool calls. | live data |
| D10 | Re-review r2 REVISE (S1 broke `tool-call-share` counters; n1 matcher narrower than classifier). Fixed by coordinator as bounded post-cap correction; reviewed by a third family (antigravity) → APPROVED (r3). | review-logic-r2.md, review-logic-r3.md; scripts/agent-usage 32/32 pass. | agent-lanes §6 |
| D11 | r3 minor m1 (server named "MCP Tool foo") and n2 (wrapper `name`-only fallback) left as recorded follow-ups. | No producer emits these shapes (r2 search); impact negligible. | review rule 4 |
| D12 | PR #1832 CI: `check-home-paths` failed on task notes → paths rewritten to `/home/<user>`. | CI `checks` job log. | CI |
| D13 | PR review (CodeRabbit + PtahCode, 4 Minor) fixed by coordinator; Codex r4 REVISE → r5 REVISE → r6 APPROVED. Final design: summary keys come only from `antigravityMcpToolName`; all non-agy calls keep main's keys and server rules. | review-logic-r4..r6.md | PR review |
| D14 | r6 moderate (agy tool literally named `mcp:other` shares the bucket) left as a follow-up. | Not a valid MCP tool spelling in practice. | review rule 4 |
| D8 | Prompt-parity gaps (d,e,f,g,k for codex/agy) NOT fixed in this PR. | Scope intent (what of Claude's system prompt to ship to every lane, and through which channel) is user-reserved; deferred to user. | decision ladder |
