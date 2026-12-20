# Design spec — Live voice for normal chat sessions

Task: TASK_2026_2565_7d85. Host: Electron first (renderer `apps/ptah-extension-webview`).
Scope: `libs/frontend/chat` (composer), `libs/frontend/chat-state` (owner), a new
`libs/frontend/live-voice`, and the consequent changes in `libs/frontend/command-center`.

Revision 2: incorporates an independent document review (`document-review.md`, verdict REVISE).
Every Blocking and Serious finding was re-verified against the source and is corrected here.
The three changes that alter the design rather than sharpen it: the extraction is **not** a pure
move (§1.4), the ownership claim must happen **before** the microphone opens (§2.3), and the
narration instruction is stamped **at dequeue**, not at queue time (§5.2).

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
**voice bar** row above the textarea — a small orb, a status line and the speech controls — and
loses the dictate button. Every other composer control stays where it is, so no chat function can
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

1. The engine is one tightly coupled unit. `command-voice-loop.ts` makes **89** `this.store.*`
   calls and holds the chunker, the VAD, the capture, the playback queue and the draft in one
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

It is bound to two concrete Command Center classes, makes **89** `this.store.*` calls — including
`setToast`, `setCaption`, `setDraft`, `setMicMode`, `setProvider`, `setSendError` — and calls
`this.coordinator.startVoice()` at `:629`. `VoiceLoopOptions:43-70` holds callbacks only, so it
**cannot** be renamed into the port; the port has to be authored.

The refactor, which is real work with real logic edits:

```ts
// libs/frontend/live-voice/src/lib/engine/voice-surface.port.ts
export interface VoiceSurfaceState {
  // reads
  provider(): VoiceProviderReadiness;  muted(): boolean;  captureOpen(): boolean;
  micMode(): VoiceMicMode;  micState(): VoiceMicState;  sessionStatus(): VoiceSessionStatus;
  voiceError(): VoiceError | null;  sendError(): DraftSendError | null;
  // writes — every setter the loop calls today, all 20 of them
  setVoiceActive(v: boolean): void;  setCaptureOpen(v: boolean): void;
  setMicState(s: VoiceMicState): void;  setProvider(p: VoiceProviderReadiness): void;
  setVoiceError(e: VoiceError | null): void;  setSendError(e: DraftSendError | null): void;
  setToast(t: VoiceToast | null): void;  setCaption(c: VoiceCaption | null): void;
  setDraft(d: NarrationDraftSnapshot): void;  setMicMode(m: VoiceMicMode): void;
  /* … the remainder, enumerated in B1a from the 89 call sites */
}

export interface VoiceSurfacePort {
  readonly state: VoiceSurfaceState;
  /** Claim the app-wide voice before any microphone access. False = claim lost, do not open. */
  beforeOpenCapture(): Promise<boolean>;
  isStillOwner(): boolean;
  startWork(): void;                                  // was coordinator.startVoice()
  submitDraft(text: string, source: DraftSource): Promise<SubmitDraftResult>;
  speaksReplies(): boolean;
  onSpeechFailure(error: VoiceError): void;
  // …the existing VoiceLoopOptions callbacks, unchanged
}
```

`CommandVoiceLoop` becomes `VoiceSessionLoop(port: VoiceSurfacePort, rpc: ClaudeRpcService)`.
A thin `CommandCenterVoiceSurface` adapter in `command-center` implements the port over
`CommandCenterStore` and `CommandCenterSessionCoordinator`, so those two classes are untouched.

**The no-regression guarantee (AC-R1), restated so it is checkable.** The earlier "zero statement
changes" was unachievable. Instead:

- **B1a** (refactor) permits logic edits, and they are bounded to: the constructor signature,
  `this.store.x` → `this.port.state.x`, `this.coordinator.startVoice()` → `this.port.startWork()`,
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
if (epoch !== this.captureEpoch) return false;              // NEW — claim awaited; re-check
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

## 3. The voice bar — the chat composer in voice mode

### 3.1 Approach: one card, one extra row

