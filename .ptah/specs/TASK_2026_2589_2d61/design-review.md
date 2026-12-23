# Independent design review · TASK_2026_2589_2d61

**REVISE** · Three Blocking findings. A person can choose This PC and see a remote send, open a request for a different task, or try to stop work the dialog has misidentified. Resolve these before using this prototype as an implementation reference. Serious gaps also remain in permissions, recovery, keyboard access and parity.

Reviewed the Gemini lane output for CLI session `a76bc9f5-f036-4520-bbed-e90072b4ed55`. No run ID was retained. Scope follows task-description.md §§1–12 and fixed limits, decisions.md rows 10–19, parity-inventory.md, research/protocol-feasibility.md, design-spec.md and prototype/README.md. The earlier decision to proceed with disclosed issues does not settle this design review. I applied the Electron “act as our app acts, no change” rule, including the shared default and Full Auto exceptions.

## Evidence and scope

I opened prototype/index.html by file URL in headless Chromium 153.0.8010.12 using the worktree Playwright package. I used real viewports with the preview set to Auto. I inspected the rendered UI and swept all 50 scenario states for geometry in each configuration. The table records in-app paths repeated across configurations. Further targeted checks below include the keyboard, histories, notifications, settings and failure states.

| Viewport | Theme | New → This PC → type → Enter → Send | Thinking, Allow, Quit → Escape, Machines → new chat | Rail |
|---|---|---|---|---|
| 1440 × 900 | Dark | Newline, then remote-pc toast | Exercised | Expanded |
| 1440 × 900 | Light | Newline, then remote-pc toast | Exercised | Expanded |
| 1024 × 900 | Dark | Newline, then remote-pc toast | Exercised | Expanded |
| 1024 × 900 | Light | Newline, then remote-pc toast | Exercised | Expanded |
| 720 × 900 | Dark | Newline, then remote-pc toast | Exercised via Quit state | No visible tab buttons |
| 720 × 900 | Light | Newline, then remote-pc toast | Exercised via Quit state | No visible tab buttons |

No viewport horizontal overflow in the 300 checks. At 720 the simulated Quit launcher is hidden. The State selector is a review aid, so a reachable sample there does not establish a working in-app path. I checked Angular source for parity. This static review cannot establish actual RPC destinations, worker acknowledgments, persistence, sanitizer safety, clock enforcement or Electron shutdown behavior. A toast is evidence of what the design tells the user. All bare line references below are in prototype/index.html. Component names refer to files under libs/frontend unless specified.

## Blocking findings

### B1 · The first message can appear to go to the wrong computer or workspace

The initial page and first New chat scenario already select remote-pc (1505, 1634, 3806). The actual New button selects This PC, but clicking the local rail card can return to a remote new chat (1941–47). In all six runs, clicking Send on This PC cleared the draft and reported “Sent message to remote-pc.” On remote-pc I chose `~/repos/worker-ops` and wrote my own prompt. I landed in “Refactor billing webhooks” with `~/repos/ptah-api` and a canned first message (2081–85, 2438, 2770, 3689–97).

Run on offers two versions of 2hwa at once, offline and 2.1.4. Switching targets only updates scenario flags (3572–93). From the local attachment conflict, choose This PC and return to remote-pc. The same text now has Send enabled without the warning. Remove substitutes “Check the auth token flow.” Back to This PC resets the scenario and loses the draft (1723–35, 3699–3700). The no-folder restriction can also disappear. No definite refusal path backs design-spec.md §5 row 1.6.

**Fix** — Start each ordinary new tab locally, including from the welcome screen without a folder. Only an explicit machine action may preselect a remote. Keep the tab, typed text and local payload inventory independent of the target. Remove just the named incompatible items including hidden context, or return intact. Keep the chosen mode. Clear workspace, model and effort, reload grants and catalog, ignore stale replies and gate Send throughout. Show one row per registered machine with its actual state. On refusal retain all inputs and show the machine and reason. Promote that exact tab on acceptance, locking the returned machine and chosen workspace throughout the chat.

### B2 · Attention, list and tab actions lead to unrelated requests

