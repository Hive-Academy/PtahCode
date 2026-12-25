# REVISE

Author — originating subagent a5c4d266d93e82837 (subagent side). Reviewer — Codex, independent CLI lane (7869a81d-06b4-4941-8106-ce12bcd7f060).
Reviewed initial task-description.md lines 1–356 and parity-inventory.md lines 1–109, round 0, zero completed revise rounds.
Evidence is from this worktree. No installed 2.1.4 binary or real pair was exercised.

Paths below use R for task-description.md, P for parity-inventory.md, W for libs/worker-protocol/src/lib, B for libs/backend, F for libs/frontend, S for libs/shared/src/lib/types/rpc. Within B, host = worker-host/src/lib/commands, runtime = worker-runtime/src/lib, sdk = agent-sdk/src/lib, rpc = rpc-handlers/src/lib. Within F, chat = chat/src/lib/services and UI = machines-ui/src/lib/components.

## Blocking

1. **A missing ceiling can authorize Full Auto.** R:151–165,272,335,340–343 permit a grant without a ceiling to inherit saved yolo, even after a later local settings change. A Strict or Remote/VPS profile then provides no corresponding limit. Saved “plan” also has no position in R3's ordering (B/rpc/handlers/config-rpc.schema.ts:19–35). R3.9 allows sending after merely reporting uncertainty.
   - Today the controller stores the profile (B/remote-machines/src/lib/machine-security-store.ts:59–76, S/machine-security-profile.ts:48–74). W/methods.ts:46–49 and B/runtime/token-store.ts:60–81 persist only machine/workspace grant data on the worker. Nobody can set an enforced ceiling today. The admin channel can already update live grants (B/host/admin-handlers.ts:83–87,126–142).
   - Require a durable ceiling per worker grant, configured or raised only through worker operator access. Specify how to provision, inspect, lower and replace it at pairing and re-pair. Show actual and requested values separately. Reject drive requests until authority is known, including omitted mode, missing/invalid ceiling and failed reconfirmation. Test restart, profile mismatch and a paired token attempting a raise. Any migration exception needs explicit owner approval.

2. **Old-worker execution contradicts the agreed prerequisite.** context.md:9–13 requires both computers updated. R:261–269,287,334 instead permits start and continue after a warning. The controller cannot enforce a cap on a worker running saved yolo (B/worker-host/docs/worker.md:63, B/runtime/session-driver.ts:334–336,371–377). Confirmation cannot establish worker authority.
   - Require both peers to support enforcement for the new chat drive path. Show update guidance, preserve supported viewing and safe recovery actions, and test zero start/continue calls against legacy or unconfirmed workers. Amend run A. Keep existing Machines access pending the user's removal decision. Treat any continued legacy driving as a separate Gate 1 exception.

## Serious

3. **A mode accepted for one grant could carry into another grant's turn.** R:149–162,272 do not settle which grant controls a shared live session, or what happens when an SDK update fails. B/host/remote-sessions.ts:546–558 reuses the session tab across calls. B/runtime/worker-authorizer.ts:17–35 checks workspace membership. B/sdk/helpers/session-lifecycle/session-control.service.ts:795–810 changes the callback level before the SDK confirms. Resume config at B/rpc/chat/session/chat-session.service.ts:4253–4275 lacks a mode.
   - Require admission under the caller's current grant before the first tool on start, live continue and cold resume. Test two grants sharing a workspace, high then low, concurrent mode edits, an omitted mode, and lowering while active. On failed mode changes preserve the last authorized state or suspend execution. On failed lowering stop further tools until the lower limit takes effect. Verify both the SDK and callback, including edits.

