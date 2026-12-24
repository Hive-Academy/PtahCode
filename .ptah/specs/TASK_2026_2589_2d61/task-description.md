# Requirements - TASK_2026_2589_2d61

Short names used for paths: `mui` = `libs/frontend/machines-ui/src/lib`, `chat` = `libs/frontend/chat/src/lib`, `wp` = `libs/worker-protocol/src/lib`, `wr` =
`libs/backend/worker-runtime/src/lib`. "Controller" is the PC with the Ptah window. "Worker" is the remote machine. "858" is `TASK_2026_858_f7b9`.

## Context
Ptah can already start, continue and stop Claude sessions on a paired machine, but only inside the Machines tab. That tab has its own session list, session view, composer and approval
block (`mui/components/remote-*`). It has no model, effort or permission control. 858 criterion 3.3 asked for remote output, tool calls and permission requests to appear "the same way it
does for a local session". The user now asks why a remote session cannot start in the normal chat window, and wants permission to be changeable (`context.md`).

At Gate 1 the user set the goal: remote must "act as our app acts", because "users expect the remote machine to do the same work they would do themselves", with "no need to put
guardrails or checks users can't change themselves" (`decisions.md` rows 11 to 14).

What the code does today:

- **Start and continue carry almost nothing.** `session.start` takes workspace, prompt and name; `session.continue` takes session and prompt (`wp/methods.ts:326-338`). Params are strict,
  so an unknown key is `INVALID_PARAMS` (`wp/methods.ts:14-15`). The worker passes only tab, prompt, workspace and name to its engine (`wr/session-driver.ts:334-336`, `:371-377`). That
  engine already accepts a model and effort on both calls (`libs/shared/src/lib/types/rpc/rpc-chat.types.ts:123-141`, `:220-229`), so the gap is in the worker protocol.
- **Permission level is the worker's own.** See requirement 3.
- **Questions from Claude never arrive.** The list of forwarded events has no `ask-user-question:*` entry (`wp/frames.ts:58-70`, `wr/event-capture.ts:23`). The engine waits 5 minutes and
  then answers with the option it recommends (`libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:29`, `:196-226`). It sends the question with no deadline (`:80`).
- **The normal chat has no machine identity and acts locally.** Send calls local `chat:start` and `chat:continue` (`chat/services/message-sender.service.ts:891`, `:1083`, `:1343`). The
  mode control saves this PC's default (`libs/frontend/core/src/lib/services/autopilot-state.service.ts:298`). The model control saves this PC's model
  (`libs/frontend/core/src/lib/services/model-state.service.ts:225`). Closing the last tab that shows a session tries to abort it, unless an abort was already sent
  (`chat/services/closed-tab-session-ender.service.ts:53-68`). Every such path is a chance to act on the wrong machine.

`context.md` was checked against this code. All its facts hold, with one addition: the saved permission ceiling is kept only on the controller
(`libs/backend/remote-machines/src/lib/machine-security-store.ts:58-60`) and limits nothing. The user decided that no enforced ceiling shall be built (3.12).

## Classification
- Type: FEATURE. It adds a capability to chat and replaces the session part of an existing surface.
- Estimate: XL, as set in `task.md`. It crosses the worker protocol, the worker, Electron main and the chat libraries. Many chat controls need remote handling, and two versions must work
  together.
- Priority: not defined here. The repository has no priority scale.

## Scope

### Stages
Parity with a local chat is the goal of all stages. Stage 1 holds what a remote chat needs so that it never surprises the user. A control moves to a later stage only when its absence is
visible and changes nothing about how the work runs.

| Stage | Delivers | Why here |
| --- | --- | --- |
| **1 (this task)** | "Run on" choice, remote session as a normal chat tab, model, effort, every permission mode with live change, "Always in session", approvals, questions, the local waiting rules, session list, background sessions, the close choice, reconnect. The Machines tab keeps machine management only | Each item decides what the machine does, who is asked, or whether work is lost |
| 2 | First queued messages and steering, then slash commands and `@` files from the worker, then rename, pin, delete, tags | The chat says that they are missing. The user can wait for the turn, type a path, or manage the session on the machine |
| 3 | Images and attachments, file links, changes view | The user placed these later. They need file transfer or file reading, which is a new kind of access to the worker |
| 4 | Codex sessions, subagent controls with their own approval wait, MCP management, then the other local controls of 4.2 | The user placed Codex later. The worker refuses native Codex sessions today (`wr/session-driver.ts:317-319`) |

Moved into stage 1 in this revision:
- **Plan mode and mode change during a turn**: a local chat has both, and the user asked for the same modes and the same behaviour.
- **"Always in session"**: the local card offers it (`libs/frontend/chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:185-201`). Without it a
  remote chat asks more often than a local one.
- **Effort**: it changes how the work is done and is not visible in the result, so a remote chat must not ignore it.
- **Background sessions and the close choice**: the user asked for full control of them.
- **Changeable limits**: the question wait (5.5), the engine's approval deadlines (5.12) and the number of turns at once (2.10). The fixed ones are listed under "Limits that stay fixed".

### First version, feature by feature
"In" works for a remote tab. "Limited" works with the stated limit. "Out" follows requirement 4.

| Feature | First version | Detail |
| --- | --- | --- |
| Run on, workspace choice | In | Machine, then one workspace that its grant allows |
| Model | In | From the worker's own list, never this PC's list (requirement 11) |
| Effort | In | The efforts that the worker offers for the model (requirement 11) |
| Permission mode | In | Ask, Auto-edit, Plan Mode and Full Auto. Starts and changes like a local chat (requirement 3) |
| Allow, Always in session, Deny, Deny with a message | In | The answers of the local card (requirement 5) |
| Questions from Claude | In | See requirement 5 |
| Stop | In | Stops the turn on the worker |
| Close a tab, background sessions | In | The user chooses to stop or continue (requirement 12) |
| Steer or queued messages | Out | The draft stays in the composer until the turn ends |
| Session list | Limited | List, open and refresh. Rename, pin, delete, tags and task links are out |
| Resume, history, reconnect, replay | In | Same guarantees as 858 requirements 4 and 5 |
| Watch-only | In | Same states as the Machines tab today |
| Slash commands, `@` files | Out | Typed text is sent as plain text. No menu shows this PC's commands or files |
| Attachments and images | Out | Stage 3 |
| MCP tools | Limited | The session uses the worker's own MCP servers. Tool calls show. No status or connect controls |
| Subagent display | Limited | Shown in the transcript. No stop, message or background controls |
| Usage display | Limited | Shown when the worker reports it (`session:stats` is forwarded, `wp/frames.ts:69`) |
| Multiple tabs | In | Several remote and local tabs together. One tab per remote session |

