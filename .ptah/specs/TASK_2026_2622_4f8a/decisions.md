# Decisions

| Decision | Evidence |
| --- | --- |
| Keep ACP for Antigravity | Direct probes: load, resume, usage and /compact work; T3 Code uses the same agent |
| B1, B2 on codex; B3, D4 on antigravity (Gemini) | User pin; route 61bb0765 |
| Phase review by a Claude-family reviewer | Route r1-review: independent of both author families |
| Commands are a fifth item | User asked for the cause; the fault is open on main e4ca3afa7b |
| B2 write set extended with routing-agent-adapter.ts, tab-manager.service.ts, live-context-stats.ts and specs | B2 report 1; no other batch owns them |
| Coordinator wires `readProviderSessionStats` into provider-session-history-port.ts after B1 and B2 finish | B1 owns the file |
| Steer usage: add the usage of the superseded prompt and of the steering prompt | probe-results.md, steer |
| Do not force a process restart after Stop, unless new evidence appears | probe-results.md, stop |
| Keep `/usage` visible and runnable | probe-results.md, slash commands |
| Run B5 before B4 | Plan: both change the same event, projector and ACP runtime files |
| Codex reviews the Gemini design (Gate 2, lane-review) | Route 6d85edb0, phase d4-review |
| Keep the `ProviderSessionHistoryPort.read(sessionId, signal)` signature and its `{ events, stats }` result. Only additive, optional changes to `FlatStreamEventUnion`. Tell the provider-switch session before any other change | TASK_2026_2626_dc2b (branch feat/provider-switch-context) builds on them |
| If a real zero-quota or signed-out agy occurs, record if `session/load` works. Do not use quota to cause it | Request from the same session |
| D4 review verdict REVISE: findings 1-8 accepted in full | d4-review.md |
| Finding 9 accepted in part: no skill expansion, no merged catalog, no speculative hidden list. KEEP `.claude/commands` template files: list them and expand them when agy does not advertise the same name | The user asked why their commands do not sync. Skills already reach agy through the harness sync, command files do not (context.md, fact 8) |
| A user command file never overrides Ptah `/clear` or a command that agy advertises | Prevents a changed meaning of a native command |
| B2 write set extended with assistant-message.transformer.ts and spec: two null guards only | Null from the Claude SDK reached the optional number fields; no other batch owns the file |
| B3 must drop session-store migration S0017 if the 50 ms target holds without its indexes | electron-v2.1.4 bundles session-store version 16 and refuses a newer file; session-store-db-path.ts requires that rollback works |
| This work goes into v2.1.5 | User decision, relayed by the release session. Merges stay with the user |
| PROPOSED, user decides: B4 in a separate PR after v2.1.5 | B4 is not started, is independent, and has the highest risk (d4-review.md) |
| No commit while a lane still writes source in this worktree | lint-staged hides unstaged changes during the hook and can lose lane edits |
| Review focus B1: evicted old turns leave a silent gap in read(); send-first now uses `load` for every ACP provider, not only Antigravity | provider-live-history.ts append(); provider-session-pool.ts attach method |
| Send-first load failure falls back once to `resume`, Antigravity only (B1b, new lane) | B1 report 3: a failed load rejects a send that `resume` could complete; Copilot was changed without need |
| D4 re-review: B5 REVISE, B4 REVISE. All findings A-E and all binding amendments accepted | d4-review-2.md; each has file:line evidence and an exact change |
| Round 2 revises B5 only. B4 amendments stay recorded for its own later round | B4 is not started and the user has not decided its release |
| B3 keeps session-store version 16. S0017 is removed | b3-report.md section 4: 40-43 ms longest block without the indexes |
| Release contact is now session ptah-ptahcode-release-v2-1-5-provider-sw-7f76810000izr2t9y6nqh03. Send it: PR number, final file list, contract changes, any change of the gap marker | Its message; same agreements as before |
| B5: `/clear` in any letter case applies to Antigravity chats only | The interceptor is shared; other providers must not change in this task |
| B5 design APPROVED after 2 revise rounds, with 5 binding amendments | d4-review-3.md |