The chat composer is **not** replaced by a Command-Center-style dock. The dock is voice-first with
typing collapsed inside it; a chat session is typing-first with voice added. Replacing the card
with a parallel component is how chat functions get lost — queued sends, slash commands, `@`
suggestions, attachments, the approval chip, the MCP chip, peer send, the streaming fold, draft
restore and the Command Center hold are all wired into that one card and its 68 kB of specs.

`ChatInputComponent` gains `voiceMode()`. In voice mode the card inserts **one row** between the
top strip and the textarea; the dictate button is gone in both modes.

```
VOICE OFF (today, minus the mic button)        VOICE ON (one extra row)
┌────────────────────────────────────┐         ┌────────────────────────────────────┐
│ 📁 PtahCode   ⑂ feat/chat-live-voice│         │ 📁 PtahCode   ⑂ feat/chat-live-voice│
├────────────────────────────────────┤         ├────────────────────────────────────┤
│                                    │         │ (●) Listening · Tap again when you │ ← voice bar
│ Ask the orchestrator to plan,      │         │     are done      ‖  »  🔊   End   │
│ build or review...                 │         ├────────────────────────────────────┤
│                                    │         │ Ask the orchestrator...            │
├────────────────────────────────────┤         ├────────────────────────────────────┤
│ ＋ ⚡Auto      Opus 5 · high   ■  ↑ │         │ ＋ ⚡Auto      Opus 5 · high   ■  ↑ │
└────────────────────────────────────┘         └────────────────────────────────────┘
  ⚙ MCP  ↪ peer            via API              ⚙ MCP  ↪ peer            via API
```

Toolbar order is unchanged apart from the removed mic; the comment at `:362-363` becomes
`+ -> approval chip -> spacer -> model / effort group -> stop / send`.

### 3.2 Where the toggle lives

Not in the toolbar — it is already at its width budget at 400 px. The toggle goes in the session
header as one `ptahIconButton` with `aria-pressed`:

- off: `Mic`, `text-base-content-muted`, `Turn on live voice`
- on: `AudioLines`, `--ptah-state-you`, `aria-pressed="true"`, `Turn off live voice`
- muted: `AudioLines` with a slash, tooltip `Live voice — dictation only (muted)`
- not set up: `MicOff`, muted ink, `aria-disabled`, `Live voice — not set up`; activating opens
  Voice settings (AC-19)

### 3.3 Voice bar anatomy

```
 ┌──────────────────────────────────────────────────────────────┐
 │  (●)   Listening   Tap again when you are done  ‖  »  🔊  End│
 │   │        │           │                         │  │   │   │
 │   │        │           └ orb.detail              │  │   │   └ End voice
 │   │        └ orb.word, in state ink              │  │   └ Mute (always visible in chat)
 │   └ ptah-voice-orb size="sm", 32 px              │  └ Skip sentence
 │                                                  └ Pause / Resume speech
 └──────────────────────────────────────────────────────────────┘
```

| Element | Component | Notes |
|---|---|---|
| Orb | `ptah-voice-orb` with a new `size` input (`sm` 32 px; default `lg` 112 px, so the Command Center is untouched) | Same `[attr.data-state]` / `[attr.data-ink]` / `--ink` / `--lvl` contract. |
| Status word + detail | one `role="status" aria-live="polite"` region | Exactly `orbStateOf`'s `word` and `detail` (§4). |
| Pause / Skip / Mute | `ptah-voice-output-controls`, with mute **always rendered** in chat | `aria-keyshortcuts` `Control+Shift+Period / S / M` kept. |
| End voice | `ptahIconButton` `MicOff` | Releases the owner. |
| Alert row | `dockAlertOf` output, `role="alert" aria-live="assertive"` | Same tone / message / action contract as the dock. |
| Caption strip | **not** rendered in chat — the reply is already in the transcript | Only the sr-only announcer is kept, with its debounce. |

**Microphone mode: chat is tap-only in v1** (review finding 7). There is no mode control. Reasons:
hands-free auto-submits on a pause (`command-voice-loop.ts:1032`), which contradicts AC-17's
"edit before sending"; push-to-talk's hint is "Hold the orb or Space to talk"
(`command-orb-state.ts:120`) and §7 forbids a bare-`Space` binding next to a textarea. The store
default is already `tap` (`command-center.store.ts:148`), so nothing is forced. Adding the mode
group later is additive and does not change this design.

