# Independent requirements review, round 3

Reviewed-Run: subagent:aaf392237a1e01c90

**REVISE** — 0 Blocking, 5 Serious, 5 Moderate, 1 Minor.

Stage 1 is a coherent feature boundary for Electron and Claude. Keep the live mode, effort, approval, question, background and recovery paths together. The remaining serious issues concern unreachable work, who can stop it, what mode actually runs, and the scope of user control. This is a source review of the worktree. No packaged version or real pair was exercised.

## Binding answers and source checks

- `decisions.md:14-18` supersedes row 6. I found no remaining enforced ceiling, forced Ask on upgrade, pairing refusal or command required per pairing. R3.12 describes inert metadata. R3.6 rejects an impossible selection, R3.13 preserves old senders, and R9.4–5 implements the approved old-worker exception. The browser restriction is separate. Keep removals 1–3 and their stated effect 7 exactly as approved (`parity-inventory.md:116-130`). No other numbered removal is marked approved.
- **Yes on local persistence.** `config-rpc.handlers.ts:162-173` selects the saved level when enabled and Ask otherwise. `session-query-executor.service.ts:1856-1866` gives an explicit session level precedence. `autopilot-state.service.ts:148-157,266-308` distinguishes live state from the default. `config-rpc.handlers.ts:452-466,493-506` and `config-runtime-controls.spec.ts:226-240,259-265` confirm that a local toggle updates the target and saves both settings globally. Extending that write to a remote tab is a reasonable **proposal** in `revise-round-3.md:44-45`. Row 11 explicitly specifies the starting mode. It does not independently authorize every remote event to write the local default.
- **The timers are real with qualifications.** `sdk-permission-handler.ts:1378-1406,1459-1464` leaves an ordinary attended UUID chat prompt unbounded. CLI agents, unattended and unroutable prompts have distinct rules. `ask-user-question.service.ts:29,74-80,196-226,255-262` sets five minutes despite advertising zero and uses the first option label for each question. Failed delivery can resolve sooner (`:107-132`). The worker adapter reports delivery (`serve.ts:142-145`, `cli-webview-manager-adapter.ts:100-108`) but the capture list omits questions (`wp/frames.ts:58-70`, `wr/event-capture.ts:22-26`). `wr/pending-permissions.ts:30,45-55` uses the earlier of 60 seconds and an engine deadline.
- **Four is the default.** `worker.md:36`, `worker-host/src/lib/dispatch.ts:158-164` and `wr/session-driver.ts:494-497` confirm a startup option from 1 to 1024 and a worker-wide count of turns **plus admissions**. The security comparison and version matrix need the qualifications below.

Paths use the abbreviations in `task-description.md:3-4`. Backend filenames follow the paths cited there, with `remote-sessions.ts` and `serve.ts` under `libs/backend/worker-host/src/lib/commands`.

## Serious

### 1. An unlimited wait can be invisible and impossible to stop

`task-description.md:219-228,273-283,359-368,413` assumes every occupied slot can be found in the session list. A request can arrive before the session ID. `remote-sessions.ts:538-543,617-631` holds it and `wr/pending-permissions.ts:117-128,214-220` currently supplies a deadline even without a log. After ID resolution times out, `wr/session-driver.ts:388-404,516,570-575` retains the admission. Stop checks registered turns only (`remote-sessions.ts:561-566`, `wr/session-driver.ts:182-205`). Removing the timer alone can leave all four slots occupied with no reachable card. Raising the limit does not recover those slots.

**Append to R8.3 and replace the mitigation at line 413 with a reference to this criterion.**

> Every admitted start on an updated worker shall be recoverable by its initiating app before a session ID exists, including after lost replies and restart. Bind pending prompts to that start and expose their answers and Stop, or terminate an unrouteable start with a recorded failure. A missing reply alone shall never count as refusal or termination. Keep a failed abort visible and retryable. On confirmed termination cancel outstanding prompts, reject late answers and release the admission, turn slot and lock exactly once. Test with capacity one, a prompt before ID resolution, no ID, a late ID, a refused abort then successful Stop, and a subsequent successful start. Repeat with a question set to no limit. No reachable prompt shall acquire a timeout from this recovery rule.

### 2. Quit can stop unrelated work and close can misclassify background work

