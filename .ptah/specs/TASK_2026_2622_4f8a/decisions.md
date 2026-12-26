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
| SCOPE: B4 and B5 both go into v2.1.5 | User answer, relayed by the release session with the exact words; it agrees with the user's first request ("can we do all of them") |
| Three pull requests: (1) B1, B1b, B2, B3; (2) B5; (3) B4 | A problem in a later part does not hold a finished part. The user approves each merge |
| B4 design: revise round 2 of 2 starts now, as a document change only | d4-review-2.md finding D and B4 amendments 1-3 |
| A message whose first word is a file path (`/home/me/a.ts explain`) is ordinary text and must reach agy unchanged. Only a first word that starts with `/..` is refused | slash-command-interceptor.ts classifies `/[a-zA-Z]` as a command, and d4-review-3.md amendment 4 asks to refuse traversal. No typed name is ever joined to a path, so a path in the text is harmless |
| Review r1 of the three commits: REVISE (0 Blocking, 5 Serious, 4 Moderate, 1 Minor). All accepted for one fix round | review-r1.md on branch fix/antigravity-chat-reliability |
| Pull request 1 has its own worktree and branch: `.claude-worktrees/antigravity-chat-reliability`, `fix/antigravity-chat-reliability`, from 38a2a1333e. This worktree continues with B5 and merges that branch later | B5b edits provider-session-pool.ts and chat-session.service.ts now |
| B5a adds `adoptDraft(scope)`: a new session takes a copy of the draft menu ledger when it has none. B5b calls it on new, non-attach opens only | contained-command-templates.ts scanForDispatch reads only the exact session key, so the first send of a new chat was not checked against the menu |
| B4 requires agy 1.6.4 or newer, not `>= 1.5.0`, unless evidence shows that an older version works | probe-results.md: only 1.6.4 was tested |
| B4b design APPROVED with 6 binding amendments. It can ship on B5 without B4a | b4-review.md |
| B4a design still REVISE after round 2 of 2. All its binding amendments are accepted. The one open point was the reload from agy history; measured by the coordinator | b4-review.md "Release decision", probe-results.md "Steered messages after session/load" |
| PROPOSED, user decides (review cap reached): on a reload from agy history, the agy rows replace the local rows, as for ordinary messages. No separate stored record and no match by text. Accepted limit: steers with no agent output between them show as one bubble, and images are not shown | probe-results.md: order, position and text are complete; no ID exists; ordinary messages have the same image limit |
| B5 amendment 4 refined: a link that leads outside the command folder, or to nothing, is not part of the command tree and is not a scan failure. If only the user folder fails, project commands stay available. If the project folder fails, no template runs. If a project link leads to a folder outside, user commands are not listed and do not run, because that folder can hold the same names | Review of PR 2, S1 and S1-a: one bad link blocked every command, and a user command must not replace a project command |
| An unknown `/word` is ordinary text, so it is sent after the pending instructions. Native commands are still refused in that case | Review of PR 2, M4 |
| FOLLOW-UP, not in PR 2: a model or effort change that is made just before an Antigravity slash command is not applied to that command | Review of PR 2, M2. Not a regression |
| FOLLOW-UP, not in PR 2: a command file that is saved again after the menu was read is refused when the user pastes the command, until the menu opens again | Review of PR 2, M3. Rare, and the refusal is safe |
| B4b: the stream ownership check of the broadcaster applies to Antigravity only | Without this limit, another provider that fails before its generating state is published stays in the working state (test in chat-stream-broadcaster.service.spec.ts) |
| B4b: a tool start opens the reply again. "Working in background" shows only if a model step ends while a tool still runs | agy reports the usage of a step before the tools of that step (antigravity-p3-ptah-mcp-tool-use.ndjson). Without this rule each normal command had the label |
| B4b: the 30-second notice needs earlier output in the turn, and it stops when the last tool closes | Review of PR 3, S1: the notice appeared while the agent worked normally |
| B4b: no separate race with the process exit | Review of PR 3, S2: the race could discard a reply that waited in the pipe. The transport already closes the connection after the exit, and the turn then fails |
| USER DECISION (2026-12-26): B4a shows the agy history as it is after a reload. No separate stored record. The PROPOSED row above is now final | User answer to the recommendation of the coordinator |
| USER DECISION (2026-12-26): merge #2049, #2050 and #2052 with admin rights after their CI passes | User answer in the coordinator session |
| B4a has its own branch `feat/antigravity-steer` and pull request, on top of #2052 | #2052 is reviewed and does not wait for B4a |
| B4a review 1: REVISE (1 Blocking, 2 Serious, 4 Moderate, 2 Minor), all accepted and corrected. Review 2: APPROVE with 2 Minor. R1 corrected, R2 is a follow-up | b4a-review.md, b4a-fix-report.md, b4a-review-2.md |
| A tab close stops the turn. The pool then keeps the idle agy process for 10 minutes, as in `main`. An application exit during a turn leaves no agy process | Live Electron check with agy 1.6.4 |
