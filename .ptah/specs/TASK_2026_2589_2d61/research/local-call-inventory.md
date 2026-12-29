# Remote sessions in ordinary chat · controller call inventory

**V** means verified by static source inspection in this worktree. **A** means assumption, predicted effect of misrouting, or proposed design including stage assignments. Labels apply to the whole paragraph, list or table column until changed. No product code was changed and no runtime result is claimed. This is a counterfactual audit of reusing local chat, not a report that the current Machines screen already invokes each local action.

**V — Reading key.** Paths beginning with a frontend library name expand to `libs/frontend/<name>/src/lib/`. H/ = `libs/backend/rpc-handlers/src/lib/handlers/`, R/ = its parent, B/ = `libs/backend/`, E/ = `apps/ptah-electron/src/`, W/ = `apps/ptah-extension-webview/src/`. Lines are one-based. The call ledger below gives the transport endpoints for the triggers in the walkthrough. For pushes the backend is the producer and the frontend is the handler. A dash for a renderer-only action means there is no backend.

**V — Decision baseline.** task-description.md:38–55,114–269,361–423 and decisions.md:14–23 (rows 10–19) put full live modes, model and effort, answers, reconnect, history, usage, background and close policy in stage 1. Keep 2.1.4 compatibility and the old screens until the agreed remote-pc gate. Do not impose a pairing ceiling. Requirement 4.2 forbids even reads for a remote tab. Requirement 4.4 requires future controls to default off. The shared default mode exception is narrow.

## Where a tab can escape to this PC

### Open, switch, restore, send and stop

- **V** Electron starts at E/main.ts:214. W/app/app.config.ts:252–323 registers attention, chat, artifact and agent handlers and starts child adoption. chat/services/chat-store/chat-lifecycle.service.ts:49–64 loads the local list, active CLI children, liveness and auth. chat/services/workspace-coordinator.service.ts:201,299–300 repeats reconciliation and refreshes model and effort. chat/services/chat-store/session-liveness-reconciler.service.ts:92–161 probes **every** restored tab with a claudeSessionId and applies local evidence. H/session-rpc.handlers.ts:2137–2164 returns local active/streaming, turn state and MCP data, or false/false on parse/error. A miss is not evidence about a worker.
- **V** Session list row → chat/services/session-list/session-row-actions.service.ts:50–56 → core/services/app-state.service.ts:1428–1464 → canvas/orchestra-canvas.component.ts:315–328 → canvas/canvas.store.ts:339 and chat/services/chat.store.ts:246 → chat/services/chat-store/session-loader.service.ts:1123,1183,1219,1261–1286. It finds by bare ID, loads local metadata, opens a tab and requests history/resume. Activation is conditional. H/chat-rpc.handlers.ts:346–366 checks the local gateway binding. R/chat/session/chat-session.service.ts:2892–2908,3134,4343–4352 handles local resume. Restore also has a checked queue and direct reload at chat/services/chat-store/session-loader.service.ts:2142–2210,2242. Scroll uses chat/components/templates/chat-view.component.ts:455. Compaction retries switchSession at chat/services/chat-store/compaction-lifecycle.service.ts:567,711,738. CLI refresh and queue reconciliation can run on view change at chat/components/templates/chat-view.component.ts:1512,1599.
- **V** Enter or Send → chat/services/composer-input.controller.ts:491–498 → chat/components/molecules/chat-input/chat-input.component.ts:996–1051 → chat/services/chat.store.ts:299 → chat/services/chat-store/message-dispatch.service.ts:148–173 → chat/services/message-sender.service.ts:743–789. No ID selects start. Continue can use local workspace info, validate disk state, detach and **start a fresh local chat** on a missing file or absent active tab (chat/services/message-sender.service.ts:692–713,1235–1277, budget advisory excepted). Both continue paths at 1083 and 1342 matter. H/chat-rpc.handlers.ts:318–329 dispatches to R/chat/session/chat-session.service.ts:1339,2231–2305. A client timeout or unknown worker ID must never trigger this recovery. Late cleanup can itself abort at chat/services/message-sender.service.ts:643.
- **V** Stop from compact composer, normal composer or inspector → chat/components/molecules/chat-input/chat-input.component.ts:775,1063 and chat/components/organisms/session-inspector/inspector-session-actions.component.ts:245 → chat/services/chat.store.ts:392–396 → chat/services/chat-store/conversation.service.ts:149–232,327–365. It preflights running agents, handles held follow-ups, sets aborted reason before reply and can idle on error. R/chat/session/chat-session.service.ts:3237–3314 records stop, tries CLI, withdraws queued items, interrupts the local SDK and may save interrupted children. No worker check. Tab-close notice instead clears pins, roles, queue and stream bindings at 3325–3339.
- **A · stage 1** Split before dispatch, queue selection and optimistic state. Use worker list per granted workspace with independent failures, Unknown on disconnect, focus an existing pair, attach snapshot then ordered live replay and page worker history only. A provider unable to run is read-only. Send exact text with selected model, effort and mode. Keep editable draft while busy and restore on refusal, full worker, unknown result or TURN_IN_FLIGHT, without resend. Distinguish capacity from shutdown or connection pressure. Capacity controls belong to the worker, including shared effective limit and aggregate use. Stop and answers must remain available at capacity. Show stopping until confirmation. Never admit a remote tab to local viewport focus, visible or resync arrays (H/chat-rpc.schema.ts:216–241).

### Local IDs and absent IDs

**V** H/chat-rpc.handlers.ts:318–402,597–629 parses local requests. H/chat-rpc.schema.ts:73–85,117–133,174–211,243–316 requires UUID session IDs for continue, resume, page, abort, closed, queue and carry-over. A missing required ID fails validation. A well-formed foreign ID has no machine discriminator. Session status parses separately. H/subagent-rpc.handlers.ts:256–305 queries by tool, then session, returns [] for empty session string in the session branch, but lists **all resumable agents** when neither filter exists. core/services/claude-rpc.service.ts:417 actually supplies {}. Agent pending-permission requests at chat-streaming/agent-monitor.store.ts:2051 have no session filter. The local active-session fallback for autopilot is different from these list operations.

**A** For the ledger, an ID-scoped lookup can return local data, mutate a coincident local object, fail or return empty. Do not assume every unknown ID is rejected, or every schema admits arbitrary strings. A path, tab, child, request, delivery, account or workspace key is sufficient for many calls even without sessionId. The ID column descriptions refer to the local resource targeted, not a guarantee of success. No-ID operations act on this PC even when there is no colliding session.

### Mode, model and effort

- **V** chat/components/molecules/chat-input/model-selector.component.ts:144–157 and chat/components/molecules/chat-input/effort-selector.component.ts:79–86 set tab overrides. Opening the dropdown refreshes local models. chat/services/message-sender.service.ts:550–608,882–909 resolves defaults, CLI, local role, files, model and effort. These controls do **not** themselves call the global setters. Separate services do at core/services/model-state.service.ts:225 and core/services/effort-state.service.ts:55, including UltraCode effort escalation and restoration at chat/services/ultracode-state.service.ts:52,69. H/config-rpc.handlers.ts:238–266,1047–1069 uses applyTo with app default and optionally live control. Missing ID still saves locally. R/chat/session/live-turn-settings.ts:18–53,79–86 logs timeout or failure. chat/components/molecules/chat-input/chat-input.component.ts:913 loads auth even on mount.
- **V** chat-ui/molecules/chat-input/autopilot-popover.component.ts:319–341 → core/services/autopilot-state.service.ts:148,179,213–254,277–308,356. Local UI normalizes an absent selection target to null, optimistically changes globals and maps levels by ID. H/config-rpc.handlers.ts:401–428,452–468,495–505,554,589–594,622–627 reads session or default and on toggle evaluates the target. Explicit ID targets that local ID. Explicit **null** skips the live target. **Omitted/undefined** falls through to getActiveSessionIds()[0]. Even with null the fallback saves configuration and updates the permission handler. A plan push sets shared planning state at core/services/autopilot-state.service.ts:70–75.
- **A · stage 1** Use worker capabilities and confirmed per-session model and effort, never controller fallback, provider sign-in or setters. Refuse unsupported changes before execution. Seed an unbound tab from the app's already loaded effective default (disabled → Ask), existing live from worker, send displayed mode on every start/continue/resume. Implement an explicit default-only operation with no target resolution or live mutation. Do not reuse omitted-ID toggle. Save only an explicit user selection, immediately if no live session or after confirmation even when live idle. Distinguish failed save from refused mode, fence stale replies and block send while uncertain. No writes on replay, worker planning, another client's change or open. Include Full Auto and plan exit, preserve local exceptions, separate chosen mode from planning.

### Permission, questions, notification and host messages

**V** The standard envelope is rpc:call → rpc:response (libs/shared/src/lib/types/messages/message-constants.ts:143–144). core/services/claude-rpc.service.ts:132,238–268 posts through the raw acquired API. core/services/rpc-call.util.ts:146–147,214 goes via core/services/vscode.service.ts:270–272. E/ipc/ipc-bridge.ts:558,625,729 and E/ipc/renderer-message-dispatcher.ts:115–116,140–216 dispatch RPC and direct posts separately. The shared extension path also has B/vscode-core/src/services/webview-message-handler.service.ts:231–240,454. No session ID is needed for the direct answers below.

| UI and direct post (V) | Receiver and local effect (V) | Remote treatment (A) |
|---|---|---|
| Allow, Always in session, Deny, explanation or plan exit at chat-ui/molecules/permissions/permission-request-card.component.ts:177–205,487–522 → chat-streaming/permission-handler.service.ts:601–616, chat:permission-response | E/ipc/renderer-message-dispatcher.ts:142–192 → B/agent-sdk/src/lib/sdk-permission-handler.ts:1630–1649,1665–1739 looks up pending **request ID**, can set a rule and settle siblings | M1 answer only the named worker request, including explanation and permitted rule scope |
| Card deadline chat-ui/molecules/permissions/permission-request-card.component.ts:316–323, lost last target or unroutable chat-streaming/permission-handler.service.ts:166–205,582–587 → chat:permission-close | Same dispatcher:154–186 turns expired/unroutable into **deny**. An unrelated matching controller request could be resolved without a click | M1 remove timer and teardown posts for remote cards. Zero means waiting for worker confirmation |
| Question choice chat-ui/molecules/question-card.component.ts:351–358,392,497 → chat-streaming/permission-handler.service.ts:766–773, ask-user-question:response | E/ipc/renderer-message-dispatcher.ts:196–212 → B/agent-sdk/src/lib/sdk-permission-handler.ts:1757 → B/agent-sdk/src/lib/permission/ask-user-question.service.ts:199–226,284–288 resolves local registry by ID, engine owns timeout | M1 route to worker, no local clock answer, no buffering |
| Lane approval via agent:permissionResponse in ledger, direct AGENT_MONITOR_PERMISSION_RESPONSE compatibility case | E/ipc/renderer-message-dispatcher.ts:216–232 dispatches agent RPC. Separate from ordinary SDK requests | D4 local lane management. M1 still show worker turn requests |
| Artifact frame theme post at chat-ui/organisms/artifacts/artifact-theme-bridge.service.ts:151 | Renderer iframe target, no SDK handler | D4 suppress local artifact subtree. L1 ordinary theme remains |

**V** Prompt and question maps at chat-streaming/permission-handler.service.ts:154,504,795 and chat-routing/stream-router.service.ts:435–485,517–561,679–688 use tab, session and request identities with fallback to other tabs or recent/first tab. chat/services/chat-attention-source.service.ts:212–255,300–321,409–460 projects, suppresses or resolves notices. chat/services/chat-attention-host-message-handler.service.ts:91–139 hydrates and accepts open-target. chat/services/notification-focus-coordinator.service.ts:35–67 and canvas/orchestra-canvas.component.ts:549 can fall back to bare session and switch. A stale local notification can reopen history.

