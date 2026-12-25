# Decisions

| # | Decision | Evidence | Source |
| --- | --- | --- | --- |
| 1 | Task type FEATURE, depth Full. Phase 1 stops after the plan review for the parent's approval. | Parent brief; orchestration skill (new feature, 5+ files). | Parent instruction |
| 2 | Approval mode `user` (through the parent session) for the document gates of phase 1. | Parent brief: "Stop after it and report". | Parent instruction |
| 3 | Attack pages ran in two frame modes with the shipped `ptah-artifact:` protocol: opaque (shipped container) and `allow-same-origin` (stand-in for the planned app origin). | The MCP App frame does not exist yet. Phase 1 has no product code. | Evidence, `security-evidence.md` |
| 4 | Container: iframe in the shell on a new custom scheme, one host for each server and connection, `allow-scripts allow-same-origin`. No `WebContentsView`. | Probe 2 (own renderer process), probe 3 (opaque origin defeats the sender check). | Evidence, `security-evidence.md` |
| 5 | CSP follows spec 2026-01-26: `resourceDomains` maps to `script-src` and the other resource directives. This replaces the TASK_2026_497 rule that metadata never adds `script-src`. | Spec lines 125-135; contract point 7. | Evidence, primary source |
| 6 | The app connection is a plain MCP client in the main process. It is never in an SDK config, a CLI lane, the Ptah MCP server or `execute_code`. | Issue section 2; spec lines 395-402. | Evidence |
| 7 | Plan review not started. The parent's later instruction forbids lanes and subagents in this phase. The free reviewer of another family is antigravity Gemini (codex, grok, kimi and antigravity Claude/GPT are at their limits). The parent decides whether to run it. | `ptah_agent_list` on 2026-12-25; parent message. | Parent instruction |
| 8 | The architect subagent was stopped before it wrote anything. The coordinator wrote `implementation-plan.md`. | Parent message: no subagents. | Parent instruction |
| 9 | The app key goes in a static header, with no `authProvider`, and SDK stream resume is off. | SDK 1.32.2 sends a message again after a 401 when an `authProvider` is set (`streamableHttp.js:328-347`). | Evidence |