In scope: all "In" and "Limited" rows for paired machines in the Electron app; the matching changes to the worker protocol, worker, Electron main and worker guide; and moving the session
UI out of the Machines tab as `parity-inventory.md` lists, with user approval for removals.

### Out of scope
- Stages 2 to 4. Each becomes its own task under this program.
- Token expiry, refresh, read and drive scopes, read-only workspace access, and audit. They belong to Step 2 and Step 3 of `TASK_2026_2375_45be/hardening-design.md`.
- The enforced permission ceiling of Step 2 of that design. The user rejected it (`decisions.md` rows 11 and 12).
- The rule that a remote browser cannot select Full Auto (`libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts:95`). It belongs to another feature and stays.
- Moving sessions or files between machines (858 excluded file sync).
- Remote sessions in VS Code, the TUI, the phone app and the remote browser client. Electron is first (CLAUDE.md). They must still compile and must not show "Run on".
- Release v2.1.5. This work must not delay it (`context.md`).

## Requirements

### 1. Choose where a new chat runs
Requirement: as a desktop user, I want to choose this PC or a paired machine when I start a normal chat, so that I do not need another screen for remote work.
1. When a new chat has no first message yet and at least one machine is registered, the new-chat screen shall show "Run on" with "This PC" and each registered machine by name.
2. When a new chat opens, "This PC" shall be selected. A remote machine shall never be selected without a user action.
3. When a machine is offline, reconnecting, not paired or on an incompatible version, its entry shall name that state and shall not be usable to start a session.
4. When the user selects a connected machine, the screen shall list only the workspaces that the worker returns for this pairing. When there are none, it shall say so, and Send shall be
   unavailable.
5. When the user sends the first message, the session shall start on the selected machine and workspace. The same tab shall become that session, and no session shall start on this PC.
6. When the worker definitely refuses the start, the tab shall stay a new chat, keep the typed text and the selections, and show the reason with the machine name. It shall not fall back to
   this PC. A start with no confirmed result follows 8.3.
7. When a session exists, its machine and workspace shall be fixed and visible in the tab.
8. When no local folder is open, the user shall still be able to start and open a remote chat. The Machines tab allows this today (858 design D12).
9. When no machine is registered, starting a local chat shall need no extra step.
10. When the user changes "Run on" before the first message, the typed text shall stay. The workspace, model and effort of the earlier choice shall be cleared, the mode shall
    stay, and a late reply for the earlier machine shall be ignored. Send shall be unavailable until the new choice is complete.
11. When a draft holds files, images, `@` files or hidden local context (`chat/services/message-sender.service.ts:863-909`, `:1142-1165`) and the user selects a machine, the app shall name
    what cannot go there and keep Send unavailable until the user removes it or returns to "This PC". Hidden local context shall never be sent. Tests shall switch local to A, A to B and
    back, with delayed replies, and compare the outgoing text and target with what the user sees.

### 2. A remote session is a normal chat tab
Requirement: as a desktop user, I want remote sessions to look and work like my other chats, so that I learn one UI.
1. When a remote session streams, its text, thinking, tool calls, tool results and subagent output shall appear in the normal chat transcript. Assistant messages shall name the machine.
2. When the tab is visible anywhere tabs are shown, it shall carry a machine label that does not depend on colour.
3. When the user sends to an idle session, the message shall continue that session on its machine.
4. When a turn is running, Send shall be unavailable with a reason, and the draft shall stay editable. If the worker still answers `TURN_IN_FLIGHT`, the draft shall return. Nothing shall
   be queued or sent again automatically.
5. When the user presses Stop, the worker shall stop the turn. The tab shall not show the turn as stopped before the worker confirms it. A failed stop shall show an error.
6. When the user closes a remote tab or quits the app, requirement 12 applies.
7. When the user opens a remote session that already has a tab, the app shall focus that tab.
8. When several remote and local tabs run together, each event, approval and control shall affect only its own tab. Sessions shall be found by machine and session ID together, never by
   session ID alone. A test shall use the same session ID on two machines and on this PC, with delayed events and local prompts.
9. When the app restarts, a restored remote tab shall reconnect to its own machine and session. It shall never resume as a local session, even when this PC has a session with the same ID
   or a folder with the same path.
10. When a worker is full, a send or start shall say so, name the limit, keep the draft and offer the setting. A worker that shuts down or refuses because of connection pressure shall
    show a different reason. Stop and answers shall keep working on a full worker. Today the limit is 4, counts turns and starts of all clients together, and only a start option of the
    worker changes it (`libs/backend/worker-host/docs/worker.md:36`, `wr/session-driver.ts:494-497`).
    - Any paired PC shall be able to change the limit in the app, without a command. The app shall show the value in force and the turns in use, and say that a change affects everyone who
      uses that machine. It shall not show sessions outside the pairing's grant, only their count.
    - The saved value shall win over the start option and survive a worker restart. A lower value shall stop nothing and admit no new turn until enough have ended.
    - Tests: raise, lower below the current use, restart, a second controller sees the new value, and Stop on a full worker.
11. When usage data arrives from the worker, the tab shall show it. When none has arrived, it shall show "not available", never the numbers of a local session.
12. When remote text contains HTML, hidden direction characters or links, the normal chat shall apply the protections that the Machines tab has today: no HTML runs, hidden characters are
    removed, and a link never opens, also when clicked; its target is shown.

### 3. Permission mode
What a local chat does today:

- **Starting mode.** It is the default saved on this PC: the saved level when autopilot is on, Ask when it is off, and Ask when nothing was ever saved
  (`libs/backend/rpc-handlers/src/lib/handlers/config-rpc.handlers.ts:161-173`). A session without its own level takes that value when it starts
  (`libs/backend/agent-sdk/src/lib/helpers/session-lifecycle/session-query-executor.service.ts:1856-1865`). A tab without a live session shows the same default
  (`libs/frontend/core/src/lib/services/autopilot-state.service.ts:148`, `stateFor`).
- **Modes.** Ask (autopilot off), Full Auto, Auto-edit and Plan Mode (`libs/frontend/chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts:272-280`). Full Auto shows a
  warning line and needs no extra confirmation (`:127-131`).
- **Change.** A change applies at once to that tab's live session, also during a turn, and becomes this PC's default for new and resumed sessions (`config-rpc.handlers.ts:455-468`).
- **Exceptions.** Full Auto still asks for scheduled-job changes, questions and leaving plan mode. Ask runs safe tools, edits by background agents, and tools with an "Always allow" rule
  without asking (`libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:830-996`). Remote chats keep the same exceptions, and the worker guide shall list them.