**A · stage 1** Keep notice rendering, sound and OS attention local, key by owner + epoch + request and bind focus back to owner even without a visible tab. Aggregate waiting counts and show machine, full args, origin, answers, settled or unknown once. Ordinary approvals wait indefinitely through close/disconnect, earliest applicable worker deadline wins. Settings owned by the app, delivered to worker separately from tab RPC, include question default 5 minutes/custom/unlimited and finite cron/gateway hook default 59m30s. Changes affect new questions after confirmation. Worker alone chooses first options at deadline. Never resolve offline or retry a lost answer. Reattach restores pending and outcomes, stops cancel only pending, late or duplicate replies cannot overwrite.

### Composer, side effects, secondary windows

- **V** chat/components/molecules/chat-input/chat-input.component.ts:163,318–334,780–785 wires drop, paste, @ and slash. chat/services/composer-input.controller.ts:369–396,517–553 can trigger local search before Send. chat/services/composer-attachments.service.ts:44–71,152–189,214,274–306,323,361 reads images via FileReader, uses host paths or the separate remote-client ptahUpload bridge and OS pickers. chat/services/chat-store/message-dispatch.service.ts:95–150 filters slash commands, falls back to active tab and decides queueing. R/chat/session/chat-slash-command-router.service.ts:260–284 handles /clear locally. chat/services/chat-store/follow-up-queue.service.ts:384,784,1058–1160,1638,1692,1804 withdraws, steers, polls receipts, sends and reacts to close. Generated prompts at chat/components/templates/chat-view.component.ts:1752,1779,1801 and chat/services/agent-feedback/chat-agent-feedback-sender.service.ts:52 use the same dispatch. chat/services/session-auto-handoff-coordinator.service.ts:522–628 schedules retries and status calls. chat/services/provider-carry-over.service.ts:394–494,537 can abort during switching.
- **A** D2 disable queue/steer and menus, include delayed reconciliation, command discovery and history restoration. M1 preserve typed slash including /clear and @ as literal worker text. D3 stop before reading files, opening picker, clipboard images, upload or path insertion, allow pasted text. D4 block generated handoffs, peer/messaging, provider and agent actions at their schedulers too.
- **V** chat/services/session-list/session-row-actions.service.ts:79–82,122–139 renames then updates local tabs or deletes then forgets workflow and closes tabs. chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:569–635,705 dynamically dispatches pin/tag/task/PR mutations. chat/components/templates/chat-view.component.ts:1891,2023,2105,2127,2181,2273 forks, previews and commits rewind, switches and optionally deletes. chat/services/file-link-router.service.ts:124,161–208,246–253 can infer active root and open dock, detached display or editor. chat/services/change-set/change-set-actions.service.ts:85–125,155 opens review, file or SCM. chat/services/session-git-stats/session-git-stats.store.ts:230–245,292–335,395 refreshes by root on registration and pushes. chat/services/display-window/display-window-sync.service.ts:474–496 publishes the selected view. chat/components/templates/display-window/display-window.component.ts:215–217 can open external URLs. chat/services/artifact-message-handler.service.ts:25,61 can read settings on publish. Expansion can page local agent output even without a command.
- **A** Guard the entire display, detached window, inspector and Git scope, including remembered windows, hover, expand, preview, resync and navigation by keyboard. D3 show inert path and machine, never follow URLs. D4 hide MCP management and local artifacts, render only worker-supplied tool and child content. M1 use worker stats or “not available”, never account, pricing, token or cost caches keyed by bare ID.

### Tab and app lifetime

- **V** chat/components/templates/app-shell.component.ts:147 instantiates chat/services/keyboard-shortcuts.service.ts:35–94. Ctrl/Meta+T creates and switches, W closes, Tab/Shift+Tab cycles. Canvas closes through canvas/canvas.store.ts:391, child-close can force at chat-state/child-tab-close.service.ts:58, multiple closes at chat-state/tab-manager.service.ts:1668,1702. chat-state/tab-manager.service.ts:364–379,1530–1566 → chat/services/closed-tab-session-ender.service.ts:47–82 ignores non-close, already aborted or missing session, otherwise **aborts even idle** unless still displayed, then posts tab-closed. The stream abort callback is separate (chat/services/message-sender.service.ts:643,889). Workspace removal can abort via core/services/electron-layout.service.ts:767. E/main.ts:378–415,529–580 and E/activation/shutdown.ts:687–698,845–851,996–1053 handle before/will-quit, remote access transport cleanup and disposal of local chat sessions. Transport shutdown cannot stand in for worker stop.
- **A · stage 1** Capture owner and work revision before closing, including close-all, workspace changes, restart, window X and quit. Protect drafts first. For own pending starts, turns, waiting, sleeping or background work use separate controller-wide close and quit preferences Ask/Stop/Keep with remember, feedback and Cancel on dismissal. Never stop idle, watch-only or another client's work. Stop only named work including children, await confirmation, keep tab on failure, retry or keep. Keep leaves worker prompts intact and attention subscribed independently of view. Unknown/offline offers leave or cancel, never deferred stop. Preflight quit before renderer destruction and local disposal, list machines/counts, report partial outcomes, retry/stay/quit anyway. Crash or disconnect never settles work. Rediscover background sessions from each worker on boot. Machine removal needs its own named stop/leave/cancel and revocation outcome, offline removal still possible. Revocation alone never settles work. Preserve worker operator list/stop for unpaired and pre-ID work.

## RPC ledger by trigger

**V** Each row pairs a literal call site or wrapper with registration and implementation references. Multiple lines in a handler include registry declarations, dispatch and repeats in diagnostics. For attention:getSnapshot also see H/attention-rpc.handlers.ts:35–72. The resource description in each heading applies to every row below it. This includes indirect operations available through adjacent panels and global services. **A** Their reachability from a particular tab depends on enabled panels, host and provider. Inclusion of a service does not mean every mount calls it. Independent Settings screens are outside the tab boundary.

**A — Policy key**  
M1 = route operation or equivalent data to the machine in stage 1, never forward the local RPC. S1 = same, with session required. P1 = exceptional mode flow described above. L1 = local presentation/input or independent app action only. D2, D3, D4 = hide or disable now (“Not available for sessions on <machine> yet”), earliest proposed stage 2, 3 or 4 respectively. Later-stage grouping for unlisted controls is an assumption, not a promise of parity. D4 on configuration means no tab-initiated local configuration. Independent settings remain local. The extra Git operations are the downstream capabilities of opening local changes or SCM, not automatic effects of clicking a link.

### M1 · New chat and Send, no ID launches a local turn with controller workspace and provider

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:start` | `chat/services/message-sender.service.ts:891` | `H/chat-rpc.handlers.ts:154,318,550` |

### S1 · Send again, validate or drive the named local session including recovery and queue payload

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:validate` | `chat/services/message-sender.service.ts:697` | `H/session-rpc.handlers.ts:292,587,1515` |
| `chat:continue` | `chat/services/message-sender.service.ts:1083,1342` | `H/chat-rpc.handlers.ts:155,326,551` |

### S1 · Stop, close, cancelled start or failed carry-over, interrupt local work or clear local tab binding

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:abort` | `chat/services/provider-carry-over.service.ts:537`<br>`chat/services/message-sender.service.ts:643`<br>`chat/services/chat-store/conversation.service.ts:200`<br>`chat/services/closed-tab-session-ender.service.ts:66`<br>`core/services/electron-layout.service.ts:767` | `H/chat-rpc.handlers.ts:159,391,555` |
| `chat:tab-closed` | `chat/services/closed-tab-session-ender.service.ts:81` | `H/chat-rpc.handlers.ts:160,399,556` |

### M1 · Visibility or switch, changes local stream delivery by viewport and tab, no remote namespace

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:setStreamViewport` | `chat/services/stream-viewport-controller.service.ts:62,112` | `H/chat-rpc.handlers.ts:156,334,552` |

### M1 · Open list, recent sessions or refresh, reads controller workspace history without needing ID

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:list` | `chat/services/session-list/recent-sessions.store.ts:67,74`<br>`chat/services/chat-store/session-loader.service.ts:753,814,1029`<br>`core/services/claude-rpc.service.ts:296` | `H/session-rpc.handlers.ts:288,583,614` |

### S1 · Open, restore, scroll or liveness, reads local metadata, turn, files or history and may resume locally

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:load` | `chat/services/chat-store/session-loader.service.ts:1183`<br>`core/services/claude-rpc.service.ts:311` | `H/session-rpc.handlers.ts:289,584,960` |
| `chat:resume` | `chat/services/chat-store/session-loader.service.ts:1268,2242` | `H/chat-rpc.handlers.ts:157,346,553` |
| `chat:history-page` | `chat/services/chat-store/history-paging.service.ts:82` | `H/chat-rpc.handlers.ts:158,370,554` |
| `session:status` | `chat/services/chat-store/session-liveness-reconciler.service.ts:128`<br>`chat/components/molecules/mcp-server-status.service.ts:105` | `H/session-rpc.handlers.ts:298,593,2137` |

### D4 · CLI history, expand child output or dismiss interrupted children, local session and child records

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:cli-output-page` | `chat/services/chat-store/session-loader.service.ts:1923` | `H/session-rpc.handlers.ts:294,589,1641` |
| `session:cli-sessions` | `chat/services/chat-store/session-loader.service.ts:1999` | `H/session-rpc.handlers.ts:293,588,1603` |
| `chat:dismiss-resumable-subagents` | `chat/services/chat-store/session-loader.service.ts:2097` | `H/subagent-rpc.handlers.ts:108,337` |

### D2 · Rename, delete, inspect or edit pin and tags, local session metadata and storage

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:getOrganization` | `chat/services/session-organization/session-organization-cache.store.ts:392`<br>`chat/services/session-list/session-organizer.service.ts:267` | `H/session-organization-rpc.handlers.ts:123,302` |
| `session:setOrganization` | `chat/services/chat-store/command-center-origin-stamp.provider.ts:53`<br>`chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:569,577,585` | `H/session-organization-rpc.handlers.ts:107,117,164` |
| `session:delete` | `core/services/claude-rpc.service.ts:322` | `H/session-rpc.handlers.ts:290,585,1033` |
| `session:rename` | `core/services/claude-rpc.service.ts:335` | `H/session-rpc.handlers.ts:291,586,1280` |

### D4 · Task, PR and workspace links, local association or editor selection

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `editor:openWorkspace` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:653`<br>`git-ui/services/editor-launcher.service.ts:132` | `H/editor-rpc.handlers.ts:92,118` |
| `editor:detectTargets` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:724`<br>`git-ui/services/editor-launcher.service.ts:98` | `H/editor-rpc.handlers.ts:90,112` |
| `session:linkTask` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:602` | `H/session-organization-rpc.handlers.ts:108,118,169` |
| `session:unlinkTask` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:612` | `H/session-organization-rpc.handlers.ts:109,119,174` |
| `session:addPrLink` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:627` | `H/session-organization-rpc.handlers.ts:110,120,179` |
| `session:removePrLink` | `chat/components/molecules/session-organization-editor/session-organization-editor.component.ts:635` | `H/session-organization-rpc.handlers.ts:111,121,185` |

### D4 · Branch or rewind, clone local history or inspect and restore local files

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:forkSession` | `core/services/claude-rpc.service.ts:359` | `H/session-rpc.handlers.ts:296,591,1905` |
| `session:rewindFiles` | `core/services/claude-rpc.service.ts:397` | `H/session-rpc.handlers.ts:297,592,1985` |