### 3.4 Every chat function in voice mode (AC-15, AC-16)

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

### 3.5 The streaming fold

Review finding 13: the full card collapses to `0fr` with `overflow: clip`
(`chat-input.component.css:53-85`) while the compact bar shows, so a naive voice bar would put
dictation into a hidden textarea and duplicate the live region.

Rules:

1. **Exactly one `role="status"` region exists at a time.** While folded, the card's voice bar is
   inside the `inert` subtree and its region is removed; the compact bar renders the only one.
2. The compact bar shows a 24 px orb plus `orb.word`, and the Pause control — enough to see that
   Ptah is speaking and to stop it without expanding.
3. **Dictation auto-expands the fold.** Starting to talk, or a transcript arriving, calls the same
   expand path as `composer-type-to-expand`, so the draft is always visible while it is being
   built. A voice send from the collapsed state expands first, then sends.
4. Mute, Skip and End voice live only on the expanded bar; the compact bar's orb expands on click.

### 3.6 Draft reconciliation — the textarea and `NarrationDraft`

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

### 3.7 Narrow widths and reduced motion

The voice bar is inside `.ptah-composer`, already an inline-size container
(`chat-input.component.css:12-15`):

```css
@container ptah-composer (max-width: 639px) {
  .ptah-voice-bar-detail { display: none; }           /* keep the state word */
}
@container ptah-composer (max-width: 400px) {
  .ptah-voice-bar { flex-wrap: wrap; row-gap: 0.25rem; }
  .ptah-voice-bar-end { margin-left: auto; }          /* controls wrap to their own row */
  .ptah-voice-bar-endvoice .ptah-composer-label { display: none; }
}
@media (prefers-reduced-motion: reduce) { .ptah-voice-bar .orb { animation: none; } }
```

The orb's own reduced-motion fallbacks already exist (`command-voice-orb.component.ts:106-114`)
and move with it.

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

```
DARK                                             LIGHT
 header:                      [🔊 gold]          header:                      [🔊 gold]
 │ ( ◦ ) Ready  Tap or Ctrl+Shift+Space to talk │ │ ( ◦ ) Ready  Tap or Ctrl+Shift+Space to talk │
 │                        ‖  »  🔊   End        │ │                        ‖  »  🔊   End        │
 data-state="idle" data-ink="idle"               same attributes
 slow breathe; tint 16% of base-content          tint 8% — a pale outline
 word "Ready" near-white                        word "Ready" near-black
```

### 4.3 `listening`

```
 │ (((●))) Listening  Tap again when you are done │   both themes, ink `you`
 data-state="listening" data-ink="you"
 gold ripple; box-shadow radius tracks --lvl (live input level)
 narration-paused variant detail:
   "Paused. Keep talking, or tap when you are done"
```

Under reduced motion the ripple becomes a static ring and `--lvl` drives opacity only.

### 4.4 `transcribing`

```
 │ ( ⟳ ) Transcribing  Turning your words into text │   ink `you`
 data-state="transcribing", aria-busy="true", aria-disabled="true"
```

`aria-disabled`, not `disabled`, so the orb keeps its tab stop and accessible name. Send stays
enabled; it waits for the clip (§3.6), it never races it.

### 4.5 `speaking` (and `held`)

```
 │ ( ▮▯▮ ) Ptah is speaking  Tap to talk. Ptah holds its voice │   ink `run`
 data-state="speaking" data-ink="run";  EQ bars animate
 held:  [attr.data-held] set, animations freeze,
        word "Voice paused",  ‖ becomes ▶
 while work runs with agents, the detail becomes e.g. "2 agents still working"
 Pause ‖ is the stop-speech control (AC-6)
```

### 4.6 `working`

```
 │ ( ◴ ) Working  Tap to add a follow-up │   ink `run`
 data-state="working";  dashed ring + satellites
 with agents, detail e.g. "2 agents. Tap to add a follow-up"
```

This is the state a chat session is in for most of every turn, so it is not optional.