Bell → API auth migration describes auth.spec.ts. It opens a billing approval for billing/webhooks.spec.ts. Schema cleanup changes from 4m18s to a billing question at 4m52s. A local request opens an empty new chat. Previous sessions → Open on cached 2hwa leads to offline remote-pc. Focus tab rebuilds a streaming sample. Stop on Schema cleanup leaves “Stopped” beside “Waiting for you (1)”. Reopening resets outcomes (1857–98, 2082, 2545, 3268–79, 3677–79, 3748–52). The header says “2 running” while the chip says “1 running”, even with the idle fixture. The same local chat is idle in the rail and waiting in the list. The bell total stays at three (1798, 1978–86, 3303–11). This could induce approval of the wrong command.

**Fix** — Populate every surface from one set of tab, work and request records. Focus the matching machine/session pair, preserve drafts and outcomes, and scroll to the exact request. Include an operation identity before a session exists. Define which counts include closed background work and label any different scopes. Recompute counts on answer, cancellation, failure and end. Show background completion and failure signals. Exercise two identically titled sessions and repeat IDs across local and remote machines.

### B3 · Close, Quit and Stop can describe or act on the wrong work

- Closing API auth migration names Refactor billing webhooks. Quit counts three sessions from this PC including Nightly index check on offline 2hwa (3386–3412). Elsewhere 2hwa was last seen on 2.1.4 (3114, 3132). Chat cannot have submitted that work under §9. Work submitted via legacy Machines also fails the §12 ownership definition. Remove and Quit disagree on the remote-pc work, including API auth migration versus Schema cleanup.
- In the offline tab the real × still offers Stop. A remembered Stop can go straight to simulated success. Only the separate offline fixture shows the safe choice. Selecting Keep or Stop leaves a sample tab visible. Escape after editing and opening Quit replaces the draft with “Next, check…” and the running example. A checked Remember can survive cancellation into the next dialog. Setting Quit to Keep still produces a question (3340–57, 3509–59, 3676, 3717–43).
- A timer declares Stop successful. A separate failure fixture cannot validate the transition. Retry on partial Quit only shows a toast. There are no distinct already-ended, refused or superseded-work cases. Stop on 2hwa says “Turn stopped on remote-pc” (3685–87).

**Fix** — Give the second owned fixture an updated machine and keep a separate read/Stop-only 2.1.4 example. Compute owned work from this PC's chat submissions, including pending starts, waiting cards, sleeping jobs and closed tabs across restarts. Exclude work from other clients and watch-only tabs. Protect dirty drafts even when idle, remembering a choice or quitting. Discard pending checkbox changes on Cancel and restore the exact prior view. Use independent close and quit preferences. Bind each stop to the displayed work generation including its background work, handle replacement without stopping the successor, and await acknowledgment before closing. Keep the failed tab available for retry or Keep. For offline, catch-up and unknown starts show last known work with Leave or Cancel even under remembered Stop. Never queue a stop. On quit report each result, including “may still run”, before local shutdown, with retry, stay and quit anyway paths. No owned work means no extra quit prompt.

## Serious findings

### S1 · Permission mode changes both the local interaction and the meaning of confirmation

The real chat-ui/src/lib/molecules/chat-input/autopilot-popover.component.ts:71–188,272–82 uses **Autopilot Mode**. When off, it offers Full Auto (“All actions auto-approved”), Auto-edit (“File edits only”), Plan Mode (“Read-only analysis”) in that order. The initial highlighted level can be Full Auto while autopilot remains off. “Skips all permission prompts — best for trusted tasks.” appears before **Enable Autopilot**. The active path includes Current mode and **Disable Autopilot**. Retain the plan warning too. The chip uses Manual for Ask/off and Full Auto (YOLO) for the active level (libs/shared/src/lib/types/model-autopilot.types.ts:30–35, core/src/lib/services/autopilot-state.service.ts:148–68).

The prototype replaces this with Permission Mode → Ask, Auto-edit, Plan Mode, Full Auto. Choosing applies immediately and closes the menu before the selected warning can be read (2734–40, 2880–2943, 3601–06). It starts from global Auto-edit, writes a PC default without using it for subsequent tabs, and even reports Full Auto active and saved from an offline session. Refused lacks a reliable last confirmed value and the unconfirmed example disagrees with its chip. The planning indicator separate from the chosen mode is worth keeping.

