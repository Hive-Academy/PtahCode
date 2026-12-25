APPROVED
1. Resolved — AC2 requires explicit host authority, live identity checks and restricted/privileged tests (task-description.md:29-33, decisions.md:8).
2. Resolved — AC1–4 share dispatcher dependencies, preserve errors and bound discovery. Architecture sets the initial list and ceiling. Gateway exclusion is sound (task-description.md:21,28-35, decisions.md:10).
3. Resolved — AC5–7 require a permission matrix, fail-closed approval, delegation limits and synthetic secret checks (task-description.md:39-41).
4. Mostly resolved — AC11 requires ACP messaging and targeted completion with failure cases. Clarify timing and successful result retrieval below (task-description.md:14,51).
5. Resolved — AC8–9 cover concurrent roots, history replay, context restoration and invalid-state recovery (task-description.md:45-46).
6. Mostly resolved — isolation and single termination are mandatory. Ordinary provider failures still need explicit outcomes (task-description.md:11,46-47, decisions.md:9).
7. Resolved with a verification clarification below — contract decisions precede implementation, phases have exit checks and AC12 covers disabling Pi (task-description.md:55-56,66-73).
8. Resolved — protocol limits and live evidence are explicit. Deferring use of the stored Anthropic key still permits compatible endpoint fixtures. Removing the undefined comparison is sound (task-description.md:13,19,58, decisions.md:12,16-17).
9. Sound deferral — diagnostics are optional with failure behavior specified. Set the timeout before testing if included (task-description.md:62, decisions.md:11).
10. Resolved — AC14 incorporates the Electron visual rules and AC12 protects existing profiles and lanes (task-description.md:55-57, CLAUDE.md:72-89).
11. Resolved — the revised facts qualify production callers, Electron runtime scope and the distinction between the Pi adapter and upstream documentation (context.md:36-41).

## Remaining clarifications

- **Moderate** — AC11 says an idle model starts a lane (task-description.md:51). Spawn and message during an active turn, then arrange completion once while the parent is idle and once while busy. Assert the parent reads the matching result via `ptah_agent_read` after successful delivery, as scope requires (task-description.md:14).
- **Moderate** — “compaction and usage work” lacks a pass condition (task-description.md:46,70,72). Force compaction with a small fixture context, verify a retained fact after restart and compare usage to scripted totals. Test failed open versus a midstream provider error while Pi remains alive, following provider-session.types.ts:216-221.
- **Minor** — AC3 compares two paths while phase 2 specifies HTTP off (task-description.md:34,71). Capture the HTTP baseline separately, then replay identical fixtures with HTTP stopped. Use simulated tool executors for phase 1 gate tests before the real bridge exists (task-description.md:39,70-71).
- **Minor** — AC2 measures arguments, while HTTP limits the entire serialized body (task-description.md:32, http-server.handler.ts:335,565). Specify the same byte-counted envelope and test just below, at and above the limit.