### D2 · Queue, steer, reconcile or withdraw, local queue by session, tab and item

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:queued-withdraw` | `chat/services/chat-store/follow-up-queue.service.ts:384,1107` | `H/chat-rpc.handlers.ts:170,567,614` |
| `chat:queued-list` | `chat/services/chat-store/follow-up-queue.service.ts:1058,1638` | `H/chat-rpc.handlers.ts:169,566,597` |
| `chat:queued-steer` | `chat/services/chat-store/follow-up-queue.service.ts:1160` | `H/chat-rpc.handlers.ts:171,568,629` |

### D2 · Type @ or slash, reads local workspace paths, commands and agents without a remote grant

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `autocomplete:commands` | `chat/services/session-handoff-skill.service.ts:35`<br>`core/services/command-discovery.facade.ts:86` | `H/autocomplete-rpc.handlers.ts:49,75,134` |
| `context:getAllFiles` | `chat/services/file-picker.service.ts:229` | `H/context-rpc.handlers.ts:32,53,62` |
| `context:getFileSuggestions` | `chat/services/file-picker.service.ts:520` | `H/context-rpc.handlers.ts:33,53,110` |
| `autocomplete:agents` | `core/services/agent-discovery.facade.ts:61` | `H/autocomplete-rpc.handlers.ts:48,75,84` |

### D3 · Attach, opens local OS picker with no ID

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `file:pick` | `chat/services/composer-attachments.service.ts:323` | `H/file-rpc.handlers.ts:146,158` |
| `file:pick-images` | `chat/services/composer-attachments.service.ts:361` | `H/file-rpc.handlers.ts:195,207` |

### D3 · Link, preview or review, reads controller file by path or executes host command

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `command:execute` | `chat/services/change-set/change-set-actions.service.ts:155`<br>`chat/settings/advanced-settings.component.ts:334,397`<br>`chat/components/templates/app-shell.component.ts:411`<br>`chat-ui/molecules/setup-plugins/setup-status.store.ts:246` | `H/command-rpc.handlers.ts:45,61` |
| `file:open` | `chat/services/file-link-router.service.ts:208` | `H/file-open-rpc.handlers.ts:45` |
| `file:viewContent` | `chat-ui/organisms/display-panel/display-file-viewer.component.ts:338,370`<br>`git-ui/services/file-view-reader.service.ts:70` | `H/file-view-rpc.handlers.ts:85,97` |
| `file:viewBinary` | `chat-ui/organisms/display-panel/display-file-viewer.component.ts:381` | `H/file-view-rpc.handlers.ts:86,100` |

### D3 · Changes, Git status, branch or detached Git window, local repository, scope or child window

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `git:turnChangeSets` | `chat/services/change-set/change-set.store.ts:465` | `H/git-change-set-rpc.handlers.ts:34,46` |
| `git:info` | `chat/services/change-set/change-set.store.ts:708`<br>`chat/services/session-git-stats/session-git-stats.store.ts:395`<br>`git-ui/services/review-worktree-status.service.ts:67`<br>`git-ui/services/git-status.service.ts:745` | `H/git-rpc.handlers.ts:125,219,223` |
| `gitWindow:open` | `chat/services/git-window/git-window-sync.service.ts:134,148` | `H/git-window-rpc.handlers.ts:21,32,33` |
| `gitWindow:close` | `chat/services/git-window/git-window-sync.service.ts:151,167,319` | `H/git-window-rpc.handlers.ts:21,38,39` |
| `gitWindow:publishScope` | `chat/services/git-window/git-window-sync.service.ts:221` | `H/git-window-rpc.handlers.ts:22,51` |
| `gitWindow:status` | `chat/services/git-window/git-window-sync.service.ts:302,309` | `H/git-window-rpc.handlers.ts:21,45,46` |
| `git:remotes` | `core/services/unavailable-git-roots.store.ts:90`<br>`git-ui/services/git-branches.service.ts:495` | `H/git-rpc.handlers.ts:149,1148,1152` |
| `file:saveContent` | `git-ui/spot-editor/spot-editor.component.ts:753` | `H/file-edit-rpc.handlers.ts:103,114` |
| `git:stage` | `git-ui/services/source-control.service.ts:145,180` | `H/git-rpc.handlers.ts:131,510,514` |
| `git:unstage` | `git-ui/services/source-control.service.ts:163,197` | `H/git-rpc.handlers.ts:132,535,539` |
| `git:discard` | `git-ui/services/source-control.service.ts:223,250` | `H/git-rpc.handlers.ts:133,560,564` |
| `git:commit` | `git-ui/services/source-control.service.ts:274` | `H/git-rpc.handlers.ts:134,604,613` |
| `git:cancelOperation` | `git-ui/services/source-control.service.ts:290` | `H/git-workflow-rpc.handlers.ts:83,137` |
| `git:operationAbort` | `git-ui/services/source-control.service.ts:301` | `H/git-workflow-rpc.handlers.ts:86,247,257` |
| `git:operationContinue` | `git-ui/services/source-control.service.ts:318` | `H/git-workflow-rpc.handlers.ts:87,279,289` |
| `git:generateCommitMessage` | `git-ui/services/source-control.service.ts:327` | `H/git-workflow-rpc.handlers.ts:84,162,172` |
| `git:reviewChanges` | `git-ui/services/review-navigation.service.ts:297,476`<br>`git-ui/services/git-stash.service.ts:418`<br>`git-ui/services/git-review.service.ts:115` | `H/git-rpc.handlers.ts:126,243,248` |
| `git:worktrees` | `git-ui/services/worktree.service.ts:88` | `H/git-rpc.handlers.ts:128,320,329` |
| `git:addWorktree` | `git-ui/services/worktree.service.ts:119` | `H/git-rpc.handlers.ts:129,355,359` |
| `git:removeWorktree` | `git-ui/services/worktree.service.ts:190` | `H/git-rpc.handlers.ts:130,424,427` |
| `git:watchRoots` | `git-ui/services/git-root-watch-lease.service.ts:131` | `H/git-watch-rpc.handlers.ts:80,110,123` |
| `editor:openFile` | `git-ui/services/editor-launcher.service.ts:145,195` | `H/editor-rpc.handlers.ts:91,115` |
| `editor:openMerge` | `git-ui/services/editor-launcher.service.ts:166` | `H/editor-rpc.handlers.ts:93,121` |
| `git:applyHunks` | `git-ui/services/review-diff.service.ts:716` | `H/git-rpc.handlers.ts:137,816,833` |
| `git:reviewFile` | `git-ui/services/review-diff.service.ts:830`<br>`git-ui/services/git-review.service.ts:165` | `H/git-rpc.handlers.ts:127,258,271` |
| `git:diffFile` | `git-ui/services/review-diff.service.ts:845` | `H/git-rpc.handlers.ts:136,714,731` |
| `git:stashApply` | `git-ui/services/git-stash.service.ts:53` | `H/git-rpc.handlers.ts:144,950` |
| `git:stashPop` | `git-ui/services/git-stash.service.ts:54` | `H/git-rpc.handlers.ts:145,957` |
| `git:stashDrop` | `git-ui/services/git-stash.service.ts:55` | `H/git-rpc.handlers.ts:146,964,988` |
| `git:stashList` | `git-ui/services/git-stash.service.ts:131`<br>`git-ui/services/git-branches.service.ts:464` | `H/git-rpc.handlers.ts:143,1106,1110` |
| `git:stashShow` | `git-ui/services/git-stash.service.ts:222` | `H/git-rpc.handlers.ts:147,1009,1017` |
| `git:branches` | `git-ui/services/git-branches.service.ts:451` | `H/git-rpc.handlers.ts:141,1040,1044` |
| `git:lastCommit` | `git-ui/services/git-branches.service.ts:478` | `H/git-rpc.handlers.ts:150,1169,1173` |
| `git:prStatus` | `git-ui/services/git-branches.service.ts:515` | `H/git-workflow-rpc.handlers.ts:85,201,212` |
| `git:checkout` | `git-ui/services/git-branches.service.ts:571` | `H/git-rpc.handlers.ts:142,1067,1071` |
| `git:push` | `git-ui/services/git-branches.service.ts:600` | `H/git-rpc.handlers.ts:138,879,883` |
| `git:pull` | `git-ui/services/git-branches.service.ts:614` | `H/git-rpc.handlers.ts:139,902,908` |
| `git:fetch` | `git-ui/services/git-branches.service.ts:624` | `H/git-rpc.handlers.ts:140,922,928` |
| `git:log` | `git-ui/services/git-history.service.ts:71` | `H/git-workflow-rpc.handlers.ts:88,309,320` |

### D4 · Detached display or artifact, local session records, external URL or window state and commands

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `artifacts:list` | `chat/services/artifact.store.ts:130` | `H/artifact-rpc.handlers.ts:34,45` |
| `displayWindow:close` | `chat/services/display-window/display-window-sync.service.ts:257`<br>`chat/components/templates/display-window/display-window.component.ts:190` | `H/display-window-rpc.handlers.ts:79,97,121` |
| `displayWindow:open` | `chat/services/display-window/display-window-sync.service.ts:323` | `H/display-window-rpc.handlers.ts:78,94,114` |
| `displayWindow:status` | `chat/services/display-window/display-window-sync.service.ts:353` | `H/display-window-rpc.handlers.ts:80,100,128` |
| `displayWindow:publishState` | `chat/services/display-window/display-window-sync.service.ts:496` | `H/display-window-rpc.handlers.ts:81,103` |
| `displayWindow:action` | `chat/components/templates/display-window/display-window.component.ts:202` | `H/display-window-rpc.handlers.ts:83,109` |
| `artifacts:openLink` | `chat/components/templates/display-window/display-window.component.ts:217` | `H/artifact-rpc.handlers.ts:34,48` |
| `displayWindow:getState` | `chat/components/templates/display-window/display-window-state.handler.ts:57` | `H/display-window-rpc.handlers.ts:82,106,158` |

### D4 · MCP badge and directory, inspect local auth, manage installations or OAuth on controller

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `mcpDirectory:listOAuthConnected` | `chat/components/molecules/mcp-server-status.service.ts:123` | `H/mcp-directory-rpc.handlers.ts:169,304,914` |
| `mcpDirectory:connectOAuth` | `chat/components/molecules/mcp-server-status.service.ts:141` | `H/mcp-directory-rpc.handlers.ts:165,300,798` |
| `mcpDirectory:disconnectOAuth` | `chat-ui/molecules/setup-plugins/installed-mcp-removal.ts:30` | `H/mcp-directory-rpc.handlers.ts:168,303,888` |
| `mcpDirectory:uninstall` | `chat-ui/molecules/setup-plugins/installed-mcp-removal.ts:55` | `H/mcp-directory-rpc.handlers.ts:160,295,653` |
| `mcpDirectory:getDetails` | `chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts:724` | `H/mcp-directory-rpc.handlers.ts:158,293,360` |
| `mcpDirectory:install` | `chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts:798` | `H/mcp-directory-rpc.handlers.ts:159,294,411` |
| `mcpDirectory:search` | `chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts:925` | `H/mcp-directory-rpc.handlers.ts:157,292,314` |
| `mcpDirectory:getPopular` | `chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts:961` | `H/mcp-directory-rpc.handlers.ts:164,299,753` |
| `mcpDirectory:listInstalled` | `chat-ui/molecules/setup-plugins/mcp-directory-browser.component.ts:995` | `H/mcp-directory-rpc.handlers.ts:161,296,695` |

### D4 · Child adoption or startup, local workspace inventory or child lifecycle

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:agent-sessions` | `chat/services/agent-session-adoption.service.ts:360` | `H/chat-rpc.handlers.ts:163,435,559` |
| `chat:cancel-queued-start` | `chat/services/agent-session-adoption.service.ts:440` | `H/chat-rpc.handlers.ts:164,467,560` |
| `chat:dismiss-failed-start` | `chat/services/agent-session-adoption.service.ts:488` | `H/chat-rpc.handlers.ts:165,487,561` |
| `session:childTabsCloseResult` | `chat/services/child-tabs-close-request.service.ts:107` | `H/session-rpc.handlers.ts:300,573,595` |