4. **The requested model has no observable acceptance test.** R:16–19,57–58,179,288–290,329 say the picker works. Both Electron RPC schemas are also strict (S/rpc-machines.types.ts:241–252). Live changes can time out or fail and the turn still runs on the previous model (B/rpc/chat/session/chat-session.service.ts:2705–2714, B/rpc/chat/session/live-turn-settings.ts:55–67).
   - Add numbered criteria for worker catalog loading, empty/error states, default, selection, effective model on start, idle change, resume and rejection. Test two sessions with different models and unchanged defaults on both PCs. Require a confirmed model or a visible mismatch before submitting. Defer effort or give it equivalent tests including unsupported combinations.

5. **The local-call test omits background and restore paths.** R:119–122,170–197 give a blanket rule but row coverage misses local load and activating resume (F/chat/chat-store/session-loader.service.ts:1183,1220–1224,1268–1277), status probing and paging (same directory, session-liveness-reconciler.service.ts:128, history-paging.service.ts:82), F/chat/artifact.store.ts:130, F/chat-streaming/src/lib/subagent-execution.store.ts:748 and the second close path (F/chat/closed-tab-session-ender.service.ts:59–66,78–82).
   - Add these rows and test opening, scrolling, expanding, restoring, closing and switching tabs with colliding IDs. Include incoming local prompts and delayed events. F/chat-routing/src/lib/stream-router.service.ts:222–223,390–391 and F/chat-state/src/lib/conversation-registry.service.ts:168–183 resolve by session ID alone. Require machine-scoped lookup throughout and assert no local calls attributable to the remote tab while local chat still functions.

6. **Switching the destination of an unsent draft is unspecified.** R:91–103,181–183 only disable new local inputs. F/chat/message-sender.service.ts:863–870,895–909,1142–1165 can carry a hidden preamble, files, images and local status context. A user can select a machine after composing locally or change machines during workspace discovery.
   - In R1 require invalidation of stale workspace/model/mode selections and late replies, isolation of local attachments and hidden context, and explicit handling of incompatible drafts. Test local to remote and A to B with delayed replies. Inspect the outgoing prompt and destination, keep visible text, and block sending until valid.

7. **Mixed-version replay can stall even when every frame parses.** R:254–272 correctly anticipates strict unknown-field rejection (W/methods.ts:326–337, B/runtime/worker-methods.ts:77–83) and unknown-event disconnection (W/frames.ts:522–544, W/client/worker-client.ts:441–444). But B/host/remote-sessions.ts:385–393 streams one sequenced log. Simply omitting question events creates gaps that F/machines-ui/src/lib/services/session-event-reducer.ts:22–36 will try to replay.
   - If retaining old-controller support, require an old-compatible initial exchange (W/methods.ts:115–125), then test an old and new subscriber on one session through a question, reconnect and replay. Assert contiguous progress to the advertised head, later output exactly once and no retry loop. Otherwise negotiate an explicit update-required state. A parser-only test cannot establish this.

8. **A lost first reply has no session to check.** R:100–101,246–247 conflate a definite refusal and an unconfirmed start. W/methods.ts:326–333 returns identifiers only in the response. B/host/remote-sessions.ts:518–542 generates the tab ID on the worker and allows late resolution.
   - Require a way to correlate the original attempt after reconnect, or retain an explicit unknown state and manual reconciliation without guessing by title. Test disconnect after admission before reply, two identical prompts, late success and definitive failure. Prevent duplicate starts and preserve the draft.

## Moderate

9. **Timeout and answer outcomes need worker evidence.** R:140,203–211,333 imply a local countdown proves denial. B/runtime/pending-permissions.ts:40–55,174–192,214–229 sets the earlier of the engine deadline and 60 seconds, accepts the first valid answer and records the outcome. An offline client could miss another client's answer.
   - Disable expired controls but report an unknown outcome pending confirmation. Test an earlier deadline, clock skew, answer during disconnect, duplicate answer, abort and replay. Preserve the fixed refusal text and distinguish timeout from manual denial.

