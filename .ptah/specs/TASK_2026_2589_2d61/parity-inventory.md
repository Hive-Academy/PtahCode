# Parity Inventory - TASK_2026_2589_2d61

Surface replaced: the session part of the Machines tab in Electron (`libs/frontend/machines-ui`). Machine management stays.

Paths are under `libs/frontend/machines-ui/src/lib` unless they start with another root. Short names:
`view` = `components/remote-session-view/remote-session-view.component.ts`,
`pane` = `components/remote-session-view/remote-session-pane.component.ts`,
`transcript` = `components/remote-session-view/remote-transcript.component.ts`,
`composer` = `components/remote-composer/remote-composer.component.ts`,
`approval` = `components/remote-approval-block/remote-approval-block.component.ts`,
`list` = `components/remote-session-list/remote-session-list.component.ts`,
`copy` = `utils/remote-session-copy.ts`, `store` = `services/machines-store.ts`,
`reducer` = `services/session-event-reducer.ts`.

"Test" names the existing test that proves the behaviour today. For every "move" row, an equal test must pass at the new
location before the old one is removed. "R" numbers are requirements in `task-description.md`.

## Sessions: list and start

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Load workspaces and sessions when the machine connects | `list:361-370`, `:472` | `machines:workspaces`, `machines:sessions` | move | Normal session list (R6.1) | `remote-session-list.component.spec.ts:98` |
| Flat rows: title, provider, age, state | `list:344`, `:272` | `machines:sessions` | move | Normal session list (R6.1) | `remote-session-list.component.spec.ts:98` |
| Holder label and "watch only" in the row name | `list:286`, `:389` | `machines:sessions` (`driver`) | move | Normal session list, tab (R7.1) | `remote-session-list.component.spec.ts:121` |
| "Unknown" when not connected, never failed | `copy:57-70` | `machines:state` push | move | Normal session list (R6.3) | `remote-session-list.component.spec.ts:153` |
| Refresh the list | `list:89` | `machines:workspaces`, `machines:sessions` | move | Normal session list (R7.2) | `remote-session-list.component.spec.ts:98`; a new test for the button |
| Load error with Try again | `list:208` | same | move | Normal session list (R6.2) | `remote-session-list.component.spec.ts:172` |
| "No registered workspaces" and "No sessions yet" | `list:224`, `:236` | same | move | New-chat screen (R1.4), session list | New test |
| Choose a workspace for a new session | `list:135` | `machines:workspaces` | move | New-chat screen (R1.4) | `remote-session-list.component.spec.ts:187` |
| Start with a first message, then open it | `list:436` | `machines:session.start` | move | New-chat screen (R1.5) | `remote-session-list.component.spec.ts:187` |
| A state push keeps the typed first message | `list:361-370` | `machines:state` push | move | New-chat screen (R1.6) | `remote-session-list.component.spec.ts:217` |
| Start failure reason; the text stays | `list:436-470` | `machines:session.start` | move | New-chat screen (R1.6) | New test |

