# Task description — Live voice for normal chat sessions

Task: TASK_2026_2565_7d85. Branch: `feat/chat-live-voice`.
Host: Electron first (`apps/ptah-electron`, renderer `apps/ptah-extension-webview`).
Status of this document: **plan and design only.** No product code is written under this task
until the product owner releases implementation (explicitly: after the release that ships
on 2026-12-21).

## 1. Problem

Live two-way voice exists today, but only in the Command Center. A user who works in a normal
chat session can dictate a message (the composer's mic button, text-only) and cannot have
replies spoken at all. The two capture stacks are already duplicated — the composer uses
`MediaRecorder` + `voice:transcribe`
(`libs/frontend/chat/src/lib/services/voice-input.service.ts:85-212`), the Command Center uses
`PcmCapture` + VAD + clip slots (`libs/frontend/command-center/src/lib/voice/pcm-capture.ts`,
`vad.ts`, `command-voice-loop.ts`) — so adding voice to chat by a third route would triple it.

Nothing today can stop two surfaces speaking at once: `CommandCenterVoiceSessionService` holds a
single unkeyed `presence` slot and a single `controls` slot
(`libs/frontend/chat-state/src/lib/command-center-voice-session.service.ts:16-29`), and real
ownership is `CommandCenterStore.markedTabId()` + `voiceActive()`, both private to the
Command Center library.

## 2. Scope

In scope:

- A per-session **live voice** toggle for normal chat sessions, default off.
- One app-wide voice owner, shared with the Command Center.
- A session-level indicator and a per-session tab icon.
- Hidden spoken-block narration for chat replies, with the existing spoken-text conversion as
  the fallback.
- Replacing the chat composer's dictate button with a voice-mode composer modelled on the
  Command Center dock.
- Extracting the reusable voice engine and voice UI into one shared library.

Out of scope (stated, not deferred by accident):

- Any redesign of the Command Center. Its behaviour must not change at all (§4 AC-R1).
- The **lane composer** and **sub-agent lane composer** dictate buttons
  (`libs/frontend/chat/src/lib/components/molecules/lane-composer/lane-composer.component.html:225-228`,
  `.../subagent-lane-composer.component.ts:155-158`). They keep `ComposerVoiceButtonComponent`
  and `VoiceInputService` unchanged. Only the **main chat composer** loses its button.
- Voice in the VS Code webview host. Live voice stays Electron-only, like the dictate button
  (`composer-voice-button.component.ts:29`, `VSCodeService.isElectron`).
- Persisting live voice across restarts. AC-5 requires the opposite.
- Changing any speech provider, model or credential surface.

## 3. Approved behaviour (product owner, 2026-12-20)

| # | Behaviour |
|---|---|
| B1 | Per-session toggle, default off. |
| B2 | One live voice session in the whole app. Turning it on elsewhere turns the first one off and stops its speech. The Command Center shares the same single owner; the two never speak together. |
| B3 | A clear indicator inside the session, plus a small icon on its tab. It shows when speech plays and lets the user stop the speech. |
| B4 | The selected session keeps speaking while the user views another tab. After an app restart, live voice is off. |
| B5 | Reply narration uses a short hidden spoken block, as the Command Center does. With no block, the existing spoken-text conversion of the written reply is the fallback. The block stays hidden on every surface. The instruction reaches the model only while live voice is on for that session. |
| B6 | The dictate button is removed from the chat input. |
| B7 | With the sound on, the chat input becomes an input very similar to the Command Center one, with its microphone and speech controls. With it off, the normal chat input shows. |
| B8 | Chat is the starting point. The Command Center is not redesigned. |

## 4. Acceptance criteria

### Toggle and ownership

- **AC-1** Every normal chat session has a live voice control. On a fresh app start, every
  session reads off. Toggling it on opens the mic for that session only.
- **AC-2** At most one owner exists app-wide at any instant. The owner is identified by
  `{ surface, tabId, token }`. A claim from a second session or from the Command Center
  evicts the first. The claim is settled **before** the claiming surface opens a microphone; a
  claim that loses opens no microphone and changes no state.
- **AC-3** Eviction is ordered and complete before the new owner captures or speaks: the
  outgoing owner's reply stream and sentence chunker are detached, its speech epoch is bumped,
  its queued and playing speech is invalidated, its armed turns are cleared, its microphone
  stream is closed, and its in-flight draft is **retained as editable text in its own composer** —
  never sent, never silently dropped. A test asserts that no two surfaces hold an open capture or
  a playing utterance in the same frame, including when the outgoing reply is still streaming.
- **AC-3a** A release that rejects or never settles cannot wedge the feature: it is bounded by a
  timeout, after which the previous owner is force-revoked and its token never reports as owner
  again. Live voice is always recoverable without an app restart.
- **AC-4** Turning live voice on in the Command Center turns it off in a chat session, and the
  reverse, by the same single code path. The Command Center's existing
  `CommandCenterSendLockService` composer hold keeps working unchanged.
- **AC-5** After an app restart no session has live voice on, and nothing about voice
  enablement is written to `localStorage`, the tab envelope, or settings.

### Indicator and tab icon

- **AC-6** The owning session shows an in-session indicator that reports the current voice
  state and offers a stop-speech control. Activating it stops the current speech without
  closing the microphone and without ending live voice.
- **AC-7** The owning session's entry in the sidebar and in a canvas pane header shows a small
  voice icon, distinguishable from the existing streaming indicator, with an accessible name.
- **AC-8** The existing global titlebar chip
  (`command-center-voice-indicator.component.ts`) names the owning session and its stop and
  mute controls act on whichever surface owns the voice.
- **AC-9** Speech continues while the user views another tab or another app view; switching
  tabs neither stops nor transfers the voice.

### Narration

- **AC-10** While live voice is on and unmuted for a session, the model receives the spoken-block
  instruction. When it is off or muted, the session's requests contain no spoken-block instruction
  and no voice-related tokens. For a **queued** message the state that counts is the state at
  dequeue, not at queue time, so a message queued with voice on and delivered after a handover
  carries no instruction. System-originated sends, such as the automatic budget advisory, never
  carry it.
- **AC-10a** The instruction is wrapped in the same `<system-reminder>` block the existing
  status-context channel uses, with literal tags defused, so it never appears in the user's own
  message bubble, in a history reload, in a tab name or in a message summary.
- **AC-11** A reply that contains a spoken block has that block spoken and the block removed
  from every rendered, copied, exported, searched and token-counted surface. A reply with no
  block falls back to the spoken-text conversion of the written reply.
- **AC-12** Turning live voice on or off mid-session takes effect from the next turn, is
  announced to the user if a provider cannot apply it, and never rewrites turns already sent.
- **AC-13** For every provider type a chat session supports, the design states how the
  instruction is delivered or that it is not supported; an unsupported provider falls back to
  spoken-text conversion and says so in the UI rather than failing silently.

### Voice composer — no lost chat function

- **AC-14** With live voice off, the chat composer renders exactly as it does today, minus the
  dictate button.
- **AC-15** With live voice on, the composer keeps **every** existing function, each verified by
  its own test: queued sends while streaming, attachments (pick, drag, paste), the attachment
  tray, `/` slash commands, `@` file suggestions, model selection, effort selection, the
  autopilot approval chip, the MCP status chip, peer session send, Stop, the streaming compact
  fold, draft save and restore, the folder-unavailable notice, and the Command Center send hold.
- **AC-16** Permission cards and questions keep their existing behaviour and are answerable from
  the keyboard and by voice; a pending approval or an unsupported question refuses a voice send
  with the draft kept, matching the Command Center's existing guard.
- **AC-17** Dictated text lands in the same draft the user can type into and edit before it is
  sent. A send never races a pending transcription: a send issued while a clip is still
  transcribing waits for it to settle and then submits once. Chat runs in **tap** microphone mode
  only, so a pause never auto-submits; hands-free and push-to-talk are out of scope for this task.
- **AC-17a** Voice state is never hidden by the streaming composer fold. Dictation or a voice send
  from the folded state expands the composer first, so the draft is visible while it is built, and
  exactly one live region is present in either fold state.

### Failure, layout and access

- **AC-18** Microphone denied, device lost and worklet failure each show the state in the
  composer with a recovery action, keep the draft, and release the owner cleanly.
- **AC-19** With no speech provider configured, the voice toggle explains that voice is not set
  up and links to Voice settings instead of opening the microphone.
- **AC-20** A transcription or synthesis failure surfaces as a retryable error; synthesis
  failure degrades to text without ending live voice.
- **AC-21** The voice composer works down to a 400 px pane and in a stacked split view, using
  the composer's existing container queries; no row overlaps or wraps off-screen.
- **AC-22** In split view with two visible sessions, only the owning pane shows voice controls
  in the active state; the other pane's composer stays normal.
- **AC-23** Every control is reachable and operable by keyboard, with visible focus, accessible
  names, `aria-keyshortcuts` where a shortcut exists, and state changes announced through a
  polite live region; errors through an assertive one. The screen-reader announcer keeps the
  Command Center's debounce-while-mic-open behaviour so speech output is not transcribed back.
- **AC-24** All states render correctly in both the dark (`ptah-glass`) and light
  (`anubis-light`) themes, using existing tokens only. No new design token is introduced.
- **AC-25** `prefers-reduced-motion: reduce` removes the orb and fold animations.

### Privacy

- **AC-26** The design states exactly what audio and text leave the machine for each configured
  provider. With a cloud speech-to-text provider, a confirm step **gates** the first microphone
  open of the app run — it names the destination and runs before `getUserMedia`, and declining
  refuses the claim. Speech-to-text and text-to-speech are configured independently, so the copy
  resolves all four local/cloud combinations.
- **AC-27** No audio or transcript is written to the repository, logs or task files.

### Regression

- **AC-R1** Command Center **user-visible** voice behaviour is unchanged. The extraction is two
  batches, because a pure move is not possible — `command-voice-loop.ts:184-189` binds to
  `CommandCenterStore` and `CommandCenterSessionCoordinator` as constructor parameters and makes
  89 `this.store.*` calls. (a) The refactor batch may edit the receiver only: no control-flow
  statement in the loop changes, and the existing Command Center voice specs keep their
  assertions, with construction rewired. (b) The move batch is a true `git mv`, and every moved
  spec runs unmodified except for import paths. A changed spec assertion in either batch is a
  review rejection.
- **AC-R2** The lane and sub-agent lane dictate buttons keep working when no live voice session is
  held. While one is held they are disabled with an explanation, so they cannot open a second
  microphone behind the single-owner rule.
- **AC-R3** `nx affected` lint, test, typecheck and build pass; the renderer template compile
  (`typecheck-templates -p ptah-extension-webview`) passes.

## 5. Constraints

- Nx boundaries: `eslint.config.mjs:288-405`. `type:ui` may depend only on `type:ui` and
  `type:util`; `type:data-access` only on `type:data-access` and `type:util`; `type:core` only
  on `type:core` and `type:util`. Only `type:feature` reaches `type:core` **and** `type:ui`.
  A finer three-library split would be legal; the single `type:feature` library is a deliberate
  coupling and simplicity trade-off, argued in design-spec §1.1.
- An untagged new library fails on its first workspace import
  (`projectWithoutTagsCannotHaveDependencies`).
- `libs/frontend/chat-state` is `type:data-access` and therefore **cannot** import
  `@ptah-extension/core`. The voice owner service placed there must stay a dependency-free
  registry.
- Verification follows CLAUDE.md: inner loop `npm run verify -- --related -p <projects>`, the
  full gate is pull-request CI. No workspace-wide runs, no `build`/`serve`/`e2e` targets except
  the mandatory visual check for the UI batches.
- The repository is public. No private data in any task file.

## 6. Dependencies

- **Blocking:** `feat/voice-reply-coalescing` (TASK_2026_2553_03d0) must merge to `main` before
  the extraction batch starts. It rewrites `command-voice-loop.ts` group keys, `runFinish` and
  `submitDraft` and `command-center-voice.service.ts`, which are the exact files this task
  moves. Rationale and the full conflict list are in design-spec §9.
- Merged and relied upon: `feat/voice-two-way-layer` (PR #1940).

## 7. Open questions for the product owner

Carried to the report; recorded here so the answers land in the task folder.

1. **Dictation without spoken replies.** Removing the dictate button (B6) removes today's only
   text-only dictation path in main chat. Default answer assumed: live voice ships with Mute,
   and the mute state is remembered for the app run, so "dictate, don't speak" is voice-on +
   muted. Confirm, or keep a plain dictate button when live voice is off.
2. **Narration cost per turn.** The spoken-block instruction is added to every turn of a voice
   session. Confirm the per-turn token cost in design-spec §5 is acceptable, or ask for the
   shorter variant.
3. **Models that ignore the instruction.** No runtime accepts a mid-session system prompt, so the
   instruction rides the per-turn prompt text for every provider — but **model compliance is
   unverified** for all of them. Confirm the fallback (spoken-text conversion of the written
   reply, with a one-line notice after three blockless replies) rather than refusing to enable
   voice for a provider that turns out not to comply.
