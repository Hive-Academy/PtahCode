# Implementation Plan - TASK_2026_2661_764f (G25: bots in the main chat)

Labels: **V** = verified in source at `027fab21f7`. **A** = assumption; the named check resolves it.
Shorthand: `BE` = `libs/backend`, `FE` = `libs/frontend`, `SH` = `libs/shared/src/lib/types`,
`RPC` = `BE/rpc-handlers/src/lib`, `BOT` = `BE/bots/src/lib`, `SDK` = `BE/agent-sdk/src/lib`,
`DB` = `BE/persistence-sqlite/src/lib`.

Revision 3, after three rounds of independent review.

## Goal

A bot conversation opens as a normal chat tab. The tab has the full composer (text, voice, files,
images, mentions), tool cards and permission prompts. Every command of that tab goes to the bot
service, so each turn keeps the bot rules, the bot memory owner and a run record. The Bots tab
keeps create, edit and run history; its "Talk" button opens the chat tab. The old panel is removed
last.

## Invariants (the review checks these)

- **I1 One entry for turns.** A model turn of a bot session starts only from the bot run pump
  (`BOT/bot-run-pump.ts:676`, `dispatchLocked`). No chat, session, config, surface, peer, gateway,
  remote, notifier or watchdog path starts or continues a bot turn by itself.
- **I2 Identity, not the client, decides.** The backend finds a bot session by its stored identity
  (link table, metadata marker, provenance), as the ownership guard does today
  (`RPC/bots/bot-session-ownership.guard.ts:183`). A bot tab has a stored identity **before** it
  accepts input (see "Open"). A tab flag in the renderer is only for display.
- **I3 Fail closed.** If the bot store cannot answer, a command on an unknown or bot-marked
  session is refused (`BOT_POLICY_UNAVAILABLE`), as today.
- **I4 No admission, no turn.** Every input into a bot-marked session needs a pump admission: the run
  id of a `starting` or `running` run of that link, checked against the run row. The check sits at
  the lowest common send point, `SessionStreamPump.sendMessage`, plus `executeSlashCommandQuery`
  (reached from `SDK/sdk-agent-adapter.ts:2931` and from in-process senders such as
  `SessionLifecycleManager.sendIdleCompact`, `SDK/helpers/session-lifecycle-manager.ts:1076-1088`, and the
  cancellation-recovery continuation, `SDK/helpers/session-lifecycle/session-query-executor.service.ts:2317-2368`,
  `false-cancellation-guard.ts:492-593`), not only at the RPC layer. Idle compaction is off for bot
  records (`SDK/helpers/compaction/idle/idle-compaction.service.ts:398-477`). The false-cancellation guard
  creates no recovery continuation for bot sessions; the pump settles the run. Launch and resume without an active
  run already fail closed (V, `SDK/helpers/sdk-query-options-builder.ts:1675-1710`,
  `RPC/bots/sqlite-bot-run-policy.provider.ts:91`).
- **I5 Rules apply to every tool call.** The bot policy gate (`SDK/permission/bot-run-policy-gate.ts:143`)
  stays first in `PreToolUse` and `canUseTool`. Nothing in this plan changes its order.
- **I6 The level is the bot's.** A bot session's permission level comes from its approval mode. No
  client, local or remote, changes it in the tab; the user edits the bot.

## Codebase evidence