### D4 · Monitor, stop preflight or expand, local registry, permission or child history by agent, session or request

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `chat:running-agents` | `chat/services/chat-store/conversation.service.ts:327` | `H/chat-rpc.handlers.ts:162,430,558` |
| `agent:permissionResponse` | `chat/services/agent-permission-responder.ts:81` | `H/agent-rpc.handlers.ts:332,413,1381` |
| `agent:pendingPermissions` | `chat/services/agent-permission-responder.ts:111`<br>`chat-streaming/agent-monitor.store.ts:2051` | `H/agent-rpc.handlers.ts:333,414,1437` |
| `agent:stop` | `chat/components/molecules/agent-card/agent-card.component.ts:274` | `H/agent-rpc.handlers.ts:335,416,1573` |
| `agent:resumeCliSession` | `chat/components/molecules/agent-card/agent-card.component.ts:296` | `H/agent-rpc.handlers.ts:336,417,1616` |
| `chat:subagent-query` | `chat-streaming/agent-monitor.store.ts:3402`<br>`core/services/claude-rpc.service.ts:417` | `H/subagent-rpc.handlers.ts:107,248` |
| `subagent:send-message` | `chat-streaming/agent-monitor.store.ts:3580`<br>`core/services/claude-rpc.service.ts:431` | `H/subagent-rpc.handlers.ts:109,404` |
| `subagent:stop` | `chat-streaming/agent-monitor.store.ts:3618`<br>`core/services/claude-rpc.service.ts:447` | `H/subagent-rpc.handlers.ts:110,443` |
| `subagent:background` | `chat-streaming/agent-monitor.store.ts:3664` | `H/subagent-rpc.handlers.ts:111,474` |
| `subagent:history-page` | `chat-streaming/subagent-execution.store.ts:748` | `H/subagent-rpc.handlers.ts:112,502` |

### D4 · Agent inbox, lane composer or delivery controls, local agent or delivery key

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `agent:getLanePlanLimits` | `chat-ui/organisms/ptah-ui/sources/ptah-ui-lane-limits.source.ts:131` | `H/lane-plan-limits-rpc.handlers.ts:44,70` |
| `agent:listMessageReceipts` | `chat-streaming/agent-delivery.store.ts:387` | `H/agent-message-rpc.handlers.ts:118,147` |
| `agent:listParentDeliveries` | `chat-streaming/agent-delivery.store.ts:388` | `H/agent-message-rpc.handlers.ts:123,167` |
| `agent:previewMessage` | `chat-streaming/agent-delivery.store.ts:569` | `H/agent-message-rpc.handlers.ts:115,139` |
| `agent:sendMessage` | `chat-streaming/agent-delivery.store.ts:598` | `H/agent-message-rpc.handlers.ts:116,141` |
| `agent:retryMessage` | `chat-streaming/agent-delivery.store.ts:608` | `H/agent-message-rpc.handlers.ts:121,157` |
| `agent:cancelMessage` | `chat-streaming/agent-delivery.store.ts:617` | `H/agent-message-rpc.handlers.ts:122,163` |
| `agent:getQueuedMessageBody` | `chat-streaming/agent-delivery.store.ts:636` | `H/agent-message-rpc.handlers.ts:119,151` |
| `agent:retryParentDelivery` | `chat-streaming/agent-delivery.store.ts:711` | `H/agent-message-rpc.handlers.ts:124,173` |
| `agent:cancelParentDelivery` | `chat-streaming/agent-delivery.store.ts:720` | `H/agent-message-rpc.handlers.ts:125,175` |
| `agent:getLaneComposerOptions` | `chat-streaming/lane-turn-settings.store.ts:207` | `H/agent-message-rpc.handlers.ts:120,155` |

### D4 · Handoff, budget wrap-up or switch provider, local chain, session transfer or close

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `session:handoffCloseResult` | `chat/services/auto-handoff-source-closer.service.ts:168` | `H/session-rpc.handlers.ts:299,553,594` |
| `session:handoffStatus` | `chat/services/session-auto-handoff-coordinator.service.ts:558,628` | `H/session-handoff-rpc.handlers.ts:49,155,194` |
| `session:handoffChain` | `chat/services/session-inspector/handoff-chain.client.ts:150` | `H/session-handoff-rpc.handlers.ts:154,192` |
| `chat:carry-over-check` | `chat/services/provider-carry-over-launch.ts:53,124` | `H/chat-rpc.handlers.ts:167,527,564` |
| `chat:carry-over` | `chat/services/provider-carry-over-launch.ts:189` | `H/chat-rpc.handlers.ts:168,537,565` |
| `session:handoffWorkStatus` | `chat/services/chat-store/follow-up-queue.service.ts:783` | `H/session-handoff-rpc.handlers.ts:48,156,198` |

### D4 · Messaging and peer picker, local bindings or send to a registered session

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `gateway:listBindings` | `chat/components/molecules/send-to-messaging/send-to-messaging.component.ts:365` | `H/gateway-rpc.handlers.ts:84,328` |
| `gateway:status` | `chat/components/molecules/send-to-messaging/send-to-messaging.component.ts:387` | `H/gateway-rpc.handlers.ts:80,233` |
| `gateway:attachSession` | `chat/components/molecules/send-to-messaging/send-to-messaging.component.ts:454` | `H/gateway-rpc.handlers.ts:95,375` |
| `gateway:detachSession` | `chat/components/molecules/send-to-messaging/send-to-messaging.component.ts:493` | `H/gateway-rpc.handlers.ts:96,402` |
| `peerSession:list` | `core/services/peer-session.facade.ts:73` | `H/peer-session-rpc.handlers.ts:53,72` |
| `peerSession:send` | `core/services/peer-session.facade.ts:150` | `H/peer-session-rpc.handlers.ts:54,77` |

### M1 · Model and effort, reads local catalog or defaults, setters can also change local live target

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `config:model-switch` | `core/services/model-state.service.ts:225` | `H/config-rpc.handlers.ts:97,177,238` |
| `config:models-list` | `core/services/model-state.service.ts:296` | `H/config-rpc.handlers.ts:102,182,665` |
| `config:effort-set` | `core/services/effort-state.service.ts:55` | `H/config-rpc.handlers.ts:104,184,1047` |
| `config:effort-get` | `core/services/effort-state.service.ts:96` | `H/config-rpc.handlers.ts:103,183,990` |

### P1 · Mode and plan, local defaults plus live lookup or mutation, special null handling below

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `config:autopilot-get` | `core/services/autopilot-state.service.ts:179,356` | `H/config-rpc.handlers.ts:101,181,607` |
| `config:autopilot-toggle` | `core/services/autopilot-state.service.ts:298` | `H/config-rpc.handlers.ts:100,180,401,405,417` |

### M1 · Usage, prices and limits, controller ledger and provider accounts, no remote usage implied

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `analytics:spendSummary` | `chat/services/vitals/usage-vitals.cache.ts:105` | `H/analytics-rpc.handlers.ts:31` |
| `provider:getPlanLimits` | `core/services/plan-limits.store.ts:335` | `H/provider-rpc.handlers.ts:142,329` |
| `config:pricing-get` | `core/services/model-state.service.ts:174` | `H/config-rpc.handlers.ts:105,185,211` |

### L1 · App notification hydration, local attention snapshot with no ID, never hydrate a remote tab from this

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `attention:getSnapshot` | `chat/services/chat-attention-host-message-handler.service.ts:139` | `H/attention-rpc.handlers.ts:21`<br>`E/activation/bootstrap.ts:236` |

### L1 · Explicit dictation, local audio to text only

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `voice:transcribe` | `chat/services/voice-input.service.ts:191` | `H/voice-rpc.handlers.ts:170,209` |

### L1 · App motion preference, display only, independent settings UI

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `settings:getMotion` | `chat-ui/atoms/motion-preference.component.ts:54` | `H/settings-rpc.handlers.ts:138,183` |
| `settings:setMotion` | `chat-ui/atoms/motion-preference.component.ts:70` | `H/settings-rpc.handlers.ts:139,204` |

### D4 · Voice configuration or artifact and budget preferences, local settings read or write

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `voice:setProviderConfig` | `chat/services/voice-provider-error.service.ts:89`<br>`chat/settings/ptah-ai/voice-config.component.ts:440`<br>`chat/settings/ptah-ai/elevenlabs-panel.component.ts:670` | `H/voice-rpc.handlers.ts:181,264` |
| `voice:getProviderConfig` | `chat/services/voice-provider-error.service.ts:95`<br>`chat/settings/ptah-ai/voice-config.component.ts:360` | `H/voice-rpc.handlers.ts:180,259` |
| `settings:get` | `chat/services/artifact-message-handler.service.ts:61`<br>`chat/settings/ptah-ai/benchmark-sources.component.ts:546`<br>`chat/settings/ptah-ai/lane-rotation-setting.component.ts:313`<br>`chat/settings/ptah-ai/host-routing-setting.component.ts:317`<br>`chat/settings/ptah-ai/context-overview.store.ts:144`<br>`chat/settings/ptah-ai/session-budget-settings.component.ts:477`<br>`chat/settings/ptah-ai/performance-routing-setting.component.ts:144`<br>`chat/settings/providers/decision-model-row.timeout-field.component.ts:175`<br>`chat/settings/advanced/advanced-settings-group.component.ts:454`<br>`git-ui/review-canvas/comparison-bar.component.ts:396`<br>`git-ui/open-in/open-in-button.component.ts:280` | `H/settings-rpc.handlers.ts:136,238` |
| `settings:set` | `chat/settings/ptah-ai/benchmark-sources.component.ts:517`<br>`chat/settings/ptah-ai/lane-rotation-setting.component.ts:293`<br>`chat/settings/ptah-ai/host-routing-setting.component.ts:296`<br>`chat/settings/ptah-ai/session-budget-settings.component.ts:698`<br>`chat/settings/ptah-ai/performance-routing-setting.component.ts:129`<br>`chat/settings/providers/decision-model-row.timeout-field.component.ts:202`<br>`chat/settings/advanced/advanced-settings-group.component.ts:613`<br>`git-ui/review-canvas/comparison-bar.component.ts:427`<br>`git-ui/open-in/open-in-button.component.ts:299` | `H/settings-rpc.handlers.ts:137,282,375,377` |

