# Design spec — Live voice for normal chat sessions

Task: TASK_2026_2565_7d85. Host: Electron first (renderer `apps/ptah-extension-webview`).
Scope: `libs/frontend/chat` (composer), `libs/frontend/chat-state` (owner), a new
`libs/frontend/live-voice`, and the consequent changes in `libs/frontend/command-center`.

Revision 2 incorporated an independent document review (`document-review.md`, verdict REVISE);
every Blocking and Serious finding was re-verified against the source. Three of its corrections
alter the design rather than sharpen it: the extraction is **not** a pure move (§1.4), the
ownership claim must happen **before** the microphone opens (§2.3), and the narration instruction
is stamped **at dequeue**, not at queue time (§5.2).

**Revision 3** applies three product inputs (2026-12-20):

1. **The card becomes voice-first, not one extra row.** One extra row did not meet "very similar to
   the Command Center input". The middle of the card is now a voice stage with a centred orb as the
   main microphone control, a caption line, the status line and the speech controls — shown side by
   side with the dock in §3.2, and mocked per state in §4.
2. **Two product answers, now settled, not asked again.** A reply with no spoken block falls back
   to the spoken-text conversion of the written reply (§5.5). Dictation without spoken replies
   stays possible through a mute control for replies **inside the voice input** (§4.10, §6.1). The
   per-turn token cost is given as a number in §5.3.
3. **The instruction must be hidden everywhere, and must stop.** §5.2 adopts PR #1953's two-layer
   mechanism — a clean-text/backend-text split plus the `<system-reminder>` wrapper with defusing —
   and covers the chat bubble, reload, titles, previews and queued messages, then specifies the
   single `stop` turn that ends narration when the user turns the sound off.

Design system applied: the existing Ptah renderer system. **No new tokens.** Sources:

| Source | What it supplies |
|---|---|
| `apps/ptah-extension-webview/tailwind.config.js:32-35` | daisyUI themes `ptah-glass` (default dark) and `anubis-light` (warm cream light); `base-content-muted`, `state-need`, `state-err` |
| `apps/ptah-extension-webview/src/styles.css:157-173` | `--ptah-state-you` (dark `#efd48c`, light `#75570a`), `--ptah-state-tint` (dark 16%, light 8%) |
| `apps/ptah-extension-webview/src/styles.css:436-466` | `--state-ink-run / -need / -err / -idle` per theme |
| `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` | control heights `--ptah-control-h-sm` 2rem, text roles, focus ring 2 px / offset 2 px |
| `libs/frontend/chat-ui` | `COMPOSER_CARD_CLASS`, `COMPOSER_CARD_BORDER_CLASS`, `COMPOSER_ICON_BUTTON_CLASS` |
| `command-voice-orb.component.ts:25-31` | `INKS`: `you / run / need / err / idle` → the ink variables above |

Existing behaviour reused rather than reinvented: the composer's two-state streaming fold
(`chat-input.component.css:46-117`), its container queries (`:1-44`), the orb state machine
(`command-orb-state.ts:131-159`) and the dock alert row (`command-dock.component.ts` `dockAlertOf`).

---

## 0. What changes, in one paragraph

Live voice becomes an **app-wide single-owner lease** held in `chat-state`, which the Command
Center and any normal chat session both claim through one code path, **before** either opens a
microphone. The voice engine and the presentational voice components move into a new
`libs/frontend/live-voice`, after a refactor that parameterises the engine onto a surface port.
The chat composer is not replaced: the same card gains a `voiceMode` input that inserts one
**voice-first stage** in place of the textarea — a centred orb as the main microphone control, a
caption line, a status line and the Command Center's own speech controls — and loses the dictate
button, while keeping its toolbar and every chat function. Every other composer control stays where it is, so no chat function can
be lost by construction. Reply narration reaches the model through the **per-turn prompt text**
in a `<system-reminder>` block, the only channel that works on every runtime chat supports.

---

## 1. The shared library

### 1.1 One library — a coupling choice, not a legality one

Review finding 15 corrected an earlier, wrong argument here. The facts:

- `pcm-capture.ts` imports **no** `@ptah-extension/*` module at all.
- `vad.ts:1-4` imports `DEFAULT_COMMAND_ENDPOINT_MS` and `clampCommandEndpointMs` from
  `@ptah-extension/core` — two constants, not a service.
- The orb, mic controls, output controls and caption strip import only state **types** and
  `@ptah-extension/ui` (`command-voice-orb.component.ts:12-13`,
  `command-mic-controls.component.ts:3-4`).

So a three-library split — `voice-types` (`type:util`), `voice-ui` (`type:ui`), `voice-engine`
(`type:core`) — **is legal** under `eslint.config.mjs:380-405`. It is not chosen for these
reasons:

1. The engine is one tightly coupled unit. `command-voice-loop.ts` uses `this.store.*` 100
   times and holds the chunker, the VAD, the capture, the playback queue and the draft in one
   object. Splitting its collaborators across three libraries buys no isolation, because nothing
   can use one without the others.
2. Both consumers are `type:feature` and need the whole stack. No consumer wants only the UI.
3. Three `project.json`, `jest.config.ts` and `eslint.config.mjs` triplets for ~20 files is cost
   without a boundary anyone will defend.

**The trade-off, stated:** one `type:feature` library means a consumer that wants only the orb
still takes a dependency on the engine. That is accepted; there is no such consumer today, and
the split can be made later if one appears, because the internal directories (`engine/`, `ui/`,
`state/`) already follow the boundary a future split would cut along.

**`libs/frontend/live-voice`**, package `@ptah-extension/live-voice`,
tags `["scope:webview", "type:feature", "platform:angular"]`.

Named `live-voice`, not `voice`, so it is not confused with the backend `voice-contracts` and
`voice-providers` libraries (review finding 15).

Dependency rule: **`live-voice` imports `@ptah-extension/ui`, `@ptah-extension/core`,
`@ptah-extension/chat-state`, `@ptah-extension/chat-types` and `@ptah-extension/shared` only.**
Never `chat`, `chat-ui`, `command-center` or `canvas`. Both consumers then depend on it
one-directionally, so no cycle is possible. A lint test asserts it.

### 1.2 What moves

Moved with no logic change — contents identical, import paths updated
(`libs/frontend/command-center/src/lib/voice/*` → `libs/frontend/live-voice/src/lib/engine/*`):

`pcm-capture.ts`, `vad.ts`, `tts-playback-queue.ts`, `sentence-chunker.ts`, `spoken-text.ts`,
`open-clause.ts`, `speech-echo.ts`, `submit-window.ts`, `transcript-noise.ts`, each with its
`*.spec.ts`.

Also moved: `model/narration-draft.ts` (documented "No Angular or I/O") and
**`model/voice-provider-summary.ts`** → `state/`. The last one is new to this list and is what
fixes review finding 1: `command-voice-loop.ts:8` imports `summarizeVoiceProviders` and uses it
at `:659` and `:666`, so leaving it behind would make `live-voice` import `command-center`. It is
pure and shaped by the readiness type that also moves, so it belongs in the library.

Moved to `src/lib/ui/`, presentational, `@ptah-extension/ui` only:
`command-voice-orb` → `voice-orb`, `command-mic-controls` → `voice-mic-controls`,
`command-voice-output-controls` → `voice-output-controls`,
`command-caption-strip` → `voice-caption-strip`,
`command-draft-composer` → `voice-draft-composer`.

**Cut, not moved** (they are currently nested inside a component file, so extracting them is a
code change — review finding 1): `dockAlertOf` (`command-dock.component.ts:355`),
`resolveDockKeydown` (`:416`) and `isBackgroundSpace` (`:451`) move to `state/`. They are already
exported pure functions, so the cut is mechanical, but it is a cut.

**New in the library** (`src/lib/state/voice-state.types.ts`): the nine state types from
`command-center.store.ts:7-131` — `VoiceMicMode`, `VoiceMicState`, `VoiceOutputState`,
`VoiceError`, `VoiceProviderReadiness`, `VoiceSessionStatus`, `DraftSendError`, `VoiceCaption`,
`VoiceCaptionExit` — plus `OrbView`, `OrbInk`, `OrbGlyph`, `OrbAction`.
`command-center.store.ts` re-exports them under their old names
(`export type CommandMicState = VoiceMicState;` …) so no Command Center call site changes.

**As built (2026-12-22).** The dock functions live in `state/dock-alert.ts` and
`state/dock-keys.ts`. The voice half of `CommandCenterStore` moved into `VoiceSurfaceStore`
(`state/voice-surface.store.ts`), and `CommandCenterStore` extends it. The loop spec needs a state
that does not import `command-center`, and the chat surface of B3 uses the same class, so no signal
is duplicated. The worklet asset moved too and is served from `assets/live-voice/`.

### 1.3 What stays in `command-center`

`command-center.store.ts` (minus the moved types), `session-coordinator.ts`,
`work-projection.ts`, `work-state.ts`, `status-context.ts`, `command-center-page.*`,
`command-dock.component.ts` (the shell, minus the three cut functions), the rail, the stage, the
projection source, the question provider and the persona wiring.

### 1.4 The engine refactor — this is **not** a pure move

Review finding 1 is correct and this section replaces an earlier, false claim.

`command-voice-loop.ts:184-189`:

```ts
public constructor(
  private readonly store: CommandCenterStore,
  private readonly coordinator: CommandCenterSessionCoordinator,
  private readonly rpc: ClaudeRpcService,
  private readonly options: VoiceLoopOptions,
) {
```

It is bound to two concrete Command Center classes, uses `this.store.*` **100** times — including
`setToast`, `setCaption`, `setDraft`, `setMicMode`, `setProvider`, `setSendError` — and calls
`this.coordinator.startVoice()` and `stopVoiceLocally()`. `VoiceLoopOptions` holds callbacks only, so it
**cannot** be renamed into the port; the port has to be authored.

The refactor, which is real work with real logic edits:

```ts
// libs/frontend/live-voice/src/lib/engine/voice-surface.port.ts
export interface VoiceSurfaceState {
  // reads
  provider(): VoiceProviderReadiness;  muted(): boolean;  captureOpen(): boolean;
  micMode(): VoiceMicMode;  micState(): VoiceMicState;  sessionStatus(): VoiceSessionStatus;
  voiceError(): VoiceError | null;  sendError(): DraftSendError | null;
  // plus voiceOutputState, voiceSpeechQueued, caption, toast
  // writes — every setter the loop calls today, all 15 of them
  setVoiceActive(v: boolean): void;  setCaptureOpen(v: boolean): void;
  setMicState(s: VoiceMicState): void;  setProvider(p: VoiceProviderReadiness): void;
  setVoiceError(e: VoiceError | null): void;  setSendError(e: DraftSendError | null): void;
  setToast(t: VoiceToast | null): void;  setCaption(role: VoiceCaption['role'], text: string): void;
  setDraft(d: NarrationDraftSnapshot): void;  setMicMode(m: VoiceMicMode): void;
  // plus clearCaption, setVoiceOutputState, setVoiceSpeechQueued, updateLevels, resetLevels
}

export interface VoiceSurfacePort extends VoiceLoopOptions {  // submitDraft and the callbacks, unchanged
  readonly state: VoiceSurfaceState;
  /** Claim the app-wide voice before any microphone access. False = claim lost, do not open. */
  beforeOpenCapture(): Promise<boolean>;
  isStillOwner(): boolean;
  holdSends(): void;                                  // was coordinator.startVoice(): the send lock
  releaseSends(): void;                               // was coordinator.stopVoiceLocally()
}
```