### 4.7 `needs` — Ptah needs you

```
 │ ( ? ) Ptah needs you  A request waits for approval. Tap to go to it │   ink `need`
 │ ( ? ) Ptah needs you  1 question waiting. Tap to answer             │
 data-state="needs";  gentle nudge animation
```

Precedence matters here (§4.1): this outranks `speaking` and `working`, so a permission card
flips the orb while speech continues — but it does **not** outrank `listening`, so a user
mid-sentence is never interrupted.

### 4.8 `setup` — voice not set up

```
 │ ( ⊘ ) Voice not set up  Tap to open Voice settings │   ink `need`, glyph mic-off
 data-state="setup";  dashed ring, no animation
 alert row: [Open Voice settings]
```

Reached whenever `!provider.transcription || !provider.synthesis`. The toggle never opens the
microphone in this state (AC-19).

### 4.9 `error`

```
 │ ( ⊘ ) Microphone blocked  Tap to open Voice settings │   ink `err`
 ├──────────────────────────────────────────────────────┤
 │ ⚠ Microphone blocked                [Open Voice settings]│  role="alert" assertive
 data-state="error";  dashed ring, no animation
```

Variants, all existing `dockAlertOf` output: mic denied → Open Voice settings; device or worklet
failure → "Microphone unavailable" / Retry microphone; send failed → "Not sent" / Retry send. In
every variant the draft is kept and the owner released cleanly (AC-18).

### 4.10 Muted

Muted is `idle` with a different detail:

```
 │ ( ◦ ) Ready  Ptah's voice is muted. Tap or Ctrl+Shift+Space to talk │
 │                        ‖  »  🔇   End                               │
 data-state="idle" data-ink="idle"
```

Review finding 17 caught a contradiction in the previous revision, resolved here in favour of the
prose: **chat keeps the mute control visible.** The Command Center hides the whole output group
when muted (`command-voice-output-controls.component.ts:8,10-16,60`), which leaves no visible way
back; since mute is this design's answer to "dictate without spoken replies" (§6.1), chat renders
it always. This is a chat-only addition and does not change the Command Center (B8).

### 4.11 Composer scenario — voice off

```
DARK                                             LIGHT
 header:                      [🎤 muted ink]     header:                      [🎤 muted ink]
 ┌──────────────────────────────────┐            ┌──────────────────────────────────┐
 │ 📁 PtahCode   ⑂ feat/chat-live…  │            │ 📁 PtahCode   ⑂ feat/chat-live…  │
 ├──────────────────────────────────┤            ├──────────────────────────────────┤
 │ Ask the orchestrator to plan,    │            │ Ask the orchestrator to plan,    │
 │ build or review...               │            │ build or review...               │
 ├──────────────────────────────────┤            ├──────────────────────────────────┤
 │ ＋ ⚡Auto     Opus 5 · high    ↑ │            │ ＋ ⚡Auto     Opus 5 · high    ↑ │
 └──────────────────────────────────┘            └──────────────────────────────────┘
 card bg-base-200 / border-base-300              same utilities, light theme values
```

No voice bar, no `data-state` anywhere. Identical to today except the mic button is absent from
the toolbar (AC-14).

### 4.12 Composer scenario — a second session takes over

Two panes in split view. Session A owns the voice and is speaking; the user turns live voice on in
session B.

```
BEFORE                                           AFTER (one frame later)
┌─ A (owner) ────────┐┌─ B ────────────────┐    ┌─ A ────────────────┐┌─ B (owner) ────────┐
│ header      [🔊]   ││ header      [🎤]   │    │ header      [🎤]   ││ header      [🔊]   │
│ (▮▯▮) Ptah is      ││                    │    │                    ││ (((●))) Listening  │
│       speaking     ││ Ask the            │    │ Ask the            ││  Tap again when    │
│       ‖ » 🔊 End   ││ orchestrator...    │    │ orchestrator...    ││  you are done      │
│ Ask the            ││                    │    │ (voice bar gone)   ││  ‖ » 🔊  End       │
│ orchestrator...    ││ ＋  Opus 5    ↑    │    │ ＋  Opus 5    ↑    ││ ＋  Opus 5    ↑    │
└────────────────────┘└────────────────────┘    └────────────────────┘└────────────────────┘
 sidebar:  A 🔊   B                              sidebar:  A      B 🔊
 titlebar: 🔊 Session A — Speaking                titlebar: 🔊 Session B — Listening
```