**Fix** — Reuse the actual control and order with no extra confirmation step. Keep the shared-default disclosure visible and explain the scheduled changes, questions and exit-plan exceptions. Derive effective defaults including saved Full Auto with autopilot off. For non-live selections save immediately. For live idle or busy sessions show pending, refused, lost, last confirmed, confirmed and separate PC-save failure states. Gate sending until reconciled, restore the draft on refusal, preserve outstanding cards and ignore stale acknowledgments. Show another controller's change and plan entry/exit without rewriting defaults.

### S2 · Permission and question cards fabricate answers or omit local choices

chat/src/lib/components/templates/chat-view.component.html:244–76 places questions then unmatched permission cards above the composer. In chat-ui/src/lib/molecules/permissions/permission-request-card.component.ts:175–219,277–87 the buttons are Allow, conditional Always in session, Deny and the message action. deny-message-popover.component.ts:53–84,134 supplies “Deny with a message to Claude” and an empty reason means “User denied without explanation”. Here Always appears without eligibility checks, opening denial leaves competing actions available, and an empty denial invents “Run unit tests only” (2562–73, 3704). question-card.component.ts:126–216,258–298,338,377 starts unselected and supports multiple selections, Other, Prev, Next and Submit. Here a choice is preselected, only one step exists, the button says Submit answer and blank Other becomes “Custom response” (1653, 2602–32, 3708).

**Fix** — Keep the original cards, order, validation, full arguments and exact allowed responses. Demonstrate simultaneous cards, plan exit and a multi-question sequence. Gate Always by actual session scope and eligibility, exclude cron writes, questions and exit-plan requests, and show affected sibling outcomes only in that session (research §4, line 53). Never supply content the user did not enter.

### S3 · A simulated answer is indistinguishable from a worker outcome

The countdown is static. Simulate zero can coexist with a confirmed answer and waiting text. Expire writes the engine outcome directly. The offline/refusal example mixes disconnected and “not permitted” with connected status. No distinct lost answer, another client, cancellation, late refusal or reopening of a settled request is demonstrated (2545–2653, 3703–14). The pending question setting can show 5 minutes as both requested and last confirmed (3005–19). Compare machines-ui/src/lib/utils/remote-session-copy.ts:44–49 for existing refusal guidance.

**Fix** — Drive cards from a worker deadline or none. At zero disable answers and wait for the record. Show exact answers, source and outcome once, preserve completed cards through Stop, cancel only waiting ones, and reload after reconnect. Separate offline, unknown, expired, already answered and outside-grant responses. Do not replay an offline answer. Show a different requested setting while pending, including offline, and apply confirmation only to the next question. Demonstrate the first option of each question on recorded expiry.

**Deadline check passed for the selector.** Lines 3025–34 offer **59 min 30 s** as default and maximum with 30, 15 and 5 minute alternatives and no Off. Keep this ceiling for scheduled-job mutations and gateway-routed MCP. Research §4:45–51 finds a configured denial at 3,570 s and no proof of a longer supported interval. Use the earliest applicable worker deadline including route delay. Distinguish direct MCP, ordinary reachable updated requests without a deadline, CLI requests at 10 minutes and unroutable requests at 60 seconds. Only questions can use the unlimited setting here. Test earlier denial, never infer an outcome at zero.

### S4 · Send readiness depends on the selected demo, including dismissal of a notice

Idle Send clears the text without appending the message. Enter inserts a newline despite the remote placeholder (2786, 3595–98). Running allows drafting and disables Send, but there is no TURN_IN_FLIGHT recovery. Waiting cards lack Stop. Changing mode and failed Stop can leave Send available. “Catching up” and the completed replay summary coexist. Dismissing the summary unlocks Send even while Streaming (2093, 2242–52, 2692–2737, 3744). “14 events from #82 to #96” spans 15 inclusive. Refresh only returns “still driven”. There is no acquired/released transition, send race retaining text, or failed check with stale cards. The unsupported Codex example retains a Claude conversation.