| Evidence (V) | Location | Implication |
|---|---|---|
| Bot turns stream through the normal broadcaster, keyed by the link `tabId` and `sessionId` | `RPC/chat/streaming/chat-stream-broadcaster.service.ts:397,616,720`; bot stale-attach check `:332-351` | The tab renders a bot turn with the normal transcript and tool cards. No second stream. |
| The panel ignores stream events and polls | `FE/bots-ui/src/lib/bot-conversation.store.ts:99,771,902-925` | Replace polling by one push event. |
| Link `tabId` is made by the pump at the first claim when no active link exists | `BOT/bot-run-pump.ts:997-1002`; table `DB/migrations/0105_bot_runs.ts:46` | A new bot tab has no identity until then. "Open" must create the link first. |
| Guarded chat methods | `RPC/handlers/chat-rpc.handlers.ts:392,406,430,479,665,681,751,807,826` | These become routed or stay refused (table below). |
| The ownership guard is injected into the chat handlers | same lines | The router replaces it there and is a required dependency. |
| Live sends go through `sendMessageToSession` and the stream pump | `SDK/sdk-agent-adapter.ts:2931-2961` | The admission check (I4) sits at the stream pump. |
| Other senders into live sessions: `surface:action`, lane completion notifier, agent report router, parent delivery drainer, peer session messenger, chat-session internal send | `RPC/chat/session/surface-submit-turn.service.ts:233-260,308`; `BE/remote-access/src/lib/policy/remote-capability-registry.ts:665`; `BE/cli-agent-runtime/src/lib/cli-agents/lane-completion-notifier.service.ts:513,803`; `agent-report-router.service.ts:589,973`; `parent-delivery/parent-delivery-drainer.service.ts:394`; `SDK/peer-sessions/peer-session-messenger.service.ts:128`; `RPC/chat/session/chat-session.service.ts:5415` | Each passes the admission check (I4); each gets a test. |
| `chat:abort` is also sent on tab close and tab reset (`source`) and by carry-over, Spaces, command center and apps pages | `FE/chat/src/lib/services/closed-tab-session-ender.service.ts:65-73`; `message-sender.service.ts:725-740` | Only an explicit user stop maps to `stop`. |
| `chat:resume` returns events, stats and activation results | `RPC/chat/session/chat-session.service.ts` (`resumeSessionUnderIntent`) | Routed resume must return the same shape from a read. |
| Watchdog recovery resumes a session, then sends a recovery prompt | `RPC/chat/session/chat-session.service.ts:5358-5420` | The design skips bot sessions in recovery; the pump settles the run. |
| Gateway bridge calls the agent adapter directly after its bot check | `BE/gateway-chat-bridge/src/lib/gateway-chat-bridge.ts:483-505,967-1045` | Keep the refusal; I4 covers the adapter call. |
| Session guarded methods | `RPC/handlers/session-rpc.handlers.ts:1135,2127,2233` | Stay refused. |
| Config: model switch refused for bot sessions; the autopilot toggle checks remote callers | `RPC/handlers/config-rpc.handlers.ts:263,441-445,698,709,720` | I6: refuse the toggle for bot sessions from every source. |
| Service API: `start`, `message` (modes `queue`, `steer`, `if-idle`), `stop`, `status`, `rollover`, `runs`; slash text refused | `BOT/bot-conversation.service.ts:130,179,187,285,296,331,368,408,445` | Withdraw, promote-to-steer and open are new. |
| `bots:message` takes `prompt`, `clientMessageId`, `mode`, no attachments | `SH/rpc-bots-conversation.schemas.ts:138-140` | Files and images need a schema and storage change. |
| Run source `ui`, `cli`, `internal` with a SQL `CHECK` | `SH/rpc-bots-conversation.schemas.ts:45`; `DB/migrations/0105_bot_runs.ts:80` | New nullable `channel` column via `ADD COLUMN ... CHECK` (precedent `0062`). |
| Chat attachments `files?: string[]`, `images?: InlineImageAttachment[]` | `SH/rpc/rpc-chat.types.ts:142-144,240-242` | Reuse the shapes. |
| Tabs and read-only precedent `attachedBinding` | `FE/chat-state/src/lib/tab-manager.service.ts:1152,991,2406,630`; `FE/chat-types/src/lib/chat-types.ts:612-634` | Add a `bot` binding to `TabState`. |
| Composer: `@` and `/` triggers, attachments, read-only mode, voice stage | `FE/chat/src/lib/components/molecules/chat-input/chat-input.component.ts:431,436,868,346-390,1459` | One composer; the bot tab filters the menus. |
| Voice capture; Voice surface | `FE/chat/src/lib/services/voice-input.service.ts:91,143`; `FE/chat/src/lib/services/chat-voice/`; `navigation-drawer-surfaces.component.ts:32` | Voice text uses the same send path. |
| Remote: `bots:start/message/stop/...` host-only on purpose; `chat:*` shared | `remote-capability-registry.ts:165-173,377-395` | Until Q3 is answered and G25-5 merges, the router refuses routed commands from a remote source. |
| Another host owns the active run: refused "owned by another host" | `BOT/bot-run-pump.ts:1043-1054` | The tab shows that state. |
| `session:list` hides bot sessions | `RPC/handlers/session-rpc.handlers.ts:755` | Bot tabs reopen from the Bots tab and the new-chat picker. |