Order of events: B's claim runs `beforeOpenCapture` (§2.3) **before** touching its microphone;
A's `release('preempted')` cuts the speech, detaches the stream and chunker, bumps the epoch and
closes the capture (§2.4); only then does B receive its token and open the microphone. A's voice
bar disappears, its toggle returns to muted `Mic` ink, its sidebar icon clears; A's half-dictated
draft stays in A's textarea as editable text. A announces "Live voice moved to session B"
politely; B announces "Listening, microphone open".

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

Review finding 9: the wrapper is **mandatory**, not incidental. `withSpokenFormat` uses the same
`<system-reminder>` tag and the same defusing of literal tags
(`.replace(/<(\/?)system-reminder>/gi, '<$1system_reminder>')`), because the user's own bubble
strips exactly that tag and nothing else
(`organisms/message-bubble.component.ts:476-487`,
`raw.replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, '')`). Any other wrapper would show
the instruction in the user's message, in history reload, in tab names and in summaries.

```ts
/** Appended to each user message while live voice owns this tab and is not muted. */
function withSpokenFormat(prompt: string, phase: 'full' | 'reminder'): string;
```

Applied in the send paths that build user content — `chat:start` (`:886-912`),
`runContinueConversation` (`:1335-1351`), `submitQueuedFollowUp` (`:1084-1099`).

**Gating, corrected for the three cases review finding 8 raised:**

| Case | Rule |
|---|---|
| Queued sends | Queued follow-ups reach the backend at queue time (`:1049-1061`, `queueIntent: 'next-turn'`). The instruction is therefore stamped **at dequeue**, from the owner state at that moment — not at queue time. A message queued while voice was on and delivered after it moved elsewhere carries no instruction, so AC-10 holds. |
| System-originated sends | `submitQueuedFollowUp` is also called by the automatic budget advisory (`follow-up-queue.service.ts:598`). Those sends are **excluded** by origin, so a system message is never a voice turn. |
| Queue re-submission | Entries are re-submitted (`follow-up-queue.service.ts:1383`). A per-turn counter would double-count, so the phase is **not** counter-based. |
| Rewind / edit-resend | Rewind can delete the turn that carried `full`. |
| Muted | While muted, no instruction is sent at all (review finding 19): `speaksReplies` is already false when muted (`command-voice-loop.ts:377-378`), so the block would be written and never heard. |

**Phase is derived from the retained transcript, not from a counter:** `full` is sent when no
`full` block survives in the retained history (first voice turn, after a rewind that removed it,
after a compaction), `reminder` otherwise. That is self-correcting and immune to re-submission and
rewind alike. The compaction signal is `compaction-lifecycle.service.ts`; B5 cites the exact
member it subscribes to.

**Added** on the first send after the toggle goes on; **removed** by simply not appending on the
next send after it goes off. Nothing is undone, no turn is rewritten, and a half-finished turn
keeps what it was sent with (AC-12). On an *inactive* session the instruction also rides the
resume `systemPrompt` as a free optimisation; the per-turn channel is what the design relies on,
so that branch is optional.

### 5.3 The instruction text, and its token cost

The Command Center literal (`command-center-persona.ts:7-10`) is ~531 characters ≈ **125–135
tokens**. Review finding 10: it is not reusable verbatim. It says "like a manager talking to the
user" and "say what is running, done or failed", which is Command Center framing, and "Start EVERY
reply" is ambiguous in a tool-heavy chat turn with several text segments — a block per segment
would be spoken repeatedly.

A chat variant is authored in B5. It keeps the Command Center's hard constraints (no URLs, paths,
hashes, IDs, code, tables or Markdown; never `--` or `-->`; match the user's language) and
changes two things: the persona framing, and **"exactly one block per turn, in the first text
segment"**.