**Fix** — Use one ordered predicate across mouse, Enter and retry per §7.5 and design §6.3. Base it on connection, capabilities, replay completion, lock, provider, turn, confirmed mode and valid choices. Give the first failing reason and keep the draft editable where allowed. Decouple replay from dismissal. Provide actual continuation and refusal transitions, Stop during waits, and refresh on window focus and list reload. Recheck all conditions after each transition, especially unsupported provider after release. Distinguish unknown lock from known holder. Label snapshots and report missing-event fetch, replay range and completion accurately.

### S5 · Accepted starts can disappear before they acquire an ID

Design §5 rows 8.7–8.8 and §12 line 398 do not supply a reachable pending start or an identity that works before session ID assignment. The unknown sample describes a start only. Retry/start again can end at a generic action toast. There is no lost continue check. Offline lacks the next attempt, cached content still looks live, and an empty cache is missing. The merged “revoked or a different worker identity” warning leads to the connected overview (2259, 2716, 3745, 3767). Reconnection to a verified original and rejection of a replacement cannot be distinguished.

**Fix** — Draw Starting with no duplicate action while connected. Track a durable submission and accepted work identity through late success, disconnect, restart and promotion (research §§6–9). Make it findable in the list with answers, Stop, failure and retry before ID assignment. If ended, show cancellation and refuse late answers. Show Unknown until reconciled, check a continue against its session, and link an unknown start to the correct machine list. Require a duplicate warning on explicit Start again. Split re-pair from changed identity and open the relevant pairing flow. Preserve title and draft with dated saved history or “No saved transcript available”. Add next retry, no messages, history unavailable, couldn't open, failed tool and gap states from parity-inventory.md:22–55,76–87.

### S6 · Version support and the period with two session surfaces are misrepresented

The old-worker banner does explain current-turn Stop and unknown mode. But the locked mode example pairs 2hwa with Claude on remote-pc. Simulating upgrade jumps to the idle remote-pc conversation (2266–76, 2429, 2668–69, 3746). There is no unconfirmed connection “Checking 2hwa”, other incompatible version, usable update procedure, or pre-removal answer guidance. The spec labels 3.13, 9.2 and 10.4 as non-UI or relies on a generic watch pattern (180, 216, 226). All three require visible behavior. The proposed minimum v2.2.0 and `ptah-worker --version` are unsupported by the cited worker guide and command dispatch. Protocol 1 alone cannot establish support (research §1).

**Fix** — Show the compatibility matrix as real fixtures. Keep the same open session through negotiation and re-evaluate each action. Before removal point old-worker requests to Machines. Afterwards give update steps, keep live read and current-turn Stop and block start, continuation, answers and mode/model/effort changes. On transitional Machines screens show “Uses the mode saved on <machine>”. For updated-app Machines turns on updated workers demonstrate question attention opening an answerable chat even with no open tab, and independent closing of either view. For a 2.1.4 **app** turn observed on an updated worker show the legacy permission deadline of 60 seconds or earlier and a read-only five-minute question with outcome. Preserve the validation order in design §12, including every move test before removal.

### S7 · Model, effort and capacity controls claim values the machine has not confirmed

The composer uses fixed native lists, including Medium, High, Low regardless of model (2827–39, 3586–93). “Confirmed by” appears even before submission (2867). Error and Retry exist. Loading, empty, stale/removed model, no supported effort, rejected start/continue/resume and requested versus running values claimed in design §5 rows 11.1–11.8 are absent. Real chat/.../molecules/chat-input/{model,effort}-selector.component.ts:32–40 delegate to composer-controls pickers. The effort picker (58–98) includes Default, Low, Medium, High, X-High and Max subject to availability.

Full says 4/4. Following its setting shows 2/4. Typing 7 then pressing + saved 5. Buttons clamp at an unexplained 16 (3755–56). Research line 89 discusses the worker option range 1–1024. “New turns wait” suggests a queue. A 200,001-character message reached the success path despite design lines 249 and 282. No distinct 64-connection, 64-in-flight-per-connection pressure, shutdown or overflow after 100 pending pre-ID requests was found.