`CommandVoiceLoop` becomes `VoiceSessionLoop(port: VoiceSurfacePort, rpc: ClaudeRpcService)`.
A thin `commandCenterVoiceSurface` adapter in `command-center` implements the port over
`CommandCenterStore` and `CommandCenterSessionCoordinator`, so those two classes are untouched.

**The no-regression guarantee (AC-R1), restated so it is checkable.** The earlier "zero statement
changes" was unachievable. Instead:

- **B1a** (refactor) permits logic edits, and they are bounded to: the constructor signature,
  `this.store.x` → `this.port.state.x`, the coordinator calls → `holdSends()` / `releaseSends()`, `this.options.x` → `this.port.x`,
  and the new `beforeOpenCapture` / `isStillOwner` call sites of §2.3. The reviewable invariant is
  that **no control-flow statement changes** — every `if`, loop, `await` and `return` in the file
  is byte-identical apart from the receiver rename. `command-voice-loop.spec.ts` (60 kB) has its
  construction rewired (`:11,68` build a `CommandCenterStore` today) and its **assertions left
  untouched**; a changed assertion is a review rejection.
- **B1b** (move) is then a true `git mv` with import-path edits only, and every moved spec runs
  unmodified.

---

## 2. Who owns the voice

### 2.1 The owner lives in `chat-state`

`command-center-voice-session.service.ts` is renamed `voice-owner.service.ts` and widened from a
Command Center registry to the app-wide owner. It stays in `chat-state` because
`TabManagerService` and `CommandCenterSendLockService` already live there and both consumers
already depend on it. `chat-state` is `type:data-access` and may depend only on
`type:data-access` and `type:util` (`eslint.config.mjs:390-393`), so the service stays a pure
signal registry with no `@ptah-extension/core` import, exactly as today.

| Today | Fate |
|---|---|
| `activeRoots: ReadonlySet<string>` (used only to mute notification sounds, `chat-attention-source.service.ts:458`) | Replaced by `owner()?.tabId`. |
| unkeyed `presence` + unkeyed `controls` single slots | Keyed by owner; `controls` is part of the claim. |
| `tabs.registerVisibleTab/unregisterVisibleTab` | **Unchanged** — a rendering concern, shared with the canvas. |
| `CommandCenterSendLockService` | **Unchanged** — the Command Center's *send* hold, a different thing from owning the microphone. |

### 2.2 API

```ts
export type VoiceSurface = 'command-center' | 'chat';
export type ReleaseReason = 'preempted' | 'user' | 'tab-closed' | 'page-hide' | 'error' | 'timeout';
export type ClaimRefusal = 'no-provider' | 'send-locked' | 'superseded' | 'release-failed';

export interface VoiceOwner { readonly surface: VoiceSurface; readonly tabId: string; readonly token: string; }

export interface VoicePresence {
  readonly ownerTabId: string;     // NEW — presence is unkeyed today
  readonly surface: VoiceSurface;  // NEW
  readonly state: 'listening' | 'speaking' | 'thinking' | 'idle';
  readonly micOpen: boolean;
  readonly muted: boolean;
}

export interface VoiceControls {
  stop(): void;                                   // stop speech, keep the mic
  toggleMute(): void;
  release(reason: ReleaseReason): Promise<void>;  // NEW — must settle before the next owner starts
}

@Injectable({ providedIn: 'root' })
export class VoiceOwnerService {
  readonly owner: Signal<VoiceOwner | null>;
  readonly presence: Signal<VoicePresence | null>;
  readonly handingOver: Signal<boolean>;

  claim(surface: VoiceSurface, tabId: string, controls: VoiceControls):
    Promise<{ ok: true; token: string } | { ok: false; reason: ClaimRefusal }>;
  release(token: string, reason: ReleaseReason): Promise<void>;   // idempotent
  isOwner(token: string): boolean;
  publishPresence(token: string, p: Omit<VoicePresence, 'ownerTabId' | 'surface'>): void;
  stop(): void;
  toggleMute(): void;
}
```

Every mutator takes the `token` and **no-ops when it is stale**. That is the fix for today's
last-writer-wins `controls` slot, where a second owner would silently steal `stop()` from the
titlebar chip.

**As built in B2 (2026-12-22). Where this differs from the text around it, this wins.**

- `release(token, reason)` clears `owner()` and `presence()` **at once**, then runs the surface's
  `controls.release(reason)`. The next claim waits for it, at most 1.5 s. A stale token is never the
  owner, so no separate force-revoke step exists, and a hung release cannot wedge the voice.
- The owner service refuses a claim only with `superseded`: the newest waiting claim wins.
  `no-provider` and `send-locked` are decided by the surface **before** it claims (B3).
  `release-failed` does not occur, because a failed release does not stop the next claim.
- `VoiceControls` is `toggleMute()` and `release(reason)`. The shared `stop()` ends live voice, as
  the titlebar chip does today ("Stop voice and release microphone"). To stop only the speech, a
  surface uses its own loop (`interruptSpeech` / `silenceSpeech`).
- `rebind(token, tabId)` exists because Command Center push-to-talk can claim before it has a tab.
- `isActive(tabId)` stays, for the notification sound policy.
- A start that fails or is cancelled while voice is off calls the port's `onStartAbandoned`, which
  gives the claim back and leaves the draft and the error as they are.
- A `preempted` release calls `loop.exit({ keepDraft: true })`: clips still in transcription fill
  their slots later and nothing is sent. Speech in an utterance that is still open is lost. A send
  already handed over settles on its own. The mic state stays `sending` until then, so nothing can
  edit the draft or start a new capture, and no text goes out twice. Clips parked behind that send
  join the kept draft.
- **Accepted exception to AC-3:** the kept draft belongs to its session. A Command Center session or
  workspace switch still clears it, as it clears a typed draft today with voice off.

### 2.3 Claiming before the microphone opens

Review finding 2: today the microphone opens *before* ownership is recorded. `openCapture` calls
`getUserMedia` (`command-voice-loop.ts:569-575`) and `await capture.start()` (`:583`), and only
then `setVoiceActive(true)` (`:625`) and `options.onCaptureOpened?.()` (`:643`) — which is where
`voiceSessions.activate` runs (`command-center-voice.service.ts:127`). An async claim cannot run
from that synchronous callback, so mapping `claim()` onto it would claim *after* the microphone
was already live.

**The insertion point already exists.** `openCapture` opens with
`if (!(await this.providersReady())) return false;` (`:560`) — an `await` before any microphone
access. `beforeOpenCapture()` goes immediately after it:

```ts
if (!(await this.providersReady())) return false;
if (epoch !== this.captureEpoch) return false;
if (!(await this.port.beforeOpenCapture())) return false;   // NEW — claim, or abandon
if (!this.ownsCapture(epoch)) return false;                 // NEW — epoch unchanged and isStillOwner()
```

Rules:

- A lost claim returns `false`: no microphone, no state change, and the UI shows the refusal
  reason. This is **a Command Center logic change**, specified and tested in B2 — "Command Center
  behaviour unchanged" means its *user-visible* behaviour, not its call graph.
- `isStillOwner()` is re-checked after **every** await inside the capture path and on **every**
  reopen (tap and push-to-talk both reopen the capture per utterance). A loop that is no longer
  the owner stops instead of reopening.
- The pending `getUserMedia` stream is already tracked (`:588` `this.pendingStream`); if the claim
  is lost while it is in flight, that stream's tracks are stopped on the existing epoch-mismatch
  path.

### 2.4 Handover while speaking or recording

```
claim(surface, tabId, controls)
  1. owner() is null                     -> issue token, set owner, return ok
  2. owner() is the same tab + surface   -> return the existing token (idempotent)
  3. handingOver = true
  4. try {
       await withTimeout(previous.controls.release('preempted'), 1500ms)
     } catch | timeout {
       force-revoke: clear the previous owner slot, null its presence, mark its token dead
       so isOwner() is false for it forever; record reason 'release-failed'
     } finally { handingOver = false }
  5. owner = { surface, tabId, token: new }      // only now
  6. return ok
```

`release('preempted')` on the outgoing surface must do **all** of the following. Review finding 4
showed that invalidating the playback queue alone is not enough, because `skipAll`
(`tts-playback-queue.ts:185-191`) only reaches groups already pending or active, while the
chunker and the reply-stream subscription sit outside it and can still enqueue afterwards:

   *Rechecked 2026-12-22:* the loop does not subscribe to the reply stream. The voice service speaks
   a reply from its terminal pulse, and `enqueueSpoken` builds a chunker per call and flushes it.
   Step 1 is therefore met by steps 2 to 4 plus `active = false`, which makes `onTurnBoundary` and
   `enqueueSpoken` no-ops. Step 6 is new work: `exit()` resets the draft today.

1. detach the reply-stream subscription and discard the chunker's buffered tail;
2. bump the loop's capture and speech epoch, so every in-flight callback is ignored;
3. `invalidate` the current `'reply'` group (`:165-170`), which also drops sentences **not yet
   enqueued**;
4. clear the armed-turn bookkeeping (`clearArmedTurns`);
5. close the capture stream and stop the pending `getUserMedia` stream if any;
6. keep the in-flight draft as **editable text in its own composer** — never send it;
7. publish presence `null`.

Guarantees and their edge cases:

| Case | Behaviour |
|---|---|
| Never two speakers | Step 4 completes (or force-revokes) before step 5, and a new owner cannot enqueue without a live token. |
| Mid-utterance preemption | Speech is cut, not faded. The epoch bump plus `invalidate` means no stale sentence can arrive afterwards. |
| Mid-recording preemption | The microphone closes; the partially transcribed draft stays as ordinary editable text. A transcription that lands later fills its slot in that retained draft and is **not** sent — `narration-draft.ts` already behaves this way. |
| `release()` rejects | Caught; force-revoke; the new claim still succeeds. The outgoing surface shows an error state. |
| `release()` never settles | 1.5 s timeout, then force-revoke. Live voice is never wedged until restart. `capture.stop()` and `AudioContext.close()` can both stall, so this is not hypothetical. |
| Second claim during a handover | `handingOver()` is true; the claim queues on the same promise chain. No reentrancy. |
| Double release (user presses End voice while being preempted) | `release(token)` is idempotent; a dead token's release is a no-op. |
| Claim wins, then is preempted while its own `getUserMedia` is still in flight | The new owner re-checks `isStillOwner()` after that await (§2.3) and stops the stream it just acquired. |
| `claim()` returns a refusal | `no-provider` (voice not set up), `send-locked` (the Command Center holds this session's send lock), `superseded` (a newer claim for the same tab won), `release-failed` (the previous owner could not be released and the surface should retry). |

Revocation paths kept from today: tab close, `pagehide` and service destroy each call
`release(token, …)` with the matching reason (`command-center-voice.service.ts:195-207`).

### 2.5 Restart (AC-5)

Nothing is persisted. There is no existing persistence hook for voice, and `chat-types.ts:629`
records a prior decision that `commandCenterOrigin` "never carries live voice state". After a
restart `owner()` is `null` and every session reads off — both the required behaviour and the
cheapest correct implementation.

### 2.6 Which tab, and where the loop lives

Review finding 5 corrected two errors here.

- **The main chat panel has no `SESSION_CONTEXT`.** The composer's real idiom is
  `this._sessionContext?.() ?? this.tabManager.activeTabId()`, repeated at ~14 sites in
  `chat-input.component.ts`. An earlier "never `activeTabId()`" rule was wrong; the fallback is
  the main panel's only answer. Canvas panes do provide their own (`session-embed.component.ts:101`),
  which is what makes split view work.
- **The loop must not be component-scoped.** `VoiceInputService` is provided per composer
  (`chat-input.component.ts:147-153`), but a loop provided that way would be destroyed on a tab
  switch and speech would stop — breaking B4 and AC-9.

So: a root-scoped **`ChatVoiceRegistry`** owns at most one `VoiceSessionLoop` plus its
`ChatVoiceSurface` adapter, keyed by the owning tab id. The composer *binds* to the registry by
tab id and renders from it; it never constructs or destroys it. The registry disposes the loop on
release, on tab close and on `pagehide`. At most one loop exists, because at most one owner does.

In a split view each pane resolves its own tab (its `SESSION_CONTEXT`), so only the owning pane
renders voice in the active state (AC-22).

---

## 3. The voice stage — the chat composer in voice mode

### 3.1 Approach: one card, two layouts

**Same component, same card, same toolbar — a different middle.** The structural decision from
revision 2 holds (one card, so no chat function can be lost), but the earlier "one extra row" did
not meet the product requirement that the input become *very similar* to the Command Center's when
the sound is on. Revision 3 replaces the thin bar with a **voice-first stage** occupying the same
space the textarea occupies today.

`ChatInputComponent` gains `voiceMode()`, and the card carries
`[attr.data-composer-layout]="voiceMode() ? 'voice-first' : null"` — deliberately the same
attribute name and value the dock already uses
(`command-dock.component.ts:133`, `data-dock-layout="voice-first"`).

What changes between the two layouts:

| Region | Voice off | Voice on |
|---|---|---|
| Top strip (workspace, branch) | as today | unchanged |
| **Middle** | the textarea | **voice stage**: caption line, orb, status line, speech controls, typing toggle |
| Draft | the textarea itself | the textarea, below the stage, doubling as the live transcript (§3.4) |
| Toolbar | `+`, approval chip, model/effort, stop, send | **unchanged**, minus the dictate button |
| Status line (MCP, peer, auth) | as today | unchanged |

Toolbar order after the removed mic; the comment at `:362-363` becomes
`+ -> approval chip -> spacer -> model / effort group -> stop / send`.

### 3.2 Side by side with the Command Center dock

The dock's own structure (`command-dock.component.ts:132-195`): two corner toolbars, then a
`dock-main` of caption / centre (orb + status) / side (speech controls + stop work), then the
attachment tray, the collapsible draft composer and the alert row.

```
COMMAND CENTER DOCK (today, unchanged)            CHAT CARD, VOICE ON (this design)
┌─ data-dock-layout="voice-first" ────────────┐   ┌─ data-composer-layout="voice-first" ───────┐
│ [⌨]              [◴][📎]│[tap|hold|free]│[⏻][✕]│  │ 📁 PtahCode   ⑂ feat/chat-live-voice       │
│                                              │   ├────────────────────────────────────────────┤
│  ♪ "Three tests fail in the owner spec."     │   │  ♪ "Three tests fail in the owner spec."   │
│                   caption strip              │   │                caption line                │
│                                              │   │                                            │
│              (     ORB     )                 │   │           (   ORB   )                      │
│                  112 px                      │   │              72 px                         │
│                                              │   │                                            │
│        Listening  Tap again when you         │   │     Listening  Tap again when you are done │
│                   are done                   │   │                                            │
│                                              │   │  [‖] [»] [🔇]                        [⌨]   │
│  [‖][»][🔇]                   [■ Stop work]  │   ├────────────────────────────────────────────┤
├──────────────────────────────────────────────┤   │  three tests fail in the owner spec▌       │
│  attachment tray                             │   │                 live transcript / draft    │
│  ┌ draft composer (collapsed) ─────────────┐ │   ├────────────────────────────────────────────┤
│  │ type here…                   [Send]     │ │   │ ＋ ⚡Auto    Opus 5 · high    ■ Stop   ↑    │
│  └──────────────────────────────────────────┘ │  └────────────────────────────────────────────┘
│  ⚠ alert row                                 │     ⚙ MCP  ↪ peer                     via API
└──────────────────────────────────────────────┘     ⚠ alert row (same component)
```

What is the same: the `voice-first` layout attribute, the centred orb as the single main
microphone control, the caption line above it, the one `role="status"` word-plus-detail line below
it, the Pause / Skip / Mute group, the keyboard toggle, the attachment tray and the alert row —
all the same components from `@ptah-extension/live-voice`.

What is deliberately different, and why:

| Difference | Reason |
|---|---|
| Orb is 72 px (`md`), not 112 px (`lg`) | The chat card shares a pane with the transcript; the dock owns a full page. |
| No mic-mode group (`tap / hold / free`) | Chat is tap-only in v1 (§3.4). |
| No "Stop work" / "Close session" in the stage | Chat already has Stop and its own session controls in the toolbar; duplicating them would give two stop targets. |
| The draft is **always visible**, not collapsed behind the keyboard button | In chat the draft is also the live dictation transcript, which the user must see. The keyboard button focuses it rather than revealing it. |
| The chat toolbar (`+`, approval chip, model, effort, Stop, Send) stays under the stage | This is what guarantees no chat function is lost. The dock has no equivalent. |

### 3.3 Where the toggle lives

Not in the toolbar — it is already at its width budget at 400 px. The toggle goes in the session
header as one `ptahIconButton` with `aria-pressed`:

- off: `Mic`, `text-base-content-muted`, `Turn on live voice`
- on: `AudioLines`, `--ptah-state-you`, `aria-pressed="true"`, `Turn off live voice`
- muted: `AudioLines` with a slash, tooltip `Live voice — dictation only (muted)`
- not set up: `MicOff`, muted ink, `aria-disabled`, `Live voice — not set up`; activating opens
  Voice settings (AC-19)

**As built in B3 (2026-12-22). Where this differs from the text around it, this wins.**

- There is no session header in the current code: a single session has none, and a split pane has
  only a floating menu. The toggle sits at the right end of the composer's top strip (workspace and
  branch). That strip now also renders when live voice is available.
- There is no separate End voice button. The pressed toggle turns live voice off.
- Chat has no armed-turn queue and no 12 s grace timer. Each finished turn is spoken at once, and an
  accepted send silences the speech in progress.
- Chat does not call `registerVisibleTab` for the owner tab. That call would stop the flushes of the
  active tab in the single-tab view and would suppress snackbars. The pulse recap is the fallback.
- A release always keeps the draft, except when the tab closes. Clips still in transcription land in
  the draft later and are never sent.
- The text field is read-only while the voice draft is being sent.
- The question and approval guard applies only to voice drafts; typed sends keep their behavior. One
  question is answered by voice. Several questions, or an approval, refuse the send.
- While a capture is open or a draft settles, the composer stays expanded (part of B4, done early).
- The mute choice already lasts for the app run (part of B4, done early).
- The preview flag is `localStorage['ptah.preview.chatLiveVoice'] === '1'`. B7 removes it.

### 3.4 Voice stage anatomy

```
 ┌─ .ptah-voice-stage ────────────────────────────────────────────┐
 │  ♪  "Three tests fail in the owner spec."                      │ ← caption line
 │                                                                │   (only while speaking)
 │                      (   ORB   )                               │ ← main microphone control
 │                        72 px                                   │   ptah-voice-orb size="md"
 │                                                                │
 │           Listening   Tap again when you are done              │ ← role="status", one region
 │                                                                │
 │   [ ‖ ] [ » ] [ 🔇 ]                              [ ⌨ ]        │ ← speech controls | typing
 └────────────────────────────────────────────────────────────────┘
 ┌─ draft / live transcript ──────────────────────────────────────┐
 │  three tests fail in the owner spec▌                           │ ← the same textarea
 └────────────────────────────────────────────────────────────────┘
```

| Element | Component | Notes |
|---|---|---|
| Caption line | `ptah-voice-caption-strip` | Rendered **only** while Ptah speaks, showing the sentence being spoken. Revision 2 dropped it on the grounds that the reply is already in the transcript; the product requirement for a visible speaking state brings it back, and it is the component the dock already uses. Visual layer `aria-hidden`, with the separate sr-only announcer and its 400 ms debounce. |
| Orb | `ptah-voice-orb`, new `size` input `sm` 32 px / **`md` 72 px** / `lg` 112 px (default `lg`, so the Command Center is untouched) | The single main microphone control: tap to talk, tap again to finish. Same `[attr.data-state]` / `[attr.data-ink]` / `--ink` / `--lvl` contract, so the level meter, ripple and EQ bars all work unchanged. |
| Status word + detail | one `role="status" aria-live="polite"` region | Exactly `orbStateOf`'s `word` and `detail` (§4). |
| Pause / Skip / Mute | `ptah-voice-output-controls`, mute **always rendered** in chat | `aria-keyshortcuts` `Control+Shift+Period / S / M`. Mute is the product-mandated "dictation without spoken replies" control (§6.1). |
| Typing toggle | `ptahIconButton` `Keyboard`, mirroring `dock-type` (`command-dock.component.ts:136-141`) | In chat it **focuses** the draft rather than revealing it, since the draft is always visible. Keeps `aria-controls` pointing at the draft. |
| Live transcript / draft | the existing textarea | Dictated clips fill it as they settle, so the user watches their words arrive and can edit before sending (§3.8). |
| End voice | `ptahIconButton` `MicOff`, in the session header beside the toggle | Releases the owner. Not in the stage, to keep the stage's two button groups unambiguous. |
| Alert row | `dockAlertOf` output in `ptah-alert`, `live="assertive"` | Same component and the same tone / message / action contract as `dock-alert`. |

