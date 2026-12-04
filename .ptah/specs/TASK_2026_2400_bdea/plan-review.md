# Plan review — TASK_2026_2400_bdea (interrupt inventory + implementation plan)

Reviewer: claude (cross-side; author: codex lane). Read-only review of `interrupt-inventory.md`,
`implementation-plan.md`, `context.md` (Scope change), `research-review.md`, `decisions.md`,
against the worktree code and `node_modules/@anthropic-ai/claude-agent-sdk/sdk.d.ts` (package 0.3.329).

## Verdict: REVISE

The inventory is accurate and close to complete. All 15 rows I spot-checked match the code. The plan
rests on one wrong premise: that streamed input can cut a running tool, so every automatic input
path needs an engine-qualified "atomic next-turn admission". The SDK declarations and the repo's
own vendored-CLI note both say that streamed input is **enqueued**. It is not an interrupt, and the
SDK already has a "wait until the running turn ends" priority. Most of Batches 0, 1 and 2 (the
query-owned state machine, the admission arbiter and the engine contract qualification) protect
against a cancellation that the input path does not cause. The tool-cutting paths are the
`Query.interrupt()` / `abortController.abort()` callers. The user goal can be met with about a third
of the planned change set (see "Recommended minimal scope").

## Q2 (central claim): what streamInput does during a running turn

**The plan's claim** (implementation-plan.md:9, inventory "Limits of the evidence") is that the SDK exposes
`session_state_changed` (`running`/`requires_action`/`idle`) but no atomic next-turn input.

- **Half right.** `SDKSessionStateChangedMessage` is at sdk.d.ts:6534–6540: "'idle' fires after
  heldBackResult flushes and the bg-agent do-while exits — authoritative turn-over signal". The
  plan cites this correctly.