**Fix** — Use the existing pickers, filter by the selected worker and model, name both worker defaults, invalidate stale choices and show refusal without consuming the draft. Keep per-session requested and confirmed values separate. Bind Machines and Settings to one authoritative limit and use count across clients, without exposing other grants. Validate typed edits against an agreed worker range and show pending, rejected and confirmed changes. Explain that lowering stops nothing and new submissions are refused until space opens. Show working Stop and answers at capacity. Reject oversize drafts before sending, distinguish pressure and shutdown from capacity, and explicitly report immediate denials above the pre-ID cap. Keep fixed protections out of Settings.

### S8 · Removal looks successful even when the grant is unresolved

The warning at 3192–3203 gives an incomplete `ptah-worker grants revoke` without a token ID. The choices simply return to the same overview and assert success or removal (3758–62). A machine still exists after “removed”. There is no persistent lost-reply, skipped revocation, last-machine or tunnel cleanup path. Compare machines-ui/src/lib/utils/machine-copy.ts buildRevokeCommand at 75, libs/backend/worker-host/docs/worker.md:44 and parity-inventory.md:93–104. Add, re-pair, Readiness check and Change profile also stop at placeholders. Recovery and Retry are missing or simulated.

**Fix** — Keep the management components and their existing search, selection, setup, recovery and narrow layouts. Separate explicit stop decisions, local credential removal, confirmed grant revocation and tunnel cleanup. Keep local removal available offline. On skip or unknown, retain the active-grant warning and complete operator guidance using the existing command builder, including after the last machine is gone. Reflect removal in open tabs and provide read, copy draft and close. Describe the worker operator's list and end path for remaining work, including pre-ID and orphaned work. Revocation alone must leave admitted work and waiting decisions intact.

### S9 · The shell loses tab access at 720 and replaces the app's notification center

At 720 both themes render inert initials instead of usable open tabs. All machines produces “Action: toast-all-machines”. Voice and Tasks lose accessible names. At wider sizes the rail is 312px (488), puts New at the top and omits familiar controls. README:48 and design:71 use ≤720 viewport pixels. canvas/src/lib/canvas-rail/canvas-rail-board.component.ts:84,487 uses **container width < 720**. canvas-rail.component.ts:137–43,297–345,538–67 has 384/368/352 widths, collapsed 56, running/max, sort, dense and collapse, then New session and Previous sessions in the footer. canvas-focus-area.component.ts:32 uses a 1100px maximum. The 758px design limit needs a separate transcript justification. The prototype omits Reviews, Apps, Bots and Analytics from the normal shell (chat/.../templates/electron-shell.component.ts:258–381, design §3.1).

The real notification library is notification-center. Its component at 34–77,114–17,166–68 uses Notifications, Needs you, Recent, mute, clear, “Permission required”, “Question needs an answer” and a 9+ visual cap. components/attention-permission-actions.component.ts:83–86 offers eligible inline Allow/Deny and more. The prototype substitutes a jump-only Attention needed panel (1859–98).

**Fix** — Extend the existing shell, rail, Previous sessions and notification components. Retain app order and actions, including local actions. Add explicit machine identity and capability-gated remote actions. Make compact tabs focusable with title, state, machine and close affordance, and provide expansion. Retest on both sides of the container breakpoint and with a long machine name.

### S10 · Dialog semantics fail during ordinary interaction

Close and Quit have labelled, described modal roles (3342, 3381). Cancel initially focused with a 2px ring and 2px offset. Tab and Shift+Tab wrapped in the initial close dialog. But Escape left focus on BODY. Refresh in Previous sessions then Tab reached background Chat. Clicking Chat behind the inline Remove alertdialog navigated away despite aria-modal. Previous sessions has a title but lacks the description promised by design §8.1 (3192–94, 3237). Selecting a question radio also dropped focus to BODY. The whole frame is replaced at 3448 and the trap only wraps at known endpoints (3468–3506). The textarea suppresses its outline (976). Branch/Rewind reference empty reason text outside the unavailable scenario (2492–97). Disabled model and other controls lack linked reasons. A model selection toast intercepted a Send click.

