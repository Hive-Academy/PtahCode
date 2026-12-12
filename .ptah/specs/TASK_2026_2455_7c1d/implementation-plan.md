# Implementation Plan - TASK_2026_2455_7c1d (Command Center voice survives navigation)

All paths are relative to the worktree `/home/abdo/projects/PtahCode/.claude-worktrees/voice-persistent`.
`CC` = `libs/frontend/command-center/src/lib`.

## Inputs and constraints

- Requirements used: `.ptah/specs/TASK_2026_2455_7c1d/context.md` (no task-description.md, research or design
  handoff exists; the context's "Expected design" is the requirement set).
- Corrections applied: context item 2 lists "Mute" as a voice-ending action. The code defines Mute as muting
  Ptah's voice only, not the mic (`CC/model/command-center.store.ts:21,167`). See Decision D4 and Open question Q1.
- Design handoff used: none. The indicator reuses the navbar's existing tab styling and `Mic` icon
  (`libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:273-286,792`).
- Missing decision-critical input: none that blocks the design. Q1 and Q2 are recorded with a recommended default.

## Codebase evidence

| Evidence | Location | Architectural implication |
| --- | --- | --- |
| Page provides Store, Coordinator, ProjectionSource, Controller | `CC/components/command-center-page.component.ts:128-134` | All four die with the routed page today. |
| Page destroy calls `page.exit()` | `CC/components/command-center-page.component.ts:662-666` | Must be removed. |
| Page constructor calls `page.open()` on every visit | `CC/components/command-center-page.component.ts:655-661` | Re-entry must not unbind a live voice session. |
| Page constructor re-applies the saved mic mode | `CC/components/command-center-page.component.ts:644-646` | Must skip while voice is active. |
| Controller constructs `CommandVoiceLoop(store, coordinator, rpc, {...})` | `CC/components/command-center-page.controller.ts:157-180` | The loop holds the store and the coordinator, so both must outlive the page with it. |
| Loop constructor holds store, coordinator, rpc; owns `TtsPlaybackQueue` | `CC/voice/command-voice-loop.ts:133-145` | Moving the loop forces the store and coordinator to root. |
| Loop `active` is private; set only in `openCapture`, cleared only in `exit()` | `CC/voice/command-voice-loop.ts:99,508-511,989-1006` | No public "voice active" signal exists; one is needed for the indicator and re-entry. |
| `exit()` clears playback, narrator, draft, clips, releases the device | `CC/voice/command-voice-loop.ts:989-1006` | This is the full teardown; it is reused unchanged as "end voice". |
| `playback.clear()` → `discard` → `stopAttempt` → `URL.revokeObjectURL` | `CC/voice/tts-playback-queue.ts:194-197,208-229,241-247` | Exit already revokes object URLs. |
| Marked-tab-change effect exits voice | `CC/components/command-center-page.controller.ts:252-267` | Moves to the service. |
| Turn-boundary effect, grace-timer effect, armed turns | `CC/components/command-center-page.controller.ts:100-117,300-384,545-549,579-582` | Move to the service so turns finish off the page. |
| Unspoken-reply caption effect uses `commandCenterSpokenSource` | `CC/components/command-center-page.controller.ts:293-299,551-577` | Moves to the service with `replySource`. |
| Page destroy deactivates the voice session | `CC/components/command-center-page.controller.ts:385-389` | Removed; deactivation happens only in the service's end-voice path. |
| `startVoice` activates the voice session | `CC/components/command-center-page.controller.ts:411-423` | Moves to the service. |
| `trackMarkedTabVisibility` keeps the marked tab in the stream viewport "while the page lives"; off the chat surface no terminal pulse reaches the page otherwise | `CC/components/command-center-turn-status.ts:33-71` | Off the page, voice would never see the turn boundary. The service must register the marked tab while voice is active. |
| `registerVisibleTab` is reference-counted | `libs/frontend/chat-state/src/lib/tab-manager.service.ts:3444-3462` | The service may register the same tab as the page without conflict. |
| `trackTurnStatus` settles `sessionStatus` on terminal pulses | `CC/components/command-center-turn-status.ts:78-120` | Drives `voiceState` 'thinking' (`CC/model/command-center.store.ts:175-184`); must run off the page or the indicator stays on "thinking". |
| Question provider: constructor effect writes `pendingInput` and speaks new prompts once | `CC/components/command-center-question.provider.ts:69-86` | `submitDraft` routing needs it off the page; moves to the service. |
| Workspace binding: effect re-opens on workspace change; `canSend` | `CC/components/command-center-workspace-binding.ts:7-93` | `sendCommand` needs `canSend`; the binding moves to the service. |
| `openStart` releases the lock and unmarks the session | `CC/model/session-coordinator.ts:54-84` | A re-entry `open()` while voice is active would end voice through the marked-change effect. |
| Coordinator releases the send lock on destroy | `CC/model/session-coordinator.ts:26,43-45,274-276` | Under root scope this runs at app teardown. That is correct. |
| Store has no injections and no reset | `CC/model/command-center.store.ts:1,134-137,231-244` | Root scope is safe; state persists between visits (see D1). |
| `CommandCenterVoiceSessionService` is root, in chat-state | `libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts:1-24` | The shell can import it. It is the natural host for the presence port. |
| `ChatAttentionSourceService` reads `isActive` | `libs/frontend/chat/src/lib/services/chat-attention-source.service.ts:60,215` | The existing activate/deactivate contract must keep its meaning. |
| Command Center route is lazy `loadComponent` | `apps/ptah-extension-webview/src/app/app.routes.ts:164-178` | The shell (eager, in `@ptah-extension/chat`) cannot statically import `@ptah-extension/command-center`. |
| Lib tags: command-center `scope:webview,type:feature`; chat `scope:webview,type:feature`; chat-state `scope:webview,type:data-access` | `libs/frontend/command-center/project.json:7`, `libs/frontend/chat/project.json:7`, `libs/frontend/chat-state/project.json:7` | Shared state goes in chat-state. The indicator component goes in chat. |
| Electron navbar hosts the "Voice" tab | `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts:221-286,876-879` | The indicator goes next to that tab. |
| `SurfaceRouterService.currentSurface` (root) | `libs/frontend/core/src/lib/routing/surface-router.service.ts:71-72,101` | This is the "page not visible" signal (same source as `surfaceActiveFor`, `libs/frontend/core/src/lib/routing/surface-active.ts:8-13`). |
| `onTabClosed` synchronous close listener; close drops that tab's pulse | `libs/frontend/chat-state/src/lib/tab-manager.service.ts:163-191,351-377` | This is the trigger for "Command Center tab closed". |
| Nothing in command-center listens for tab close today | grep of `onTabClosed\|closedTab` in `CC` (no hits) | New behaviour. |
| A narrator root change resets its baseline | `CC/voice/status-narrator.ts:26-30,105-108` | Relevant to re-entry narration (A2). |

## Architecture decision

- Chosen approach: add a root `CommandCenterVoiceService` in `CC/voice/`. It owns the `CommandVoiceLoop` and
  every piece of turn-boundary, question, workspace-binding and voice-session wiring the loop needs.
  `CommandCenterStore` and `CommandCenterSessionCoordinator` become `providedIn: 'root'` because the loop holds
  both (`command-voice-loop.ts:133-137`). `CommandCenterProjectionSource` and `CommandCenterPageController` stay
  page-scoped. The controller becomes a page view-model over the service.
  `CommandCenterVoiceSessionService` (chat-state) gains a small presence port: a published voice presence plus
  registered Stop and Mute handlers. A new indicator component in `@ptah-extension/chat` renders that port in
  the Electron navbar.
- Rationale: this is the smallest change that keeps the loop's constructor contract. It moves only state that
  the loop or turn delivery reads off the page, and it respects the lazy-route boundary (the shell reads only
  chat-state).
- Rejected alternatives:
  - Root loop with a root-local store and coordinator copy: this duplicates the marked-tab, session and voice
    signals in two stores that must agree. That is the drift this repo's single-store pattern avoids.
  - Retaining the routed page (RouteReuseStrategy): `app.routes.ts:45-50` says no routed surface is retained.
    It would also keep the canvas renderer alive.
  - Moving the projection to root as well: `projectOwnedWork` re-runs on the coarse wall clock (`now`,
    controller `:78,122-156`) for every tick even while away. No requirement needs graph state off the page.
- Assumptions (each names the check that resolves it):
  - A1: `CommandVoiceLoop.exit()` releases the capture send lock through `releaseDevice()`. Check
    `CC/voice/command-voice-loop.ts:562-` for a `coordinator.stopVoiceLocally()` call. If it is absent, the
    service's end-voice also calls `coordinator.stopVoiceLocally()`.
  - A2: after `narrator.clear()`, the first `observe` seeds a baseline without emitting updates. Check
    `CC/voice/status-narrator.ts:26-76` and its spec. If it emits, the re-entry seed must call `observe` once
    and discard `drain()`.
  - A3: `pagehide` fires in the Electron renderer on window close and quit. Treat it as best-effort: the
    process exit stops the media tracks regardless.
- Effect on existing code: voice lifetime moves from page lifetime to app lifetime. Graph, theme,
  reduced-motion, rail, display dock, duration and keyboard handling stay on the page unchanged. The controller
  loses about 250 lines to the service.

## Component specifications

### 1. Voice presence port (chat-state)

- Purpose: a host-neutral, shell-readable record of "Command Center voice is active", with one-click controls.
- Responsibilities: keep the `activate/deactivate/isActive` contract as it is (`command-center-voice-session.service.ts:8-23`), and add:
  - `presence: Signal<CommandCenterVoicePresence | null>`, where
    `CommandCenterVoicePresence = { state: 'listening' | 'speaking' | 'thinking' | 'idle'; micOpen: boolean; muted: boolean }`.
    `null` means voice is not active.
  - `publishPresence(p | null)`, called only by the CC voice service.
  - `registerControls({ stop(): void; toggleMute(): void }): () => void`, which returns an unregister function.
  - `stop()` and `toggleMute()`, which delegate to the registered handlers and do nothing without them.
- Verified contracts: class `command-center-voice-session.service.ts:4-5`; exported at `libs/frontend/chat-state/src/index.ts:113`.
- Dependencies: `@angular/core` only. Nothing new.
- Integration points: written by component 2; read by component 3 and by `chat-attention-source.service.ts:215` (unchanged).
- Failure behaviour: with no registered controls, `stop()` and `toggleMute()` do nothing. A presence that is
  not null with no registered controls is impossible by construction: the service registers before it first
  publishes.
- Quality requirements: no timers. Only signal writes.
- Verification seam: `command-center-voice-session.service.spec.ts`.
- Files: MODIFY `libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts`,
  `libs/frontend/chat-state/src/lib/command-center-voice-session.service.spec.ts`,
  `libs/frontend/chat-state/src/index.ts` (export the `CommandCenterVoicePresence` type).

### 2. CommandCenterVoiceService (command-center, root)

- Purpose: own voice for the app lifetime. This covers capture, turns, speech, and the end-of-voice triggers.
- Member moves (controller → service; line numbers refer to `CC/components/command-center-page.controller.ts`):

| Controller member | Lines | Goes to |
| --- | --- | --- |
| `voice` construction (+ `onVoiceSend`, `onTurnsAbandoned`) | 157-180 | Service `voice`. The controller re-exposes `voice = service.voice`, so templates (`page.voice.*`, page component `:501-534,604-611`) stay unchanged. |
| `workspaceBinding` (`trackWorkspaceBinding`) | 61-65 | Service. The controller's `open()` delegates (see below). |
| `questions` provider + `ordinaryQuestion/ordinaryChoices/permissionRequest/shownInput` | 79-83, 118-121 | Service. The controller re-exposes them. |
| `turnAbortable` | 84-92 | Service. The controller re-exposes it. |
| `replyCaptionMark`, `voiceTurnToken`, `armedTurns`, `deliveredPulseSeq`, `graceTimer`, `stoppedTabId`, `previousMarkedTabId` | 101-117 | Service (private). |
| `trackTurnStatus(...)` | 268 | Service constructor (root lifetime). Removed from the controller so it never runs twice. |
| Marked-tab-change effect | 252-267 | Service. Becomes the end-voice trigger (D3). |
| Caption effect `captionUnspokenReply` | 293-299, 563-577 | Service. |
| Turn-boundary effect | 300-330 | Service. |
| Grace-timer effect | 331-384 | Service. |
| `destroyRef.onDestroy` (clear grace timer, deactivate) | 385-389 | Service root `DestroyRef`: clear the grace timer and end voice. |
| `startVoice`, `stopWork`, `submitDraft`, `refuseDraft`, `answerOrdinaryQuestion`, `answerPermission`, `sendCommand`, `interruptSpeech`, `retrySpeech`, `getLatencyMarks` | 411-535 | Service. The controller keeps one-line delegates with the same names and signatures, so the page component and its spec call sites stay put. |
| `exit`, `teardownSessionState`, `clearArmedTurns`, `replySource`, `clearGraceTimer` | 536-582 | Service. `exit` becomes `endVoice()`. |
| Stays in the controller | 66-72, 73-74, 77-78, 93-100, 122-156, 182-251 (theme, motion, status-context provider, `trackMarkedTabVisibility`, projection effect), 269-292 (duration), `openVoiceSettings`, `liveDurationAnchor` | Page-only. |

- New service behaviour:
  - `active: Signal<boolean>`, derived from a new store signal `voiceActive`. The loop sets it where it sets and clears `active` (`command-voice-loop.ts:508-511,989-990`).
  - Visibility hold: while `active()` is true and a tab is marked, the service registers the marked tab with
    `tabs.registerVisibleTab` and unregisters it on end or rebind. This keeps terminal pulses flowing off the
    page (`command-center-turn-status.ts:33-37`). The page keeps its own `trackMarkedTabVisibility`; reference
    counting makes the two holds independent (`tab-manager.service.ts:3444-3462`).
  - `endVoice(): Promise<void>`: deactivate the marked root, clear armed turns, `voice.exit()`, drop the
    visibility hold, publish `null`. Failures show the existing toast text (controller `:258-264`).
  - End triggers (all call `endVoice`): the marked tab changes (D3); `tabs.onTabClosed` for the marked tab
    (all kinds; the unsubscribe runs on the root `DestroyRef`); `window` `pagehide`; the root `DestroyRef`; the
    indicator's Stop through the registered port control.
  - Workspace change: the moved binding effect calls `open()`. `openStart` unmarks the session
    (`session-coordinator.ts:56-57`), which fires the marked-change trigger. Workspace switching therefore ends
    voice, the same as today.
  - Presence: one effect maps `store.voiceState()` to presence: `listening`, `speaking`, `thinking`, and
    `idle` for every other value. It also maps `isMicOpen(store.micState(), store.micMode())`
    (`CC/components/command-dock.component.ts:41-43`) and `store.muted()`. It publishes `null` when not
    `active()`. The service registers `{ stop: () => void this.endVoice(), toggleMute: () => this.voice.toggleOutputMute() }` once in its constructor.
  - `open()` (used by the controller): if `active()` is true, `store.markedTabId()` is set and
    `store.workspace() === tabs.activeWorkspacePath`, it skips `openStart`, refreshes only the provider config,
    and returns the marked id. Otherwise it runs the existing path (`binding.open()` plus provider config,
    controller `:392-410`).
  - `pageEntered()`: called by the controller constructor. It clears the narrator baseline so that the first
    projection after a re-entry does not narrate everything that changed while away (A2). This needs a new
    one-line loop method `resetNarration()` that calls `narrator.clear()`.
- Dependencies: `TabManagerService`, `CommandCenterVoiceSessionService`, `ChatStore`, `ClaudeRpcService`,
  `CommandCenterStore`, `CommandCenterSessionCoordinator` (all root after this change). Direction:
  command-center → chat-state/chat/core, as today (controller imports `:10-22`).
- Failure behaviour: an exit rejection shows the toast "Could not stop voice capture." Turn failure and
  timeout behaviour is unchanged (moved code).
- Quality requirements: at most one grace timer, as today. The `pagehide` and `onTabClosed` listeners are
  released on the root `DestroyRef`. No per-item timers.
- Verification seam: a new `command-center-voice.service.spec.ts` (TestBed, root injection) plus the existing integration harness.
- Files: CREATE `CC/voice/command-center-voice.service.ts` and `CC/voice/command-center-voice.service.spec.ts`.
  MODIFY `CC/model/command-center.store.ts` (`providedIn: 'root'`, drop the eslint-disable at `:134-136`, add
  `voiceActive` and `setVoiceActive`), `CC/model/session-coordinator.ts` (`providedIn: 'root'`, drop
  `:16`), and `CC/voice/command-voice-loop.ts` (set `voiceActive` at `:509,990`, add `resetNarration()`,
  update the class doc at `:92`).

### 3. Page controller and page component (command-center)

- Purpose: page view-model only.
- Controller: inject `CommandCenterVoiceService` and re-expose the moved members as delegates. Its
  constructor calls `service.pageEntered()`. `open()` delegates to `service.open()`. Remove `exit()`.
- Page component:
  - Remove `CommandCenterStore` and `CommandCenterSessionCoordinator` from `providers` (`:128-134`). Keep
    `CommandCenterProjectionSource`, `CommandCenterPageController` and `PanelResizeService`.
  - The destroy hook (`:662-666`) no longer calls `page.exit()`. It calls `abandonKeyHold()`, and calls
    `page.voice.cancelDraft()` when `store.micState() === 'ptt-held'`. A push-to-talk hold whose release can no
    longer reach the page is abandoned, matching window blur (`:589-591`).
  - The saved mic mode (`:644-646`) is applied only when `!service.active()`.
- Failure behaviour: unchanged.
- Verification seam: the page component spec and the controller spec.
- Files: MODIFY `CC/components/command-center-page.controller.ts`, `CC/components/command-center-page.component.ts`.

### 4. Global voice indicator (chat, Electron navbar)

- Purpose: whenever voice is active off the Command Center page, show mic state with one-click Stop and Mute.
- Responsibilities: render when `voiceSessions.presence() !== null && surfaceRouter.currentSurface() !== 'command-center'`.
  - Show the state label "Listening", "Speaking", "Thinking" or "Voice on", plus a mic-open dot.
  - Mute button: `aria-pressed` is bound to `muted`, and it calls `voiceSessions.toggleMute()`.
  - Stop button: calls `voiceSessions.stop()`.
  - Clicking the label navigates with `appState.setCurrentView('command-center')`.
  - Use `role="status"` with a polite live label. Every button has an `aria-label`.
- Verified contracts: `SurfaceRouterService.currentSurface` (`surface-router.service.ts:101`); the navbar
  placement after the Voice tab (`electron-shell.component.ts:273-286`); `openCommandCenter`
  (`electron-shell.component.ts:876-879`).
- Dependencies: `@ptah-extension/chat-state` and `@ptah-extension/core`, both already imported by chat. No
  import of command-center.
- Failure behaviour: with no presence the component renders nothing. Stop is idempotent.
- Quality requirements: no animation loop beyond a CSS opacity pulse on the dot. Respects reduced motion.
- Verification seam: the component spec, and a shell spec asserting the indicator renders on a non-CC surface.
- Files: CREATE `libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.ts`
  and its `.spec.ts`. MODIFY `libs/frontend/chat/src/lib/components/templates/electron-shell.component.ts`
  (import plus one template element). MODIFY
  `libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts` (indicator
  visibility cases).

## Integration architecture

- Data flow: dock/PTT → `service.voice` → `submitDraft` (service) → `coordinator.send` → chat. Terminal pulse
  (`tabs.lastTerminalPulseByTab`, kept flowing by the service visibility hold) → service turn effect →
  `voice.onTurnBoundary` → playback. Store voice signals → service presence effect →
  `CommandCenterVoiceSessionService.presence` → shell indicator.
- State: the store, coordinator and service are app-lifetime singletons. Graph, projection and rail state are
  page-lifetime. The store's `nodes` keep their last values between visits and are overwritten by the first
  projection on re-entry.
- External boundaries: microphone capture stays inside `PcmCapture` (unchanged). No new IPC or RPC.
- Failure and rollback: every end trigger goes through one idempotent `endVoice()`. An exit rejection shows a
  toast and still publishes `null`, so the indicator cannot stay on a dead session while the store says
  inactive. The presence follows `voiceActive`, which the loop clears first (`:990`).
- Observability: existing toasts and `getLatencyMarks()` (moved).

## Architecture-level quality requirements

- Functional:
  - (a) Navigating to chat or settings during speech keeps the audio playing.
  - (b) A draft finished while away is sent, and its reply is spoken.
  - (c) Indicator Stop releases the mic, clears playback, revokes clip URLs and deactivates the root.
  - (d) Page destroy does not exit voice.
  - (e) Closing the marked tab ends voice.
  - (f) The mic is never open off the page without the indicator: presence is not null whenever `voiceActive`
    is true, and the indicator shows on every surface except command-center.
- Performance: no projection or graph work off the page. One extra registered visible tab, only while voice is active.
- Security/privacy: the indicator is the only off-page control. App quit and window close end voice (best-effort `pagehide` plus process exit).
- Maintainability: the shell never imports command-center. `CommandCenterProjectionSource` keeps its page-scope eslint note.
- Testability: covered per component above and by the test plan below.

## Test plan

New `CC/voice/command-center-voice.service.spec.ts` (TestBed root injection, fake tabs with a writable pulse map, fake rpc and capture factories as in `CC/voice/command-voice-loop.spec.ts`):
1. Navigate away and back while speaking: create the page fixture, start voice, arm a turn, deliver a success
   pulse, and destroy the fixture. Assert that the playback queue still plays (fake audio factory) and that
   `exit` was not called. Re-create the fixture: `markedTabId` is unchanged, `openStart` was not called, and
   presence is not null.
2. Transcript is sent while away: destroy the page during `narrating`, finish the draft through `service.voice.finishDraft()`, and assert that `coordinator.send` (or the fake sender) received the text and a turn is armed.
3. Stop from the indicator: `CommandCenterVoiceSessionService.stop()` ends voice (mic state `idle`, `voiceActive` false, presence null, `isActive(root)` false, fake capture stopped, `URL.revokeObjectURL` called for a playing clip).
4. Page destroy does not exit voice: spy on `voice.exit` and assert it is not called on fixture destroy.
5. Closing the marked tab: emit through `onTabClosed` for the marked id and assert the end-voice postconditions as in case 3. A close of another tab changes nothing.
6. A marked-root change ends voice, and so does a workspace change.
7. The visibility hold registers while active and unregisters on end.

Existing specs that must change:
- `CC/components/command-center-page.controller.spec.ts`: providers `:130-155` (the coordinator `useValue`
  override still works at root). The `page.exit()` tests at `:724-749` and `:1283` move to the service spec or
  call `service.endVoice()`. Tests of turn, grace and caption behaviour now target the service, either moved or
  reached through the controller delegates.
- `CC/components/command-center-page.component.spec.ts`: any destroy→exit assertion is inverted, and the
  saved-mic-mode guard is covered.
- `CC/integration/integration-harness.testing.ts`: the provider overrides at `:170-188` drop any store or
  coordinator entries. Root providers come from TestBed.
- `CC/integration/voice-turn-loop.spec.ts` and `CC/integration/session-identity-and-lock.spec.ts`: rerun.
  Change them only where they assert unmount teardown.
- `CC/model/command-center.store.spec.ts`: add the `voiceActive` case.
- `CC/voice/command-voice-loop.spec.ts`: add cases for the `voiceActive` set/clear and `resetNarration`.
- `libs/frontend/chat-state/src/lib/command-center-voice-session.service.spec.ts`: presence and controls.
- `libs/frontend/chat/src/lib/components/templates/electron-shell.command-center-tab.spec.ts`: indicator visibility.

## Decisions

| # | Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| D1 | `CommandCenterStore` and `CommandCenterSessionCoordinator` become root. The projection source and controller stay page-scoped. | (a) loop+service only; (b) + store+coordinator; (c) everything | The loop constructor takes both (`command-voice-loop.ts:133-137`). The store has no injections (`command-center.store.ts:1`). The projection ticks with the wall clock (controller `:78,122-156`). | Yes |
| D2 | Re-entry with active voice skips `openStart`. Without voice, re-entry behaves as today (start view). | always reopen / never reopen / reopen unless voice active | `openStart` unmarks (`session-coordinator.ts:56-57`) and would trigger the exit effect (controller `:252-267`). | Yes |
| D3 | A marked-root change ends voice. Voice does not follow. | exit / follow | The current behaviour exits (`:252-267`). Following needs a lock re-engage per tab (`session-coordinator.ts:262-266`), a re-armed turn queue and a narrator reset. It would also aim a hot mic at a session the user did not choose by voice. Workspace switches already end voice through `openStart`. | Yes |
| D4 | The indicator's Mute is the existing output mute (Ptah's voice), not an end of voice. Stop is the single "end voice and release mic" action. | output mute / mic pause / end voice | `store.muted` is output only (`command-center.store.ts:21,167`). The dock and the keyboard use `toggleOutputMute` (page `:611`). See Q1. | Yes |
| D5 | Presence state lives in chat-state `CommandCenterVoiceSessionService`. The indicator component lives in `@ptah-extension/chat`. | chat-state port + chat component / component in command-center / new lib | The CC route is lazy (`app.routes.ts:164-178`) and the shell is in chat (`electron-shell.component.ts:92`). chat-state is already shared (`chat-attention-source.service.ts:3`). | Yes |
| D6 | "Page not visible" = `SurfaceRouterService.currentSurface() !== 'command-center'`. | surface router / page-mounted flag | The same source as `SURFACE_ACTIVE` (`surface-active.ts:8-13`). A mount flag would flicker during view transitions. | Yes |
| D7 (CHANGED by the user, see decisions.md C7) | Status narration of delegated work (`voice.onProjection`) continues off the page. The projection owner (computed, store write, `onProjection`) moves into the root service and runs while the page is open or voice is active. | page-only / root projection | The projection cost is noted in D1. The question provider effect is cheap (`command-center-question.provider.ts:69-86`). | Yes |
| D8 | Every `onTabClosed` kind (`close`, `forceClose`, `reset`) for the marked tab ends voice. | close only / all | `reset` empties the session and `forceClose` moves it to another window (`tab-manager.service.ts:178-183`). In both cases the voice target no longer exists here. | Yes |

