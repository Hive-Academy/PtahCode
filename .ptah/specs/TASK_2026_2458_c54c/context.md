# Task Context - TASK_2026_2458_c54c

## User Request

"i think we discussed before how can create a tailscale connection to connect remotely to ptah
through any web browser ?" -> "how much effort is that and do you think we ship that in ptah
itself or how that suppose to optimaly designed for better quality and predictable output, also
how something like t3code is doing it ?" -> "/orchestrate awesome lets orchestrate this then ...
i want you to go in full SDLC factory with our setup till we get a pr reviewed, green then merge
it"

## Task Type

FEATURE

## Complexity

Complex (program / epic, 4 phases)

## Strategy

FEATURE, Full depth (host routing: taskType=FEATURE, depth=Full, source rules).
Flow per phase PR: plan -> document-review -> [research] -> [design -> document-review ->
Gate 1.7] -> architecture -> document-review -> batch -> implement -> review -> tests ->
completion.

## User decisions (AskUserQuestion, 2026-12-12)

| Question | Answer |
| --- | --- |
| Scope | Phased PRs: P1 transport + WebSocket host + pairing/tokens; P2 host-only RPC capability registry + browser fallbacks; P3 multi-client fan-out + resync; P4 Remote access settings page + docs |
| Tailscale | Ptah runs `tailscale serve` itself (HTTPS, tailnet only). Server binds 127.0.0.1 only. Never `funnel`. Without the tailscale CLI, show the manual command |
| Remote permissions | Same as desktop. Tool approvals still apply. A remote client cannot select the yolo (full auto) permission level. Desktop can revoke any device |
| Merge | "create a main feature branch first and then work of it and merge to it": integration branch `feat/remote-browser-access` (from origin/main cbebb27f31). Each phase PR targets it; the orchestrator merges a phase PR after CI is green and review is clean. The final integration -> main PR is left for the user to merge |

## Branches

- Integration: `feat/remote-browser-access` (pushed to origin).
- P1 worktree: `.claude-worktrees/remote-access-p1`, branch `feat/remote-access-p1-transport`.

## Program phases

| Phase | Task ID | Pull request | State |
| --- | --- | --- | --- |
| P1 transport + WS host + pairing | TASK_2026_2458_c54c | #1792 | in_review |
| P2 capability registry + fallbacks | - | - | backlog |
| P3 multi-client fan-out + resync | - | - | backlog |
| P4 settings page + docs | - | - | backlog |

### P1 progress (coordinator log)

Gates: Gate 1 APPROVED (requirements rev 3), Gate 1.7 APPROVED (design rev 3), Gate 2
APPROVED (plan rev 4 with coordinator overrides R4-1..R4-4). See `decisions.md` D14-D23.

| Wave | Batches | State | Commits |
| --- | --- | --- | --- |
| docs | planning set | done | 0bb1302738 |
| W1 | B1 contracts + scaffold | done | 5d285210f2 |
| W2 | B2 host core, B4 permission seam, B9 renderer UI | done | 9a8f7bcfa1, 095b41e4cd, cbc60a8c2a |
| W3 | B3 Tailscale client, B8 browser assets | done | 343756edb4, 637b31abac |
| W4 | B5 host transport | done | a98c53610c |
| W5 | B6 service + index barrel (H-1) | done | 9117c6366b |
| W6 | B7 Electron wiring (fixed D28 rpc-surface spec, cases 10-11 of R-P1-21) | done | 5b75523d9b |
| W7 | B10 review (claude logic+security, codex UI) running; then push + PR; S0/E1 + exit checklist need the user on a Tailscale host | in_progress | - |

Open items: D25 (S0/E1 needs the user on a Tailscale host before merge), D28 (interim
rpc-surface failure), D24 (commit identity passed per command).

## CLI Lanes

Gate 0.1: no stored preference found (`ptah_memory_search`, 2026-12-12). Default `enabled`.
Spawnable lanes: codex (confirmed room, weekly 22%), grok (no usage source), claude (limits
not tracked). At limit: antigravity Claude/GPT, kimi. Not installed: copilot, cursor, opencode,
pi. Approval mode: `lane-review`.

## Conversation Summary

- No Tailscale or browser access code exists in the repository. Remote machines (SSH worker on
  port 41873) and the messaging gateway are the only remote features.
- The renderer talks to Electron main through one channel: `window.vscode.postMessage` ->
  `ipcRenderer.send('rpc')`, replies as `message` events (`apps/ptah-electron/src/preload.ts`).
  Other preload surfaces: `get-state`/`set-state`, `get-startup-config`, `ptahClipboard`,
  `ptahDiag`.
- t3code reference: one server, many clients (desktop, web, phone); `t3 serve
  --tailscale-serve`, `t3 pair`; pairing codes treated as passwords, scoped tokens, 30-day
  idle re-pair, refuses root. Its earlier `0.0.0.0 --remote` PR #1013 was closed in favor of
  pairing + Tailscale.