**Fix** — Use the shared modal treatment or native modal with inert background, stable focus targets, title and descriptive message. Restore focus to the current trigger or surviving neighbor. Keep focus on radio and picker changes. Add visible textarea focus and meaningful accessible names. Link each disabled action to its visible reason. Keep notices clear of controls and announce transitions from persistent live regions. Recheck Escape, pointer dismissal, Tab wrapping after refresh and focus return at all widths.

## Moderate findings

### M1 · The contrast audit and claims of exact token reuse are not reproducible

I resolved computed foreground, background and border colors in Chromium at 1440, composited transparent layers over ancestor fills in sRGB, then used WCAG relative luminance. Ratios are against the adjacent fill, rounded to two decimals.

| Sample | Dark | Light | Assessment |
|---|---:|---:|---|
| New chat on this machine text | 4.82 | 8.60 | Pass 4.5, spec gives 4.9 / 7.0 |
| Stop the session text | 4.51 | 6.53 | Pass 4.5 narrowly in dark, spec gives 4.6 / 6.0 |
| Muted status on surface 0 | 6.40 | 6.86 | Pass 4.5 |
| Enabled model select text | 14.17 | 14.99 | Pass 4.5 |
| Enabled select border against interior | 1.97 | 1.69 | Below design's 3.0 UI boundary target |

Border pairs were #49494c on #18181e and #c0babd on #f4f0ee. This tests the boundary where needed to identify the control. It does not establish blanket WCAG conformance or failure of every control. README:15,45 and design §§4.2,8.2 claim exact reuse. Compare 38,79–80,88,101 with apps/ptah-extension-webview/tailwind.config.js:201,251,256,279,284 and .ptah/specs/TASK_2026_UX_REVIEWS_MACHINES/prototype/tokens.css:5,7. Light primary-content lightness is 30 versus 36, secondary 54 versus 58 and idle #5d5762 versus #6b6570.

**Fix** — Restore source tokens, name deliberate additions, strengthen essential boundaries to 3:1 and regenerate the audit from rendered states including focus and hover.

### M2 · Several controls promise effects the prototype does not demonstrate

README:33,39–40 overstate coverage. Copy arguments/message/draft/lock command report clipboard success without writing. Voice reports behavior without inserting text. List Refresh, local Rename and some Retry actions only toast (3753–67). The disabled running composer says “Sent as plain text” for /clear (2788–90). A static safe-link span (2484–86) demonstrates the desired visual result only. “Do not open automatically” could imply a click will open it. The remote hero says Ready despite missing grants or models, or displays local vitals for 2hwa (2395–2422).

**Fix** — Implement locally testable effects, label simulated external operations, and specify what remains a fixture. Use “Will send as text” until accepted, “Links from this machine cannot be opened” and readiness text based on the first blocker. Preserve remote path and target text. Include inert HTML and hidden-direction examples and reuse machines-ui utils/remote-markdown.ts and display-text.ts. Demonstrate plain paste, refused image/drop and literal @ and slash input in an idle tab. Retain automated local-call isolation checks across every §4.2 path, including scroll, restore, shortcut, expansion, menu and timers.

## Requirement ledger

Screen names refer to prototype scenarios. **Shown** means the specified visual example is present. **Partial** includes misleading, inconsistent and disconnected fixtures. **Missing** identifies a required view or transition to add at that location. **No UI** identifies an implementation, test or documentation obligation. Runtime behavior always needs separate proof. Finding IDs above supply the evidence and remedy.