## Architecture decision

- **Chosen: a backend command router plus a send-seam admission.**
  - New `RPC/bots/bot-chat-command.router.ts` replaces each `assertNotBotOwned` call in
    `chat-rpc.handlers.ts` with `route(method, ids, params, source)`. It returns `ordinary` (the
    handler continues as today), a result made by `BotConversationService`, or a refusal. It reuses
    the guard's identity lookup and fail-closed rules (I2, I3). It is a required dependency; the
    host composition tests fail without it (`apps/ptah-electron/src/di/expected-resolvable.ts:123`,
    the `cli-engine` composition spec).
  - New admission check in agent-sdk at the common send point `SessionStreamPump.sendMessage`, and
    in `executeSlashCommandQuery`: input for a record with `botId` requires
    `options.botAdmission = { runId }`. The check asks the bot policy provider for the active run of
    that session and compares the id. Only the bot session host adapter
    (`RPC/bots/bot-session-host.adapter.ts:234`) passes it. In-process senders get no admission, so
    their input for a bot session is dropped (idle compaction, recovery continuation, notifiers).
- **Rejected: a renderer-side switch** (bot tabs send `bots:message`, others `chat:*`). A phone, a
  gateway, a surface action or an old renderer could still reach the session.
- **Rejected: running bot turns through `chat:continue` and writing the run row afterwards.** It
  breaks I1 and the durable queue (steer reservation, rollover hold).
- **Open.** New `bots:open { botId, workspaceRoot }` gets or creates the direct conversation **and**
  its active link with a `tabId` (session id still null) in one transaction, and returns
  `{ conversation, tabId }`. The pump uses an existing link without a session instead of making a
  new tab id (`bot-run-pump.ts:997-1002` changes). The renderer creates the tab with that `tabId`, so
  every later `chat:*` call carries a bot identity (I2). `chat:start` with that tab id is refused by
  the existing `assertCanStartOrdinaryChat` (`bot-session-ownership.guard.ts:242`).
- **Tab model.** `TabState.bot = { botId, conversationId }`. The tab follows the active link: on
  rollover it re-attaches to the new link `tabId` and `sessionId`. One bot tab per bot and
  workspace; opening it again focuses it.
- **Push, not polling.** New event `bots:conversation-changed` with the `BotConversation` snapshot
  (phase, active run, queue, active link, rollover prompt), sent on every change.

## Command table (router)