10. **Question timing is real, but the proposed card lacks a reliable deadline and recovery contract.** R:21–23,207–211,330. B/host/serve.ts:142–155 installs B/cli-engine/src/lib/transport/cli-webview-manager-adapter.ts:100–107, which reports delivery. W/frames.ts:58–70 and B/runtime/event-capture.ts:22–24 omit questions. B/sdk/permission/ask-user-question.service.ts:29,74–82,189–226,255–263 sets timeoutAt to zero yet selects the first available option label per question after five minutes if still pending. False delivery selects immediately and abort does not select (lines 107–146,229–234).
   - Keep questions in stage 1. Require an authoritative deadline, pending question recovery, actual answers and resolution source. Test user answer, five-minute expiry, late reply, abort, and reopen after detach. Define whether closed tabs receive attention given F/machines-ui/src/lib/services/machines-store.ts:1700–1708 removes the view and detaches.

11. **The parity inventory misses independently usable actions.** P:86–96 groups removal and security too broadly. F/UI/machines-view/machines-view.component.spec.ts:766,798,836,863,903 covers local-only removal, failed pairing recovery, Fix, Finish later and orphan tunnel cleanup. Cleanup remains reachable after the last machine disappears (machines-view.component.ts:105–122, S/rpc-machines.types.ts:481–483).
   - Add explicit keep rows with tests. Add move checks for tool expansion (F/UI/remote-session-view/remote-transcript.component.ts:136–139), empty snapshot and unavailable history messages (remote-session-pane.component.ts:179–187), gap indicator and replay dismissal (remote-session-view.component.spec.ts:364–394). R5.3 should verify the pending count and access to every waiting request promised by P:67–68.

12. **Release of a lock alone cannot enable sending.** R:221–231 conflicts with unsupported providers, unavailable locks and catch-up at R:238–241. B/runtime/session-driver.ts:316–330 independently rejects provider and busy states. F/UI/remote-session-view/remote-session-pane.component.ts:190–194 makes cached approvals read-only.
   - Specify combined eligibility. Test lock release on an unsupported session, unavailable lock with cached requests, and reconnection during replay. Keep drive controls disabled until all applicable checks pass, including effort if retained.

## Minor

13. **Two descriptions overstate current behavior.** R:27–28,139,346. Full Auto still routes cron writes, questions and plan exit through special handling (B/sdk/sdk-permission-handler.ts:830–850,900–946). Ask also has safe-tool, background-edit and stored-rule paths (lines 876–898,958–996). Local close aborts only eligible orphaned sessions (F/chat/closed-tab-session-ender.service.ts:53–66).
   - Qualify those statements. Describe the ceiling as a limit on mode selection, separate from a read-only workspace policy. Test modes with an ordinary gated tool plus an exception.

## Trace and proposed constraints

- context.md:4–10 maps to R1–R5 and R6–R8 for return, watch and recovery. Prior TASK_2026_858_f7b9/task-description.md:358–360 maps to R2.1 and R5. Gaps are numbered above. Keep inert links even on explicit activation per P:50–52 and F/UI/remote-session-view/remote-session-view.component.ts:497–514. R:126–127 only prohibits automatic opening.
- context.md:11–13 maps to R:46–49,77–84 and R9–R10. Keep Electron first, Claude only, shared-host compatibility, deferred media/files/changes/Codex and independence from v2.1.5. Keep the list, reconnect, watch-only, and unsupported controls disabled. Defer effort and optional legacy drive support. R:47's assertion that every deferred feature needs a new worker method is unnecessary.
- Accept D1, questions from D2, D3, D5 with finding 9 and D8. D4 is feasible pending user choice. Reject D6 and D7 as written. TASK_2026_2375_45be/decisions.md:11 and hardening-design.md:300–301 support an operator-authorized per-grant ceiling above the local default. A controller profile alone cannot supply that authority.
- Gate 1 remains with the user under context.md:35–38. Record decisions on elevation, leaving turns running on close and each removal in P:98–109. Retain existing surfaces until approved and equivalent tests pass. No code approval is implied.

**2 Blocking · 6 Serious · 4 Moderate · 1 Minor**

Reviewed-Run: subagent:a5c4d266d93e82837
Verdict: REVISE