What a remote turn does today: it runs at the level saved on the worker (`libs/backend/worker-host/docs/worker.md:63`). The controller cannot see or change it.

Requirement: as a desktop user, I want a remote chat to offer, start in and change permission modes like a local chat, so that the machine does the work as I would do it here.

1. When the user starts or uses a remote session, the mode control shall offer the same modes, names and warnings as a local chat on this PC, Full Auto included. No mode shall need a
   setting, a command or an approval on the worker.
2. When a new remote chat opens and the user made no choice, its mode shall be the one that a new local chat would start in at that moment. A test shall cover each saved level, and
   autopilot off with a saved Full Auto.
3. When the user chooses a mode in a remote tab, it shall apply at once, also during a running turn, and it shall become this PC's default for future chats, as a choice in a local tab
   does. The control shall say that this includes new local chats. If the worker has a live
   session, including one idle between turns, this PC's default shall be saved only after the worker confirms this user's selection. If there is no live session, the explicit selection
   shall be saved immediately and sent with the next start or resume. A refused or unconfirmed live change shall leave the default unchanged. A test shall refuse a change on a live idle
   session. Saving it shall change no live local session, also when one has the same ID. If saving fails, the tab shall say so
   separately from the confirmed remote mode. The level saved on the worker shall not change. A test shall compare the saved settings of both computers.
4. When a chat tab sends a start or continue, the request shall name the mode that the tab shows.
5. When a request names a mode, the worker shall run the turn in exactly that mode, whatever level it has saved and whatever mode an earlier turn used. A test for each mode shall use one
   tool that needs approval and one exception from the list above.
6. When the worker cannot apply the named mode completely, or does not know it, it shall run no tool, report the reason, and the draft shall return. It shall never use another mode instead.
7. When a mode change is waiting, refused or without an answer, the tab shall show which one it is, and name the earlier mode as "last confirmed", not as the mode in force. After a lost
   answer, sending shall wait until the worker has confirmed the mode. A late or old answer shall never replace a newer confirmed choice.
8. When a mode is confirmed, every tool decision after it, edits included, shall use it until the next confirmed change. Tools that already run continue, and cards that already wait keep
   waiting for their answer. This shall hold on a start, a live continue and a resume after an app or worker restart. When two clients change the mode or send at the same time, the worker
   shall apply them one after the other, and all clients shall end with the same mode. Tests: Ask to Full Auto and back with a waiting card, two controllers at once, and a lost answer.
9. When the user opens an existing remote session, the tab shall show the mode that the worker reports for a live session, and otherwise the default of 3.2, as a resumed local session
   does.
10. When another client changes the mode, or Claude enters or leaves plan mode, every connected tab of an updated app shall show it, with Claude's own planning shown apart from the chosen
    mode. Opening a session, a replay, another client's change and Claude's planning shall never write this PC's default. A test shall check each of them.
11. When someone uses the same session at the worker's own keyboard, that use shall keep its own local settings. A mode from a remote turn shall not carry over.
12. When the Machines tab shows the saved permission ceiling, it shall say "Not a limit. Each chat chooses its own mode." Today it says "Saved — enforced in a later update"
    (`mui/components/machines-view/machine-security.component.ts:134-138`), which will not happen.
13. When a turn arrives without a mode, it shall run at the level saved on the worker, or in Ask when autopilot is off there, as today. This is only for a 2.1.4 app and for the old
    Machines tab screens while they exist. It shall hold also when an earlier turn of that live session used another mode. Those screens in the updated app shall say "Uses the mode saved
    on <machine>". A test shall run a Full Auto turn from chat, then a turn without a mode on a worker saved at Ask, and see a request.

### 4. Controls that do not work remotely yet
Requirement: every control in a remote chat acts on that machine or says that it cannot. Nothing happens on this PC by mistake.
1. When a chat control has no remote support, it shall be hidden, or disabled with the reason "Not available for sessions on <machine> yet". It shall not do a local action instead.
2. When a remote tab is open, no local session, file, git, command, MCP, agent or settings call shall run for that tab from any path: mouse, keyboard shortcut, menu, drag and drop, paste,
   automatic timer or restore. A test shall exercise each row below on a remote tab, plus open, scroll, expand, switch and restore, and fail on any such local call. In the same test a
   local tab shall still work. Saving this PC's default mode (3.3) is allowed.

| Control | Where it acts today | Behaviour in a remote tab, stage 1 |
| --- | --- | --- |
| Model | Local settings (`model-state.service.ts:225`) | Works on the worker; writes no default |
| Effort | Local settings (`effort-state.service.ts:55`) | Works on the worker; writes no default |
| Mode, plan mode | Local default (`autopilot-state.service.ts:298`) | Works per requirement 3. Writing this PC's default (3.3) is the one local settings call that 4.2 allows |
| `@` files | Local files (`chat/services/file-picker.service.ts:229`, `:521`) | No menu; the text is sent as typed |
| Slash commands | Local commands (`libs/frontend/core/src/lib/services/command-discovery.facade.ts:86`) | No menu; see 4.3 |
| Attach, paste, drop | Local pickers (`chat/services/composer-attachments.service.ts:323`, `:361`) | Disabled; a pasted image is refused with the reason, pasted text works |
| Queue, steer | Local queue (`chat/services/chat-store/follow-up-queue.service.ts:1160`) | Disabled |
| Branch, rewind | Local session and files (`chat/components/templates/chat-view.component.ts:1891`, `:1987`) | Disabled |
| Rename, pin, delete, tags, task links | Local session data (`claude-rpc.service.ts:322`, `:335`) | Disabled |
| File links | Local editor | The path and machine are shown; nothing opens |
| Changes, git, branch, worktree | Local repository | Hidden or disabled |
| MCP status and connect | Local servers (`chat/components/molecules/mcp-server-status.service.ts:105-141`) | Hidden |
| Subagent stop, message, background | Local agents (`libs/frontend/chat-streaming/src/lib/agent-monitor.store.ts:3580-3664`) | Disabled |
| Handoff, messaging, provider switch | Local session (`session:handoffStatus`, `gateway:attachSession`, `chat:carry-over`) | Disabled, including automatic handoff |
| Close tab | Local abort or local close notice (`closed-tab-session-ender.service.ts:59-66`, `:78-82`) | Stop or continue on the machine (requirement 12); never a local abort |
| Open and restore | Local load and resume (`chat/services/chat-store/session-loader.service.ts:1183`, `:1220-1224`, `:1268-1277`) | Loads from the machine only |
| Background status check | Local probe (`chat/services/chat-store/session-liveness-reconciler.service.ts:128`) | Uses the machine's state only |
| Older messages on scroll | Local paging (`chat/services/chat-store/history-paging.service.ts:82`) | From the machine's transcript only |
| Artifacts | Local records (`chat/services/artifact.store.ts:130`) | Hidden |
| Subagent details on expand | Local agent data (`libs/frontend/chat-streaming/src/lib/subagent-execution.store.ts:748`) | Shows what the worker sent; no local read |
| Voice dictation, copy, theme, layout | This PC, input or display only | Works; it only adds text or changes the view |