`task-description.md:121,252-258,349-369` includes background work in “running” but calls any session without a running turn idle. The worker list includes other clients' sessions. A remembered Stop on quit could stop those as well. R12.11 only addresses tab close. Today Stop takes just a session ID (`wp/methods.ts:339-342`) and acts on the current turn (`remote-sessions.ts:561-566`). A replacement turn can start while a dialog is open. `tab-manager.service.ts:1543-1557` already distinguishes dirty, resuming, sleeping and background states.

**Replace R12's definition, R12.4 and R12.8–9.**

> Treat a pending start, active turn, waiting prompt, sleeping or outstanding background work as running. Idle requires confirmed absence of all such work. Closing an idle tab leaves its session resumable. Protect unsent drafts on every close and quit path. Cancel and Escape never save a preference.
>
> Apply the quit preference once to the distinct running work this app is controlling in tabs or has left running in the background. Rediscovery alone never selects another client's work for Stop. Exclude watch-only sessions. Show the affected machines and count when asking. Cancel leaves the app open without issuing stops. Finish this choice before local teardown. On updated workers bind Stop to the selected work, including its background work. Never stop a successor turn. Report already ended, changed, refused and unconfirmed outcomes separately. For 2.1.4 disclose that Stop targets the session's current turn. Offer retry, stay open or quit anyway after partial failure.
>
> While offline, catching up or awaiting an unknown start result, show last known state and possible continued work. Allow leaving it running or cancelling. A saved Stop cannot silently close or queue a later stop. A crash, connection loss or forced shutdown sends no implicit stop. Reconcile on return. Test another client's session, work remaining after turn end, a replacement turn during the dialog, a dirty running tab and partial quit failure.

### 3. A lost mode acknowledgement leaves the next tool's policy ambiguous

`task-description.md:156-169,179-181,440` allows an earlier confirmed mode to look current after a lost reply. It leaves concurrent changes, pending cards and the timing of local persistence unspecified. Omitting the local target selects the first active local session. Explicit null selects none (`config-rpc.handlers.ts:589-595`). Agent planning is a separate signal (`autopilot-state.service.ts:328-345`, `sdk-permission-handler.ts:876-883`). A live permission decision reads the session level at decision time (`sdk-permission-handler.ts:929-944`).

**Replace R3.3 and R3.7–10 and point D9 to this text.**