| Command | In a bot tab | Bot service call |
|---|---|---|
| `chat:continue` (send) | routed | `message(mode: 'queue')`; dispatches at once when idle |
| `chat:start` with a bot tab id | refused (`BOT_SESSION_OWNED`) | - (the tab opens with `bots:open`) |
| `chat:resume` | routed to a read | history of the active link in the `chat:resume` result shape; `activate` ignored; no turn |
| `chat:abort` with source user stop | routed | `stop`: settles the active run `stopped`, cancels the queue, returns their text to the composer |
| `chat:abort` with source `tab-close`, `tab-reset` | no-op release | - (the bot keeps working) |
| `chat:abort` from carry-over, Spaces, command center, apps pages | refused | - |
| `chat:queued-list` | routed to a read | `status().queued` |
| `chat:queued-steer` ("send now") | routed | new `promoteToSteer(runId)`: one repository operation, CAS `queued` to steering, same run id and attachments |
| `chat:queued-withdraw` | routed | new `withdraw(runId)`: CAS `queued` to `cancelled` |
| `chat:carry-over*`, `session:forkSession`, `session:rewindFiles`, `session:rename` | refused | - |
| `session:delete` | refused unless the bot is deleted (today's rule) | - |
| `config:model-switch`, `config:autopilot-toggle` and any permission level change | refused from every source (I6) | - (edit the bot) |
| `surface:action` | refused | - |
| `peerSession:*` sends | refused | - |
| `agent:permissionResponse` and the remote permission-response frame | for a bot prompt: host only; a remote answer is refused on both paths until G25-5 (Q3) | - |
| `chat:history-page`, `chat:setStreamViewport` | read only, allowed | - |
| Any routed command on a **delegation** link (G26) | reads by conversation id only; every mutating command is refused: send, steer, stop, queued withdraw, `/rollover` and any other write (a lane is controlled by the `ptah_agent_*` tools) | - |
| Slash commands | the composer shows only `/rollover` (maps to `bots:rollover`); typed slash text stays refused | - |
| Any routed command with a remote source | refused until G25-5 (Q3) | - |

A test enumerates every registered RPC method that takes a session or tab id (all prefixes,
including `surface:` and `peerSession:`). Each one needs a class here (`routed`, `read`, `refused`,
`unchanged`, `no-op`). A new method without a class fails the test. Internal senders are covered by
I4, with one test per sender listed in the evidence table.

## Prompts in a bot run (new backend work)

Bot runs answer approval requests, `AskUserQuestion` and `ExitPlanMode` with a deny today (fail
closed, `SDK/sdk-permission-handler.ts:977-986,1057-1064,1084-1091,1255-1269`). G25-1 adds prompts
for **attended** runs only:

- Attended means: a renderer has the bot tab of that link open (direct conversation), or, for a
  delegated run (G26), the caller tab is attached. The host adapter sets it per run; the handler
  reads it live.
- Attended: a tool approval and `AskUserQuestion` become a normal prompt in that tab, after the gate
  rules (I5). `ExitPlanMode` stays denied. No "always allow" rule is stored from a bot prompt.
- Not attended (tab closed, phone not allowed, CLI, unattended caller): deny, as today.
- Bot prompts are answered on the host only. A remote answer (RPC `agent:permissionResponse` and the
  remote permission-response frame, `BE/remote-access/src/lib/ws/remote-rpc-dispatch.ts:71-105`) is
  refused until Q3 is answered and G25-5 merges. One test per path.

## Background work in a bot session

The design keeps an idle bot session free of turns that the SDK starts by itself. A3 check (first
step of G25-1): which SDK features can start a turn in a live session (background `Bash`,
`Monitor`, task notifications, cross-session messages)? The design:

- `Monitor` joins the host deny list. The bot gate also reads the tool input: a `Bash` or
  `PowerShell` call with `run_in_background: true` is denied for bot sessions
  (`SDK/permission/bot-run-policy-gate.ts:46-61,204-214`).
- The live query ends when a run settles and nothing is queued; the next run resumes it.
- A `turn-settled` event settles a run only when it carries that run's id. An event without a
  run id, or with another run's id, is logged and never settles or advances a run
  (`BOT/bot-conversation.service.ts:592-660`).

The tests assert that no SDK input reaches an idle bot session, that no model turn starts, and that
a turn without a run id never settles the next run.

## Composer features in a bot tab

- **Text and mentions.** `@file` and `@folder` resolve to `files` as in normal chat. The `@` list
  shows no agents and no bots inside a bot tab.
- **Files and images.** `bots:message` gets `files?: string[]` and `images?: InlineImageAttachment[]`
  with the chat limits. Queued runs keep them in a new table `bot_run_attachments(run_id, kind,
  ordinal, path NULL, mime NULL, bytes NULL)` with the chat byte cap. Rows are deleted after the host
  accepted the turn, and with the run on purge. The pump passes them to `host.send` and `host.start`.
  Attachments are not written to bot memory (`attachmentsNeverAdmitted` keeps its meaning).
- **Voice.** The composer voice stage produces text and calls the same send. Voice commands in a bot
  tab: "stop" maps to user stop, "send now" to `promoteToSteer` of the oldest queued message.
- **Tool cards and permission prompts.** Rendered by the normal transcript from the stream. The
  prompt shows Allow and Deny only (no "always allow"; a rule change is a bot edit). A bot tab that is
  open but not visible (for example while the user is in the Bots tab) raises a count on the Bots nav
  entry and on the bot row; clicking shows the tab. With no open tab the run is not attended and the
  prompt is denied (see "Prompts in a bot run").
- **Header band.** Bot avatar and name, revision in use, approval mode, memory owner ("Bot memory"),
  model (read only). Actions: Edit bot (opens the editor in the Bots tab), New session (rollover).
- **Queue.** The normal follow-up queue UI, fed by `status().queued`. Durable; the UI says so.
- **Rollover.** Banner at the context-limit advice with "Start new session". A divider marks the new
  session; earlier sessions load on demand from `bots:transcript`.
- **Closing the tab** does not stop the bot (no-op release). Reopening attaches to the active link.

## How the user starts a bot chat

1. **Bots tab:** "Talk" on a bot row calls `bots:open` and opens or focuses the chat tab.
2. **New-chat picker:** a "Bots" group above providers lists enabled bots of this workspace with
   state (idle, working, queued count).
3. **`@bot` in a normal chat composer:** the `@` list shows bots first. Meaning depends on Q1.
   Recommended: `@Reviewer check this diff` calls `bots:open`, then `bots:message` with the text and
   attachments, opens the bot tab beside the current one, and leaves a one-line note in the current
   chat ("Sent to Reviewer"). The main agent does not see it.
4. **Voice phrase** in the main chat or the Voice surface: "ask <bot name> to ...", "tell <bot name>
   ...". A local matcher compares the name with enabled bots (exact, or one close match). It shows a
   chip "Send to Reviewer: <text>" with Send and Cancel. Recommended (Q2): the user confirms by voice
   ("send") or click; no match or two matches means no send.

## Queue, steer, stop, rollover, second host, phone

| Case | Behaviour |
|---|---|
| Queue | Durable rows; order kept through rollover (phase 2b). |
| Steer | "Send now" or the steer action: `promoteToSteer`; interrupt, then the steering run first. |
| Stop | Explicit user stop only: settles the active run, cancels the queue, returns their text. |
| Rollover | Header action and banner; the tab follows the new link; a failed rollover keeps the old link and shows the reason. |
| Second host (another Ptah process on the same data store) | Tab shows "Running in another Ptah window". Send queues durably (A1: the owning host's pump takes rows queued by another host after its turn settles; check `claimNext` and the pump chain). Steer and stop are refused there with that reason (`bot-run-pump.ts:1043-1054`). |
| Watchdog recovery | Skips bot sessions; the pump and reconcile settle the run (`interrupted`). |
| Remote phone | Refused until Q3 is answered and G25-5 merges. Recommended (Q3): send, queue, stop and prompt answers under the same remote policy as an ordinary chat, recorded as `channel: 'remote'`. Model, approval mode, rollover, bot edits and delete stay on the computer. A bot in `auto` mode then runs tools without a prompt from a phone message; Q3 states this. |

`channel` is a new nullable column on `bot_runs`: `ALTER TABLE bot_runs ADD COLUMN channel TEXT NULL
CHECK (channel IN ('tab','voice','remote','cli','lane'))`. Run history shows it.

## What the Bots tab keeps

List, create, edit (revisions), enable, archive, delete, import preview, avatar, memory and approval
settings, and run history (`bots:runs`) with channel, state, revision, duration and cost when known.
Each row has "Talk" and a state label (working, queued, waits for you). Removed:
`BotConversationPanelComponent` and `BotConversationStore`.

## PR split (G25)

| PR | Content | Projects | Needs |
|---|---|---|---|
| **G25-1 router and admission** | A3 check first; `bot-chat-command.router.ts`+; chat handler calls; `bots:open`; pump uses an existing link; `withdraw` and `promoteToSteer` in service and repository; send-seam admission in `SessionStreamPump.sendMessage` and slash execution; idle compaction off and recovery continuation bound to the active run; attended prompts for bot runs; watchdog skip; level toggle refused; remote refusal; method classification test; `bots:conversation-changed`; error codes `BOT_RUN_REQUIRED` in `SH/rpc/rpc-error-codes.types.ts`. No UI. | `agent-sdk`, `rpc-handlers`, `bots`, `persistence-sqlite`, `shared`, `ptah-electron` (composition), `cli-engine` | plan approval |
| **G25-2 attachments and channel** | `bots:message` files and images; `bot_run_attachments` and `channel` migration; pump and host adapter pass attachments | `shared`, `persistence-sqlite`, `bots`, `rpc-handlers` | G25-1 |
| **G25-3 bot tab** | `TabState.bot`; tab opens with `bots:open`; header band; filtered `@` and `/` menus; queue from status; rollover banner; Talk opens the tab; prompt count | `chat-types`, `chat-state`, `chat`, `chat-ui`, `bots-ui`, `ptah-extension-webview` | approved design; G25-1, G25-2 |
| **G25-4 start points and voice** | new-chat picker Bots group; `@bot` in normal chat; voice phrase matcher and confirm chip; voice commands in a bot tab | `chat`, `ui`, `live-voice`, `core`, `workspace-intelligence` | G25-3; Q1, Q2 |
| **G25-5 phone and second host** | remote registry classes; lift the remote refusal per Q3; `channel: 'remote'`; phone rendering; "another window" state | `remote-access`, `rpc-handlers`, `machines-ui` | G25-3; Q3 |
| **G25-6 remove the old panel** | delete `bot-conversation-panel.*`, `bot-conversation.store.ts`; remove polling; update `bots-page` specs | `bots-ui` | parity checklist passes on G25-3..5 |

### Order of all PRs (G25, G26 and G27)

1. G25-1 router and admission (backend). It is a gate for the next release.
2. G25-2 attachments and channel (backend)
3. G25-3 bot tab (UI, needs the approved design) and, in parallel, G26-1 delegation core (backend;
   `shared` changes of G26-1 start after G25-2 merges)
4. G25-4 start points and voice; G26-2 lane adapter
5. G27-1 enforcement core and Claude-based lanes for delegated bots (`TASK_2026_2682_d964`)
6. G25-5 phone and second host; G26-3 lane UI; G27-2 editor display (needs the approved design)
7. G25-6 remove the old panel; G27-3 codex and level-only lanes; G27-4 per-session main provider
8. G27-5 Codex and provider-session main runtimes; then G27-6 lane runtime in the bot tab
9. G26-4 import; then G26-5 side by side (with the retirement record); independent of G27
10. G26-6 retirement, only after a separate user approval

Parity checklist before G25-6: start, send, queue, steer, stop, rollover (success and failure),
history after restart, a waiting prompt, a missing resource error, second host state. Each is
covered by a test or an Electron capture in G25-3..5.

## Tests (by PR)

- G25-1: router tests per table row with a bot session and an ordinary session; fail-closed tests
  when the store throws; composition tests fail without the router; `bots:open` then `chat:start`
  with that tab id is refused; send, voice and `@bot` on a bot with no session yet go through the
  pump; admission: `sendMessageToSession` on a bot session without or with a wrong run id is refused,
  one test per internal sender (surface action, lane completion notifier, agent report router, parent
  delivery drainer, peer messenger, chat-session internal send, session spawner, held-message
  transfer, Ptah CLI chat, idle compaction, recovery continuation after settle); slash execution
  refused; attended run shows a prompt, unattended run denies, no stored always-allow; watchdog
  skips bot sessions; `chat:abort` with `tab-close` keeps the queue; `promoteToSteer` is atomic (crash
  between steps leaves one run); level toggle refused locally and remotely; every routed command from
  a remote source refused; gateway bridge refuses before any adapter call; A3 test.
- G25-2: migration spec (add column with check, attachments table, purge order); schema bounds;
  attachments survive a restart while queued and are gone after acceptance.
- G25-3: tab created with the `bots:open` tab id; tab follows the link after rollover; stream events
  of the link go to the bot tab; model and level controls locked; Electron captures in both themes,
  desktop and 390 px.
- G25-4: matcher (exact, one close match, none, two matches, disabled bot); no send without confirm.
- G25-5: remote gate tests per routed method; phone stop and prompt answer; host-only methods stay
  refused remotely.

Focused checks for CLI lanes (no `nx`, no `npm run verify`, no git writes):
`node scripts/verify.mjs --exec --task <name> -- npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
`npx tsc --noEmit --project <project>/tsconfig.lib.json` and `tsconfig.spec.json`, `npx eslint <files>`.

## Risks

| Risk | Mitigation |
|---|---|
| A new sender reaches a live bot session | I4 at the send seam, independent of the caller; classification test for RPC methods. |
| The SDK wakes a bot session by itself | A3 check and test in G25-1; deny background tools or end the query at settle. |
| Stream events for the link arrive before the tab exists | The tab is created from `bots:open` before the first message. |
| Images in the queue make the database large | Chat byte cap; rows removed after acceptance. |
| Voice sends to the wrong bot | Confirm chip; no send on zero or two matches. |
| Phone drives an `auto` bot | Refused until Q3 and G25-5. |
| Removing the panel loses a feature | G25-6 only after the parity checklist. |

## Assumptions to resolve in implementation

- A1: the owning host's pump takes rows queued by another host after its turn settles (`claimNext`).
- A2: every caller of `launchSdkSession` for a bot-marked session is the bot host adapter, watchdog
  or auto resume (list them in G25-1). Senders to cover with tests, in addition to the evidence
  table: `BE/cli-agent-runtime/src/lib/session-children/session-spawner.service.ts:2487-2533,5265,5398`,
  `session-held-message-transfer.ts:43`, `lane-completion-notifier.service.ts:1214`,
  `RPC/chat/ptah-cli/chat-ptah-cli.service.ts:304`, idle compaction, recovery continuation.
- A3: SDK self-started turns in a live session (see "Background work").

## Questions for the user (G25 and G26 together, max 5)

| # | Question | Options | Recommended |
|---|---|---|---|
| Q1 | What does `@BotName message` in the normal chat do? | (a) sends the message to the bot's own chat tab; (b) asks the main agent to delegate to the bot as a lane | (a): direct talk stays in the bot conversation; delegation is what the main agent does by itself (G26) |
| Q2 | Voice "ask <bot> to ...": send at once or confirm first? | (a) confirm by voice or click; (b) send at once | (a): a wrong match sends work to the wrong bot |
| Q3 | May the phone (remote access) talk to bots? | (a) yes: send, queue, stop, answer prompts; a bot set to "allow automatically" then runs tools from a phone message; edits stay on the computer; (b) no, read only | (a) for bots in "ask" mode only; "allow automatically" bots read only from the phone |
| Q4 | User-written agent files and the migration (G26) | (a) offer an opt-in copy into a bot, never change, hide or delete the file; (b) leave them fully outside (current rule U-D13) | (a) |
| Q5 | A bot called as a lane asks for permission. Where does the prompt go? | (a) to the caller's chat tab, with the bot name; denied if nobody watches; (b) always denied in a lane | (a) |

### Answers (2026-12-29)

The design of G25 and G26 is approved; UI phases still need their own approved design before they
are built.

| # | Answer |
|---|---|
| Q1 | (a) `@BotName message` in a normal chat sends the message to the bot's own chat; a one-line note with a link stays in the normal chat. |
| Q2 | (a) a voice phrase "ask <bot> to ..." sends only after a confirmation by voice or click. |
| Q3 | (a) for bots in `ask` mode: a paired phone may send, queue, stop and answer prompts. Bots in "allow automatically" mode are read only from the phone. |
| Q4 | (a) user-written agent files can be copied into bots one by one, with a preview. The file is never changed, hidden or deleted. |
| Q5 | (a) a permission prompt of a bot lane appears in the calling chat with the bot name; no answer means deny. |

Not approved by these answers: the removal of the old sub-agent system (G26-6 keeps its separate
approval) and any release.