3. When the user sends text that starts with `/`, the app shall send it unchanged to the worker. It shall never run a local command, including `/clear`.
4. When a control is added to the chat later without a remote decision, a test shall fail. New controls shall be unavailable in remote tabs by default.

### 5. Approvals and questions
What a local chat does today: a normal permission request in a chat has no time limit. It waits until someone answers or the session ends
(`libs/backend/agent-sdk/src/lib/sdk-permission-handler.ts:1376-1378`, `:1400-1405`, `:1464`). Scheduled-job
mutations and MCP tool calls routed through Ptah's gateway have a default hook denial deadline of 59 minutes 30 seconds when approval remains pending
(`libs/backend/agent-sdk/src/lib/permission/cron-approval-gate.ts:72-74`, `gateway-approval-gate.ts:92-105`, `:120-147`). A question waits 5 minutes, then the engine picks the first option of
each question, which is the recommended one (`libs/backend/agent-sdk/src/lib/permission/ask-user-question.service.ts:29`, `:196-226`, `:255-262`). Nobody can change these limits. A remote
request is denied after 60 seconds or at an earlier engine deadline (`wr/pending-permissions.ts:30`, `:44-56`), and a remote question is never shown.

Requirement: as a user away from the worker, I want its requests in the normal chat with the same rules, so that work does not stall or fail while I read something else.
1. When a remote session asks for permission, the tab shall show the normal request card with the machine name, the tool, the full arguments and the answers that a local card offers for
   that request: Allow, Always in session, Deny, and Deny with a message. Approval to leave plan mode shall work the same way.
2. When a permission request from a turn of an updated app is open, it shall wait without a time limit until someone answers, the turn stops or the worker stops. Losing the connection,
   closing the tab or quitting the app shall not deny it. Ordinary attended chat permissions
   have no deadline. The separate CLI-agent and unroutable request deadlines in "Limits that stay fixed" shall be kept. Where several deadlines apply, the earliest shall be enforced and
   reported to the card. A reachable start that awaits its session ID is not unroutable. The card shall count down only when the worker states a deadline. Then, at zero, it shall
   say "Waiting for <machine> to confirm", whatever the clock of this PC says. A test shall wait past 60 seconds and then allow.
3. When a request or question waits in a tab that is not visible, or in a background session (12.6), the app shall raise the same attention signal as for a local request and name the
   machine. The signal shall show how many wait, and every waiting one shall be reachable.
4. When Claude asks a question, the tab shall show the normal question card and send the answer to that session.
5. When a question waits, the time limit shall be the one set in the app that started the turn. The app shall have one setting for local and remote chats: 5 minutes by default, another
   time, or no time limit. The card shall count down to the deadline that the worker states, or show none. At the deadline the engine picks the first option of each question, as in a local
   chat. A change shall apply to the next question of a running turn once the worker confirms it. Until then, also while offline, the last confirmed value holds and the app shows the change
   as waiting. A reconnect or a change shall never move the deadline of a waiting question. Tests: the default, another value and no limit, on a local and a remote chat; a change between
   two questions; and a change while offline.
6. When a request or question ends, the card shall show the outcome from the worker's record: allowed, denied by whom, or the answers used and their source (this app, another client, or
   chosen by Claude's engine at the deadline). When a turn stops, only cards that still wait shall become "cancelled"; outcomes already given shall stay. Each outcome shall appear once,
   also after a replay. A late answer shall be refused and shall not be shown as applied.
7. When a tab with a waiting request or question reconnects or opens again, also after an app restart, the card shall return, or its outcome.
8. When another client already answered, or the grant does not cover the request, the card shall show the fixed reason and shall not claim that the answer was applied.
9. When the machine is not connected, answers shall be unavailable with the reason. The app shall not hold an answer and send it later. An answer whose result was lost shall show "unknown"
   until the worker's record arrives.
10. When the user chooses "Always in session", the rule shall apply to that session on that machine only, with the same exceptions as a local rule
    (`sdk-permission-handler.ts:1663-1682`). A test shall show that the next use of the tool does not ask, that a second
    waiting request for the same tool is settled too, and that another session and an excluded tool still ask.
11. Tests for approvals and questions shall cover: an answer after a long wait, a question that expires, a duplicate answer, an answer during a disconnect, a late answer, a stopped turn,
    two clients that answer at once, and reopening the tab.
12. When a scheduled-job mutation or a gateway-routed MCP call waits for approval, the deadline shall be the finite one set in the app that started the turn, for local and remote chats.
    The default is 59 minutes 30 seconds. The setting shall offer only times that permit denial before the engine hook times out, and explain why unlimited waiting is unavailable.
    Tests: both hooks with the default and a shorter time, an earlier route deadline, and an MCP call outside the gateway.

### 6. Session list, resume and history
Requirement: as a desktop user, I want remote sessions in my normal session list, so that I can return to them.
1. When a machine is connected, the normal session list shall offer its sessions with title, machine, workspace, provider, age and state, including "running" and "waiting for you". They
   shall be distinguishable from local sessions without colour.
2. When a machine is slow or fails to answer, local sessions shall still load. The list shall name the machine that failed and offer a retry.
3. When a machine disconnects, its sessions shall show "Unknown", never "failed" or "ended".
4. When the user opens a remote session, wherever it was started, the tab shall show the full transcript that the worker returns, then live events, with no missing and no repeated item
   (858 requirements 4 and 5).
5. When the user opens a session of a provider that the worker cannot run, the transcript shall show if it is available. Sending shall be unavailable with the reason.

### 7. Watch-only
Requirement: as a user, I want to read a session that another process drives, without disturbing it.
1. When another process drives the session, the tab shall show the last saved state, the holder's name and "Watch only". Send, Stop, mode, model and answers shall be unavailable.
2. When the user presses Refresh, focuses the window or reloads the list, the app shall check again and the tab shall say what changed. No timer is required (858 design D17).
3. When a send loses the race for the session, the draft shall stay and the tab shall change to watch-only.
4. When the worker cannot check the lock, sending and answering shall be unavailable, and no holder shall be named.
5. Send shall be available only when all of these are true: the machine is connected and both versions support stage 1, the tab has caught up, the lock is checked and free, the worker can
   run the provider, no turn is running, no mode change is unconfirmed, and the model and effort are valid. Otherwise the first failed one shall be the reason. Tests: the lock is released
   on a session of an unsupported provider, the lock check fails while old requests are shown, and the connection returns during catch-up.