> An explicit user selection in this PC's remote tab shall also set this PC's default for future chats. Tell the user this includes new local chats, including Full Auto. For a draft save the selection directly. For a live session save only after worker confirmation. Use a default-only write with no live local target (explicit null on today's RPC). Never change the worker default. Report a failed default save separately from the confirmed remote mode. Opening, replaying, receiving another client's selection and agent plan transitions never write this PC's default.
>
> Serialize changes and turn admission per session. The worker shall order and identify confirmed changes. Each new tool decision, including edits, uses the latest applicable confirmed mode. Already started tools continue and pending cards retain their answer rules. Show pending, refused and unknown changes distinctly. On a lost reply label the prior mode “last confirmed”, resynchronize before further mode-dependent sends and ignore stale replies. A late confirmation shall never overwrite a newer local choice. Show agent planning separately from the selected level on every connected updated tab. Reopen a live session at worker state and otherwise use R3.2. Every new or resumed turn uses its named mode, subject to R3.13. Test both directions between Ask and Full Auto with a pending card, competing controllers, plan entry and exit, lost acknowledgement and a live local session with the same ID.

### 4. Removing the last controller can strand a waiting turn

`task-description.md:219-224,267-269,367-368,410-413` provides no recovery when the last eligible grant disappears. `serve.ts:286-291,315` closes token connections. It establishes no turn cancellation. `wr/worker-authorizer.ts:21-34` requires an eligible grant. A machine removed only on this PC also disappears from the list (`parity-inventory.md:98-100`). A still-running Full Auto turn and an unanswerable prompt are distinct outcomes.

**Append to R12.10.**

> Before removing a machine in the app, identify controlled work and offer Stop, leave running or cancel, including a warning when state is unknown. Never require a working connection for local removal. Revocation shall end the token's access immediately. Disconnect alone shall never deny a prompt. Keep every occupied slot discoverable and stoppable by the worker owner in the app, including after the last eligible controller is removed or revoked. Show only authorized work to paired clients. Test removal, revocation with and without another eligible grant, re-pair, owner Stop and reuse of the freed slot.

### 5. Fixed limits and authority over a shared worker are unresolved

`decisions.md:16` requires retained limits to be changeable in the app. `revise-round-3.md:59-60` declares exceptions absent from that answer. The draft promises every limit is controllable (`task-description.md:128-130,219-222,401`). The held-request cap of 100 also causes immediate denial (`remote-sessions.ts:56-57,617-631`). The scheduled-job hook has 3600 seconds but denies 30 seconds earlier (`cron-approval-gate.ts:22-28,74`). A workspace grant has no machine administration field (`wp/methods.ts:45-49`). R2.10 silently leaves open who can change capacity for everyone. `WORKER_BUSY` also means shutdown or connection pressure (`wr/session-driver.ts:494-497`, `wr/connection.ts:215-228`).

**Replace R2.10 and the claim at line 401.**

> Show effective worker capacity, occupied slots including admissions, and a distinct capacity refusal with the draft preserved. Keep Stop and answers usable at capacity. Let the worker owner change and persist capacity in the app without a command. Define explicitly at Gate 1 whether every paired controller may also change this machine-wide setting. Show other controllers the effective value. A saved value supersedes the startup default across restarts. Lowering it admits no more work until usage falls below it and stops nothing.
>
> Inventory retained limits in the plan. User-facing limits on updated versions shall be adjustable in the app. Include pending-start prompt capacity and scheduled-job approval deadlines. Identify fixed protocol and engine bounds separately, including 64 connections, 64 requests per connection, 200,000 prompt characters and the hook deadline. Any proposed fixed exceptions to row 12 require explicit Gate 1 disposition. Preserve legacy client behavior under R9.2. Test each effective limit and distinguish capacity from shutdown and transport overload.

## Moderate

### 6. Legacy replay needs a definition of completeness and a stable cursor

`task-description.md:285-314,454-455` is feasible in both directions. The v1 hello has strict outer request keys and an extensible result (`wp/methods.ts:115-125`). A new worker can advertise support before a new client opts in. The old parser rejects unknown record types and invalid payloads (`wp/frames.ts:510-534`, `wp/client/worker-client.ts:441-444`). Even an existing answer record accepts only allow or deny (`wp/frames.ts:306-311`). Filtering numbered records creates holes. Renumbering only live events breaks replay (`remote-sessions.ts:385-393`, `wp/methods.ts:165-177`, `mui/services/session-event-reducer.ts:22-36`). The old app cannot show a “complete transcript” including new question cards.

**Replace R9.3.**

> Begin each connection with a 2.1.4-compatible protocol 1 hello. Until worker support is confirmed send only legacy requests. Until client opt-in send only legacy-compatible responses, errors, control frames, events and payloads. Preserve every legacy-visible transcript item exactly once in order, including the allow outcome of Always in session. Updated clients also recover questions, mode changes and detailed outcomes. Within each view and epoch, live sequence numbers, attach bounds, replay cursors and baselines shall describe the same contiguous history across reconnect and worker restart. Reset incompatible cursors with a fresh baseline. Test the actual 2.1.4 parser and reducer beside an updated client, including incremental replay across new-only records, full replay, a concurrent append, an epoch change, an upgrade with a saved cursor and no repeated replay or close.

### 7. Legacy and transition screens have contradictory action and wait rules

`task-description.md:152-153,172-174,217-228,252-258,294-312,323-324,361-362` promises answerable cards, visible modes and Stop for every background session. A new app on an old worker has none of the first two. An immutable old app cannot gain the R3.13 label. Both a 2.1.4 app and transitional Machines screens omit mode, yet R10.4 needs different timers. A 2.1.4 sender's hidden question may also be visible to an updated observer. `wp/methods.ts:326-345` and `wp/frames.ts:58-70` confirm the old shapes.

**Insert before R9.1 and replace the unconditional last sentence of R9.7.**

> R9 limits all generic chat, list and background actions. Apply R7, grant, connection and catch-up restrictions even to Stop, effort, mode and answers. Re-evaluate after reconnect. Enable Send only when all R7.5 conditions hold. On a 2.1.4 worker keep chat read and Stop only. Before removal direct answers to Machines, afterwards show the update instruction. Never promise an unknown mode or an answer action. Only transitional screens shipped in the updated app gain the R3.13 label.
>
> Determine wait policy from the initiating app at admission, independently of omitted mode and later viewers. A 2.1.4 sender retains the earlier of 60 seconds and an engine deadline, and automatic question resolution after five minutes. Updated observers show those questions read-only with the outcome. Transitional Machines turns on an updated worker use its saved mode and R5.2 and R5.5, with questions reachable through chat even when no chat tab is open. Test both senders on one live session before removal.

### 8. The token comparison overstates approvals and user assent

`task-description.md:145-146,410,418-425` says “any tool” and claims explicit acceptance of the risk. `decisions.md:15-16` establishes the policy choice. It records no separate risk acknowledgement. `remote-sessions.ts:568-583`, `wr/worker-authorizer.ts:21-34` and `wr/pending-permissions.ts:174-193` confirm that the same authorized token can answer its own pending requests and another client's in scope. They require a matching pending request. Questions and policy refusals are different. Full Auto retains exceptions (`sdk-permission-handler.ts:830-849,900-944`).

**Replace the first risk description and lines 419–425.**

> Today a valid token can start and continue work within its grant and allow or deny matching pending permission requests there, including its own and another client's. It cannot answer the separate question flow through permission.respond or override a refusal that produces no request. The update lets a holder select Full Auto even when the worker default is Ask. Ordinary tools can then run without individual approval. Scheduled-job changes, questions and plan exit retain their own handling. Workspace grants limit session access, not the operating-system rights of tools. Revoking a token closes its connections. Do not assume it stops admitted work. This exposure follows from rows 11–12 and must be disclosed at Gate 1.

### 9. Two existing behaviors change outside the approved screen removals

`parity-inventory.md:38,110-114,132-134` calls detach-and-continue a move and acknowledges the timer change but asserts no loss. Today leaving a view detaches, and unattended requests expire (`mui/services/machines-store.ts:1680-1700`, `wr/pending-permissions.ts:214-229`). R12.8 extends a remembered tab choice to quit. Row 14 grants tab control, without specifying silent bulk Stop on quit. Row 13 approves only the enumerated removals. No additional missing session control was evident in the inventory.

**Replace “None” at parity line 134 and qualify line 110.**

> Proposed behavior changes for Gate 1, separate from approved removals 1–3 and 7. Updated-app turns lose automatic denial of ordinary unanswered requests after 60 seconds, including transitional Machines turns on updated workers. Keep running preserves today's detach behavior. The initial close prompt and remembered Stop change the default interaction. Applying that same preference to app quit can stop multiple background sessions without another prompt. Test each transition and disclose it when remembering a choice. Existing pairings retain start and continue on updated workers and in transitional Machines screens, subject to approved removal 7 on old workers.

### 10. Question settings and outcomes are underspecified during disconnected turns

`task-description.md:226-238,441` applies a change to “the next question” even when the initiating app is gone. The worker cannot learn an offline change. Cancellation also must not erase answers already given. The local fallback selects the first label (`ask-user-question.service.ts:196-226,255-262`). Always in session can settle matching pending siblings (`sdk-permission-handler.ts:1663-1682,1689-1710`).

**Replace R5.5 and the stopped-turn sentence in R5.6. Append the final test to R5.10.**

> Use the initiating app's question setting at admission, with five minutes by default, a user duration or no limit. A confirmed update applies to the next question on that turn. Until confirmed, including offline, the worker uses its last confirmed value and the app shows the change as pending. Never reset a pending question on reconnect or change its deadline retroactively. At expiry use the first available option label per question as local chat does. Test a changed setting between two questions, offline changes and competing answers. Preserve completed outcomes. Cancel only still-pending cards on termination and replay each terminal outcome once. Test Always in session against two pending sibling calls, a different session and an excluded tool.

## Minor

### 11. The removal gate and real-pair run order need an executable sequence

`decisions.md:17`, `task-description.md:318-324,376-388` and `parity-inventory.md:118-130` require removal last. R10.1 names only B. A2 needs an old worker after B has already updated remote-pc. `revise-round-3.md:16` does not explain the fixture.

**Replace R10.1's timing clause and the introduction to run A.**

> Run A1 on remote-pc before upgrading it. Preserve a separate 2.1.4 worker fixture for A2. Complete the applicable real-pair runs B, C and E, legacy-client run D and all move tests before removing the old screens as the last stage 1 change. Then run A2 against the preserved worker and repeat the updated-pair smoke test on the final UI. Record versions, pairing continuity and evidence for each run. No downgrade of the user's live worker is required.
