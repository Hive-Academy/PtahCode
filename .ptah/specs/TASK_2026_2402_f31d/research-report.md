# Why CLI lanes skipped Ptah tools

## Reproduction

All probes searched for `PTAH_LANE_POLICY` in the dedicated worktree and wrote separate reports. The prompt named no search tool.

| Lane | First observed catalog | Repository calls | Interpretation |
| --- | --- | --- | --- |
| Codex, gpt-6-luna | No callable `ptah_*` tool despite a deferred namespace | Native `rg`/`sed`; no Ptah call | First-turn catalog unavailable; the policy's fallback was used. |
| Same Codex session, continuation | `mcp__ptah__ptah_grep` callable | `ptah_grep` succeeded | Tools became available later in the same session. |
| Grok | Initially partial during connection, then 80 Ptah tools | `ptah_grep`, `ptah_read_symbol`, `ptah_code_search_symbols` | The lane waited for discovery and used Ptah tools. |
| Claude, first attempt | `ptah_grep` call reached an expired approval | Repeated call could not complete | Permission expiry was an operational blocker, not evidence of model refusal. |
| Claude, retry with headless permission | Ptah repository tools visible | `ptah_grep`, `ptah_read_symbol`, `ptah_search_files`, `ptah_code_search_symbols` | Prompt delivery and tool use worked. |

The Codex first turn and continuation reports are `probe-codex.md` and `probe-codex-resume.md`. Grok and Claude wrote `probe-grok.md` and `probe-claude-retry.md`. Their self-reports were compared with the lane status and sanitized tool-call names. The Claude report incorrectly describes itself as a probe that did not start a lane; its source analysis is useful, but that statement is not treated as evidence.

## Cause

`PTAH_LANE_POLICY` already instructs Ptah-first workspace reads and searches (`cli-adapter.utils.ts:477-490`). Codex receives it in `developerInstructions` (`codex-app-server-lane.adapter.ts:553-558`), and the other adapters deliver it through their own channels. Thus the observed Codex skip was not caused by missing Ptah-first wording.

The Codex adapter opened a context and started its first turn immediately (`codex-app-server-lane.adapter.ts:846-872, 1131-1134`). Its profile configures the Ptah MCP server (`codex-lane-profile.ts:161-175`), but the adapter had no catalog readiness gate. The host attachment observer only treated a successful `initialize` as attached (`mcp-attachment-observer.ts:61-75`), which says nothing about whether the repository tools are callable. The live same-session probe shows the timing consequence: no tools on the first turn, then `ptah_grep` on continuation.

The policy also said to use only tools on the current list and to fall back after a Ptah error or zero hits. It did not say to retry discovery when the namespace is still connecting or the list is partial. That made an early empty list easy to treat as final. This is a second, instruction-level contributor. A model can still choose native tools despite a complete catalog; the present probes do not show that behavior.

The earlier Grok absence of `parity_echo` and a project-guidance marker in the preserved parity fixture is separate. This probe confirms Grok can call built-in Ptah tools after connection, but it does not explain why that workspace-only connector and guidance were absent in the earlier build. Antigravity sign-in and Kimi blank output remain inconclusive, not confirmed MCP failures.

## Fix under test

The HTTP gateway now records a ready catalog only after a successful `tools/list` response includes `ptah_grep`. Codex waits for that event before its first turn, bounded by the existing 15-second MCP attachment timeout. On timeout it emits a visible warning and continues. The lane policy now tells agents to retry discovery after connection when the catalog is partial. Tests cover observer readiness, gateway recording, and first-turn ordering.

## Limits

The Electron development build and renderer copy succeeded in this worktree, but the active Ptah Dev process still runs the earlier build. Unit and scoped project checks prove the local code path; a live first-turn retest requires restarting Ptah Dev on this revision. No live review, PR, push, or merge has been published.

## Independent logic review disposition

The first Grok review did not write its deliverable and was stopped. A Codex continuation reviewed the diff in `logic-review-codex.md`.

- Its stale-cache concern is bounded by the identity contract: every lane ID is a fresh UUIDv4 (`AgentId.create`, `libs/shared/src/lib/types/agent-process.types.ts:39-45`), and the observer cache is in process memory. The same `(port, agentId)` cannot practically belong to another lane. The cache also has a 512-entry cap.
- Its partial-list concern does not apply to this gateway: `handleToolsList` returns all effective tools in one response without a cursor (`protocol-dispatcher.ts:601-642`). The readiness predicate intentionally checks `ptah_grep`, the tool needed for this reproduction; connector parity remains a separate question.
- Its abort/cleanup concern was addressed with an explicit pre-turn abort guard and tests for abort and port-close release of catalog waiters.