### 8. Offline, reconnecting and re-pair
Requirement: as a user on an unstable network, I want to know what is certain, so that I do not act on wrong state.

| State | The tab shows | The user can |
| --- | --- | --- |
| Reconnecting or offline | Machine state, time since last contact, next attempt, "This is the last known state; the session keeps running there" | Read, edit the draft, retry |
| Connected, catching up | "Catching up", then what was replayed | Read. Sending waits until it is caught up |
| Re-pair needed or identity changed | The reason and an action that opens pairing for that machine | Read, edit the draft |
| Older worker, or a version this app cannot talk to | The known versions and which side to update (requirement 9) | Read, edit the draft; Stop where 9.5 allows it |
| Machine removed | "This machine was removed from this app" | Read what is loaded, copy the draft, close |

1. When the connection drops, the tab shall show the row above and shall not mark the turn failed or stopped.
2. When the connection returns, the transcript shall equal the one of a client that never disconnected.
3. When a send or start has no confirmed result because the connection dropped or the call timed out, the tab shall keep the draft and say that the result is unknown. For a send, the app
   shall check the session after the reconnect. For a start, there may be no session ID to check (`wp/methods.ts:326-333`), so the tab shall stay "unknown" until 8.8 finds the start, offer
   the machine's session list, and offer "Start again" with a warning that a second session may start. It shall never guess by title and never start again by itself. Tests: disconnect
   after the worker accepted, then find the session in the list; a call that timed out; two identical prompts; and definite refusal.
4. When the user pairs again with the same machine, open tabs for it shall reconnect without a new session.
5. When a different worker answers at the same address, tabs shall not attach to it.
6. When the app restarts while the machine is offline, the tab shall stay with its machine, title and draft. It shall show a saved transcript marked as old, or say that none is available.
   It shall not show an empty conversation.
7. While a start is still waiting on a live connection, the tab shall say so and shall not offer "Start again". When success arrives late but before the time limit, the tab shall become
   that session. A reply after the time limit is dropped today (`wp/client/worker-client.ts:460-466`), so 8.3 applies. A test shall delay the success without a disconnect and expect one
   session and one tab.
8. When an updated worker has accepted a start, the app that sent it shall be able to find it, answer its requests and stop it, also before it has a session ID, after a lost reply and
   after a restart of the app. Today a request can arrive before the session ID, and a start that never gets one keeps its turn and cannot be stopped (`remote-sessions.ts:538-543`,
   `:561-566`, `:617-631`, `wr/session-driver.ts:388-404`, `:516`). If the worker cannot make a start reachable, it shall end it and record the failure. A missing reply alone shall count
   neither as a refusal nor as an end. A failed stop shall stay visible and can be tried again. When the start has ended, its waiting cards shall be cancelled, late answers refused, and
   its turn and lock freed once. This rule shall add no time limit to a request that someone can reach. Tests, with the limit of 2.10 set to 1: a request before the session ID; no
   session ID; a late one; a stop that fails and then works; and a new start after each. Repeat with a question that has no time limit.

### 9. Different Ptah versions
Facts: both sides speak protocol 1 only (`wp/version.ts`, `PROTOCOL_VERSION`). A 2.1.4 worker rejects unknown params, also in the first message (`wp/methods.ts:115-118`). Each side tells
the other its Ptah version there (`wp/methods.ts:37-41`, `:54-58`, `:120-125`). A 2.1.4 app closes the connection on an unknown event type (`wp/frames.ts:501-545`,
`wp/client/worker-client.ts:441-444`). Its events carry log numbers (`libs/backend/worker-host/src/lib/commands/remote-sessions.ts:385-393`), and it tries to replay when one is missing
(`mui/services/session-event-reducer.ts:17-36`).

| App | Worker | Result |
| --- | --- | --- |
| New | New | Everything in stage 1. Existing pairings work at once |
| New | 2.1.4 | Chat tab: list, open, read, live output and Stop. No start, continue or answers. The Machines tab drives it as today until its session screens are removed; then nothing in the app can start, continue or answer there |
| 2.1.4 | New | As today: pair, list, read, start, continue, Stop, allow and deny, at the level saved on the worker. Nothing from stage 1 |

The rows above limit every other requirement: on a 2.1.4 worker, only read and Stop work in chat, the session list and for background sessions. 9.4 and 9.5 say what is shown instead.

1. When a machine or this app is updated, every existing pairing shall keep working without a new pairing, a command or a setting. The update shall refuse no pairing or version that works
   today, and shall not change the level saved on the worker.
2. When a 2.1.4 app uses an updated worker, everything it can do today shall still work. The app that starts a turn decides its waiting rules, not the missing mode and not who watches later.
   Turns of a 2.1.4 app shall keep the behaviour of today: the saved level (3.13), the wait of 60 seconds or an earlier engine deadline for a permission answer, and 5 minutes for a
   question that it cannot show. An updated app that watches such a turn shall show the question read-only, with its outcome. A test shall send turns from a 2.1.4 app and an updated app on
   one live session.
3. When a client did not say that it understands something new, the worker shall send it only what a 2.1.4 app understands: replies, errors, events and their contents.
   - That client shall receive every item that a 2.1.4 app can show, once and in order, including "allowed" for an "Always in session" answer. It cannot show questions and mode changes.
   - The numbered log that it receives shall have no gap, live, on replay and after a worker restart, and shall not make it replay again and again or close the connection. When its saved
     position does not fit the log any more, it shall get a fresh start of the transcript.
   - Updated clients on the same session shall receive everything.
   - Tests with the real 2.1.4 client code, alone and beside an updated client: a question, a mode change, a partial replay across them, a full replay, an event during the replay, a worker
     restart, and a worker updated while the client has a saved position.
4. When the worker is confirmed as 2.1.4, Send and Start in a chat tab shall be unavailable with "Update Ptah on <machine>", how to update, and the version found. "Run on" shall show the
   same. The model, effort and mode controls shall be unavailable with the same reason, so that no choice is accepted and then ignored. Until the app has confirmed on this connection
   what the worker can do, Send and Start shall say "Checking <machine>". A test shall count zero start and continue calls from chat for a 2.1.4 worker and an unconfirmed one.