### D4 · Plugin, skill, setup or harness proposal, local discovery or persistent changes

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `skillsSh:listInstalled` | `chat/services/vitals/host-inventory.cache.ts:28`<br>`chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:682` | `H/skills-sh-rpc.handlers.ts:180,326` |
| `harness:apply` | `chat/services/harness-chat-proposal.store.ts:160` | `H/harness-rpc.handlers.ts:210,658,776` |
| `harness:get-proposal` | `chat/services/harness-chat-proposal.store.ts:295` | `H/harness-rpc.handlers.ts:218,1202` |
| `harness:dismiss-install-migration-notice` | `chat/components/molecules/notifications/install-scope-migration-notice.component.ts:293` | `R/install-scope/install-scope-notice-rpc.handlers.ts:37,92,117` |
| `harness:get-install-migration-notice` | `chat/components/molecules/notifications/install-scope-migration-notice.component.ts:315` | `R/install-scope/install-scope-notice-rpc.handlers.ts:35,91,106` |
| `plugins:get-config` | `chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts:843`<br>`core/services/plugin-catalog.service.ts:219` | `H/plugin-rpc.handlers.ts:191,330` |
| `plugins:save-config` | `chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts:1032` | `H/plugin-rpc.handlers.ts:192,441,542,551` |
| `harness:set-skill-selection` | `chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts:1106` | `H/harness-rpc.handlers.ts:236,1318` |
| `harness:get-skill-selection` | `chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts:1257` | `H/harness-rpc.handlers.ts:235,1299` |
| `plugins:list-skills` | `chat-ui/molecules/setup-plugins/plugin-catalog-panel.component.ts:1289` | `H/plugin-rpc.handlers.ts:193,609` |
| `skillsSh:install` | `chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:543` | `H/skills-sh-rpc.handlers.ts:181,375,466` |
| `skillsSh:uninstall` | `chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:582` | `H/skills-sh-rpc.handlers.ts:182,514,543` |
| `skillsSh:search` | `chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:654` | `H/skills-sh-rpc.handlers.ts:179,250` |
| `skillsSh:getPopular` | `chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:698` | `H/skills-sh-rpc.handlers.ts:184,780` |
| `skillsSh:detectRecommended` | `chat-ui/molecules/setup-plugins/skill-sh-browser.component.ts:725` | `H/skills-sh-rpc.handlers.ts:185,833` |
| `wizard:list-analyses` | `chat-ui/molecules/setup-plugins/setup-status.store.ts:182` | `H/setup-rpc.handlers.ts:331,1008` |
| `setup-status:get-status` | `chat-ui/molecules/setup-plugins/setup-status.store.ts:206` | `H/setup-rpc.handlers.ts:315,598` |
| `plugins:list-available` | `core/services/plugin-catalog.service.ts:220` | `H/plugin-rpc.handlers.ts:190,293` |

### D4 · Task inspector or artifact, controller task folders and records

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `tasks:getArtifact` | `chat/components/organisms/session-inspector/session-task-reader.ts:946` | `H/tasks-rpc.handlers.ts:328,845,861` |
| `tasks:readFolderMarkdown` | `chat/components/organisms/session-inspector/session-task-reader.ts:947,1001` | `H/tasks-rpc.handlers.ts:329,870` |
| `tasks:getDigest` | `chat/components/organisms/session-inspector/session-task-reader.ts:1286` | `H/tasks-rpc.handlers.ts:327,812,824` |
| `tasks:listFolderEntries` | `chat/components/organisms/session-inspector/session-task-reader.ts:1527,1592` | `H/tasks-rpc.handlers.ts:330,881` |

### D4 · Workspace switch, add, remove, vitals or send fallback, local workspace and index, can cause local abort

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `indexing:getStatus` | `chat/services/vitals/workspace-vitals.store.ts:439` | `H/indexing-rpc.handlers.ts:86,121` |
| `workspace:listRecent` | `chat/services/vitals/recent-workspaces.store.ts:57`<br>`core/services/electron-layout.service.ts:391` | `H/workspace-rpc.handlers.ts:82,156` |
| `workspace:getInfo` | `chat/services/message-sender.service.ts:1235`<br>`core/services/electron-layout.service.ts:898` | `H/workspace-rpc.handlers.ts:77,184` |
| `workspace:registerFolder` | `core/services/electron-layout.service.ts:308` | `H/workspace-rpc.handlers.ts:79,274` |
| `workspace:addFolder` | `core/services/electron-layout.service.ts:347` | `H/workspace-rpc.handlers.ts:78,210` |
| `workspace:removeFolder` | `core/services/electron-layout.service.ts:469` | `H/workspace-rpc.handlers.ts:80,323` |
| `workspace:switch` | `core/services/electron-layout.service.ts:570,921,995` | `H/workspace-rpc.handlers.ts:81,374` |

### D4 · Local account, sign-in, model provider or CLI setup from shell, targets local profile or installation

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `agent:detectClis` | `chat/services/vitals/host-inventory.cache.ts:41` | `H/agent-rpc.handlers.ts:330,411,1294` |
| `auth:getAuthStatus` | `chat/components/molecules/mcp-server-status.service.ts:130`<br>`core/services/auth-state.service.ts:711,1246` | `H/auth/auth-status-methods.ts:65`<br>`H/auth-rpc.handlers.ts:76` |
| `agent:installCli` | `core/services/cli-setup.service.ts:163` | `H/cli-setup-rpc.handlers.ts:53,73,74` |
| `agent:cancelCliInstall` | `core/services/cli-setup.service.ts:183` | `H/cli-setup-rpc.handlers.ts:54,77,79` |
| `agent:getCliInstallState` | `core/services/cli-setup.service.ts:202` | `H/cli-setup-rpc.handlers.ts:55,83,85` |
| `agent:openCliSignIn` | `core/services/cli-setup.service.ts:218` | `H/cli-setup-rpc.handlers.ts:56,89,90` |
| `auth:saveSettings` | `core/services/auth-state.service.ts:797,861,895` | `H/auth/connection-settings-methods.ts:95`<br>`H/auth-rpc.handlers.ts:80` |
| `auth:testConnection` | `core/services/auth-state.service.ts:813` | `H/auth/connection-settings-methods.ts:227`<br>`H/auth-rpc.handlers.ts:84` |
| `provider:listCustomEntries` | `core/services/auth-state.service.ts:936` | `H/provider-rpc.handlers.ts:136,971` |
| `provider:addCustomEntry` | `core/services/auth-state.service.ts:971` | `H/provider-rpc.handlers.ts:137,988` |
| `provider:updateCustomEntry` | `core/services/auth-state.service.ts:990` | `H/provider-rpc.handlers.ts:138,1016` |
| `provider:removeCustomEntry` | `core/services/auth-state.service.ts:1004`<br>`core/services/providers-connection-setup.service.ts:846` | `H/provider-rpc.handlers.ts:139,1055` |
| `provider:testCustomEntry` | `core/services/auth-state.service.ts:1052` | `H/provider-rpc.handlers.ts:140,1090` |
| `auth:clearWorkspaceOverride` | `core/services/auth-state.service.ts:1208` | `H/auth/workspace-scope-methods.ts:88`<br>`H/auth-rpc.handlers.ts:92` |
| `auth:getScope` | `core/services/auth-state.service.ts:1386` | `H/auth/workspace-scope-methods.ts:41`<br>`H/auth-rpc.handlers.ts:91` |
| `auth:getCodexReadiness` | `core/services/codex-readiness.service.ts:60` | `H/auth-rpc.handlers.ts:89` |
| `provider:getAccountStatus` | `core/services/provider-accounts-state.service.ts:350` | `H/provider-account-rpc.handlers.ts:262,372,373,382,391` |
| `provider:listAccounts` | `core/services/provider-accounts-state.service.ts:451` | `H/provider-account-rpc.handlers.ts:261,360,361,367` |
| `provider:getAmbientClaudeStatus` | `core/services/claude-ambient-status.service.ts:102` | `H/provider-account-rpc.handlers.ts:264,416,417,432` |
| `wizard:set-setup-model` | `core/services/providers-commit.service.ts:225` | `H/setup-rpc.handlers.ts:318,508` |
| `llm:listProviderModels` | `core/services/llm-provider-state.service.ts:144` | `H/llm-rpc-app.handlers.ts:238,309,959` |
| `llm:getProviderStatus` | `core/services/llm-provider-state.service.ts:180` | `H/llm-rpc-app.handlers.ts:230,301,341` |
| `llm:setApiKey` | `core/services/llm-provider-state.service.ts:227` | `H/llm-rpc-app.handlers.ts:231,302,439` |
| `llm:removeApiKey` | `core/services/llm-provider-state.service.ts:263` | `H/llm-rpc-app.handlers.ts:232,303,540` |
| `llm:setDefaultModel` | `core/services/llm-provider-state.service.ts:302` | `H/llm-rpc-app.handlers.ts:235,306,687` |
| `llm:setDefaultProvider` | `core/services/llm-provider-state.service.ts:343` | `H/llm-rpc-app.handlers.ts:234,305,645` |
| `ptahCli:list` | `core/services/ptah-cli-state.service.ts:88` | `H/ptah-cli-rpc.handlers.ts:76,113,128,141` |
| `auth:codexLogin` | `core/services/codex-sign-in.service.ts:136` | `H/auth/interactive-login-methods.ts:64`<br>`H/auth-rpc.handlers.ts:87` |
| `auth:codexLoginCancel` | `core/services/codex-sign-in.service.ts:187` | `H/auth/interactive-login-methods.ts:226`<br>`H/auth-rpc.handlers.ts:88` |

### L1 · Independent shell boot or updater only, host state, no per-tab reads

| RPC (V) | Caller (V) | Local backend (V) |
|---|---|---|
| `update:get-state` | `chat/update-dialog/update-dialog.service.ts:67` | `H/update-rpc.handlers.ts:40,60` |
| `update:mark-downloaded` | `chat/update-dialog/update-dialog.service.ts:113` | `H/update-rpc.handlers.ts:42,94` |
| `boot:getReadiness` | `core/services/boot-status.service.ts:267` | `H/boot-rpc.handlers.ts:53,71` |



## Incoming messages and implicit replies

**V** core/services/message-router.service.ts:184,326,344–374 dispatches individual and batched host messages. chat/services/chat-message-handler.service.ts:622–684 applies turn state and queue consumption ahead of normal stream processing, :708–731 handles snapshots and :932–992 rekeys identities. chat/services/chat-store/session-stats-aggregator.service.ts:133–173,229–249 updates live budget and list state. chat/services/chat-store/completion-handler.service.ts:52 and chat/services/chat-store/turn-end-handler.service.ts:97–101,185–210 are additional terminal paths. chat-state/session-mcp-status.registry.ts:67–102 has per-session and fallback status. A renderer subscriber can therefore affect more than transcript rendering.

**V** chat-routing/stream-router.service.ts:489,544–569 handles unroutable prompts and can post empty answers without an interactive surface. chat/services/chat-attention-action-dispatcher.service.ts:28–89 and chat/services/agent-permission-responder.ts:81,111,147 can answer outside the card. chat/services/chat-attention-host-message-handler.service.ts:375–445 rechecks controller snapshot, workspace and session. Check canvas/canvas-detail/canvas-lane-view.component.ts:161,318, chat/components/organisms/message-bubble.component.ts:551 and chat/services/chat.store.ts:484,508 as alternate entry points. chat-state/tab-manager.service.ts:1594,1679,1711,1732,3551–3591 and chat/services/message-sender.service.ts:627–659 matter even for an unbound tab. The abort listener skips supersession but can substitute tabId for a missing session ID on close/reset.

**V** Separate windows also carry messages. Display state/action/closed at E/windows/display-window.ts:317,340,376 pair with chat/components/templates/display-window/display-window-state.handler.ts:30 and chat/services/display-window/display-window-sync.service.ts:109. Git scope/setMode/closed at E/windows/git-window.ts:180,196,216 pair with chat/services/git-window/git-window-sync.service.ts:50. See also standalone listeners in chat/services/agent-session-adoption.service.ts:257,298 and chat-ui/organisms/artifacts/artifact-viewer.component.ts:442,472. **A** Keep window chrome local, disable remote Git and artifact surfaces and reject actions from detached views without a bound owner.

**V** Push cross-reference below includes producers and related references (some are relays, observers or constants). No direct emitter verified for attention:changed. Snapshot support exists at H/attention-rpc.handlers.ts:35–72 and B/agent-sdk/src/lib/permission/host-attention-coordinator.ts:140–152,318,358–359. That does not establish delivery.