## Open product questions

- Q1. Should Mute on the indicator end voice? The context lists Mute among the ending actions, but the code's
  Mute mutes only Ptah's output.
  - Options: (a) output mute, voice continues (Recommended, D4); (b) Mute = pause listening (release the mic,
    keep output); (c) Mute = end voice.
  - The design is unchanged except for the handler that `registerControls` binds.
- Q2 (ANSWERED by the user: option (b), narration continues off the page; see decisions.md C7). Should status narration of delegated work continue off the page?
  - Options: (a) no, page-only (Recommended, D7); (b) yes, which moves the projection to root at a wall-clock
    cost.

## Team-leader handoff

- Recommended executors: frontend-developer for all three batches (Angular signals and DI).
- Complexity: MEDIUM-HIGH. Batch B moves about 250 lines of effect-heavy code between DI scopes.
- Batches (file-disjoint):
  - Batch A, chat-state presence port.
    - Write set: `libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts`, its `.spec.ts`, `libs/frontend/chat-state/src/index.ts`.
    - Read set: `chat-attention-source.service.ts:60,215`.
    - Acceptance: the existing `isActive` tests pass; presence and controls are tested.
    - Sequence: first.
  - Batch B, command-center refactor.
    - Write set: `CC/voice/command-center-voice.service.ts` (+ spec), `CC/model/command-center.store.ts`
      (+ spec), `CC/model/session-coordinator.ts`, `CC/voice/command-voice-loop.ts` (+ spec),
      `CC/components/command-center-page.controller.ts` (+ spec),
      `CC/components/command-center-page.component.ts` (+ spec),
      `CC/integration/integration-harness.testing.ts`, and `CC/integration/*.spec.ts` only if they assert
      unmount teardown.
    - Read set: `CC/components/command-center-turn-status.ts`, `command-center-workspace-binding.ts`,
      `command-center-question.provider.ts`, `command-center-spoken-source.ts`, `voice/tts-playback-queue.ts`,
      `voice/status-narrator.ts`, and the Batch A API.
    - Acceptance: test cases 1-7 pass; the existing controller, page, loop and integration specs pass.
    - Sequence: after A.
  - Batch C, shell indicator.
    - Write set: `libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.ts`
      (+ spec), `electron-shell.component.ts`, `electron-shell.command-center-tab.spec.ts`.
    - Read set: the Batch A API, `surface-router.service.ts:101`.
    - Acceptance: the indicator renders only with presence set and off the CC surface; Stop and Mute call the port.
    - Sequence: after A, parallel with B.