5. When a 2.1.4 worker's session is open in a chat tab, reading and Stop shall work. Stop acts on the session's current turn, and the tab shall say so. Requests shall be
   shown without answers and say that they can be answered in the Machines tab while it still has its session screens, and afterwards how to update. The tab shall say "Mode is set on
   <machine> and is not visible here" and shall not show a mode as fact.
6. When the app must work with both worker versions, it shall never send a 2.1.4 worker a parameter, method or event that it rejects.
7. When a connection returns, also after an update, the app shall check each action again without opening a new tab. Test: a worker updated while a tab is open; Send
   becomes available with no action by the user as soon as every condition of 7.5 is true, and not before.
8. When the update notes and the worker guide describe this version, they shall say that apps and workers can be updated in any order, that remote chat needs the new version on both, and
   that this app can only read and stop work on a 2.1.4 worker once the old session screens are gone.

### 10. The Machines tab manages machines only
Requirement: as a desktop user, I want one place for chats and one for machines.
1. When the runs that must come first have passed (see "Order" under Validation) and every "move" test passes, the old session screens shall be removed as the last change of stage 1. The
   Machines tab shall then offer add, pair, re-pair, check, change profile, turns at once (2.10), retry and remove, and shall contain no session composer or transcript.
2. When a machine is selected there, one action shall open a new normal chat with that machine selected.
3. When the old session UI is removed, no unused part of it shall remain, and every row of `parity-inventory.md` marked "move" shall have its test passing at the new location in the same
   pull request or an earlier one.
4. Until then, the old session screens shall keep working with both worker versions, at the level saved on the worker (3.13). With an updated worker, their requests
   follow 5.2 and 5.5. A question from such a turn shall raise the signal of 5.3 and be answerable in a chat tab, also when none is open yet. When one session is open in both places,
   closing one shall not stop the other from updating.

### 11. Model and effort
Requirement: as a desktop user, I want to choose the model that the machine offers, so that the session runs on the model I see, with the effort I see.
1. When the user selects a machine, the model control shall load the worker's own list and show loading, empty and error states with a retry. It shall not show this PC's list in their
   place.
2. When the user makes no choice, the worker's own default shall be used and named.
3. When a start, a continue or a resume names a model, the turn shall run on it or be refused before it is submitted, with the reason and the draft kept. Today a failed change is only
   logged and the turn runs on the previous model (`libs/backend/rpc-handlers/src/lib/chat/session/live-turn-settings.ts:20-53`).
4. When a turn runs, the tab shall show the model that the worker confirmed, not only the one selected.
5. When a model is not in the worker's list any more, the control shall say so and Send shall wait for a new choice.
6. When two sessions on one machine use different models or efforts, each shall keep its own, and the saved default model and effort of both computers shall not change. A test shall cover
   start, change while idle, resume after a worker restart, and a failed change.
7. When the user selects a model, the effort control shall offer only the efforts that the worker reports for it. When the user makes no choice, the worker's own effort shall be used and
   named. When the worker reports none for a model, the control shall say so.
8. When a turn names an effort, it shall run with it or be refused before it is submitted, with the reason and the draft kept. The tab shall show the effort that the worker confirmed. Today
   a failed change is only logged (`live-turn-settings.ts:40-53`).

### 12. Closing a tab, background sessions and quitting
What a local chat does today: closing a busy tab asks "Close Tab?" and then ends the session; closing an idle one ends it without a question
(`libs/frontend/chat-state/src/lib/tab-manager.service.ts:1530-1566`, `closed-tab-session-ender.service.ts:53-68`). Quitting the app ends local sessions without a question
(`apps/ptah-electron/src/activation/shutdown.ts:683-698`).

Requirement: as a desktop user, I want to decide if remote work stops or continues when I close its tab or the app, so that I keep full control of it.

Definitions. A session is **running** when a start is pending, a turn runs, a request or question waits, or background work is outstanding or sleeping. It is **idle** only when the worker
confirmed that there is none of this. **Work of this PC** is running work that was sent from a chat tab of this PC, in an open tab or left in the background, also before a restart of the
app. Work that another client sent is never work of this PC, even when its session is open here or found in the list.

1. When the user closes the tab of a session with running work of this PC and no choice is saved, the app shall ask, naming the session and the machine: "Stop the session", "Keep it
   running in the background" or "Cancel". The dialog shall offer "Remember my choice". Escape or dismissing it shall mean Cancel: the tab stays open, nothing stops and no choice is saved.
2. When a choice was remembered, closing shall follow it without a question and shall briefly say what happened and on which machine.
3. The app shall have a setting "When I close a running remote session" with "Ask every time" (default), "Stop it" and "Keep it running". It holds for all machines and only for closing a
   tab. "Remember my choice" shall set it, the dialog shall name where it can be changed, and a change shall apply from the next close.
4. When the session is idle, closing shall ask nothing about stopping. The session stays in the list and can be continued. An unsent draft shall be protected on every close, as in a local
   tab, and on every quit.
5. When the user chooses to stop, the worker shall stop only the work that the dialog named, with its background work. When that work has ended and another turn has started meanwhile, the
   new turn shall not be stopped. The tab shall close after the worker confirms that the named work has ended. If the stop fails, the tab shall stay, say that the session may still run,
   and offer "Try again" and "Keep it running". A remembered "Stop it" shall behave the same.
6. When a session continues in the background, its turn, mode and waiting requests shall not change. While the app is open and the machine connected, its requests and questions shall raise
   the attention signal (5.3), and its end or failure shall be signalled as for a local session that is not visible.
7. When background sessions exist, the normal session list shall show them as "running" or "waiting for you" with the number of requests. On an updated worker the user shall be able to
   open or stop each one from there, within the limits of requirement 7. Opening it shall show the full transcript, its mode and its waiting cards, ready to answer.
8. When the user quits the app with running work of this PC, a separate setting "When I quit with remote sessions running" shall apply: "Ask every time" (default), "Stop them" or "Keep
   them running". The choice for closing a tab shall never decide it. The question shall name the machines and the number of sessions, and offer stop, keep running or cancel, with "Remember
   my choice". Cancel shall leave the app open and stop nothing. The app shall settle this before it ends local sessions. 12.5 applies to each stop. The app shall report sessions that
   had already ended, were refused or are not confirmed, and offer to try again, stay open or quit anyway. With no running work of this PC, quitting shall ask nothing new.
9. When the machine is offline, the tab is catching up or a start has an unknown result, closing shall show the last known state, say that work may continue, and offer to leave it running
   or cancel. A remembered "Stop it" shall not close silently and shall not send a stop later. On quit such sessions shall be named as "may still run". A crash, a forced shutdown or a
   lost connection shall stop nothing.