**Microphone mode: chat is tap-only in v1** (review finding 7). No mode control. Hands-free
auto-submits on a pause (`command-voice-loop.ts:1032`), contradicting AC-17's "edit before
sending"; push-to-talk's hint is "Hold the orb or Space to talk" (`command-orb-state.ts:120`) and
§7 forbids a bare-`Space` binding next to a textarea. The store default is already `tap`
(`command-center.store.ts:148`). Adding the group later is additive.

### 3.5 Every chat function in voice mode (AC-15, AC-16)

| Function | Behaviour with voice on |
|---|---|
| Typing | Unchanged. Same element, same draft (§3.6). |
| Dictation | Fills the same draft through `narration-draft.ts` clip slots; editable before sending. |
| Queued sends while streaming | Unchanged — `handleSend()` queues as today. The narration instruction is stamped at dequeue, not at queue time (§5.2). |
| Attachments: pick / drag / paste, tray | Unchanged. Attach menu and both tray instances stay. |
| `/` slash commands, `@` file suggestions | Unchanged. A **dictated** `/` is literal text and does not open the dropdown — the triggers are keystroke-driven (`ptahSlashTrigger`, `ptahAtTrigger`). Documented, not a defect: voice is for prose, typing is for commands. |
| Model and effort selection | Unchanged, same position. |
| Autopilot approval chip, MCP chip, peer send | Unchanged. |
| Stop | Unchanged, and distinct from stopping speech. Stop ends the turn; Pause stops the speech. Both visible at once, never sharing a target. |
| Streaming compact fold | §3.5. |
| Draft save / restore | Unchanged; a dictated draft is saved like a typed one (§3.6). |
| Folder-unavailable notice, Command Center hold | Unchanged. A chat claim is refused with `send-locked` while the Command Center holds the session's send lock, and the existing banner is the explanation. |
| Permission cards | Unchanged and keyboard-answerable. A voice send with an approval pending is refused with the draft kept; the orb shows `needs` — note its precedence (§4.1): `needs` outranks `speaking` but **not** `listening`, so a user mid-sentence is never interrupted by a card. |
| Questions | Same guard. An ordinary question is answerable by voice through the existing `answerOrdinaryQuestion` path; an unsupported one refuses the send and points at the card. |

### 3.6 The streaming fold

Review finding 13: the full card collapses to `0fr` with `overflow: clip`
(`chat-input.component.css:53-85`) while the compact bar shows, so a naive voice stage would put
dictation into a hidden textarea and duplicate the live region.

Rules:

1. **Exactly one `role="status"` region exists at a time.** While folded, the card's voice stage is
   inside the `inert` subtree and its region is removed; the compact bar renders the only one.
2. The compact bar shows a 24 px orb (`size="sm"`) plus `orb.word`, and the Pause control — enough
   to see that Ptah is speaking and to stop it without expanding.
3. **Dictation auto-expands the fold.** Starting to talk, or a transcript arriving, calls the same
   expand path as `composer-type-to-expand`, so the draft is always visible while it is being
   built. A voice send from the collapsed state expands first, then sends.
4. Skip, Mute and the typing toggle live only on the expanded stage; the compact bar's orb expands
   on click.

**As built in B4 (2026-12-22). Where this differs from the text around it, this wins.**

- Pause and Skip stay on screen but unavailable (`aria-disabled`) while Ptah does not speak, so the
  row never moves and focus is never lost. Only Mute is always active.
- The bar's orb is a picture inside the expand button (`decorative`), so a click on it expands. The
  bar keeps "Ptah is working…" for the idle and working states and shows the voice word otherwise.
- The rule of one `role="status"` region covers the voice state. The caption strip keeps its own
  announcer for finished sentences, as in the dock.
- The shortcuts work anywhere on the page that shows the owning session. `Ctrl/Cmd+Shift+T` and `+A`
  stay Command Center keys. `Escape` acts only in the composer or on the page background.
- `Escape` drops the words since the microphone opened and offers Undo. Older text stays.
- A turn that leaves background work running is spoken when it starts to wait, and not again when
  that work ends.

```
FOLDED (streaming, composer idle)
 ┌──────────────────────────────────────────────────┐
 │ (◦) Ptah is speaking            ‖      [expand ▲]│
 └──────────────────────────────────────────────────┘
```

### 3.7 Draft reconciliation — the textarea and `NarrationDraft`

Review finding 6: "the same draft" was hand-waved. `NarrationDraft`
(`narration-draft.ts:1-7,107`) is a segment list with invisible clip slots for pending and failed
clips; the chat textarea is a plain string with per-tab save and restore.

| Rule | |
|---|---|
| Source of truth | `NarrationDraft` is authoritative **while voice is on**. The textarea renders `draft.text()` and writes user edits back as user-text segments. With voice off, the plain string is authoritative, as today. |
| Entering voice mode | The current textarea string becomes one user-text segment. Nothing is lost. |
| Leaving voice mode | `draft.text()` becomes the plain string; a pending clip is abandoned and its slot removed. |
| Typing while a clip is pending | Allowed. The slot keeps its anchor and fills there later; a late transcript never overwrites edited text. These rules already exist in `narration-draft.ts` and are not reimplemented. |
| Caret | Insertion is caret-aware and restores the selection, reusing `ComposerInputController.insertTranscript`'s approach (`composer-input.controller.ts:310-341`). |
| Send during transcribing | Routes through the loop's `SubmitWindow`, **not** plain `handleSend()`, so it waits for pending clips to settle and then submits once (AC-17). |
| Send-button enablement | Enabled whenever `draft.text().trim()` is non-empty **or** a clip is pending. It never sends an empty draft; a draft that settles to empty shows "Nothing to send yet" and sends zero messages. |
| Saved draft without slots | Restores as a single user-text segment. Slots are never persisted. |

### 3.8 Narrow widths and reduced motion

The voice stage is inside `.ptah-composer`, already an inline-size container
(`chat-input.component.css:12-15`). The stage is centred and therefore degrades by shrinking the
orb and dropping the detail text, never by wrapping:

```css
@container ptah-composer (max-width: 639px) {
  .ptah-voice-stage { --ptah-orb-size: 56px; }        /* md -> between md and sm */
  .ptah-voice-stage-detail { display: none; }         /* keep the state word */
}
@container ptah-composer (max-width: 400px) {
  .ptah-voice-stage { --ptah-orb-size: 44px; row-gap: 0.25rem; }
  .ptah-voice-stage-caption { display: none; }        /* the reply is in the transcript above */
  .ptah-voice-stage-controls { justify-content: space-between; width: 100%; }
}
@media (prefers-reduced-motion: reduce) { .ptah-voice-stage .orb { animation: none; } }
```

At 400 px the stage is orb + state word + three speech controls + the typing toggle, which fits one
row of 28 px targets inside a 400 px pane. The orb's own reduced-motion fallbacks already exist
(`command-voice-orb.component.ts:106-114`) and move with it.

---

## 4. States — static mockups, both themes

### 4.1 The real state set and its precedence

Review finding 16: an earlier version mocked a set that the code cannot produce. `orbStateOf`
(`command-orb-state.ts:131-159`) produces **eight** states, first match wins, in this order —
documented at `:128-131`:

```
error  ->  setup  ->  listening / transcribing  ->  needs  ->  speaking  ->  working  ->  idle
```

Listening and transcribing deliberately outrank `needs` "so a spoken answer can be finished".
`held` is an attribute of `speaking`, not a state; `muted` is a `detail` variant of `idle`.

Two further things the product owner asked to see — the composer with voice **off**, and a
**takeover** between sessions — are not orb states at all. They are composer-level scenarios, and
§4.10 and §4.11 cover them as such.

Ink per state, and the one token that makes both themes work:

| Ink | Variable | `ptah-glass` (dark) | `anubis-light` (light) |
|---|---|---|---|
| `you` | `--ptah-state-you` | `#efd48c` gold | `#75570a` deep gold |
| `run` | `--state-ink-run, oklch(var(--in))` | theme info (cyan-blue) | theme info (muted blue) |
| `need` | `--state-ink-need, oklch(var(--wa))` | theme warning (amber) | theme warning (ochre) |
| `err` | `--state-ink-err, oklch(var(--er))` | theme error (red) | theme error (deep red) |
| `idle` | `--state-ink-idle, oklch(var(--bc))` | base-content (near-white) | base-content (near-black) |

Orb tint in **every** state:
`color-mix(in srgb, var(--ink) var(--ptah-state-tint), oklch(var(--b2)))` — **16 %** dark, **8 %**
light. That single token difference is why all states work in both themes without a second set of
classes: dark reads as a filled chip, light as a tinted outline.

All copy below is the **actual** `orbStateOf` output for tap mode, quoted from
`command-orb-state.ts`, not invented.

### 4.2 `idle` — Ready

The full card, both themes. Later states show the stage only, since the card frame does not change.

```
DARK (ptah-glass)                                 LIGHT (anubis-light)
 header:                           [🔊 gold]       header:                           [🔊 gold]
┌──────────────────────────────────────────────┐  ┌──────────────────────────────────────────────┐
│ 📁 PtahCode   ⑂ feat/chat-live-voice          │  │ 📁 PtahCode   ⑂ feat/chat-live-voice          │
├──────────────────────────────────────────────┤  ├──────────────────────────────────────────────┤
│                                              │  │                                              │
│                  (   ◦   )                   │  │                  (   ◦   )                   │
│                                              │  │                                              │
│        Ready  Tap or Ctrl+Shift+Space to talk│  │        Ready  Tap or Ctrl+Shift+Space to talk│
│                                              │  │                                              │
│  [‖] [»] [🔊]                          [⌨]   │  │  [‖] [»] [🔊]                          [⌨]   │
├──────────────────────────────────────────────┤  ├──────────────────────────────────────────────┤
│ Ask the orchestrator...                      │  │ Ask the orchestrator...                      │
├──────────────────────────────────────────────┤  ├──────────────────────────────────────────────┤
│ ＋ ⚡Auto        Opus 5 · high          ■  ↑  │  │ ＋ ⚡Auto        Opus 5 · high          ■  ↑  │
└──────────────────────────────────────────────┘  └──────────────────────────────────────────────┘
 ⚙ MCP  ↪ peer                        via API      ⚙ MCP  ↪ peer                        via API

 orb  data-state="idle" data-ink="idle"            same attributes
      slow breathe, tint 16% of base-content            tint 8% — a pale outline
 word "Ready" near-white                           word "Ready" near-black
 card bg-base-200 / border-base-300                same utilities, light theme values
 no caption line (nothing is being spoken)         same
```

### 4.3 `listening`

```
│                                              │   both themes, ink `you`
│                 (((  ●  )))                  │   data-state="listening" data-ink="you"
│                                              │   gold ripple; box-shadow radius tracks --lvl
│      Listening  Tap again when you are done  │   (the live input level), so the stage shows
│                                              │   that the microphone is really hearing you
│  [‖] [»] [🔊]                          [⌨]   │
├──────────────────────────────────────────────┤
│ three tests fail in the owner spec▌          │ ← words arrive here as clips settle
```

