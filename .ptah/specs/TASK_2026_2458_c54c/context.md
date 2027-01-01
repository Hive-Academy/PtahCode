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

| Phase | PR | State | Batches |
|---|---|---|---|
| P1 transport, WS host and pairing (TASK_2026_2458_c54c) | #1792 | merged | - |
| P2 PR A capability registry (TASK_2026_2466_f5f4) | #1810 | merged | 11 |
| P2 PR B capability snapshot and UI fallbacks (TASK_2026_2466_f5f4) | #1812 | merged | 6 |
| P2 PR C uploads and retention (TASK_2026_2467_97e9) | #1818 | merged | 8 |
| P4 minimal: single-client safety and a docs page | #1830 | merged | - |
| Release: integration branch into main | #1918 | merged | - |
| Remote parity: chat, settings, permissions on a paired device | #2231, #2233, #2234, #2236 | merged | - |
| P1 settings section in Settings > Advanced | #1792 | merged | - |
| Own settings page | - | not started | - |
| Revoke per device | - | not started | - |
| Activity list | - | not started | - |
| QR code | - | not started | - |
| Several devices at once (P3) | - | not started | - |

PR #1814 (`fix/remote-access-pairing-exchange`, merged `852f8f50e6`) was a P1 pairing-exchange bug
fix discovered while verifying Phase B, not one of the three P2 phase PRs above; it landed on the
integration branch between PR B and PR C. It also implemented the user's P2-Q1 decision
("Block proxied loopback"): a loopback-class request carrying a forwarded or identity header is
now refused on every route. Phase C's branch starts from the integration branch at that commit.

Phase C (Batches 17-24) is implemented, per-batch verified and pushed to
`feat/remote-access-p2-phase-c` as of 2026-12-14 09:3x UTC (commits through `94780e56d8`): the
upload store state machine, RT-06 route and endpoint, service lifecycle wiring, the broadcaster
`onTurnState` hook, the gateway's attachment-ref rewrite and atomic claim, retention wiring, the
bridge upload helper, and the renderer fallback plus queued-chip placeholder. The mandatory
Electron visual check (attachment-tray placeholder, both themes) is running. Still open: the
phase-level code-logic review (parent spawns the codex lane per their own instruction — naming
the upload retention state machine, `claimMessage` atomicity, the quota race, Batch 22 event
wiring, and `chat:queued-list` shape), opening PR C, and watching its CI. Batch 25 (phone-width
fixes) is conditional and not yet evaluated.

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
| W7 | B10 reviews: UI fixes, logic/security rounds 1-4 (PASS) | done | ea09ea718a, 48fe213330, 343bdfbcb9, dbee55fd6b |
| W8 | CI fixes on mirror PR #1793: home-path, di-lint, windowsHide, worker guide, degradation audit, ui-class raw spacing | done | 5b1d161986, 1d8d99df4c, a78c297c0b, 68e8e133d2 |
| W9 | PtahCode review (critical MCP install, major file:read): fail-closed remote gate (D33), r5/r6 fixes (D34); codex re-review r7 PASS | done | 78fdd10cc6, b7a33273e0, 05f1040566 |
| W10 | S0/E1 measurement + exit checklist E1-E12 + Electron visual review, then merge #1792 into `feat/remote-browser-access` | waiting for the user | - |

CI at 05f1040566 (#1793): every job passes (one flaky canvas timeout re-run). The
"PtahCode Review" commit status reads `error` ("findings are posted") although its summary for
05f1040 reports no verified findings; its three earlier threads are answered and resolved.

Open items: D25 (S0/E1 needs the user on a Tailscale host before merge), D34 M2 (agent
discovery symlink containment, P2), D24 (commit identity passed per command).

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