10. When the app starts again, remote tabs that were open shall reconnect (2.9). Background sessions shall be found from the machine's own list, not only from what this app remembers,
    with their waiting requests under 12.7.
11. When the tab is watch-only or the running work belongs to another client, closing and quitting shall ask nothing and stop nothing, and the tab shall say that the work continues.
12. When the user removes a machine in the app, the app shall first name the running work of this PC there and offer stop, leave running or cancel. When the state is unknown, it shall say
    so. Removing the machine from this PC shall never need a connection.
13. Removing a machine shall end this app's use of its stored credential. Only a revocation that the worker confirmed establishes that the grant has ended. On revocation the worker
    shall end that token's access at once and report the remaining work to the operator. For a local-only removal, a skipped revocation or an unconfirmed result, the app shall warn that
    the worker grant may remain active, and keep the existing revocation guidance. Neither action alone shall stop admitted work or settle waiting requests. Tests: offline local-only
    removal, a lost revocation reply and a confirmed revocation, separately.
    The worker's local operator shall always be able to list every running or waiting start and turn, also one without a session ID or without any pairing left, and end it, which frees
    its turn. Paired clients shall see only sessions in their grant.
14. Tests: each choice, remembered and not, for closing and for quitting; Cancel; a dirty running tab; background work after the turn ended; another client's session; another turn that
    starts while the dialog is open; a failed stop; closing while offline; a waiting request answered later from the list; quitting with two machines where one stop fails; restart;
    removing a machine; revoking with and without another pairing that can see the session; and an operator stop, then a new start in the freed turn. Each test shall check the state on
    the worker, not only in the app.

## Validation
- Real pair from `context.md`: local-pc as controller and remote-pc (Ubuntu 26.04) as worker, "Remote / VPS" profile. Record the Ptah versions and the saved autopilot level of both before
  each run.
- Order: A1 on remote-pc before it is updated. Then update it and do runs B, C and E, and run D with the 2.1.4 client. Then remove the old screens. Then A2 against a separate worker that stays
  on 2.1.4, and a short repeat of run B on the final UI. remote-pc is never downgraded. Record versions, pairing and evidence for each run.
- Run A, new app with a 2.1.4 worker, in two parts. In both: "Run on" and an open chat tab show how to update, Send, Start and the mode, model and effort controls stay unavailable
  in chat, and read and Stop work there. A1, before the removal: the Machines tab still starts, continues and answers as today. A2, after the removal: the Machines tab has no session
  screens, and nothing in the app can start, continue or answer. The worker's session list shows no session started from chat.
- Run B, remote-pc updated, with its existing pairing and no command on it. Set the saved level of remote-pc and the default of local-pc to different values. Then: a new remote chat starts in
  local-pc's default; run each mode, Full Auto included; change the mode during a turn; choose a model and an effort; allow, "Always in session" and deny; answer a permission request
  after more than 60 seconds; answer a question and let one expire; change the question wait and the turns at once in the app; stop; disconnect during a turn and reconnect; restart the
  app; restart the worker and repeat a send; drive the session at remote-pc's keyboard and see watch-only. The saved level of remote-pc is unchanged at the end.
- Run C, isolation: one local and two remote tabs at once. Confirm on local-pc that no local session or file change came from the remote tabs, and no settings change except the default mode
  (3.3).
- Run D: a 2.1.4 app with its existing pairing against the updated worker does all that it does today (9.2), also while an updated app uses the same session (9.3). An automated test with
  the 2.1.4 client may replace a second machine.
- Run E, background: close a running tab with each choice, answer a waiting request later from the session list, quit with a running session, start the app and return to it. Another
  client's session stays running through all of it. Revoke the pairing during a turn and end that turn as remote-pc's operator.
- Building and installing test packages on both machines needs the user's request (CLAUDE.md).
- Electron only for visual checks, in both themes: "Run on", a running tab, an approval, a question, each mode, each state in requirement 8, watch-only, the close and quit dialogs, a full
  worker, a background session in the list, and "Update Ptah". Local checks stay scoped; pull-request CI is the full gate.

## Non-functional requirements
- Security: pairing authentication stays as it is, and the resource checks of 858 criterion 2.9 apply to every new method. A client shall not reach a workspace, session or request outside
  its grant. Tokens never reach the renderer (`rpc-machines.types.ts:4-8`).
- Compatibility: local chat behaves as before, with or without machines (858 criterion 3.7), except the new settings of 5.5 and 5.12, whose defaults keep today's times. Existing local chat
  tests pass unchanged unless a test names a new control. Versions follow requirement 9. VS Code, TUI and CLI still compile.
- Accessibility: keep keyboard access, linked reasons for disabled controls, and announcements of state changes.
- Documentation: the worker guide and its capability table describe modes, effort, waiting rules, questions, the turn limit and the first risk below (858 criterion 1.2).

### Limits that stay fixed
The user asked that a limit that stays can be changed in the app (`decisions.md` row 12). These cannot. Each is a technical protection or a rule that a local chat has too.

| Limit | Effect on the user | Why it stays |
| --- | --- | --- |
| 100 waiting requests of one start before its session ID is known (`remote-sessions.ts:57`, `:617-631`) | The next ones are denied at once. The tab shall say so | Protects memory for a moment that normally lasts seconds |
| 64 connections, and 64 requests at once per connection (`docs/worker.md:65`) | A further connection or request is refused, with a reason other than "full" (2.10) | Protects the worker from overload |
| 200,000 characters in a message (`wp/methods.ts`, `PromptSchema`) | The message is refused before it is sent; the draft stays | Protects the connection |
| The approval deadline of 5.12 cannot be switched off | A request is denied at the end of the time that the user set | A hook without an answer would let an allow rule run the tool (`cron-approval-gate.ts:23-28`) |
| 10 minutes for requests of CLI agents and 60 seconds for requests that no screen can show (`sdk-permission-handler.ts:187`, `:1396-1406`) | Same as in a local chat | Engine rules for local and remote; CLI agent controls are stage 4 |
| 60 seconds and 5 minutes for turns of a 2.1.4 app (9.2) | As today | Updating that app removes them |

## Stakeholders
- Desktop user: a remote chat that acts like a local one, with its waits and capacity under their control. Judged by validation runs B, C and E.
- User of a 2.1.4 app or machine: nothing stops at the update. Judged by 9.1 to 9.3 and runs A and D.
- Owner of the worker: knows what a pairing allows, can revoke it and can end any work. Judged by the worker guide, 12.13 and the first risk below.
- Person at the worker's keyboard: local work not disturbed. Judged by 3.3, 3.11 and requirement 7.