## Sessions: open, read and drive

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Attach on open, detach on leave, session keeps running | `view:442-450`, `store:1680`, `store:1700` | `machines:session.attach`, `machines:session.detach` | move | Chat tab; the user chooses to stop or continue (R12) | `remote-session-view.component.spec.ts:152`; `machines-store.spec.ts:464` |
| Title, machine name, workspace path | `view:100-119` | `machines:sessions` | move | Chat tab (R1.7, R2.2) | `remote-session-view.component.spec.ts:159` |
| Full saved transcript | `pane:67-89` | `machines:session.attach` | move | Chat transcript (R6.4) | `remote-session-pane.component.spec.ts:85`; `remote-transcript.spec.ts:66` |
| Live text and thinking | `utils/remote-transcript.ts:92-108` | `machines:event` push | move | Chat transcript (R2.1) | `remote-transcript.spec.ts:66`, `:103` |
| Tool call header, input, output, failed state | `transcript:129-150` | `machines:event` push | move | Chat transcript (R2.1) | `remote-transcript.spec.ts:92`, `:153`; `remote-session-view.component.spec.ts:426` |
| Expand and collapse a tool or agent row | `transcript:136-139` | none | move | Chat transcript (R2.1, R4.2) | New test |
| Empty text per state: no messages, nothing saved, could not open, history unavailable | `pane:179-188` | `machines:session.attach` | move | Chat transcript (R7.4, R8.6) | New test for each text |
| Agent rows | `transcript:151-160` | `machines:event` push | move | Chat transcript (R2.1) | New test |
| "Claude on <machine>" author label | `transcript:91` | none | move | Chat transcript (R2.1) | `remote-session-view.component.spec.ts:159` |
| Send, Enter to send, Shift+Enter for a new line | `composer:145`, `:172` | `machines:session.continue` | move | Chat composer (R2.3) | `remote-composer.component.spec.ts:96` |
| No send during a turn; the input stays usable | `composer:115`, `:145` | `machines:event` push | move | Chat composer (R2.4) | `remote-session-view.component.spec.ts:175` |
| A refused send keeps the draft and says why | `composer:203` | `machines:session.continue` | move | Chat composer (R2.4) | `remote-composer.component.spec.ts:77`, `:109` |
| Reason when sending is unavailable | `composer:130` | none | move | Chat composer (R4.1, R8) | `remote-composer.component.spec.ts:121`, `:135` |
| Stop, and an error when it fails | `view:173-187`, `:530` | `machines:session.stop` | move | Chat stop button (R2.5) | `machines-store.spec.ts:423`; `remote-session-view.component.spec.ts:526` |
| Remote file path never opens here | `view:498` | none | move | Chat file links (R4.2) | `remote-session-view.component.spec.ts:396` |
| Remote web link does not open; its target is shown | `view:506` | none | move | Chat transcript (R2.12) | `remote-session-view.component.spec.ts:472` |
| Raw HTML and hidden characters made harmless | `utils/remote-markdown.ts`, `utils/display-text.ts` | none | move | Chat transcript, list, cards (R2.12) | `remote-session-view.component.spec.ts:498`; `remote-markdown.spec.ts:12`; `session-event-reducer.spec.ts:301-349` |
| Screen reader announcements | `view:95`, `:462`, `:522` | none | move | Chat tab | New test |

## Approvals

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Allow once and Deny, with tool and machine name | `approval:192`, `pane:215` | `machines:permission.respond` | move | Normal request card (R5.1) | `remote-approval-block.component.spec.ts:82`, `:125` |
| Full arguments, never cut, never HTML | `approval:281` | none | move | Normal request card (R5.1) | `remote-approval-block.component.spec.ts:101`, `:114` |
| Copy arguments | `approval:123`, `:349` | clipboard | move | Normal request card | New test |
| Countdown when there is a deadline, then the outcome from the worker's record | `approval:254` | `machines:event` push | move | Normal request card (R5.2, R5.6) | `remote-approval-block.component.spec.ts:134`; `remote-session-view.component.spec.ts:341` |
| "Not permitted" text that reveals nothing | `approval:264`, `copy:44` | `machines:permission.respond` error | move | Normal request card (R5.8) | `remote-approval-block.component.spec.ts:216` |
| Read-only request in watch-only and cached views | `approval:151`, `:157` | none | move | Normal request card (R7.1, R7.4) | `remote-approval-block.component.spec.ts:241`, `:258` |
| No answer while offline, with the reason | `approval:268` | none | move | Normal request card (R5.9) | `remote-approval-block.component.spec.ts:233` |
| Late answer never changes another session | `pane:215-250` | `machines:permission.respond` | move | Chat tab (R2.8) | `remote-session-pane.component.spec.ts:169`, `:218` |
| "Approvals waiting" on the machine page | `components/machines-view/machine-approvals.component.ts` | `machines:permission.respond` | move | Chat attention signal with the count and access to every waiting request, tab and session list (R5.3, R12.7) | `machines-view.component.spec.ts:334`, `:366`, `:422` |
| Approval count on the Machines tab and page header | `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:364`, `:811`; `components/machines-view/machines-page-header.component.ts:37` | none | move | Chat attention signal (R5.3) | `electron-shell.machines-tab.spec.ts:174`, `:192` |