`narration-paused` variant detail: "Paused. Keep talking, or tap when you are done".
Under reduced motion the ripple becomes a static ring and `--lvl` drives opacity only.

### 4.4 `transcribing`

```
│                  (   ⟳   )                   │   ink `you`, data-state="transcribing"
│                                              │   spinning arc
│      Transcribing  Turning your words into   │   aria-busy="true", aria-disabled="true"
│                    text                      │
│  [‖] [»] [🔊]                          [⌨]   │
├──────────────────────────────────────────────┤
│ three tests fail in the owner spec▌          │ ← kept, editable
```

`aria-disabled`, not `disabled`, so the orb keeps its tab stop and accessible name. Send stays
enabled; it waits for the clip (§3.7), it never races it.

### 4.5 `speaking` (and `held`)

The caption line appears here — this is the visible speaking state.

```
│  ♪  "Three tests fail in the owner spec."    │ ← caption line, the sentence being spoken
│                                              │
│                  ( ▮ ▯ ▮ )                   │   ink `run`, data-state="speaking"
│                                              │   EQ bars animate
│   Ptah is speaking  Tap to talk. Ptah holds  │
│                     its voice                │
│  [‖] [»] [🔊]                          [⌨]   │   ‖ is the stop-speech control (AC-6)
```

`held`: `[attr.data-held]` set, animations freeze, the word becomes "Voice paused" and `‖`
becomes `▶`. While work runs with agents the detail becomes e.g. "2 agents still working".
In light theme the EQ bars use the same info ink at 8 % tint, so they read as outlined bars.

### 4.6 `working`

```
│                  (   ◴   )                   │   ink `run`, data-state="working"
│                                              │   dashed ring + satellites
│        Working  Tap to add a follow-up       │   with agents: "2 agents. Tap to add a follow-up"
│  [‖] [»] [🔊]                          [⌨]   │
```

This is the state a chat session is in for most of every turn, so it is not optional.

### 4.7 `needs` — Ptah needs you

```
│                  (   ?   )                   │   ink `need`, data-state="needs"
│                                              │   gentle nudge animation
│   Ptah needs you  A request waits for        │   or: "1 question waiting. Tap to answer"
│                   approval. Tap to go to it  │
│  [‖] [»] [🔊]                          [⌨]   │
```

Precedence (§4.1): this outranks `speaking` and `working`, so a permission card flips the orb
while speech continues — but it does **not** outrank `listening`, so a user mid-sentence is never
interrupted.

### 4.8 `setup` — voice not set up

```
│                  (   ⊘   )                   │   ink `need`, glyph mic-off
│                                              │   data-state="setup", dashed ring, no animation
│   Voice not set up  Tap to open Voice        │
│                     settings                 │
│  (speech controls hidden — nothing to control)│
├──────────────────────────────────────────────┤
│ ⚠ Voice not set up      [Open Voice settings]│   role="alert"
```

Reached whenever `!provider.transcription || !provider.synthesis`. The toggle never opens the
microphone in this state (AC-19).

### 4.9 `error`

```
│                  (   ⊘   )                   │   ink `err`, data-state="error"
│                                              │   dashed ring, no animation
│   Microphone blocked  Tap to open Voice      │
│                       settings               │
├──────────────────────────────────────────────┤
│ ⚠ Microphone blocked    [Open Voice settings]│   role="alert" aria-live="assertive"
├──────────────────────────────────────────────┤
│ three tests fail in the owner spec▌          │ ← draft kept
```

Variants, all existing `dockAlertOf` output: mic denied → Open Voice settings; device or worklet
failure → "Microphone unavailable" / Retry microphone; send failed → "Not sent" / Retry send. In
every variant the draft is kept and the owner released cleanly (AC-18).

### 4.10 Muted — dictation without spoken replies

Muted is `idle` with a different detail. This is the product-mandated dictation-only mode (§6.1),
so the mute control is **always visible** in chat and shows its state.

```
DARK                                              LIGHT
│                  (   ◦   )                   │  │                  (   ◦   )                   │
│                                              │  │                                              │
│   Ready  Ptah's voice is muted. Tap or       │  │   Ready  Ptah's voice is muted. Tap or       │
│          Ctrl+Shift+Space to talk            │  │          Ctrl+Shift+Space to talk            │
│                                              │  │                                              │
│  [‖] [»] [🔇 on]                       [⌨]   │  │  [‖] [»] [🔇 on]                       [⌨]   │
                                                 
 mute button aria-pressed="true",                 same, ink at 8 % tint
 ink `you`, tint 16 %                             
 no caption line — nothing is spoken              same
```

The Command Center hides the whole output group when muted
(`command-voice-output-controls.component.ts:8,10-16,60`), which leaves no visible way back. Chat
renders it always and marks it pressed. This is a chat-only addition and does not change the
Command Center (B8).

### 4.11 Composer scenario — voice off

```
DARK                                              LIGHT
 header:                      [🎤 muted ink]      header:                      [🎤 muted ink]
┌──────────────────────────────────────────────┐  ┌──────────────────────────────────────────────┐
│ 📁 PtahCode   ⑂ feat/chat-live-voice          │  │ 📁 PtahCode   ⑂ feat/chat-live-voice          │
├──────────────────────────────────────────────┤  ├──────────────────────────────────────────────┤
│ Ask the orchestrator to plan, build or       │  │ Ask the orchestrator to plan, build or       │
│ review...                                    │  │ review...                                    │
│                                              │  │                                              │
├──────────────────────────────────────────────┤  ├──────────────────────────────────────────────┤
│ ＋ ⚡Auto        Opus 5 · high          ■  ↑  │  │ ＋ ⚡Auto        Opus 5 · high          ■  ↑  │
└──────────────────────────────────────────────┘  └──────────────────────────────────────────────┘
 ⚙ MCP  ↪ peer                        via API      ⚙ MCP  ↪ peer                        via API

 no voice stage, no caption, no data-state        same
 no `data-composer-layout` attribute              same
```

Identical to today except the mic button is absent from the toolbar (AC-14).

### 4.12 Composer scenario — a second session takes over

Two panes in split view. Session A owns the voice and is speaking; the user turns live voice on in
session B.

```
BEFORE                                            AFTER (one frame later)
┌─ A (owner) ─────────┐┌─ B ─────────────────┐   ┌─ A ─────────────────┐┌─ B (owner) ─────────┐
│ header       [🔊]   ││ header       [🎤]   │   │ header       [🎤]   ││ header       [🔊]   │
│ ♪ "Three tests..."  ││                     │   │                     ││                     │
│                     ││ Ask the             │   │ Ask the             ││      ((( ● )))      │
│      ( ▮ ▯ ▮ )      ││ orchestrator...     │   │ orchestrator...     ││                     │
│                     ││                     │   │                     ││ Listening  Tap again│
│ Ptah is speaking    ││                     │   │ (voice stage gone)  ││ when you are done   │
│ [‖] [»] [🔊]   [⌨]  ││                     │   │                     ││ [‖] [»] [🔊]   [⌨]  │
├─────────────────────┤│                     │   ├─────────────────────┤├─────────────────────┤
│ three tests fail▌   ││                     │   │ three tests fail▌   ││                     │
├─────────────────────┤├─────────────────────┤   ├─────────────────────┤├─────────────────────┤
│ ＋  Opus 5      ■ ↑ ││ ＋  Opus 5      ■ ↑ │   │ ＋  Opus 5      ■ ↑ ││ ＋  Opus 5      ■ ↑ │
└─────────────────────┘└─────────────────────┘   └─────────────────────┘└─────────────────────┘
 sidebar:  A 🔊   B                               sidebar:  A      B 🔊
 titlebar: 🔊 Session A — Speaking                 titlebar: 🔊 Session B — Listening
```

Order of events: B's claim runs `beforeOpenCapture` (§2.3) **before** touching its microphone; A's
`release('preempted')` cuts the speech, detaches the stream and chunker, bumps the epoch and closes
the capture (§2.4); only then does B receive its token and open the microphone. A's voice stage
collapses back to the plain textarea, its toggle returns to muted `Mic` ink, its sidebar icon
clears — and **A's half-dictated draft stays in A's textarea as editable text**, visible in the
mockup above. A announces "Live voice moved to session B" politely; B announces "Listening,
microphone open".

Both themes share the structure; only the ink values differ per §4.1.

### 4.13 Tab icon (AC-7)

On `SidebarTabComponent` (`libs/frontend/chat-ui/src/lib/atoms/sidebar-tab.component.ts`) and the
canvas pane header. There is **no per-tab badge primitive today** — only `streamingTabIds` — so
this is new markup, deliberately distinct from the streaming dot:

| | Streaming (today) | Live voice (new) |
|---|---|---|
| Glyph | filled dot | `AudioLines` when speaking, `Mic` otherwise |
| Ink | `--state-ink-run` | `--ptah-state-you` (gold) |
| Motion | pulse | none when idle; gentle when speaking |
| Accessible name | existing | `Live voice — speaking` / `Live voice — listening` |

A session can be both streaming and the voice owner; the two render side by side, never stacked.

**As built in B6.** `SidebarTabComponent` is a panel toggle, not a session entry. The mark
(`SessionVoiceMarkComponent`, chat-ui) sits in the real entries instead: the rail card beside its
state label, the collapsed rail card under the state dot, the open session in the previous-sessions
list, and the top right corner of a split pane. The split pane has no title bar, so the mark is
always visible there, left of the hover controls. The Command Center session gets the same mark,
because `VoiceOwnerService.sessionVoice(tabId)` is the one source. The label is also part of the
accessible name of the card. The titlebar chip names the owning chat session, opens it through the
notification focus router, and hides only while that session is in view.

**Review fixes for B5.** A stop applies only to the turn it stopped. The stop line repeats until the
message that carried it is in the tab, so a withdrawn queued message does not lose it. `/clear` or
another loaded session forgets the instruction. Rewind by text and session titles ignore a reminder
block that the transcript kept.

---

## 5. The spoken instruction

### 5.1 The decisive constraint

**No runtime that chat supports accepts a mid-session system prompt, with one exception
(`pi`).** Verified for all four:

