# Context - TASK_2026_2692_7756 (G25-1b: chat command router for bot sessions)

Program: bots in the main chat (`TASK_2026_2661_764f`, plan "PR split (G25)", row G25-1).
Base: `origin/main` plus a merge of the run-settle branch, which carries the send-admission
branch. Those two already cover: send-seam admission, slash refusal, idle compaction off,
recovery bound to the active run, watchdog skip, background-tool denial, required guard, idle end
and run settle.

## Scope (rest of G25-1, backend only, no UI)

- R1 `bots:open { botId, workspaceRoot }` gets or creates the direct conversation and its active
  link with a `tabId` (session id null) in one transaction. Returns `{ conversation, tabId }`.
- R2 The run pump uses an existing active link without a session instead of making a new tab id.
- R3 `withdraw(runId)`: compare-and-set `queued` to `cancelled`.
- R4 `promoteToSteer(runId)`: one repository operation, compare-and-set of a queued run into the
  steering slot, same run id. A crash between steps leaves one run.
- R5 `bots:conversation-changed` push event with the conversation snapshot on every change.
- R6 Error code `BOT_RUN_REQUIRED` in the shared RPC error codes.
- R7 `bot-chat-command.router.ts` replaces the ownership-guard calls in the chat handlers with
  `route(method, ids, params, source)`: `ordinary`, a bot-service result, or a refusal, per the
  plan's command table. Required dependency; composition tests fail without it.
- R8 Level and autopilot toggle refused for bot sessions from every source.
- R9 Every routed command from a remote source is refused until the phone phase.
- R10 Method classification test: every registered RPC method that takes a session or tab id has
  a class (`routed`, `read`, `refused`, `unchanged`, `no-op`).
- R11 Attended prompts for bot runs: approval and `AskUserQuestion` become a prompt in the open bot
  tab after the gate rules; `ExitPlanMode` stays denied; no stored "always allow"; unattended
  runs deny; a remote answer to a bot prompt is refused.
- R12 A2: list every caller of `launchSdkSession` for a bot-marked session.

## Batches

| Batch | Requirements | Projects |
|---|---|---|
| A | R1-R6 | `shared`, `persistence-sqlite`, `bots` |
| B | R7-R10 (+ `bots:open` RPC wiring, R5 broadcast wiring) | `rpc-handlers`, `ptah-electron` and `cli-engine` composition specs |
| C | R11, R12 | `agent-sdk`, `rpc-handlers` (bot host adapter, permission response) |

## User answers recorded in the plan with this PR

The design is approved. The answers to Q1-Q5 and the reversible choice on CLI helper agents are
written into the G25 and G26 plan files in this PR.

## Decisions taken in the batches

- Batch A: "send now" with no active run dispatches the requested run first. `withdraw` refuses
  a steer that is still pending; a released steer can be withdrawn or promoted again.
  `bots:open` allows a disabled bot and refuses an archived one.
- Batch B: only the link's own tab drives a bot conversation. Queued items are named by run id.
  The `delegation` conversation kind is not used yet. `subagent:background` is refused for bot
  sessions. Unknown errors in the router are logged and replaced by a fixed user error.
- Batch C: the attendance port defaults to "not attended", so every run denies prompts until the
  UI binds a tab. An "always allow" answer on a bot prompt applies once. A bot question has no
  automatic answer on timeout. Only the desktop renderer answers a bot prompt;
  `agent:permissionResponse` refuses it for every caller.

## Follow-ups

- UI phase: closing a bot tab cancels its open bot prompts; attended prompts get a deadline.
- UI phase: a desktop-only "tab open" signal for attendance, cleared on renderer reload.
- UI phase contracts: new tab id after a rollover, queue text returned to the composer on stop,
  the id that a bot tab sends with `chat:continue` before it has a session.
- Stamp the bot run id on the first prompt only for launches that the bot host started.
- `chat:resume` for bot sessions ignores paging.
- CLI composition builds the permission handler before the bot adapters, so CLI bot runs
  over-deny (fails closed). Register the bot adapters first.
- Pump: on an idle "send now", a withdraw of the promoted run while the claim resolves leaves the
  other queued runs waiting until the next dispatch trigger.
- Pump: a refused start or send ends the pump loop (unchanged behaviour); the next trigger
  continues the queue.
- `chat:continue` cannot tell a refused start from a turn that was sent and ended at once; it
  answers "The bot message did not complete." An exact answer needs a field in the shared
  message result contract.
- The queued-list receipt matches only when the tab sends a UUID client message id; state this
  in the G25-2 contract.

## Status

| Step | State |
|---|---|
| Worktree and task | done |
| Batch A, B, C | done |
| Review | approve after three fix rounds |
| Commit | done |