## Connection, replay and watch-only

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Replay after a gap, no duplicates | `reducer:17-32`, `store:1920` | `machines:session.replay` | move | Chat tab (R8.2) | `machines-store.spec.ts:135`, `:160`; `session-event-reducer.spec.ts:64`, `:74` |
| Reattach a session that was open while offline | `store:1843-1899` | `machines:session.attach` | move | Chat tab (R8.2) | `machines-store.spec.ts:176` |
| New log epoch resets the transcript | `reducer:25-26` | `machines:session.replay` | move | Chat tab (R8.2) | `machines-store.spec.ts:262` |
| "Last known state" while not connected | `view:244-253` | `machines:state` push | move | Chat tab (R8) | `remote-session-view.component.spec.ts:351` |
| "Catching up" marker and replay summary | `components/reconnect-banner/` | none | move | Chat tab (R8) | `reconnect-banner.component.spec.ts:47-113` |
| "Fetching missing events" gap marker, and dismissing the replay summary | `view`, `components/reconnect-banner/` | `machines:session.replay` | move | Chat tab (R8) | `remote-session-view.component.spec.ts:364-394` |
| Snapshot label and "Saved up to" line | `view:398`, `pane:169` | `machines:session.attach` (snapshot) | move | Chat tab (R7.1) | `remote-session-view.component.spec.ts:201` |
| Watch-only banner with the holder | `copy:109` | `machines:session.attach` (`drivenBy`) | move | Chat tab (R7.1) | `remote-session-view.component.spec.ts:201` |
| Holder not responding: release command | `copy:36`, `:109` | none | move | Chat tab (R7.1) | `remote-session-view.component.spec.ts:235` |
| Lock cannot be checked: no holder named | `copy:167` | `DRIVER_LOCK_UNAVAILABLE` | move | Chat tab (R7.4) | `remote-session-view.component.spec.ts:245`, `:277` |
| Check again on Refresh and window focus | `view:516`, `:521` | `machines:session.attach` | move | Chat tab (R7.2) | `remote-session-view.component.spec.ts:293` |
| Lost race for the session shows the holder | `store:1961` | `SESSION_DRIVEN_ELSEWHERE` | move | Chat tab (R7.3) | `machines-store.spec.ts:380` |

## Machine management

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Machine list, search, selection, narrow layout | `components/machine-list/`, `components/machines-view/machines-view.component.ts` | `machines:list` | keep | Machines tab | `machines-view.component.spec.ts:320`, `:446`, `:470` |
| Add, pair, re-pair | `components/add-machine-pane/` | `machines:draft.*`, `machines:pair`, `machines:pairViaSsh` | keep | Machines tab; also reached from a chat tab (R8) | `add-machine-pane.component.spec.ts` |
| Offline, re-pair and version banners, Retry | `utils/machine-banners.ts:21-86` | `machines:state` push, `machines:retry` | keep | Machines tab; the same facts also show in a chat tab (R8) | `machines-view.component.spec.ts:481`, `:523`, `:601` |
| Readiness check | `components/readiness-panel/` | `machines:readiness` | keep | Machines tab | `readiness-panel.component.spec.ts` |
| Security profile, host key, tunnel key, storage | `components/machines-view/machine-security.component.ts` | `machines:profile.apply` and related | keep | Machines tab; the ceiling label says that it is not a limit (R3.12) | `machine-security.component.spec.ts` |
| Remove a machine | `components/machines-view/machine-overview.component.ts:239-304` | `machines:remove` | keep | Machines tab; open chat tabs show it (R8) | `machines-view.component.spec.ts:620`, `:637` |
| Remove on this PC only, and the notice after the last machine is gone | `components/machines-view/machines-view.component.ts:100-105` | `machines:remove` | keep | Machines tab | `machines-view.component.spec.ts:766` |
| Retry tunnel cleanup, still reachable with no machine left | `components/machines-view/machines-view.component.ts:105-122` | orphan cleanup (`rpc-machines.types.ts:481-483`) | keep | Machines tab | `machines-view.component.spec.ts:903` |
| Recovery after a failed pairing, on the right row only | `components/machines-view/` | `machines:pair`, `machines:pairViaSsh` | keep | Machines tab | `machines-view.component.spec.ts:798` |
| Fix, and Change profile | `components/machines-view/` | `machines:profile.apply` | keep | Machines tab | `machines-view.component.spec.ts:836` |
| Finish later for a machine with setup left | `components/machines-view/` | none | keep | Machines tab | `machines-view.component.spec.ts:863` |
| Machines tab without a local folder | `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:258` | none | keep | Machines tab; remote chat also works without a folder (R1.8) | `electron-shell.machines-tab.spec.ts:200-255` |