**A** For every local push below a foreign ID is either a miss or a collision with local state. A missing ID can reach global subscribers or fallback state. Admit these messages only to the local partition, even on exact ID equality. M1 means use a worker equivalent or derive from worker state, with no implication the wire event exists. Only Machines envelopes enter the remote reducer after validation. L1 is shell-only. D stages exclude local controls even when corresponding output is visible.

| V message | V listener / routing | V producer or related backend reference | A policy |
|---|---|---|---|
| `usage:ledgerChanged` | `chat/services/vitals/usage-vitals.cache.ts:57,87` | `E/usage-import/usage-ledger-change-notifier.ts:84` | L1 |
| `attention:changed` | `chat/services/chat-attention-host-message-handler.service.ts:43,100` | Unverified | M1 |
| `attention:openTarget` | `chat/services/chat-attention-host-message-handler.service.ts:44,121` | `B/platform-electron/src/implementations/electron-host-attention-notifications.ts:135,148` | M1 |
| `git:turnChangeSet` | `chat/services/change-set/change-set.store.ts:285,434` | `R/chat/change-set/turn-change-set-recorder.service.ts:273` | D3 |
| `session:turnEnded` | `chat/services/change-set/change-set.store.ts:286,437`<br>`chat/services/chat-message-handler.service.ts:176,265`<br>`chat/services/session-git-stats/session-git-stats.store.ts:188,319` | `H/session-lifecycle-notifier.ts:134` | M1 |
| `session:turnFailed` | `chat/services/change-set/change-set.store.ts:287,440`<br>`chat/services/chat-message-handler.service.ts:177,268`<br>`chat/services/session-git-stats/session-git-stats.store.ts:189,320` | `R/chat/codex-host/codex-chat-event-callbacks.ts:165`<br>`H/session-lifecycle-notifier.ts:6,159` | M1 |
| `git:status-update` | `chat/services/change-set/change-set.store.ts:288,444`<br>`chat/services/session-git-stats/session-git-stats.store.ts:187,292`<br>`git-ui/services/review-diff.service.ts:287,293`<br>`git-ui/services/git-status.service.ts:534,546`<br>`git-ui/services/git-branches.service.ts:211,226` | `E/windows/git-window.ts:49`<br>`E/services/git-watcher.service.ts:112,1287` | D3 |
| `voice:providerError` | `chat/services/voice-provider-error.service.ts:38,41` | `H/voice-rpc.handlers.ts:369` | L1 |
| `harness:config-proposed` | `chat/services/harness-chat-proposal.store.ts:49,72,112` | `B/vscode-lm-tools/src/lib/code-execution/namespace-builders/harness-namespace.builder.ts:1166` | D4 |
| `agentSession:startupChanged` | `chat/services/agent-session-adoption.service.ts:257` | `H/chat-rpc.handlers.ts:586` | D4 |
| `artifact:published` | `chat/services/artifact-message-handler.service.ts:15,25` | `B/vscode-lm-tools/src/lib/code-execution/mcp-core/artifact-tool-handlers.ts:18,61` | D4 |
| `chat:chunk` | `chat/services/chat-message-handler.service.ts:157,191` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:402`<br>`B/agent-sdk/src/lib/helpers/session-lifecycle-manager.ts:559`<br>`R/chat/session/chat-runtime-profile.service.ts:222`<br>`R/chat/codex-host/codex-chat-host-ports.ts:777`<br>`R/chat/provider-session-host/provider-session-chat-host-ports.ts:243`<br>`R/chat/streaming/chat-stream-delivery-coordinator.service.ts:127,179,195`<br>`R/chat/streaming/chat-stream-broadcaster.service.ts:305` | M1 |
| `chat:streamSnapshot` | `chat/services/chat-message-handler.service.ts:158,194` | `R/chat/streaming/chat-stream-delivery-coordinator.service.ts:357` | M1 |
| `chat:complete` | `chat/services/chat-message-handler.service.ts:159,197` | `R/chat/session/chat-session.service.ts:1419`<br>`R/chat/session/chat-slash-command-router.service.ts:9,220,278`<br>`R/chat/streaming/chat-stream-broadcaster.service.ts:441,453` | M1 |
| `chat:error` | `chat/services/chat-message-handler.service.ts:160,200` | `R/chat/session/child-chat-session-host.adapter.ts:304`<br>`R/chat/codex-host/codex-chat-event-callbacks.ts:73`<br>`R/chat/streaming/chat-stream-broadcaster.service.ts:537` | M1 |
| `chat:sessionEnded` | `chat/services/chat-message-handler.service.ts:161,203` | `R/chat/streaming/chat-stream-broadcaster.service.ts:653` | M1 |
| `permission:request` | `chat/services/chat-message-handler.service.ts:162,206` | `B/agent-sdk/src/lib/permission/host-attention-coordinator.ts:96,105`<br>`B/agent-sdk/src/lib/sdk-permission-handler.ts:558,1523`<br>`R/chat/codex-host/codex-chat-approval-presentation.ts:198,285`<br>`R/chat/provider-session-host/provider-session-approval-presentation.ts:195`<br>`B/vscode-lm-tools/src/lib/code-execution/mcp-core/approval-prompt.handler.ts:106`<br>`B/vscode-lm-tools/src/lib/code-execution/browser-policy/browser-approval-card.ts:114` | M1 |
| `session:stats` | `chat/services/chat-message-handler.service.ts:163,209` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:523`<br>`B/agent-sdk/src/lib/sdk-agent-adapter.ts:399` | M1 |
| `session:stats-live` | `chat/services/chat-message-handler.service.ts:164,212` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:177` | M1 |
| `session:mcpStatus` | `chat/services/chat-message-handler.service.ts:165,215` | `R/chat/session/chat-session.service.ts:1053` | D4 |
| `session:id-resolved` | `chat/services/chat-message-handler.service.ts:166,218` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:242` | M1 |
| `ask-user-question:request` | `chat/services/chat-message-handler.service.ts:167,221` | `B/agent-sdk/src/lib/permission/host-attention-coordinator.ts:97`<br>`B/agent-sdk/src/lib/permission/ask-user-question.service.ts:104` | M1 |
| `ask-user-question:auto-resolved` | `chat/services/chat-message-handler.service.ts:168,224` | `B/agent-sdk/src/lib/permission/ask-user-question.service.ts:216` | M1 |
| `permission:auto-resolved` | `chat/services/chat-message-handler.service.ts:169,227` | `B/vscode-core/src/services/webview-message-handler.service.ts:481`<br>`B/agent-sdk/src/lib/sdk-permission-handler.ts:1609,1715`<br>`R/chat/codex-host/codex-chat-approval-presentation.ts:175,301,354`<br>`R/chat/provider-session-host/provider-session-approval-presentation.ts:148`<br>`B/vscode-lm-tools/src/lib/code-execution/browser-policy/browser-approval-card.ts:99` | M1 |
| `permission:prompt-cancelled` | `chat/services/chat-message-handler.service.ts:170,230` | `R/chat/codex-host/codex-chat-approval-presentation.ts:312`<br>`R/chat/provider-session-host/provider-session-approval-presentation.ts:211` | M1 |
| `permission:session-cleanup` | `chat/services/chat-message-handler.service.ts:171,233` | `B/agent-sdk/src/lib/sdk-permission-handler.ts:1883` | M1 |
| `session:metadataChanged` | `chat/services/chat-message-handler.service.ts:172,236` | `B/agent-sdk/src/lib/wiring/session-metadata-events.ts:81`<br>`H/session-rpc.handlers.ts:2309,2314` | M1 |
| `git:worktreeChanged` | `chat/services/chat-message-handler.service.ts:173,240` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:480,501`<br>`H/git-rpc.handlers.ts:496`<br>`B/vscode-lm-tools/src/lib/code-execution/ptah-api-builder.service.ts:1729` | D3 |
| `session:organizationChanged` | `chat/services/chat-message-handler.service.ts:174,253` | `H/session-organization-rpc.handlers.ts:32,513,522` | D4 |
| `session:compactionComplete` | `chat/services/chat-message-handler.service.ts:175,262` | `H/session-lifecycle-notifier.ts:5,107` | M1 |
| `session:subagentEnded` | `chat/services/chat-message-handler.service.ts:178,271` | `H/session-lifecycle-notifier.ts:186` | M1 |
| `gateway:sessionAttached` | `chat/services/chat-message-handler.service.ts:179,274` | `H/gateway-rpc.handlers.ts:159` | D4 |
| `gateway:sessionDetached` | `chat/services/chat-message-handler.service.ts:180,277` | `H/gateway-rpc.handlers.ts:171` | D4 |
| `agentSession:opened` | `chat/services/chat-message-handler.service.ts:181,280` | `R/chat/session/child-chat-session-host.adapter.ts:122,252` | D4 |
| `sessionHandoff:opened` | `chat/services/chat-message-handler.service.ts:182,283` | `R/chat/session/child-chat-session-host.adapter.ts:188,253` | D4 |
| `sessionHandoff:closePredecessor` | `chat/services/chat-message-handler.service.ts:183,286` | `H/session-handoff-closer.ts:35` | D4 |
| `agentSession:closeTabs` | `chat/services/chat-message-handler.service.ts:184,293` | `H/child-tab-close-coordinator.ts:132` | D4 |
| `sessionHandoff:linked` | `chat/services/chat-message-handler.service.ts:185,300` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:274` | D4 |
| `chat:queued-message-state` | `chat/services/chat-message-handler.service.ts:186,303` | `R/chat/follow-up/chat-follow-up-queue.service.ts:14,574` | D2 |
| `knowledge:injected` | `chat/services/knowledge-injection.store.ts:58,62` | `E/di/knowledge-composition.ts:77` | D4 |
| `voice:modelDownloadProgress` | `chat/services/voice-download-progress.service.ts:21,25` | `H/voice-rpc.handlers.ts:443,532` | L1 |
| `agent-monitor:spawned` | `chat/services/agent-monitor-message-handler.service.ts:155,187` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:316` | D4 |
| `agent-monitor:output` | `chat/services/agent-monitor-message-handler.service.ts:156,176` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:390` | D4 |
| `agent-monitor:exited` | `chat/services/agent-monitor-message-handler.service.ts:157,190` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:449` | D4 |
| `agent-monitor:expired` | `chat/services/agent-monitor-message-handler.service.ts:158,193` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:518,539` | D4 |
| `agent-monitor:permission-request` | `chat/services/agent-monitor-message-handler.service.ts:159,198` | `B/agent-sdk/src/lib/permission/host-attention-coordinator.ts:83`<br>`B/agent-sdk/src/lib/sdk-permission-handler.ts:635` | D4 |
| `agent-monitor:reparented` | `chat/services/agent-monitor-message-handler.service.ts:160,203` | `B/cli-agent-runtime/src/lib/wiring/agent-events.ts:342` | D4 |
| `agent-monitor:action-notice` | `chat/services/agent-monitor-message-handler.service.ts:161,215` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:429`<br>`B/cli-agent-runtime/src/lib/wiring/agent-events.ts:377` | D4 |
| `agent-monitor:message-receipt` | `chat/services/agent-monitor-message-handler.service.ts:162,239` | `B/cli-agent-runtime/src/lib/wiring/agent-delivery-push-sinks-registration.ts:78` | D4 |
| `agent-monitor:parent-delivery` | `chat/services/agent-monitor-message-handler.service.ts:163,247` | `B/cli-agent-runtime/src/lib/wiring/agent-delivery-push-sinks-registration.ts:96` | D4 |
| `session:activity-overdue` | `chat/services/agent-monitor-message-handler.service.ts:164,227` | `B/cli-agent-runtime/src/lib/wiring/sdk-callbacks.ts:435` | M1 |
| `surface:updated` | `chat-routing/surface-update-inbox.service.ts:49` | `B/vscode-lm-tools/src/lib/surface/surface-push.ts:23`<br>`B/vscode-lm-tools/src/lib/code-execution/namespace-builders/dashboard-namespace.builder.ts:78` | D4 |
| `planLimits:changed` | `core/services/plan-limits.store.ts:172,371` | `H/plan-limits-broadcaster.ts:152` | L1 |
| `agent:cliInstallProgress` | `core/services/cli-setup.service.ts:106,153` | `H/cli-setup-rpc.handlers.ts:135` | L1 |
| `provider:accountsChanged` | `core/services/provider-accounts-state.service.ts:180,240` | `H/provider-account-rpc.handlers.ts:755` | L1 |
| `session:plan-mode-changed` | `core/services/autopilot-state.service.ts:70` | `B/agent-sdk/src/lib/permission/exit-plan-mode.service.ts:109`<br>`B/agent-sdk/src/lib/sdk-permission-handler.ts:880,1901` | M1 |
| `auth:codexLoginStatus` | `core/services/codex-sign-in.service.ts:22,59` | `H/auth/interactive-login-methods.ts:253` | L1 |
| `workspaceChanged` | `core/services/electron-layout.service.ts:163`<br>`core/services/vscode.service.ts:113` | `E/activation/workspace-restore.ts:173,188` | L1 |
| `machines:event` | `machines-ui/services/machines-feed.ts:40,64` | `B/remote-machines/src/lib/machines-service.ts:126,668` | M1 |
| `machines:state` | `machines-ui/services/machines-feed.ts:41,70` | `B/remote-machines/src/lib/machines-service.ts:829` | M1 |
| `git:operationOutput` | `git-ui/services/git-operation-output.service.ts:38,41` | `E/windows/git-window.ts:50`<br>`H/git-rpc.handlers.ts:666` | D3 |
| `file:content-changed` | `git-ui/services/review-diff.service.ts:288,304`<br>`git-ui/services/file-content-changes.service.ts:27,30` | `R/chat/codex-host/codex-chat-event-callbacks.ts:124`<br>`E/services/git-watcher.service.ts:115,1146` | D3 |

## Settings and identity outside RPC

| V trigger and storage boundary | V scope and absent-ID behavior | A stage 1 disposition |
|---|---|---|
| Open, switch, restart, workspace change at chat-state/tab-manager.service.ts:616–692,3401–3448 and chat-state/tab-workspace-partition.service.ts:535,639,690 | Bare session lookup, legacy and workspace localStorage. chat-state/tab-persistence.ts:115–165,376,440 spreads tab data but clears transient state including streamingState and attachedBinding. | Persist versioned owner and draft separately from runtime binding. Parse before any lookup, probe or tab cleanup. |
| Conversation restore and workflow links at chat-state/conversation-registry.service.ts:382,475 and chat-state/workflow-session-index.service.ts:106,131 | Controller browser storage can restore stale local associations. | Keep local indexes isolated. No remote association by title, path, workflow or ID alone. |
| Draft, manual queue wrap-up and command history at chat/services/composer-draft.store.ts:36–42, chat/services/chat-store/follow-up-queue.service.ts:71–80, chat-state/command-center-records.ts:45,91 | In-memory draft, sessionStorage keyed by session and controller command records respectively. | Keep draft by owner and tab, protect unsent changes. No remote wrap-up flag or command history lookup (D2). |
| Resize inspector, switch limits view, arrange panes at chat/services/session-inspector/inspector-dock-width.store.ts:67–86, chat-ui/molecules/session/plan-limits/inspector-limit-view.store.ts:37–46 and canvas/canvas-layout-persistence.service.ts:233,361,385 | Local display preferences, layout persists references independently of a backend session. | L1 for visual choices. Restore panes by tab identity only, suppress controller spending data. |
| Theme, shell state, microphone and dismissals at core/services/theme.service.ts:267–491, core/services/app-state.service.ts:893–941,1347–1394 and core/services/vscode.service.ts:289,337–349 | Theme mirrors and renderer state, host state bridge E/ipc/ipc-bridge.ts:742,770. No session required. | L1 for input and appearance, no inferred authority to read workspace or apply defaults. |
| Local model, effort, autopilot, plan, notices and waiting rules | See mode and permission paths above. Settings with no session can still affect the next local chat. | Only explicit default-mode save under 3.3 can cross from tab to local settings. App preferences for wait rules and separate close/quit choices belong to shell settings. Pass confirmed wait rules to machine, never compute an answer from local clock. |

## Routing decision

**V** machines-ui/services/machines-api.ts:39–144 already exposes machines:list, machines:retry, machines:readiness, machines:workspaces, machines:sessions, machines:session.attach, machines:session.detach, machines:session.replay, machines:session.start, machines:session.continue, machines:session.stop and machines:permission.respond. See B/remote-machines/src/lib/machines-rpc.handlers.ts:184–185,240–300, machines-ui/services/machines-store.ts:1664–1666,1686–1705,1887–1916,1928 and machines-ui/services/machines-feed.ts:40–70,101–113,158–168. These calls use explicit machine selection where applicable. Stop at :138 sends machineId and sessionId only. A work revision is absent.

**A — Option 1, recommended.** Put one typed operation dispatcher in a shared frontend contract library at the boundary between chat state/intents and effectful services. Bind adapters in the host composition root. Require an immutable target for commands, subscriptions, effects, callbacks and teardown. Resolve it from the tab, row or background work record at intent creation. Run policy **before** constructing local services, optimistic updates, slash expansion, queue logic, attachment reading, RPC, host posts or timers. Separate local, machine and presentation implementations. Reuse Machines transport through an adapter below UI libraries to avoid circular imports. A host without that adapter exposes an unavailable reason. Local Electron and shared webview flows keep their existing adapters.

**A** Declare each operation once with payload, target requirements, capability, stage and visible reason. Require a complete typed policy map for the action union and test the UI against it. Missing entry, invalid owner, outdated grant, offline state or unsupported worker returns unavailable before dispatch. Never retry locally. Make mode persistence a dedicated default-only command with no live-session lookup, gated by an explicit choice and worker confirmation when live. A route to local autopilot with sessionId omitted is unsafe. The cost is moving direct effects, globals and teardown behind the contract. Enforce boundaries on imports and injection so a newly added service cannot quietly bypass it.

**A — Option 2.** Intercept at the common RPC client plus renderer message bridge. It is easier to log and reject names centrally and useful as a second assertion. Alone it cannot infer owners of no-ID calls, distinguish colliding IDs, stop local optimistic state, intercept native drops or isolate incoming subscriptions. Async tasks can outlive focus. Retrofitting explicit owner metadata would still require changing callers. Use this as defense in depth with option 1. A global “active tab is remote” switch breaks simultaneous local work.

### Tab and background state

**V** chat-types/chat-types.ts:589–621 defines TabState with id, nullable claudeSessionId and optional providerId among other fields. The tab and persistence sites above do not supply the required machine/session identity.

**A** Persist a discriminated target on creation, including the period before first send. One possible shape follows.

```ts
type ChatTarget =
  | { kind: 'local', sessionId: SessionId | null }
  | { kind: 'machine', machineId: string, workspaceId: string,
      remoteSessionId: string | null, machineLabel: string }