- No file needs to be shared between batches. The page HTML (`command-center-page.component.html`) needs no change, because the controller keeps its member names.
- Verification points:
  - Inner loop: `npm run verify -- --related -p chat-state,command-center,chat` and
    `npm run verify -- -t lint,typecheck -p chat-state,command-center,chat`. Use the project names from each
    `project.json` `name` field, for example `@ptah-extension/command-center`.
  - After the Batch C template change: `npm run verify -- -t typecheck-templates -p ptah-extension-webview`.
  - CLI lanes run only focused `npx jest --runTestsByPath`, `npx tsc --noEmit` and `npx eslint` checks.
  - Confirm A1 and A2 before closing Batch B.
  - Visual check in Electron: start voice, switch to Chat, and confirm the indicator shows in the navbar and
    its Stop releases the mic (the OS mic indicator turns off).

## Two-lane ownership split (coordinator summary)

The three batches above map to two CLI lanes with disjoint write sets. Paths `CC/` = `libs/frontend/command-center/src/lib/`.

| Lane | Batches | Write set | Starts |
| --- | --- | --- | --- |
| Lane 1: voice core | A, then B | `libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts` (+spec), `libs/frontend/chat-state/src/index.ts`, everything in Batch B (`CC/voice/command-center-voice.service.ts`, `CC/model/command-center.store.ts`, `CC/model/session-coordinator.ts`, `CC/voice/command-voice-loop.ts`, `CC/components/command-center-page.controller.ts`, `CC/components/command-center-page.component.ts`, `CC/integration/integration-harness.testing.ts`, and their specs) | first |
| Lane 2: shell indicator | C | `libs/frontend/chat/src/lib/components/templates/command-center-voice-indicator.component.ts` (+spec), `electron-shell.component.ts`, `electron-shell.command-center-tab.spec.ts` | after Batch A is in the worktree (it needs the presence port API) |