## Behaviour at the update and after the removals

| Capability | Where today (file:line) | Backing RPC / API | Decision | New location | Test that proves it |
| --- | --- | --- | --- | --- | --- |
| Remote start and continue on an existing pairing | `list:436`, `composer:145` | `machines:session.start`, `machines:session.continue` | keep | Works at once after the update, with no command (R9.1). Also in the old screens until they are removed | Run B with the existing pairing; R9.7 test |
| Machines tab turns run at the machine's saved level | `libs/backend/worker-host/docs/worker.md:63` | same | keep | Old screens while they exist (R3.13, R10.4). A chat tab names its own mode (R3.4) | New test: saved level at Plan, Ask, Auto-edit and Full Auto |
| A 2.1.4 app reads and drives sessions on the worker | `libs/backend/worker-runtime/src/lib/connection.ts:272-289` accepts it today | all `machines:session.*` | keep | Same, on an updated worker (R9.2, R9.3) | New test with the 2.1.4 client; run D |
| Unanswered permission request is denied after 60 seconds | `libs/backend/worker-runtime/src/lib/pending-permissions.ts:30` | `permission:request` | keep for turns of a 2.1.4 app (R9.2); change proposed for an updated app (change 1 below) | Waits like a local chat (R5.2) | New test: allow after more than 60 seconds |
| Leaving a session or quitting the app never stops it, and never asks | `libs/frontend/machines-ui/src/lib/services/machines-store.ts:1680-1711` | `machines:session.detach` | keep as "Keep it running"; change proposed (changes 2 and 3 below) | Chat tab and app quit (R12) | New tests of R12.14; run E |
| Start, continue and answers on a 2.1.4 worker | `list:436`, `composer:145`, `approval:192` | `machines:session.start`, `machines:session.continue`, `machines:permission.respond` | remove (approved, removal 7) | None after removals 1 to 3, until the worker is updated; read and Stop stay (R9.4, R9.5) | Run A2; new test that counts zero calls |

## Approved Removals

The user approved these on 2026-12-23 (`decisions.md` row 13), as the last step after the remote-pc tests (order in R10.1). Until then the old
screens stay (R10.4). The numbers are those of the earlier revisions. Numbers 4, 5 and 6 are gone: the user rejected them
(`decisions.md` row 12), and their capabilities are "keep" above.

1. **Session list and "New session" form in the Machines tab** (`list`). Reason: two lists and two start forms for the
   same sessions. One action, "New chat on this machine", replaces it (R10.2).
2. **Session view, transcript, composer and approval block in the Machines tab** (`view`, `pane`, `transcript`,
   `composer`, `approval`). Reason: this is the old chat that the user asked to leave.
3. **"Approvals waiting" cards and the approval counts on the Machines tab** (last two rows of "Approvals"). Reason:
   approvals belong to a chat tab, the session list and the normal attention signal.
7. **Start, continue and answers on a 2.1.4 worker, once removals 1 to 3 are done.** This is the effect stated in the
   question that the user approved. Reason: such a worker accepts no mode, model or effort, so chat does not drive it.
   Reading and Stop stay in chat.

## Proposed Removals

No further capability is removed. These changes of behaviour are for Gate 1. They are separate from removals 1 to 3 and 7:

1. **Ordinary chat permission requests lose the worker's automatic 60-second denial when both sides are updated**, including
   sends from transitional Machines screens. Such requests hold a turn until answered or stopped (R5.2, R8.8, R12.13). The
   engine exceptions in R5 and the legacy behavior in R9 remain.
2. **Closing a running remote chat asks, and can stop the work.** Today leaving a session only detaches. Reason: `decisions.md`
   row 14. "Keep it running" is today's behaviour (R12.1 to R12.5).
3. **Quitting the app with running remote work asks, and can stop several sessions.** It has its own setting, so a choice for
   tabs never stops work on quit (R12.8). Only work sent from this PC's chat tabs can be stopped.