| Phase | When | Cost |
|---|---|---|
| `full` | no `full` survives in retained history: first voice turn, after a rewind that removed it, after a compaction | ~130 tokens |
| `reminder` | otherwise | ~15 tokens |

A 20-turn voice session costs roughly 2 × 130 + 18 × 15 ≈ **530 input tokens**, against ~2 600 for
naive repetition. Output cost is separate and unavoidable: the block is real output, 1–4 short
sentences, ~40–80 tokens per reply, and it **is** counted in token accounting —
`stripSpokenBlock` is deliberately not applied to the usage path. Open question 2.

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

### 5.5 Providers that cannot comply

Every runtime can receive the per-turn prompt text — **but note the limit of that claim** (review
finding 20): it is evidenced for `claude-sdk` and `codex-app-server` by the citations in §5.1, and
for ACP and Ptah CLI by the same prompt-text path those adapters already carry
`withCommandCenterStatus` over. It is **not** verified that each adapter forwards a trailing
`<system-reminder>` block byte-for-byte, and **model compliance is not verified for any provider**.
B5 adds an adapter-level test per runtime, and compliance is open question 3.

A session whose last three voice replies contained no spoken block falls back to `toSpokenText` of
the written reply and shows a one-line notice in the voice bar detail: "This model isn't writing
spoken summaries — reading the reply instead." Voice keeps working; it is not disabled (AC-13).

---

## 6. Dictation paths: today and after

| # | Path today | file:line | After |
|---|---|---|---|
| 1 | Main chat composer mic button | `chat-input.component.ts:396-400` → `composer-voice-button.component.ts:97` → `VoiceInputService` → `voice:transcribe` | **Removed** (B6). Dictation moves into the voice bar's orb, on the `PcmCapture` + VAD stack. |
| 2 | Lane composer mic button | `lane-composer.component.html:225-228` | Button **kept** (out of scope, B8) but **gated**: see §6.2. |
| 3 | Sub-agent lane composer mic button | `subagent-lane-composer.component.ts:155-158` | Same. |
| 4 | Keyboard shortcut for chat dictation | — **none exists** (`keyboard-shortcuts.service.ts` has no voice entry; no `globalShortcut`; no menu accelerator) | New: `Ctrl/Cmd+Shift+Space` acts on the voice bar orb when a chat session owns the voice, through the relocated `resolveDockKeydown`, so the two surfaces never bind the key twice. |
| 5 | RPC `voice:transcribe` | `voice-rpc.handlers.ts:206-209` | **Unchanged.** Both stacks already share it. |
| 6 | Messaging-gateway voice notes | `gateway.service.ts:937` | **Unchanged.** Not a UI path. |
| 7 | Command Center orb, mic modes, End voice | `command-voice-orb.component.ts`, `command-dock.component.ts:155-161` | User-visible behaviour unchanged; moved library and the §2.3 claim hook. |
| 8 | Titlebar voice chip | `command-center-voice-indicator.component.ts` | Widened: names the owning session, acts on either surface (AC-8). |
| 9 | Settings voice test / preview | `elevenlabs-panel.component.ts:221`, `local-tts-panel.component.ts:635` | **Unchanged.** Output only; never opens the mic. |

`VoiceInputService` and `ComposerVoiceButtonComponent` **stay in `libs/frontend/chat`** because
paths 2 and 3 still use them. Only the main composer stops rendering the button.

### 6.1 Flagged loss — dictation without spoken replies

**This is a real loss.** Today the main chat mic is text-only by construction: `VoiceInputService`
calls only `voice:transcribe` and never `voice:synthesize` (`voice-input.service.ts:191`). After
B6 a user who wants to dictate a long prompt and read the reply must turn on a feature whose
purpose is spoken replies.

Mitigation, and the reason §4.10 keeps a visible mute toggle:

1. Live voice ships with Mute, already implemented (`command-voice-loop.ts:143,408-410`), reachable
   by `Ctrl/Cmd+Shift+M`, the voice bar and the titlebar chip.
2. Mute is **remembered for the app run**. Today `exit()` un-mutes (`command-voice-loop.ts:1289`),
   so a muted user is re-surprised every session; chat keeps the flag across claims within one app
   run.