| Runtime | Chat providers | Start-time instruction | Mid-session |
|---|---|---|---|
| `claude-sdk` | anthropic, claude-cli, openrouter, custom | `options.systemPrompt` → SDK preset `append` (`sdk-query-options-builder.ts:420-474,2733`) | **No.** A live streaming-input session ignores a per-send `systemPrompt` (`message-sender.service.ts:727-728`); re-applied only on an *inactive* resume (`chat-session.service.ts:3090,4229`) |
| `codex-app-server` | openai-codex, codex-api | `baseInstructions` (`codex-context.ts:435-437`) | **No** — "other supported inputs (such as `systemPrompt`) remain unapplied" (`codex-chat-adapter.ts:397`) |
| `provider-session` (ACP) | antigravity-cli, gemini-api (meta hook); copilot-cli, kimi-cli (first-turn text prefix) | `_meta.antigravity.systemPrompt.append` (`antigravity-acp-profile.ts:311-318`) or `acpInstructionsPrefix` (`acp-session-runtime.ts:2051-2059`) | **No** — delivered once; Antigravity sets `instructionsOnRestore: 'none'` |
| Ptah CLI (`ptahCliId`) | claude, codex, copilot, cursor, antigravity, opencode, pi, grok, kimi | `systemPromptContent` at spawn (`ptah-cli-spawn-options.service.ts:81-82`) | **Only `pi`** — `--append-system-prompt` written per turn (`pi-cli.adapter.ts:653`) |

Since the toggle defaults off and is flipped on an already-running session, a system-prompt design
would work for approximately none of the real cases.

### 5.2 Chosen channel: per-turn prompt text, in a `<system-reminder>` block

The one channel that reaches every runtime on every turn is the prompt text. The codebase already
does this: `withCommandCenterStatus` (`message-sender.service.ts:1151-1162`) appends a
`<system-reminder>` block, and `acpInstructionsPrefix` wraps instructions in
`<ptah-session-instructions>`.

Review finding 9, and the product's third input: the wrapper is **mandatory**, and the hiding must
hold in the chat, after a reload, and in titles, previews and queued messages. The mechanism is
taken from **PR #1953** (`fix/handoff-predecessor-id`, open), which solved exactly this problem for
the session-handoff predecessor id.

#### What PR #1953 does, and what this reuses

`SessionHandoffService` (`libs/backend/cli-agent-runtime/src/lib/session-children/session-handoff.service.ts:1137-1168`)
appends a host-authored block to the prompt and defuses lookalikes first:

```ts
const defuse = (text: string): string =>
  text.replace(/<(\/?)system-reminder>/gi, '<$1system_reminder>');
return `${defuse(prompt)}\n\n<system-reminder>\n` +
  'First call ptah_session_handoff_ack with the predecessorSessionId and ' +
  `predecessorSessionId: ${defuse(predecessorSessionId)}\n` +
  `handoffPath: ${defuse(handoffPath)}\n` +
  '</system-reminder>';
```

and — the load-bearing half — it keeps the **clean** text in a separate field,
`displayPrompt: request.prompt` (`:1072`), so the augmented text never reaches the bubble at all.
The PR body states the invariant directly: *"It never appears in the synthetic chat bubble
(`displayPrompt` stays the original prompt) and is stripped from the live/replayed bubble by the
existing generic `<system-reminder>` stripping."*

So the mechanism is **two layers**, and this design adopts both:

| Layer | What it does | Why both |
|---|---|---|
| **1. Clean-text split** | The message is **stored and displayed** from the clean prompt; only the value handed to the backend carries the block. | This is what makes reload, titles and previews correct — they read persisted content, which never contained the block. |
| **2. `<system-reminder>` + defusing** | The block uses the one tag the bubble already strips (`organisms/message-bubble.component.ts:476-487`, `raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')`), and any lookalike in the user's own text is defused hyphen → underscore first. | Defence in depth, and it keeps a genuine user-written lookalike visible instead of silently stripped. |

`displayPrompt` exists today only on `AgentSessionStartConfig`
(`libs/shared/src/lib/types/messages/agent-session.ts:43`) and the handoff type
(`session-handoff.ts:24`) — **not** on the normal chat send path, where `rawContent` is stored
verbatim (`message-sender.service.ts:874`, `:1321`). B5 therefore applies the same split to chat:
the optimistic message and its persisted `rawContent` are written from the clean prompt, while the
augmented string goes only into the RPC payload. One value, two destinations — no new field on the
message type, no migration.

#### Coverage, surface by surface

| Surface | Covered by | Note |
|---|---|---|
| The live chat bubble | Layers 1 + 2 | It was never in the stored content; the generic strip is the backstop. |
| **After a reload** | Layer 1 | Reload reads persisted `rawContent`, which is the clean prompt. This is the surface a strip-only design would fail. |
| Tab titles and session names | Layer 1 | Derived from stored content. |
| Message previews and summaries | Layer 1, plus `message-summary.utils.ts:88` already strips | |
| **Queued messages** | Layer 1 + stamping at dequeue | The queue stores the clean text and the block is added when the entry is actually dispatched, so a queue preview can never show it. |
| Copy, report-response, recaps, remote transcript, gateway | `stripSpokenBlock`'s nine existing call sites (§5.4) | Those hide the model's *reply* block, a separate concern. |

```ts
/** The backend prompt while live voice owns this tab and is unmuted. The caller stores `prompt`. */
function withSpokenFormat(prompt: string, phase: 'full' | 'reminder' | 'stop'): string;
```

Applied in the send paths that build user content — `chat:start` (`:886-912`),
`runContinueConversation` (`:1335-1351`), `submitQueuedFollowUp` (`:1084-1099`).

#### Gating

| Case | Rule |
|---|---|
| Queued sends | Queued follow-ups reach the backend at queue time (`:1049-1061`, `queueIntent: 'next-turn'`). The block is stamped **at dequeue**, from the owner state at that moment. A message queued while voice was on and delivered after it moved elsewhere carries nothing, so AC-10 holds. |
| System-originated sends | `submitQueuedFollowUp` is also called by the automatic budget advisory (`follow-up-queue.service.ts:598`). Excluded by origin, so a system message is never a voice turn. |
| Queue re-submission | Entries are re-submitted (`follow-up-queue.service.ts:1383`), so the phase is **not** counter-based. |
| Rewind / edit-resend | Rewind can delete the turn that carried `full`; the phase rule below self-corrects. |
| Muted | No instruction at all: `speaksReplies` is already false when muted (`command-voice-loop.ts:377-378`), so the block would be written and never heard. |

**Phase is derived from the retained transcript, not from a counter:** `full` when no `full` block
survives in retained history (first voice turn, after a rewind that removed it, after a
compaction), `reminder` otherwise. Self-correcting, and immune to re-submission and rewind alike.
The compaction signal is `compaction-lifecycle.service.ts`; B5 cites the exact member it
subscribes to.

#### How the instruction stops when live voice is turned off

Not appending is necessary but **not sufficient**. Because the channel is the prompt text, earlier
turns in the model's own context still contain the instruction, so a model will often keep writing
spoken blocks for several turns after the user turns the sound off. Three things handle it:

1. **One explicit stop turn.** The first send after live voice goes off carries
   `phase: 'stop'` — a single line, "Live voice is off. Stop writing the spoken block." — in the
   same `<system-reminder>` wrapper. Exactly one turn, then nothing.
2. **Nothing further is appended** from the next turn on. No turn already sent is rewritten, and a
   turn in flight keeps what it was sent with (AC-12).
3. **Stragglers stay hidden anyway.** `stripSpokenBlock` is unconditional — it does not consult
   voice state — so a block written after the stop turn is still hidden on every surface that
   strips, and the settled transcript still drops it as an HTML comment. The user never sees a
   stray block; worst case they pay a few output tokens for one.

Turning voice **on** needs no such turn: `full` is sent on the first send, which is the signal.

On an *inactive* session the instruction also rides the resume `systemPrompt` as a free
optimisation; the per-turn channel is what the design relies on, so that branch is optional.

**As built in B5 (2026-12-22). Where this differs from the text around it, this wins.**

- `VoiceNarrationService` (`libs/frontend/chat/src/lib/services/chat-voice/`) holds the text and the
  phase rule. The Command Center text stays in `command-center-persona.ts`.
- **Open deviation from AC-10.** A queued follow-up goes to the backend queue when the user sends it,
  and the backend starts it later without the renderer. The backend does not know the voice owner. So
  the block is stamped at submission, not at dequeue. If voice moves before the message starts, that
  message still carries one hidden instruction, and the next send carries the stop line. A stamp at
  dequeue needs a new backend contract.
- The backend compares a repeated queue submission with the first one, so one message ID always
  carries the same block.
- The stored messages are clean, so the phase cannot come from the transcript text. The service
  remembers the ID of the message that carried `full`. When a rewind, a compaction or a reload
  removes that message from the tab, the next send carries `full` again. No compaction event is used.
- A slash command carries no block, because the rest of its text is its arguments.
- A muted session gets neither the instruction nor the stop line.
- The backend queue gives the full prompt back in its snapshots. The renderer removes the block there.

### 5.3 The instruction text, and its token cost

Review finding 10: the Command Center literal (`command-center-persona.ts:7-10`, ~531 characters)
is not reusable verbatim — "like a manager talking to the user" is Command Center framing, and
"Start EVERY reply" is ambiguous in a tool-heavy chat turn with several text segments, where a
block per segment would be spoken repeatedly.

The chat variant, as specified for B5 (479 characters):

> Start this reply with exactly one invisible spoken block, in the first text segment only, in this
> format: `<!-- spoken: ... -->`. Write 1-4 short, natural sentences a person can listen to. Match
> the language of the user's last message. Give the answer or outcome first, then say what is
> running, done or failed. Inside the block use no URLs, file paths, commit hashes, IDs, code,
> inline code, tables or Markdown, and never "--" or "-->". Put the full written reply after the
> block.

`reminder`: "Keep starting each reply with the one invisible spoken block, in the first text
segment only." (93 characters).
`stop`: "Live voice is off. Stop writing the spoken block." (49 characters).

**Per-turn token cost**, measured from those strings plus the 39-character
`<system-reminder>` wrapper, at 4 characters per token:

| Phase | Characters incl. wrapper | **Input tokens per turn** |
|---|---|---|
| `full` | 518 | **130** |
| `reminder` | 132 | **33** |
| `stop` | 88 | **22**, once |

Output cost, separate and unavoidable: the spoken block is real output the model writes, 1–4 short
sentences, **40–80 tokens per reply**, and it **is** counted in token accounting —
`stripSpokenBlock` is deliberately not applied to the usage path.

**A typical 20-turn voice session**: 2 × 130 (first turn plus one compaction) + 18 × 33 = **854
input tokens**, plus 20 × ~60 = **~1,200 output tokens** — about **2,050 tokens**, or roughly 100
per turn. Naive repetition of the full block every turn would cost 2,600 input tokens instead of
854. Muted turns cost nothing, so dictation-only mode is free.

### 5.4 Hiding the block (AC-11)

`stripSpokenBlock` (`libs/shared/src/lib/utils/strip-spoken-block.ts:10`) is already called on nine
surfaces that chat replies already flow through: copy and report-response (`message-text.ts:17`),
the streaming tail (`execution-node.component.ts:740`), summaries
(`message-summary.utils.ts:88`), the remote transcript (`remote-transcript.ts:97`), turn recaps
(`stop-hook-handler.ts:100`), child-session recaps, the memory curator and the messaging gateway.
Most of the hiding work is therefore already done.