- Lane 1 must finish Batch A and tell the coordinator before Lane 2 starts. Batch A is small, so the wait is short.
- Lane 2 only reads the Batch A API; it never edits chat-state. Lane 1 never edits `libs/frontend/chat/`.
- Do not start a check of a project while a lane edits files of that project (CLAUDE.md).

## Decisions taken without a user answer (log in decisions.md of the task)

- Q1: use the recommended option (a). Mute on the indicator is the existing output mute; Stop ends voice and releases the mic. If the user wants Mute to end voice or pause the mic, only the handler bound in `registerControls` changes.
- Q2: use the recommended option (a). Status narration of delegated work stays page-only; turn replies and pending prompts are spoken off the page.
- D1-D8 above stand as written. All are reversible.

## State at hand-over

- Worktree `.claude-worktrees/voice-persistent`, branch `feat/command-center-voice-persistent`, from `origin/main` `cbebb27f31`. Phase 1 (#1777) is merged.
- No source file is changed. Nothing is committed. Untracked: `.ptah/specs/TASK_2026_2455_7c1d/` (task.md, context.md, this plan).
- The Ptah host of the planning session was bound to a removed worktree, so no lane was started. The new coordinator session starts the lanes.
- Lane briefs must repeat these rules: focused checks only (`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`, `npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`); no `npm run verify`, `nx`, build or e2e; no git write commands; Electron first. The coordinator runs the inner loop, the review by a different model family, the commit, the push and the PR.