- **Wrong on input.** The SDK documents a queue and a priority for input:
  - sdk.d.ts:6984 / :7089: `SDKUserMessage.priority?: 'now' | 'next' | 'later'`.
  - sdk.d.ts:4770: "User messages to send ... one each and in order, at priority **'later' so a
    running turn cannot reorder them**". The SDK's own contract for "deliver after the running turn"
    is `priority: 'later'`.
  - sdk.d.ts:6281 / :6457 `queued_turn_count`: "User-initiated sends still waiting in the
    **command queue** when this result was produced. Greater than 0 means at least one more user
    turn ... follows without further input". So input that arrives during a turn waits in a queue.
  - sdk.d.ts:5095 (`still_queued`): "commands still in the queue ... **the drain loop, which starts
    the next queued turn immediately**". Queued input runs after the turn. It does not preempt it.
  - sdk.d.ts:3920 / :6077 (`user_message_uuids`): "any user message **folded into the turn**", and
    sdk.d.ts:2288: "a queued user message or task notification the session **absorbed
    mid-turn**". With the default priority, input can be folded into the running turn between model
    rounds. The model sees it at the next round. The running tool call is not cancelled.
  - sdk.d.ts:6981 (`tool_use_result`): "A call that **stepped aside** for a message the user sent
    (today a WebFetch or WebSearch call) carries `{ detachedToolCall: true }` ... **the call is
    still running**, and its result reaches the model in a later turn." This is the only documented
    effect of input on a running tool. It detaches the tool and does not cancel it. It is not
    Shape A.
  - Repo evidence: `subagent-message-dispatcher.ts:104–111` (verified against the vendored CLI
    2.1.150) says the stdin ingest handler "copies `priority`/`shouldQuery`/`uuid`/... and every
    streamed message is **enqueued** into the ROOT coordinator conversation".
  - The `streamInput` doc itself (sdk.d.ts:3574–3579) is minimal ("Stream input messages to the
    query"). It has no option for interruption.
- **Ptah never sets `priority`.** A grep of `libs/backend` for `priority: 'now'|'next'|'later'`
  finds no match, so every send (pump yield, `pushUserMessage` at subagent-message-dispatcher.ts:212–221,
  resume attachment at session-query-executor.service.ts:1984) uses the CLI default. `'now'` is
  declared but undocumented. In the interactive CLI it is the priority that aborts the current turn
  (inference, not cited from sdk.d.ts). Ptah never sends it, and the plan should forbid it.

**How large the race really is.** For input, there is no tool-cutting race. The worst cases are:

- a host message folded mid-turn changes the model's next round;
- a WebFetch/WebSearch detaches because the budget notice is stamped `origin: {kind:'human'}`
  (subagent-message-dispatcher.ts:216; "for a message the user sent").

Both go away when automatic sends use `priority: 'later'` and a non-human origin. The native-turn gap
in the pump gate (session-stream-pump.service.ts:233, :291; research-review.md item 4) is an
ordering and attribution gap. It is not a cancellation gap. The race that matters is only on the
interrupt and abort side.

**One caveat to verify live.** The `'later'` semantics are stated in a doc comment of another message
type (:4770), not on the field itself. Before building on it, run one Electron trial: during a
30–40 s Bash, push a `priority:'later'`, non-human message. Pass criteria:

1. The tool completes.
2. `result` arrives.
3. The message then runs as its own turn.
4. No `detachedToolCall` appears.

This one trial replaces Batch 0's "engine contract qualification".

## Q1: inventory accuracy (spot-checks)

All of the rows checked below are verified. The line numbers are exact or within the cited block.

| Row | Claim | Evidence | Result |
| --- | --- | --- | --- |
| C01 | `interruptCurrentTurn` interrupts; missing cause maps to `human-steer` | session-control.service.ts:145, :150 | Verified |
| C02 | stop-intent heuristic under YOLO/auto-edit interrupts | chat-session.service.ts:2254–2277 | Verified. Also logs `prompt.substring(0,80)` at :2274 (privacy and false log hits) |
| C03 | busy agent steer → `parent-steer` interrupt | session-spawner.service.ts:1642–1654 | Verified. Automatic (agent-origin) |
| C04 | Send Now → `interruptForQueuedFollowUp` | session-control.service.ts:254, :258 | Verified, human |
| C05 | `verifyAndHardStop` soft interrupt + `interruptSession` in parallel, then `endSession` | session-spawner.service.ts:1941–1956 | Verified |
| C06 | `endRecord` interrupts, then aborts; cleans permissions first | session-control.service.ts:462, :477, :448 | Verified. The permission cleanup uses origin `host-teardown` → `interrupt:false` (sdk-permission-handler.ts:1924, :1625–1648) |
| C08 | slash relaunch ends the record with `parent-stop` before relaunch | session-lifecycle-manager.ts:1022–1024 | Verified |
| C09 | config change → `disposeAllSessions('config-reinit')` → interrupt + abort on every session | sdk-agent-adapter.ts:344–370, :457; session-control.service.ts:608, :627, :645 | Verified. **The highest-impact automatic cutter** |
| C10 | workspace auth sweep → `endRecord` | session-control.service.ts:683–692 | Verified |
| C11 | `register` → `displaceExisting` | session-registry.service.ts:402, :973 | Verified (inventory's :617/:993 are inside the respective bodies) |
| C14 | quit reaps agents before chat dispose | apps/ptah-electron/src/activation/shutdown.ts:445–447 | Verified |
| C16 | watchdog timeout | no-activity-watchdog.ts:641–644 | Verified, with one correction: it fires only when `!hasOpenWork()` (:605–608), so it cannot cut a **tracked** tool. Lower priority than the inventory implies |
| I01 | pump gate is `!turnInFlight`, claim set at yield only | session-stream-pump.service.ts:233, :291 | Verified |
| I02 | budget notice → `streamInput` with `origin:{kind:'human'}`, no turn check | subagent-message-dispatcher.ts:190–202, :216, :228 | Verified. The risk is overstated (see Q2) |
| I05 | only an originless plain deny returns `interrupt:true` | sdk-permission-handler.ts:1651–1663. The grep shows no other non-spec `interrupt: true` in the backend | Verified. Already correct after #1655 |
| L01 | Claude lane interrupt-resume needs `allowPartialTurnLoss` | claude-sdk-lane-runner.ts:769; agent-message-coordinator.service.ts:864 | Verified |

### Wrong or overstated claims

- **The plan treats input as cancel-capable** (implementation-plan.md:9, path-migration rows
  I01/I04/C02/C03 and I02/I03, Batch 0, and acceptance criterion "Every automatic input path
  respects the native and host root boundary, including the engine scheduling race"). The SDK says
  input is queued (Q2). The criterion should be "automatic input uses `priority:'later'` and a
  non-human origin".
- **I01 risk "High"** should be Low for cancellation. It is still Medium for attribution and
  exactly-once delivery.
- **I02 risk "High. Timeout after possible SDK consumption must not replay"** is a real
  exactly-once concern. It is not a tool-cut concern.
- **C16** "Yes if a stalled stream is misclassified" holds only for tools the watchdog never saw. A
  tracked tool blocks the timeout (no-activity-watchdog.ts:641).
- **The plan's "user decision" assumes the engine contract is needed for safety.** It is not needed
  for input (see Q4).

### Missing cancel-capable automatic paths

I found no missing cancel-capable automatic path. Reviewed and correctly excluded:

- `setPermissionMode`, `setModel`, `applyFlagSettings` on live queries
  (session-control.service.ts:765, :818, :869, :929, :1039, :1127;
  claude-sdk-lane-runner.ts:592–609). These are not cancel operations.
- `close()` calls are prestart or private one-shot (session-query-executor.service.ts:1137, :1378;
  internal-query.service.ts:256; sdk-model-service.ts:694, :1538), which C17 and L05 already cover.

Two levers or side effects are not named as their own rows:

1. **The message stamping lever.** No row records that Ptah sends with the default priority, or that
   the automatic budget notice claims `human` origin. This is the cheapest fix for every input row.
2. **Ptah MCP subject revocation as a tool cutter.** `revokeMcpSubject` (session-control.service.ts:458,
   :634) invalidates a running `ptah_*` MCP tool call. C09 mentions it only as a risk. It belongs
   with C09/C10: a config re-init cuts in-flight Ptah MCP tools even without `interrupt()`.

## Q3: which rows cut a running tool today (automatic)

These rows certainly or likely cut a running tool now:

- **C09/C10** config and auth re-init: interrupt and abort all sessions, or all sessions of a
  workspace.
- **C03** busy agent steer.
- **C05/C15** agent `ptah_session_stop` and handoff predecessor retirement: hard stop of a running
  child.
- **L01** Claude lane interrupt-resume (agent-requested).
- **C02** stop-intent heuristic: human text, automatic decision.
- **C08** ordinary slash relaunch while busy.
- **C11** `displaceExisting` when a second start races a live record.
- **L03** TTL/idle kill, only if idle is misclassified while a native turn runs.
- **C14** quit: allowed to cut, but must not surface Shape A.

These are not tool cutters:

- **I01–I04** input (see Q2).
- **I05**: already correct.
- **C16**: tracked tools block it.
- **C12, C13, C17, L04, L05**: dead-record, prestart, error-path or private queries. They are
  failure modes, not the reported symptom.

## Recommended minimal scope (replaces Batches 0–5)

Shared primitive, small and in agent-sdk:

- `isRootBusy(rec)` is true when any of these holds:
  - `rec.turnInFlight`;
  - the false-cancellation guard's native `turn.active` (false-cancellation-guard.ts:261–300);
  - the last `session_state_changed` is not `idle`, when the CLI emits it.
- `whenRootQuiet(rec, token)` resolves on the owning `result` or `idle` and rechecks the token.
- Do not build a full query-owned state machine or a monotonic epoch/arbiter.

**Batch 1 — agent-sdk + rpc-handlers (automatic interrupts on chat roots)**

- **C09/C10 config re-init.** Stop disposing live sessions. Re-initialize detection and caches, apply
  the new config to **new** queries, and mark each live record `staleConfig`. Retire it
  (token-matched `endSession`) at its next `whenRootQuiet`, or leave it to finish. Revoke the MCP
  subject only after retirement. A real credential revocation (sign-out) can still dispose
  immediately: that is a human action.
- **C02.** Delete the stop-intent interrupt and its prompt-excerpt log. Explicit Stop exists.
- **C08.** When `isRootBusy`, queue the slash relaunch until quiet, or refuse it with a busy outcome.
  Keep `/clear` (an explicit user op) immediate.
- **I02.** Stamp the budget notice `priority:'later'` with a non-human host origin. The pump yields
  get `priority:'later'` for automatic origins and default priority for human sends. Never send
  `'now'`.
- **Tests:**
  - session-control: no interrupt on config reinit while busy;
  - adapter: stale-config retire after result;
  - dispatcher: message shape;
  - chat-session: no stop-intent interrupt.

**Batch 2 — cli-agent-runtime (agent-origin controls)**

- **C03.** A busy `steer` sends via `sendMessageToSession` (queued by the SDK, `priority:'later'`)
  and reports `queued`. It does not call `interruptTurn`.
- **L01.** For Claude lanes, map `interrupt-resume` to a queue-next-turn, or refuse it even with
  `allowPartialTurnLoss`. Update the contract text at lane-reporting-contract.ts:46.
- **C05/C15.** For automatic callers (predecessor retirement :4137/:4198, handoff acknowledgement,
  canceled startup), await `whenRootQuiet` (with the #1656 work check) before `verifyAndHardStop`.
  Whether agent `ptah_session_stop` counts as human needs a decision from the coordinator. The user
  listed "subagent Stop" as human, which I read as the UI control, so agent-issued stop should wait.
- **L03.** TTL and idle release must check `isRootBusy` on Claude SDK lanes before `killProcess`.
- **Tests:** the spawner, handoff, lane runner and router specs named in plan Batch 4, limited to these cases.

**Batch 3 — Electron quit (C14)**

- Set the host-shutdown cause before the first reap (shutdown.ts:445).
- The guard classifies Shape A results on shutdown-attributed records as host shutdown. It does not
  present them as denial text and does not recover them.
- Electron `shutdown.spec.ts` and `false-cancellation-guard.spec.ts`.

**Defer** (each is a failure-path, prestart or attribution concern, not the reported symptom):

- C11 displacement (a busy refusal can come later);
- C12, C13, C16, C17;
- I04, I06;
- L04, L05;
- the full generation coalescing;
- the full diagnostics schema (keep only the native-turn and dispatch-route logs from decisions.md:7);
- the full 3-step Electron trigger matrix. Replace it with:
  - one trial per Batch 1/2 trigger during a 30–40 s Bash;
  - the `'later'` qualification trial from Q2.

## Q4: the open user decision

**It is not a real decision for this scope.** It exists because the plan needs an engine contract
for atomic admission. That contract is not needed:

- **Input.** It is queued by the SDK on every runtime that has a command queue (Q2), and
  `priority:'later'` is a field that older CLIs ignore. If an old CLI ignores it, the message is
  still queued or folded, not interrupting. No refusal path is needed.
- **Interrupt and retire.** The remaining race is "an automatic retirement fires at quiet just as a
  native cron or task-notification turn starts". Waiting on `result` or `idle` and rechecking
  `isRootBusy` right before the side effect narrows it to milliseconds. Batch 1's design for
  config re-init removes it for the largest path: stale records retire between turns, and if a
  native turn wins the race, the record waits for the next quiet.
- **Runtimes without `session_state_changed`** fall back to `result` plus the guard's native-turn
  tracking. That needs no refusal mode.

**Recommendation:** do not ask the user. Record under `## Decisions` that no runtime capability is
required, and that automatic paths use wait-for-quiet with a recheck. If the coordinator still wants
to escalate, choose option 2 (keep older runtimes with defer/refuse). Option 1 would gate features on
custom executable overrides (sdk-agent-adapter.ts:1166, :1682) for no safety gain.

## Residual uncertainty

- `priority` semantics are inferred from sdk.d.ts:4770 and the queue docs, not from a field-level
  doc. `'now'` behavior is undocumented. Hence the live trial in Q2.
- I did not trace every C12/C13/C17 sub-branch or all L03 kill call sites line by line. I accepted
  the inventory there, based on the spot-check accuracy rate.
- The historical Shape A cause is still unproven (decisions.md:5). This scope addresses the user's
  forward-looking rule, not a reproduced incident.