| Surface | Status | Action |
|---|---|---|
| Settled transcript markdown | Not stripped; relies on the block being a real HTML comment that ngx-markdown / DOMPurify drops (`execution-node.streaming-dom.spec.ts:154-157`) | Proven in production by the Command Center. Add an explicit chat-transcript test rather than new stripping. |
| Raw persistence and reload | Stored verbatim | Correct — it is the model's real output, and the render path hides it. No change. |
| Token counting / usage | Not stripped | Correct by design (§5.3). No change. |
| Export | No export surface exists | Nothing to do. |
| Chat search | No message-text search surface found | Nothing to do; noted so a future search strips. |

Caveat worth knowing (review finding 25): a block inside a fenced code block stays visible when an
unfenced match exists elsewhere in the same text (`strip-spoken-block.ts:13-17`). Harmless here —
the model is told not to fence it — but it is the documented behaviour, not a bug to fix.

The fallback when a reply has no block is the existing `toSpokenText(text, 'reply')`
(`spoken-text.ts:266-281`), which derives the first speakable paragraph. No new fallback code.

### 5.5 When a reply has no spoken block — settled

**Product decision (2026-12-20): narration without a spoken block falls back to the spoken-text
conversion of the written reply.** This is no longer an open question. The fallback already exists
and needs no new code: `toSpokenText(text, 'reply')` (`spoken-text.ts:266-281`) derives the first
speakable paragraph from the written reply when `firstSpokenComment` finds nothing.

The fallback is therefore the **normal, supported path**, not a degradation, and it applies
per reply — a session can mix blocked and blockless replies with no state to track.

Scope note on provider coverage (review finding 20): every runtime can receive the per-turn prompt
text; that is evidenced for `claude-sdk` and `codex-app-server` by the citations in §5.1, and for
ACP and Ptah CLI by the same prompt-text path those adapters already carry
`withCommandCenterStatus` over. It is **not** verified that each adapter forwards a trailing
`<system-reminder>` block byte-for-byte, and **model compliance is not verified for any provider**.
B5 adds an adapter-level test per runtime. Because the fallback is now the decided behaviour,
non-compliance is not a blocker: a model that never writes a block simply gets read aloud.

A session whose last three voice replies contained no block shows a one-line notice in the stage
detail — "This model isn't writing spoken summaries — reading the reply instead." — so the user
knows why the voice sounds more verbose. Voice keeps working and is never disabled (AC-13).

---

## 6. Dictation paths: today and after

| # | Path today | file:line | After |
|---|---|---|---|
| 1 | Main chat composer mic button | `chat-input.component.ts:396-400` → `composer-voice-button.component.ts:97` → `VoiceInputService` → `voice:transcribe` | **Removed** (B6). Dictation moves into the voice stage's orb, on the `PcmCapture` + VAD stack. |
| 2 | Lane composer mic button | `lane-composer.component.html:225-228` | Button **kept** (out of scope, B8) but **gated**: see §6.2. |
| 3 | Sub-agent lane composer mic button | `subagent-lane-composer.component.ts:155-158` | Same. |
| 4 | Keyboard shortcut for chat dictation | — **none exists** (`keyboard-shortcuts.service.ts` has no voice entry; no `globalShortcut`; no menu accelerator) | New: `Ctrl/Cmd+Shift+Space` acts on the voice stage orb when a chat session owns the voice, through the relocated `resolveDockKeydown`, so the two surfaces never bind the key twice. |
| 5 | RPC `voice:transcribe` | `voice-rpc.handlers.ts:206-209` | **Unchanged.** Both stacks already share it. |
| 6 | Messaging-gateway voice notes | `gateway.service.ts:937` | **Unchanged.** Not a UI path. |
| 7 | Command Center orb, mic modes, End voice | `command-voice-orb.component.ts`, `command-dock.component.ts:155-161` | User-visible behaviour unchanged; moved library and the §2.3 claim hook. |
| 8 | Titlebar voice chip | `command-center-voice-indicator.component.ts` | Widened: names the owning session, acts on either surface (AC-8). |
| 9 | Settings voice test / preview | `elevenlabs-panel.component.ts:221`, `local-tts-panel.component.ts:635` | **Unchanged.** Output only; never opens the mic. |

`VoiceInputService` and `ComposerVoiceButtonComponent` **stay in `libs/frontend/chat`** because
paths 2 and 3 still use them. Only the main composer stops rendering the button.

### 6.1 Dictation without spoken replies — settled

Today the main chat mic is text-only by construction: `VoiceInputService` calls only
`voice:transcribe` and never `voice:synthesize` (`voice-input.service.ts:191`). Removing the button
would remove that use.

**Product decision (2026-12-20): dictation without spoken replies stays possible, through a mute
control for replies inside the voice input.** This is settled, and it is what §3.4 and §4.10
specify:

1. The **mute control lives in the voice stage itself** — in the `ptah-voice-output-controls`
   group, always rendered in chat and marked `aria-pressed` when on, so the mode is visible rather
   than remembered folklore. It mutes Ptah's replies, never the microphone
   (`command-center.store.ts:21`).
2. Muting is already implemented (`command-voice-loop.ts:143,408-410`) and reachable three ways:
   the stage button, `Ctrl/Cmd+Shift+M`, and the titlebar chip.
3. Mute is **remembered for the app run**. Today `exit()` un-mutes
   (`command-voice-loop.ts:1289`), which would re-surprise the user every session; chat keeps the
   flag across claims within one app run, so "dictate, don't speak" is set once.
4. While muted, **no narration instruction is sent** (§5.2), so dictation-only costs zero extra
   input tokens and provokes no spoken block.
5. The toggle's muted tooltip reads `Live voice — dictation only (muted)`.

One consequence that remains true and is accepted, not open: dictating still takes the app-wide
voice, so starting dictation in one session stops another session's speech. That follows directly
from the approved single-owner rule (B2) and is the intended trade.

### 6.2 The legacy capture paths must not bypass the owner

Review finding 14, accepted. The lane and sub-agent-lane buttons use the `MediaRecorder` path and
claim nothing, so today a user could record in a lane while the owner speaks — two open captures,
and the owner's speech transcribed back into the lane draft. `ComposerVoiceButtonComponent`
therefore checks `voiceOwner.owner()` and, while a live voice session is held, is disabled with the
tooltip "Live voice is on in another session". It does not claim ownership; it simply refuses.
That keeps those composers out of scope (B8) while closing the hole, and it is tested.

### 6.3 Help text and shortcuts that name the old button — closed sweep

Product decision 5 requires that nothing user-facing still points at the removed button. The sweep
was run over `apps/`, `docs/` and `libs/` for `Dictate`, `dictate`, `dictation`, `chat-voice-btn`,
`Stop recording` and `microphone`. The result is small and closed:

| Reference | file:line | Change |
|---|---|---|
| Docs: "The chat microphone and the voice notes of the messaging gateway use these engines." | `apps/ptah-docs/src/content/docs/settings/search-and-voice.md:19` | **Reworded** in B3 to name the voice input of a chat session and the Command Center, not a composer button. |
| Test: `it('puts the Dictate transcript into the draft')` driving `chat-voice-btn` in the main composer | `chat-input.streaming-fold.spec.ts:573-585` | **Retargeted** at the voice stage orb, or deleted and replaced by the stage dictation test of B3. |
| Labels `'Dictate'` / `'Stop recording'` / `'Transcribing...'` | `composer-voice-button.component.ts:83-86` | **Unchanged.** The component still renders in the lane and sub-agent-lane composers (§6, paths 2 and 3). |
| `composer-voice-button.component.spec.ts:72-86` | same | **Unchanged**, for the same reason. The component's own contract is still exercised. |
| "Cleans up voice-dictated prompts before they are submitted." | `provider-consumer-rows.ts:299` | **Unchanged.** It describes prompt cleanup, which applies to the stage transcript too. |
| `/** Insert a dictated transcript at the caret ... */` | `composer-input.controller.ts:310` | **Unchanged.** Internal comment, still accurate: the stage writes through the same controller. |
| Docs tab table row "Voice \| Voice control" | `getting-started/first-launch.md:35` | **Unchanged.** It describes the Command Center tab, not the composer. |

No keyboard shortcut, menu accelerator or command-palette entry ever named the button:
`keyboard-shortcuts.service.ts` holds only tab operations, there is no `globalShortcut`
registration and no menu item for dictation (§6, path 4). So the sweep adds no shortcut edits; the
only new binding is `Ctrl/Cmd+Shift+Space` for the stage orb, introduced in B4.

Onboarding and settings screens carry no copy naming the button — the only settings copy is the
provider row above. B3 re-runs the six greps as its last step; a new hit outside this table blocks
the batch.

---

## 7. Failure, access and layout

| Case | Behaviour |
|---|---|
| Microphone permission denied | §4.9; assertive alert, **Open Voice settings**, draft kept, owner released. The Electron prompt is already wired (`permission-policy.ts:121`, `main-window.ts:73`). |
| Device lost / worklet failure | Same shape, **Retry microphone**. |
| No provider configured | `setup` state (§4.8); the toggle never opens the microphone (AC-19). `isReady()` returns `api-key-missing` or `model-not-downloaded` (`elevenlabs-tts-provider.ts:66`). |
| Transcription failure | Failed-clip chip with retry, `role="alert"`; the draft and its other clips survive. |
| Synthesis failure | `VoiceProviderError` → `onSpeechFailure` → error state; **voice stays on** and the reply is read on screen (AC-20). No retry, no provider substitution — matching the backend, which does neither (`voice-rpc.handlers.ts:326-352`). |
| Assets unavailable | `VOICE_ASSETS_UNAVAILABLE` + `VOICE_ASSETS_REMEDIATION` as the alert's message and action. |
| Release fails or hangs | §2.4: 1.5 s timeout then force-revoke; live voice is never wedged. |
| Keyboard | Every control has a tab stop and a visible 2 px focus ring. `Ctrl/Cmd+Shift+Space` orb, `+.` pause, `+S` skip, `+M` mute, each advertised with `aria-keyshortcuts`. `Escape` cancels an in-progress voice draft. **Bare `Space` push-to-talk is not bound in chat** — unsafe next to a textarea, and the reason chat is tap-only (§3.4). |
| Screen reader | Exactly one `role="status" aria-live="polite"` region at a time (§3.6); alerts assertive; the sr-only announcer keeps the caption strip's 400 ms debounce and queue-while-mic-open behaviour (`command-caption-strip.component.ts:24-27,147-190`) so screen-reader speech is not transcribed back into the draft. |
| Narrow widths | §3.8. Verified at 400 px, 639 px and in a stacked split (`splitStacked` below 1440 px). |
| Split view | §2.6. Only the owning pane is active (AC-22). |
| Both themes | §4.1; one tint token carries the difference. |
| Reduced motion | §3.8 plus the orb's existing fallbacks. |