3. While muted, **no narration instruction is sent** (§5.2), so dictation-only costs no tokens.
   This closes what the previous revision called an unavoidable residual cost.
4. The toggle's muted tooltip reads `Live voice — dictation only (muted)`, so the mode is
   discoverable.

Residual cost even with the mitigation: dictating still takes the app-wide voice, so it stops
another session's speech. **Open question 1.**

### 6.2 The legacy capture paths must not bypass the owner

Review finding 14, accepted. The lane and sub-agent-lane buttons use the `MediaRecorder` path and
claim nothing, so today a user could record in a lane while the owner speaks — two open captures,
and the owner's speech transcribed back into the lane draft. `ComposerVoiceButtonComponent`
therefore checks `voiceOwner.owner()` and, while a live voice session is held, is disabled with the
tooltip "Live voice is on in another session". It does not claim ownership; it simply refuses.
That keeps those composers out of scope (B8) while closing the hole, and it is tested.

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
| Keyboard | Every control has a tab stop and a visible 2 px focus ring. `Ctrl/Cmd+Shift+Space` orb, `+.` pause, `+S` skip, `+M` mute, each advertised with `aria-keyshortcuts`. `Escape` cancels an in-progress voice draft. **Bare `Space` push-to-talk is not bound in chat** — unsafe next to a textarea, and the reason chat is tap-only (§3.3). |
| Screen reader | Exactly one `role="status" aria-live="polite"` region at a time (§3.5); alerts assertive; the sr-only announcer keeps the caption strip's 400 ms debounce and queue-while-mic-open behaviour (`command-caption-strip.component.ts:24-27,147-190`) so screen-reader speech is not transcribed back into the draft. |
| Narrow widths | §3.7. Verified at 400 px, 639 px and in a stacked split (`splitStacked` below 1440 px). |
| Split view | §2.6. Only the owning pane is active (AC-22). |
| Both themes | §4.1; one tint token carries the difference. |
| Reduced motion | §3.7 plus the orb's existing fallbacks. |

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

---

## 9. Interaction with voice reply coalescing

`feat/voice-reply-coalescing` (TASK_2026_2553_03d0) has **uncommitted work** and must merge to
`main` before this task's B1a starts. Read-only inspection of that branch:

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
| Instruction wrapper | component | Wrapped in `<system-reminder>`; literal tags defused; absent from the user's bubble, from history reload, from tab names and from summaries. |
| Adapter delivery | unit, per runtime | The trailing block reaches `claude-sdk`, `codex-app-server`, ACP and Ptah CLI prompt payloads intact. |
| Hiding | component | A chat reply with a block renders without it; copy, summary and recap exclude it; the streaming tail excludes a partial block. |
| Fallback | unit | No block → `toSpokenText(text,'reply')`; three blockless replies show the notice and voice stays on. |
| Composer parity | component | One test per row of §3.4 — all 14 functions in voice mode. |
| Draft reconciliation | component | Every rule of §3.6, including send-during-transcribing through `SubmitWindow` and a restored slot-less draft. |
| Guards | component | A voice send with a pending approval or an unsupported question is refused with the draft kept; `needs` does not outrank `listening`. |
| Fold | component | Dictation auto-expands; exactly one live region; the compact bar's orb and Pause work. |
| States | component | The eight `orbStateOf` states (§4.2–4.9) render the documented `data-state` / `data-ink` / glyph / word, and precedence holds. The two composer scenarios (§4.11, §4.12) are asserted on markup, not on `data-state`. |
| Legacy bypass | component | The lane and sub-agent-lane buttons are disabled while a live voice session is held, and work normally otherwise (AC-R2). |
| Layout | component | 400 px, 639 px, stacked split: no wrap off-screen. |
| A11y | component | Names, roles, live regions, `aria-keyshortcuts`, focus return; announcer debounce while the mic is open. |
| Themes | visual | Every state in `ptah-glass` and `anubis-light` (Electron only, per CLAUDE.md), per template batch. |
| Privacy | unit | `local` makes no network call; the cloud gate blocks `getUserMedia` until confirmed, once per app run; all four configuration cases produce the right copy. |