| Requirements | Screen and disposition | Findings |
|---|---|---|
| 1.1, 1.2, 1.3 | Partial · New chat picker, incorrect initial target, duplicate 2hwa, missing reconnecting, unpaired, checking and incompatible rows | B1, S6 |
| 1.4 | Shown · New chat workspace choices and blocked empty grant. Readiness copy conflicts | M2 |
| 1.5, 1.7 | Partial · New → running with fixed labels for the wrong workspace | B1 |
| 1.6 | Missing · definite refusal in New chat | B1 |
| 1.8, 1.9 | Partial · no-folder sample lacks welcome → open path. No-machines hides picker but still has remote rail entries and wrong local Send | B1 |
| 1.10, 1.11 | Partial · switch and conflict samples, bypass and draft replacement | B1 |
| 2.1, 2.2 | Partial · Running shows thinking, tools, subagent and author. Wrong author in other fixtures and lost compact tab identity | S4, S6, S9 |
| 2.3, 2.4 | Partial · idle toast, running draft, no race recovery | S4 |
| 2.5, 2.6 | Partial · Stop, failure, Close and Quit samples | B3 |
| 2.7, 2.8 | Partial · Previous sessions, rail and bell switch scenarios. No UI for composite routing itself | B2 |
| 2.9 | Partial · Offline on restart only, missing successful restore and same-ID isolation | B2, S5 |
| 2.10 | Partial · Machine full, Settings, Machines disagree | S7 |
| 2.11 | Shown · Running header with usage and “not available” (2105–16). No UI for provenance checks | |
| 2.12 | Partial · transcript inert target, no HTML or direction-control examples. No UI for filtering logic | M2 |
| 3.1, 3.2, 3.3 | Partial · Mode menu, incorrect workflow, defaults and live save path | S1 |
| 3.4, 3.5 | No UI · outgoing mode, worker enforcement and exception tests | S1 |
| 3.6 | Missing · rejected start or continue with intact draft in composer | S1 |
| 3.7, 3.8, 3.9, 3.10 | Partial · Mode menu and plan badge. Missing pending-card continuity, live versus resumed default and external change. No UI for serialization | S1, S3 |
| 3.11 | No UI · worker keyboard isolation | |
| 3.12 | Shown · Machines ceiling “Not a limit. Each chat chooses its own mode.” (3173) | |
| 3.13 | Missing · transitional Machines saved-mode message. No UI for omitted-mode fallback | S6 |
| 4.1 | Partial · Unavailable controls, linked reasons incomplete | S10, M2 |
| 4.2, 4.4 | No UI · deny local calls and enforce control inventory by test. Visible controls still need parity | M2 |
| 4.3 | Partial · /clear hint without usable send demonstration | M2 |
| 5.1, 5.2, 5.3, 5.4 | Partial · Cards and bell, ordinary untimed permission present, wrong actions and routes | B2, S2, S3, S9 |
| 5.5, 5.6 | Partial · Settings and Cards, timer, confirmation and outcome gaps | S3 |
| 5.7 | Missing · reconnect or reopen a waiting or resolved card | B2, S3 |
| 5.8, 5.9, 5.10 | Partial · refusal, offline and Always fixtures, missing alternate outcomes and scoping | S2, S3 |
| 5.11 | No UI · long wait, expiry, duplicate, disconnect, late, stop, concurrent and reopen tests | |
| 5.12 | Shown · Settings finite choices and reason. Partial · Cards effective deadline and enforcement proof | S3 |
| 6.1, 6.2 | Partial · Previous sessions has metadata, background and slow/failure Retry, lacks independent recovery, empty and holder rows | B2, S5 |
| 6.3 | Shown · Previous sessions offline Unknown | |
| 6.4, 6.5 | Partial · list → transcript and unsupported provider mismatch. No UI for event deduplication | B2, S4, S5 |
| 7.1, 7.2 | Partial · Watch only snapshot, holder and Refresh. Missing changed result on focus/list refresh | S4 |
| 7.3 | Missing · lost send race → Watch only with draft | S4 |
| 7.4, 7.5 | Partial · failed lock without holder, missing stale card and combined gate cases | S4 |
| 8.1, 8.2 | Partial · Connection banners, Retry, catch-up and replay | S4, S5 |
| 8.3 | Partial · unknown start sample, no continue reconciliation | S5 |
| 8.4, 8.5, 8.6 | Partial · merged identity warning and cached restart, no verified return or no-cache view | S5 |
| 8.7, 8.8 | Missing · Starting → session, pre-ID list, reachable requests, cancellation and Stop recovery | S5 |
| 9.1, 9.3, 9.6 | No UI · pairing, legacy projection, gapless logs and wire compatibility | S6 |
| 9.2 | Missing · updated watcher read-only legacy question and outcome | S6 |
| 9.4, 9.5, 9.7 | Partial · old worker picker, locked mode, current-turn Stop and upgrade simulation | B3, S6 |
| 9.8 | No UI · release notes and guide must cover either update order, both ends needed and old-worker read/Stop | |
| 10.1 | Partial · post-removal Machines layout, missing management flows. No UI for release sequencing | S8 |
| 10.2 | Shown · Machines → New chat on this machine selects remote-pc | |
| 10.3 | No UI · dead-code removal and every move test before deletion | S6 |
| 10.4 | Missing · both session views during transition and question handoff | S6 |
| 11.1, 11.2 | Partial · New chat error, Retry and named fixed default. No loading or empty | S7 |
| 11.3, 11.5 | Missing · refusal and stale model in composer | S7 |
| 11.4, 11.7, 11.8 | Partial · composer selections without running confirmation, model-dependent tiers, no-effort state or refusal | S7 |
| 11.6 | No UI · session and computer default isolation tests | S7 |
| 12.1, 12.2, 12.3 | Partial · Close and Settings have choices and Ask defaults, target and memory problems | B3 |
| 12.4 | Missing · dirty idle, running, remembered close and quit protection | B3 |
| 12.5 | Partial · failure banner without work-bound confirmation and retry | B3 |
| 12.6, 12.7 | Partial · background list and bell, wrong open, stale waiting, no end/failure signal | B2 |
| 12.8, 12.9 | Partial · Quit and offline Close fixtures, wrong ownership and unsafe real close path | B3 |
| 12.10 | No UI for startup discovery · missing restored background → cards example in Previous sessions | B2, S5 |
| 12.11 | Partial · watch-only toast (3547–48), no actual close or other-owner quit case | B3 |
| 12.12, 12.13 | Partial · Remove online/offline warnings, missing outcomes. No app UI for worker operator recovery | S8 |
| 12.14 | No UI · lifecycle test matrix, including work replacement and two-machine partial failure | B3 |