---

## 8. Privacy

What leaves the machine depends entirely on the configured provider (`voice.sttProvider` /
`voice.ttsProvider`, default `'local'`), and the two directions are configured **independently**:

| Provider | Audio out | Text out | Credential |
|---|---|---|---|
| `local` (default) — Whisper STT, Kokoro TTS | **Nothing.** Decoded and run in-process in a worker. | **Nothing.** | none |
| `elevenlabs` STT (Scribe) | **Yes** — every captured clip's audio is uploaded (`elevenlabs-client.ts:190-231`). | — | API key, encrypted under `voice.elevenlabs.apiKeyCipher` through `IVoiceTokenVault` |
| `elevenlabs` TTS | — | **Yes** — the spoken text, sentence by sentence. | same |

The spoken block is authored to carry no URLs, paths, hashes, IDs or code
(`command-center-persona.ts:8`), which limits what a cloud TTS provider receives. But the
**fallback path** (§5.5) sends prose derived from the written reply, scrubbed by `spoken-text.ts`
(`removeNonProse`, `sanitize`, `stripUnifiedDiff`, `dropLocation`) rather than authored for
speech. That asymmetry is stated to the user, not just in this document.

What the user sees (AC-26). Review finding 18: a tooltip and a post-hoc notice are not a gate, and
neither covered a mixed configuration. Corrected:

1. **A real gate.** The first time the microphone would open in this app run with a **cloud STT**
   provider, a confirm step runs *before* `getUserMedia`: "Your voice will be sent to ElevenLabs
   for transcription. Continue?" with **Continue**, **Cancel** and a link to Voice settings.
   Declining refuses the claim. Confirming is remembered for the app run, not persisted.
2. **Copy that matches the configuration**, since STT and TTS are set independently — four cases:
   both local ("on-device speech"), cloud STT only ("your voice goes to ElevenLabs"), cloud TTS
   only ("replies are sent to ElevenLabs to be spoken"), both cloud (both clauses). The toggle
   tooltip and the gate use the same resolver.
3. No audio and no transcript is written to the repository, to task files or to logs (AC-27).
   Recordings exist only as in-memory blobs plus the temporary file the RPC handler needs
   (`voice-rpc.handlers.ts:872,896`), which it deletes.

**As built in B7.** The preview flag is gone: every Electron user sees the toggle.

- The gate is the app's confirm dialog, with Cancel, Continue and a link to Voice settings. It asks
  before the claim, and again before a later microphone opening if the provider changed to a cloud
  one. Each clip, retries included, passes the same check before it leaves: a refused clip stays
  as a failed part and closes the microphone. If the voice settings cannot be read, the clip also
  stays as a failed part, but the microphone stays open. An accepted answer covers only the
  provider setup that its question named. The upload names the approved provider. If another one is
  active when the host is about to transcribe, the host sends nothing and the app asks again. Two
  callers share one question. The Command Center keeps its own flow and has no gate.
- `voicePrivacyOf(provider)` gives the text for the gate and for the toggle tooltip.
- A device that ends its own stream (unplugged) shows "The microphone was disconnected" with
  **Retry microphone**. The session keeps the voice, so replies can still be spoken. This is in the
  shared engine, so the Command Center gets it too.
- Missing local speech files are a new error kind, `assets`, with **Open Voice settings**.
- A clip without a transcript has a row with **Retry** and **Remove** in the stage.
- The lane dictate buttons ask the same consent question (`CloudSpeechConsentService`), before the
  microphone opens and again before the recording leaves. While live voice is on they use `aria-disabled`, so the reason stays reachable by keyboard; the owner can be
  any session, so the text is "Live voice is on. Turn it off to dictate here". When live voice
  starts, a running lane recording stops and its words go into the lane draft.

---

## 9. Interaction with voice reply coalescing

**Closed 2026-12-22:** the coalescing work merged as #1961, and #1972 followed. Two results differ
from the text below. The merged code has no idle join window; each reply has an *epoch* and an
*attempt*, and only a `'user'` arm invalidates earlier replies. Retry acts on one `ReplyRecord` per
attempt, which `exit()` clears. Chat must arm turns with the correct `origin`. The rest of this
section is history.

**Status (2026-12-20): its owner is finishing PR 1 for the release, and PR 1 merges first.** That
is confirmed and this task does not touch the branch. No pull request exists for
`feat/voice-reply-coalescing` yet (`gh pr list --head feat/voice-reply-coalescing` is empty), so
the series is being split: **B1a is gated on PR 1 being merged**, and if later PRs of that series
also touch `command-voice-loop.ts`, B1a waits for the last one that does — the coordinating session
confirms that with the branch owner before starting B1a rather than assuming PR 1 is the whole
change.

Read-only inspection of that branch:

- Branch diff vs `main`: `command-voice-loop.ts` +123/−45, `command-center-voice.service.ts` +27,
  `command-center.store.ts` +8, plus ~400 lines of spec changes across
  `command-voice-loop.spec.ts`, `command-center-voice.service.spec.ts`, `voice-turn-loop.spec.ts`
  and `command-center-page.controller.spec.ts`.
- Still uncommitted on that branch: a further 175 lines across the same files.

Why it must go first:

1. **Same files, large diffs.** B1a refactors and B1b moves `command-voice-loop.ts`. Refactoring a
   file that is being rewritten on another branch produces a merge no reviewer can read, and it
   would force that task's author to re-apply their work onto a moved path. (An earlier revision
   said this task moves `command-center-voice.service.ts` "wholesale"; that was wrong — §1.3 keeps
   it in `command-center`, and only the engine moves. Review finding 1.)
2. **It changes the primitives this design depends on.** Its design (`design.md` §1, causes 3–4)
   removes the `reply:*` special case in `nextGroup` so every reply shares one stable `'reply'`
   key whose epoch bump auto-invalidates unplayed prior replies. §2.4's release uses exactly that
   invalidation. Extracting the pre-coalescing version would extract a primitive that is about to
   change.
3. **Its join window is per-surface state.** It adds `DEFAULT_IDLE_JOIN_WINDOW_MS = 900` and moves
   group invalidation into the shared send function. Chat's send path (§5.2) joins that same
   function, so chat gets coalescing for free **if** it merges first, and needs a retrofit pass if
   it does not.

Merge order: `feat/voice-reply-coalescing` → `main`, then B1a rebases on `main`.
**Do not edit that branch from this task.**

One consequence to verify after the merge: the coalescing design routes a diverted user-facing
notification through a durable chat/timeline write *before* `recordDelivered` (`decisions.md` §1).
A chat session is that durable surface, so a voice-off chat user sees the same entry. B5 adds a
test, since chat is now a first-class voice surface rather than the fallback.

---

## 10. Test surface

| Area | Kind | Assertion |
|---|---|---|
| Engine refactor (B1a) | existing specs, rewired | Every Command Center voice spec's **assertions** are unchanged; only construction is rewired. No control-flow statement in the loop changes. |
| Move (B1b) | existing specs, moved | Every moved spec runs unmodified except import paths (AC-R1). |
| Boundaries | lint | `live-voice` imports none of `chat`, `chat-ui`, `command-center`, `canvas`. |
| Owner | unit | Single owner; idempotent re-claim; token-guarded mutators no-op when stale; each `ClaimRefusal` reason. |
| Claim before mic | unit | `beforeOpenCapture` resolves before any `getUserMedia`; a lost claim opens no microphone and changes no state; `isStillOwner` is re-checked after every await and on every reopen. |
| Release paths | unit | Reject, 1.5 s hang → force-revoke, double release, and claim-then-immediate-preempt with a pending `getUserMedia` stream. A force-revoked token never reports as owner again. |
| Never two speakers | unit | No frame has two surfaces with a playing utterance or an open capture — **including** a mid-stream reply whose chunker still holds a tail. |
| Restart | unit | Nothing voice-related in `localStorage`, the tab envelope or settings; `owner()` null on construction. |
| Loop lifetime | unit | Speech continues across a tab switch; the registry keeps one loop; dispose on release, tab close and `pagehide`. |
| Instruction gating | unit | Appended only while this tab owns voice and is unmuted; stamped at **dequeue** for queued sends; excluded for system-originated sends; unaffected by queue re-submission; `full` restored after a rewind that removed it and after a compaction. |
| Instruction wrapper | component | Wrapped in `<system-reminder>`; literal tags defused; a user-written lookalike survives while the real block is stripped. |
| Instruction hiding | component | The persisted `rawContent` is the clean prompt, so the block is absent from the live bubble, **after a reload**, from tab titles, from message previews and summaries, and from a queued entry's preview. One test per surface. |
| Instruction stop | unit | The first send after voice goes off carries `phase: 'stop'` exactly once; no send after that carries anything; a straggler block written later is still hidden. |
| Adapter delivery | unit, per runtime | The trailing block reaches `claude-sdk`, `codex-app-server`, ACP and Ptah CLI prompt payloads intact. |
| Hiding | component | A chat reply with a block renders without it; copy, summary and recap exclude it; the streaming tail excludes a partial block. |
| Fallback | unit | No block → `toSpokenText(text,'reply')`; three blockless replies show the notice and voice stays on. |
| Composer parity | component | One test per row of §3.4 — all 14 functions in voice mode. |
| Draft reconciliation | component | Every rule of §3.6, including send-during-transcribing through `SubmitWindow` and a restored slot-less draft. |
| Guards | component | A voice send with a pending approval or an unsupported question is refused with the draft kept; `needs` does not outrank `listening`. |
| Fold | component | Dictation auto-expands; exactly one live region in either fold state; the compact bar's 24 px orb and Pause work. |
| States | component | The eight `orbStateOf` states (§4.2–4.9) render the documented `data-state` / `data-ink` / glyph / word, and precedence holds. Muted (§4.10) renders `aria-pressed` on a visible mute button. The two composer scenarios (§4.11, §4.12) are asserted on markup, not on `data-state`. |
| Voice-first layout | component | With voice on the card carries `data-composer-layout="voice-first"`, renders the orb, status line and speech controls, and keeps the full toolbar; with voice off neither the attribute nor the stage exists. |
| Caption line | component | Rendered only while speaking, `aria-hidden` on the visual layer, with the separate debounced sr-only announcer. |
| Legacy bypass | component | The lane and sub-agent-lane buttons are disabled while a live voice session is held, and work normally otherwise (AC-R2). |
| Layout | component | 400 px, 639 px, stacked split: no wrap off-screen. |
| A11y | component | Names, roles, live regions, `aria-keyshortcuts`, focus return; announcer debounce while the mic is open. |
| Themes | visual | Every state in `ptah-glass` and `anubis-light` (Electron only, per CLAUDE.md), per template batch. |
| Privacy | unit | `local` makes no network call; the cloud gate blocks `getUserMedia` until confirmed, once per app run; all four configuration cases produce the right copy. |