```

**A** Maintain one source of truth. During migration expose claudeSessionId only for local targets and leave it null for remote tabs. Null alone is dangerous because Send can start locally. Scope lookup by discriminant, stable pairing identity and session ID, with workspace as grant context. Key pending starts by machine, tab ID and generation until the worker binds them. Atomically rekey indexes and reject stale callbacks. Include owner and stream epoch in message, card, tool, usage, attention and dedup keys. Display a textual machine label in tab lists, panes, messages, notifications and confirmations. A label is never a routing key.

**A** Migrate only known pre-feature records to local. Quarantine invalid new records and unpaired machines. Never reinterpret a remote record as local, even when offline. Persist draft protection and outstanding work references without secrets. Keep a longer-lived owner store for attachment, confirmed mode/model/effort, grants, sequence, pending answers, client of origin, worker work ID and generation. Rebuild from fresh machine lists and replay after launch. Closing a view must not destroy a background subscription. Worker-confirmed idle, ownership and conditional stop need explicit evidence beyond the current session-only stop call.


## Local stream versus Machines replay

**V** Local references below use AC = chat-streaming/accumulator-core.service.ts:258–661, SH = chat-streaming/streaming-handler.service.ts:322–426,474–478,595–617, CH = chat/services/chat-message-handler.service.ts:622–731, SR = chat-routing/stream-router.service.ts:343–375. State fields are in chat-types/chat-types.ts:53–169. Machines references use R = machines-ui/services/session-event-reducer.ts:68–446, T = machines-ui/services/transcript-events.ts:35–166, Vld = machines-ui/services/transcript-event-validators.ts:154–375, RT = machines-ui/utils/remote-transcript.ts:54–185. A field accepted by validation need not be accumulated, displayed or acted upon.

| V field or event | V local pipeline | V Machines reducer and projection | A stage 1 consequence |
|---|---|---|---|
| sessionId, mode, drivenBy, recovery | SR routes by tab/session, CH can rekey after resolution. | R68–93 follows a session. mode describes remote access/transport, drivenBy a snapshot holder. No machineId in this state. | Bind outside R to machine and session. Never infer permission mode or ownership from this mode. |
| epoch, seq, last, target, held, fromSeq, headSeq, afterSeq | SH processes chunks, CH handles snapshots. chat/services/chat-store/session-history-replayer.service.ts:513–558,1119–1207 seeds history with replay fences. | R201–314 tracks log epoch and watermarks, skips duplicates, holds bounded ordered gaps and requests replay. Snapshot resets cursor, pending and turn state. | Use worker cursor, resync on discontinuity and hold actions during catch-up. |
| worker:baseline.events vs snapshot events | Local resync merges with local history state. | R201–234,323–335 filters malformed snapshot entries, but baseline requires all valid, replaces transcript and clears permission lists. Bad payload can advance last. | Rehydrate waiting and outcome state independently. Test gaps spanning a baseline. |
| id, eventType, messageId, timestamp, sessionId, source, parentToolUseId, toolCallId, blockIndex | AC indexes flat events within routed state. | T137–166, Vld154–160 validate required first four and optional rest, guard key collisions and transform display values. R383–389 takes chat:chunk payload.event. | Check outer identity before ingest and reject contradictory inner identity. |
| events, eventsByMessage, messageEventIds | AC incrementally indexes capped events, message starts and children. | T35–105 combines slots, concatenates stream deltas, prioritizes definitive history/complete data and dedups unslotted IDs. RT54–89 recreates maps and ordered unique starts, skips child starts as top-level rows. | Feed canonical events once. Never append an already assembled slot as another delta. |
| eventCap, resyncOwnerPredecessors, latestTodoWrite, revision, messageRevisions, structuralRevision, pendingStats.cost/tokens/duration | Local incremental state supports eviction, anchors, revisions and late stats. AC590–609 preserves latestTodoWrite across compaction. | RT71–112 starts fresh and does not maintain these fields beyond initializer defaults. | Specify invalidation, paging and retention explicitly before using incremental normal views. |
| message_start.role, clientMessageId, imageCount, inboundPeer.label/beforeClientMessageId, currentMessageId | AC258–314 dedups starts, sets current message and clears pending state. | Vld200–210, RT57–65,85–91 use role and ID, no currentMessageId update. | Reconcile client echo within owner. Add assistant machine label from trusted owner. |
| text_delta.delta, blockIndex, textAccumulators | AC314–385 accumulates by message and block. | RT92–101 sets messageId-block-index from folded delta, strips spoken blocks for assistant and applies remoteMarkdown. | Keep remote display filtering. |
| thinking_start, thinking_delta.delta/signature, signature_delta.signature, blockIndex | AC314–385,572–577 indexes thinking and signature. | Vld212–217,259 and RT102–107 project thinking delta by message and index. No separate signature accumulator. | Preserve ordering and signature events in replay. |
| tool_start.toolCallId/toolName/isTaskTool/toolInput/agentType/agentDescription/agentPrompt, toolCallMap | AC386–438 builds call associations and tracks input. | Vld218–226, RT71–112,163–185 retain events and build indexes without populating toolCallMap directly. | Share pure indexing, avoid activating local monitors. |
| tool_delta.delta, toolInputAccumulators | AC386–438 guards finalized calls. | RT108–110 sets toolCallId-input from folded delta. | Check final-before-delta and duplicate replay. |
| tool_result.output/isError/isPermissionRequest | AC439–482 replaces result state and informs monitor. | Vld228–233, RT126–159 project failed tools and inert content without local callbacks. | No controller file links, permission inference or tool execution. |
| agent_start.agentId/agentType/agentDescription/agentPrompt/toolCallId/teammateName/taskId/workflowRunId/workflowName | AC486–538 coordinates session and agent stores. | Vld234–244 validates, RT54–66,163–185 uses builder data and inert background dependency. | Show child output from worker only. D4 for controls. |
| message_delta.tokenUsage.input/output, message_complete.stopReason/tokenUsage/contextTokens/cost/duration/model, currentTokenUsage | AC549–569 updates usage and child completion. | Vld245–258 allows these fields. RT does not set currentTokenUsage. R320–394 has no session:stats reduction. | Persist worker-confirmed model and usage separately. Missing means unavailable. |
| compaction_start.trigger/preTokens, compaction_complete.trigger/boundaryId/measurement.source,boundaryId,preTokens,postTokens/idleCompaction.preTokens/preTokens/postTokens/durationMs | AC579–609 resets dedup and returns replacement state and measurement. | Vld260–278 accepts fields. No special RT/R reset on these flat events. | Use authoritative worker boundary and baseline, no local switchSession. |
| background_agent_started/completed/stopped.toolCallId/agentId/agentType/agentDescription/teammateName/outputFilePath/tabId/status/result/cost/duration | AC612–659 drives stores. | Vld279–308 validates per variant. RT does not drive those stores. | Treat paths and tab IDs as worker data. |
| background_tasks_snapshot.sessionId/tasks[].taskId/taskType/description/command/status | AC612–659 updates background state. | Vld309–322 validates running task summaries. R has no derived background ownership. | Never infer idle from turnId alone. |
| agent_progress/status/completed.parentToolUseId/taskId/description/summary/status/errorMessage/totalTokens/toolUses/durationMs/lastToolName/outputFile/agentId/workflowRunId/workflowName, native.provider/agentThreadId/activityId/cycleId/cycleOrdinal/kind | AC612–659 dispatches monitor updates. | Vld162–193,323–362 checks task vs native variants. RT does not dispatch them. | Render supplied data without local child queries. Codex controls D4. |
| turn_state.phase/revision/backgroundTasks/sessionCrons/terminalReason/lastAssistantMessage/error/consumedClientMessageId/retirementOnly | CH622–684 applies before accumulation, AC661 skips. | Vld363–375 accepts it. R337–345 separately sets turnId on worker:turn.begin, clears timeouts, nulls turnId on end/interrupted. | Derive running, sleeping and waiting from authoritative work state. Disable queue. |
| permission:request.id/toolName/toolInput/timestamp/description/timeoutAt/toolUseId/agentToolCallId/sessionId, canAlwaysAllow | Local handler and card use request routing, deadlines and always eligibility. | R370–382,413–446 dedups pending by id, requires finite nonnegative timeoutAt, sanitizes display fields, copies optional last three IDs but no canAlwaysAllow. | Represent unlimited and finite waits explicitly, show only worker-eligible Always. |
| pendingPermissions, timedOutPermissions, worker:permission.answered.requestId/by, question answers and source | Local host auto-resolution, cleanup and question listeners appear in push table. | R346–369 removes by requestId, retains bounded timeout cases. No durable full outcome or question branch in R. | Replay one final outcome per request including source, resolve races on worker, never default-answer on renderer teardown. |
| chat:complete/error/sessionEnded, session:turnEnded/turnFailed/id-resolved/stats, permission:auto-resolved/session-cleanup | CH and separate terminal, stats and permission handlers above. | libs/worker-protocol/src/lib/frames.ts:57–79 lists captured events. R320–394 advances last on unhandled types without equivalent local effects. | Map each explicitly or require worker snapshot evidence. Do not forward into unscoped host router. |

**V** machines-ui/utils/remote-markdown.ts:37–39,112, machines-ui/utils/display-text.ts:9–17 and machines-ui/components/remote-session-view/remote-transcript.component.ts:177–200 restrict markup, hidden characters and link interaction. **A** Preserve those limits when moving to normal components. Reuse pure builders after worker reduction, with owner-bound presentation callbacks. Do not instantiate the entire local stream pipeline for replay.


## Regression evidence

**V** Existing test declarations and assertions of intent, grouped by fixture. Inspected only. They protect the local and Machines behaviors individually. **A** Keep them as positive controls when introducing owner routing.

| V spec and lines | V behavior exercised |
|---|---|
| `chat-state/tab-manager.persistence.spec.ts:154,195` | writes no streamingState — the readers null it, so persisting it is waste<br>keeps each finalized message and its execution tree — nothing re-fetches them on restore |
| `chat/services/file-link-router.service.spec.ts:219` | falls back to the active workspace root with no origin at all |
| `chat/services/closed-tab-session-ender.service.spec.ts:130` | idle close with a real session sends exactly one chat:abort for that session |
| `chat/services/message-sender.service.spec.ts:397,754` | keeps an enqueued continue pending until its echo or consuming terminal<br>validates and continues a background tab's session against ITS workspace, not the active one |
| `chat/services/chat-store/follow-up-queue.service.spec.ts:228,257` | settles delivery without appending to a tab that switched sessions<br>returns false when admission beats the queued withdrawal RPC |
| `chat/services/chat-store/history-paging.service.spec.ts:122,172` | deduplicates same-tick manual-click and auto-load routes<br>hides a stale cursor and returns stale without replaying |
| `chat/services/chat-store/session-loader.service.spec.ts:367,458` | requests no output page at restore until a card is expanded, then pages it once<br>drops an output page that resolves after its tab closes or rebinds |
| `chat/services/chat-store/session-liveness-reconciler.service.spec.ts:182,202` | keeps failed candidates pending and re-probes after a new history registration<br>retries a failed probe once when candidates change at the same generation |
| `chat/components/molecules/chat-input/chat-input.component.spec.ts:386` | clears only the sending tab draft when the user switches tabs during the send |
| `chat-routing/stream-router.service.spec.ts:460,484` | routeStreamEvent twice for the same event is idempotent — no duplicate session entries<br>routeStreamEvent without a sessionId-resolved conversation and without originTabId returns null |
| `chat-ui/molecules/permissions/permission-request-card.component.spec.ts:108,131` | requests expiry exactly once at the deadline and releases the shared clock<br>requests expiry once when mounted after the deadline with a stale clock value |
| `chat-streaming/permission-handler.service.spec.ts:218,311` | closes an unroutable permission without recording a hard deny<br>removes the request and posts SDK_PERMISSION_RESPONSE |
| `H/config-rpc.handlers.spec.ts:436,515` | seeds permission handler from saved autopilot config when enabled<br>threads applyTo:workspace into the workspace-scoped model write |
| `machines-ui/utils/remote-transcript.spec.ts:103` | history plus the live copy of a message renders like one copy |
| `machines-ui/services/machines-store.spec.ts:135,160,252,262` | duplicates and a gap across a reconnect render equal to no disconnect<br>a failed re-attach in main makes the store replay from its cursor<br>history and live events of the same message are idempotent<br>a new epoch resets the session cursor and replays from 0 |
| `machines-ui/services/session-event-reducer.spec.ts:64,74,110` | drops duplicates by seq<br>holds events past a gap, asks for one replay from last, then drains<br>a baseline applies past a gap and replaces the transcript |

## Automated proof of isolation

**A — Proposed acceptance suite, stage 1.**

1. Create a strict fake controller with two local sessions (one first active) and two paired workers. Give all three owners the same valid session UUID, request, message, tool and turn IDs, different sentinel text and settings. Include an unbound remote draft, an unpaired restore and a remote session with no local match. Fail immediately on any unmatched read, write, post, IPC or subscription. Record owner, operation, payload, stack and initiating action before awaiting. Reject calls without a known origin from tab code.
2. Run real chat components, stores and handlers against instrumented RPC client, raw renderer postMessage, host bridge, Electron IPC dispatch, SDK adapter, local files/editor, Git, MCP, picker, clipboard image, notifications and storage. Also run shared-host adapters. Spy below wrappers so direct posts and lazy injected constructors count. Snapshot local tabs, prompts, active SDK sessions, default settings and storage before and after. Allow only exact machine operations with expected owner and arguments, scoped draft/layout/input effects, explicit copy, safe local presentation and the separately asserted default-only save. A wildcard machines namespace would permit machine administration.
3. Generate cases from the action manifest and independently enumerate component outputs, menu items, shortcuts, notification actions and host commands. Require policy coverage in both directions. Ban direct injection/import of transport, local stores with effects and native globals outside adapters via dependency rules and AST checks. Include a deliberately unclassified action and a prohibited raw post as negative controls. Both must fail the suite.
4. Mount unfocused and active tabs, hover, expand, scroll, switch workspace, reload layout, start, send, continue, refuse in-flight, stop, close/reset, reopen, background, restart and quit. Exercise every ledger group from keyboard, menu and alternate windows, including disabled actions invoked directly. Flush effects, debounce, polling, deadlines, animation frames, cancellation and teardown. Assert zero controller reads as well as zero writes. Verify unchanged slash text, preserved draft, inert paths, no paste upload, no local CLI discovery and no queued retry.
5. Replay batches with gaps, duplicate baseline, old epoch, missing origin, malformed IDs, delayed page/permission/status and local pushes during remote focus. Rebind a tab before responses arrive. Assert unique transcript and outcomes, machine labels, no orphan auto-deny or empty question answer, no local usage fallback and no cross-owner mutations. Run concurrent genuine local sends and approvals and assert their exact expected controller trace, so disabling all controller activity cannot pass.
6. Cover all initial modes including disabled autopilot, plan changes, no-live saves, refused live idle changes, lost confirmations and save failures. Assert worker confirmation precedes the single allowed default write when live. Verify first active and same-ID local sessions unchanged. Test unanswered ordinary approvals indefinitely, question deadlines including unlimited, finite hook limits, earlier gateway deadline, competing clients, duplicate and late answers, Always exceptions, offline changes and restart with unresolved outcomes.
7. Test close versus quit preferences independently including draft cancel, pending or unknown start, offline and catching up, sleeping children, background attention, watch-only and other-client work. Race stop against a new turn. Verify exact named work, no delayed stop, partial quit failures before local disposal and background rediscovery from worker after restart. Force transport loss and assert no implicit abort.

**V — Scope of evidence.** Static references and test declarations only. No product changes, builds or test runs. **A** Conditional reachability, dynamic dispatch and unobserved host-specific producers remain runtime verification targets. The ledger is a review aid, not a runtime allowlist.