## Risks

| Risk | Likelihood | Impact | Mitigation and owner |
| --- | --- | --- | --- |
| Anyone who holds a valid pairing token can run ordinary tools in Full Auto on that machine, as the user that runs the worker, without approval for each one, even when the worker is saved at Ask. This follows from `decisions.md` rows 11 and 12 and is stated here for Gate 1 | MEDIUM | HIGH | The backend developer keeps authentication, grants and revocation working. The worker guide says this plainly, with `ptah-worker grants revoke` as the way to end access and 12.13 to end work |
| A chat path acts on this PC for a remote tab (many services call local RPCs directly) | HIGH | HIGH | The architect lists every local call reachable from a tab. The tester builds the test in 4.2 and 4.4 before controls are enabled |
| A turn runs in another mode than the chat shows, for example the mode of an earlier turn | MEDIUM | HIGH | The backend developer applies 3.5 to 3.10 and 3.13 on the worker. A logic reviewer checks them with direct calls |
| Work without a time limit cannot be reached: a forgotten background session, a start without a session ID, or a removed pairing. It holds one of the machine's turns | MEDIUM | MEDIUM | The frontend developer delivers 5.3, 12.6 and 12.7, and the backend developer 8.8 and 12.13, in the same batch as the unlimited wait |
| A new event reaches a 2.1.4 app and closes its connection | MEDIUM | HIGH | The tester adds the test of 9.3 before the first new event is sent |
| A stop on close or quit ends work that the user did not mean, such as another client's or a newer turn | MEDIUM | HIGH | The tester runs 12.14 for these cases before "Stop them" is enabled |
| Users update only one computer and think that remote chat is broken | HIGH | MEDIUM | The frontend developer delivers the text of 9.4 with the first remote tab. The documentation covers 9.8 |
| Two transcript pipelines render differently, so items go missing | MEDIUM | MEDIUM | The tester replays one recorded log through both and compares them before removal |

How the first risk compares with today:
- Today a token holder can start and continue sessions in the workspaces of its grant, and the worker's saved level decides if tools ask (`docs/worker.md:63`). At saved Full Auto,
  ordinary tools already run without asking.
- Today the same token can also allow or deny waiting permission requests in its grant, its own and those of another client (`remote-sessions.ts:568-583`, `wr/worker-authorizer.ts:21-34`,
  `wr/pending-permissions.ts:174-193`). It cannot answer questions, and it cannot allow a tool that was refused without a request.
- New: the holder can choose Full Auto even when the worker is saved at Ask, so ordinary tools run without one approval each. Scheduled-job changes, questions and leaving plan mode are
  still asked (`sdk-permission-handler.ts:830-849`, `:900-944`), and the holder can answer them.
- New: the holder can change how many turns the machine runs at once, for everyone who uses it (2.10).
- The grant limits which sessions and workspaces a client reaches, not what a tool can do as that user. Tokens do not expire until revoked (`docs/worker.md`, "Pairing and tokens").
  Revoking closes the token's connections (`serve.ts:286-292`); it does not stop work that already runs.

## Decisions
All are reversible before release. The evidence is in brackets.

| # | Decision | Rejected option |
| --- | --- | --- |
| D1 | Model and effort lists come from the worker [each worker has its own logins, `libs/backend/worker-host/docs/worker.md:7`] | Show this PC's models |
| D2 | Questions and effort are in stage 1. Effort needs more than the model path: the model list has no supported efforts (`libs/shared/src/lib/types/rpc/rpc-config.types.ts:106-119`), a failed change is only logged (`live-turn-settings.ts:40-53`), and turn events report no effort (`libs/shared/src/lib/types/execution/stream.ts:228-244`) [the user expects the same work as here] | Ignore the user's effort |
| D3 | No queue in stage 1 [today "nothing is queued or retried", `mui/components/remote-composer/remote-composer.component.ts:203`; the draft stays, so nothing is lost] | A queue on the controller only, which a closed app would lose |
| D4 | The user decides if closing a tab or quitting stops work, with two separate settings, and only for work of this PC (requirement 12) [`decisions.md` rows 14 and 16] | One setting for both, or stopping every session in the list |
| D5 | No time limit for permission requests [local chats have none, `sdk-permission-handler.ts:1376-1378`]. This replaces 858 decision 27 for turns of an updated app | The 60 second denial |
| D6 | Driving from chat needs the new version on both computers [`context.md`; `decisions.md` row 13; a 2.1.4 worker accepts no mode, model or effort] | Accept a choice and ignore it |
| D7 | No enforced ceiling [`decisions.md` rows 11 and 12] | A limit per pairing |
| D8 | All local modes are offered, Plan Mode included [`decisions.md` row 11] | Plan Mode later |
| D9 | A mode that the user chose applies at once and, once confirmed, is saved as this PC's default; events never save it (3.3, 3.7 to 3.10) [`config-rpc.handlers.ts:455-468`] | From the next message only, or for one tab only |
| D10 | One question wait setting for local and remote chats, default 5 minutes (5.5) [local waits 5 minutes too; `decisions.md` row 12 asks that a limit is changeable] | A fixed wait, or a remote setting only |
| D11 | A crash or lost connection leaves remote work running (12.9) [as in 858 today] | Stop when the app disappears |
| D12 | Any paired PC may change the number of turns at once for the whole machine (2.10) [`decisions.md` row 16] | Only the worker's operator |
| D13 | The limits in "Limits that stay fixed" have no setting [`decisions.md` row 16] | A setting for each |

## Open questions
None.

Open point, not a decision: chat could also drive a 2.1.4 worker as the old Machines tab screens do today. Start, continue, allow and deny would work, with the mode, model and effort
controls locked and "Uses the mode saved on <machine>" shown. Nothing chosen would be ignored. Limits that stay: requests are denied after 60 seconds and questions are not shown.
It would lift the stated effect of the approved removals (removal 7). Recommended: leave it out unless remote-pc or another machine must stay on 2.1.4 after the removals.

## Handoff
- Next phase: Gate 1 again, because the user did not approve the earlier version as written (`decisions.md` row 10), then design with `ui-ux-designer`.
- Why: the place of "Run on", the session list, the close dialog and the tab states are visual questions, and `context.md` sets a prototype before architecture.
- For the architect: complete the list of local calls behind a chat tab; choose how both sides learn what the other understands (a 2.1.4 worker rejects an extra key in the first message);
  choose how a 2.1.4 client gets a log without gaps; and choose how a mode change, a waiting request and a confirmed stop reach sessions that have no open tab.