Fixed limits are assessed in S3, S5, S6 and S7. Preserve all six rows of task-description.md:460–65. The two adjustable waits and worker turn limit do not authorize changing those protections.

## Recommendations on the four open questions

1. **Settings** — Put the two independent Ask-every-time preferences, question limit and finite approval deadline in a Sessions & Machines section in Advanced. Link to the selected machine's authoritative Turns at once editor from there and from Machine full. Avoid duplicate editable values. settings.component.html:178–208 places Advanced before Search & Voice and has conditional children. Correct design lines 56, 237, 382–83 and the prototype's separate tab at 2957. Keep dialog links consistent with the final path.
2. **Run on** — Use the composer top strip before the first message. Keep the existing hero and reflect the chosen machine only when ready. chat-input.component.ts:248–90 makes that 38px strip conditional. Explicitly expose it in the no-folder case, allow reflow for narrow widths and long workspace names, and omit it when there are no machines.
3. **Background sessions** — Keep only open tabs in the rail. Use Previous sessions and the existing bell. Add a derived footer count for closed background work and waiting requests, with an accessible compact equivalent. Clicking should focus the relevant list section and preserve the current draft.
4. **2.1.4 update help** — Use “Update Ptah on 2hwa. Found 2.1.4. Install the updated Ptah package on 2hwa and restart its worker. This tab will check again when it reconnects.” Link to the supported installation instructions. libs/backend/worker-host/docs/worker.md:5,32–47 uses the packaged /opt/Ptah/resources/bin/ptah-worker path. Worker dispatch.ts:48 onward does not establish the proposed version command. Omit unverified commands and release numbers. Use the detected version and freshly negotiated capabilities, and identify which side needs the update.

## Re-review gate

Repeat the six configurations with a single coherent fixture set and use in-app controls from target selection through send, approval, background, restore and removal. Verify identity, drafts, counts and focus after each action. Keep local controls intact and remote controls Electron-only. Require actual protocol, isolation, mixed-client and lifecycle evidence in the task's validation order before retiring Machines session screens. This review did not run builds, Nx, live workers or Electron validation runs.
