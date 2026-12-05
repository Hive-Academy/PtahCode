# Design spec — Command Center dock: narration, voice output and work controls (P1b)

Task: TASK_2026_2403_92eb. Scope: the bottom dock and voice HUD of the Command Center
(`libs/frontend/command-center`). Host: Electron first (renderer `apps/ptah-extension-webview`).
Prototype: `prototype/index.html` (state switcher with 16 states, dark and light, dock widths
1408 / 1000 / 950 / 800 / 400px; the dock is its own query container).

Design system applied: the existing Ptah renderer system. No new tokens. Sources:

| Source | What it supplies |
|---|---|
| `apps/ptah-extension-webview/tailwind.config.js` | daisyUI themes `ptah-glass` (default dark) and `anubis-light` (warm cream light), `base-content-muted`, `state-*` inks |
| `libs/frontend/ui/src/lib/tokens/ptah-tokens.css` | control heights (`--ptah-control-h-sm` 2rem, `-md` 2.5rem), text roles, `--ptah-duration-fast` 120ms, focus ring 2px / offset 2px, `--ptah-btn-warning-*`, `--ptah-btn-danger-*` |
| `apps/ptah-extension-webview/src/styles.css` (glass block) | `--glass-radius-inner` 14px, `--glass-focus` = base-content, glass divider and shadow. These exist only under `:root[data-theme][data-glass='on']` (`styles.css:2918-2960`), so every use carries a fallback (§2, §4) |
| `apps/ptah-extension-webview/src/styles.css` (focus) | `--ptah-focus-ring-color`; `anubis-light` rings use `--ptah-gold-strong` (`styles.css:1079-1089`) |
| `libs/frontend/ui` | `ptahButton` (variant/tone), `ptahIconButton`, `ptah-inline-confirm`, `ptahTooltip`, `ptah-native-dropdown` + `ptah-native-option` (not the deprecated CDK `ptah-dropdown` / `ptah-popover`) |
| Current dock | `rounded-xl border border-base-300 bg-base-200 p-2`, six-bar mic meter, five-bar speaker wave |

## 0. What changes, in one paragraph

The dock gets three control groups that never share a click target: **Microphone** (Narrate,
Done, Cancel, mode, level), **Ptah voice** (Pause/Resume, Skip, Mute) and **Work** (Status,
Start new, Stop work). The text input becomes the **draft composer**, one draft for typed and
spoken words. In the default mode, Narrate opens the mic and keeps it open through pauses;
every transcribed clip is appended to the draft, which stays editable; Done, Enter or the
spoken phrase "that's all" sends it. While the user talks, Ptah's speech is **held** and
resumes from the start of the interrupted sentence; reply text keeps streaming. Sending while
work runs is a follow-up, never an abort. Stop work sits behind its own divider at the far end
and needs a confirmation.

## 1. State machines

### 1.1 Microphone (`CommandMicState`)

| State | Meaning | Mic stream | Draft |
|---|---|---|---|
| `idle` | Mic closed, ready | closed | editable, may hold typed text |
| `narrating` | Tap mode, user is talking (VAD above threshold) | open | editable, clips append |
| `narration-paused` | Tap mode, silence detected; the turn is **not** over | open | editable, clips append |
| `sending` | Waiting for in-flight clips to transcribe, then submitting | closing | read-only |
| `ptt-held` | Push-to-talk key or button is held | open | editable, clips append |
| `hands-free-listening` | Hands-free mode, mic always open, silence sends | open | appears when speech starts |
| `hands-free-paused` | Hands-free mode, user paused listening | closed | editable |
| `error` | Mic blocked, unavailable or worklet failed | closed | editable |

Transcription is per clip and asynchronous in every capturing state: `pendingClips` (count)
and `failedClip` (boolean) are draft attributes, not mic states.

#### Transitions

| From | Trigger | To | Notes |
|---|---|---|---|
| `idle` (tap) | Narrate button; Ctrl/Cmd+Shift+Space | `narrating` | Acquire mic. Existing typed draft is kept; clips append after it. |
| `narrating` | VAD `end` (silence ≥ `silenceHangoverMs`, 700 ms, `voice/vad.ts:28`) | `narration-paused` | Clip closes and goes to STT. **No send.** |
| `narration-paused` | VAD `start` | `narrating` | New clip begins. |
| `narrating` / `narration-paused` | Done button; Enter (see §3); Ctrl/Cmd+Shift+Space; clip transcript ends with an end phrase (§1.4) | `sending` | Open clip is closed and transcribed first. |
| `narrating` / `narration-paused` | Cancel button; Esc | `idle` | Draft discarded, `narrationGeneration` incremented (§1.1 clip rules), held speech resumes, toast with Undo (6 s). |
| `sending` | All pending clips settled; `submitDraft` (§1.5) accepted the draft | `idle` (tap, PTT) or `hands-free-listening` | Draft cleared only after acceptance (existing `clearDraft(sent)`). |
| `sending` | Draft empty or noise-only after clips settle (blank after trimming and after the end phrase is removed) | `idle` (tap, PTT) or `hands-free-listening` (hands-free) | Status line: "Nothing to send yet." **Zero sends**, zero answers. |
| `sending` | `submitDraft` refused by the pending-input guard (unsupported question or pending approval, §1.5) | `idle` (tap, PTT) or `hands-free-listening` | Draft kept and editable. Assertive message directs the user to the page. No chat send, no approval decision. |
| `sending` | **Sending failed**: `submitDraft` resolved `false` or threw (`coordinator.send` → `sender.send` failure, workspace switching, no tab) | `idle` (tap, PTT) or `hands-free-listening` | Draft text kept and editable (nothing cleared), Done/Send re-enabled for retry, `held` speech released (§1.2), failure announced in `role="alert"` + error toast (§2.9). |
| `sending` | A clip fails STT | back to the capturing state it came from (or `idle` for PTT) | Draft kept, failed-clip row shown, nothing sent. |
| `idle` (PTT) | Space keydown (focus rule §3); pointerdown on mic button; Ctrl/Cmd+Shift+Space keydown | `ptt-held` | Key repeat ignored. |
| `ptt-held` | Release of the same key or pointer | `sending` | Hold shorter than 250 ms with no speech: back to `idle`, hint "Hold to talk." |
| `ptt-held` | Esc | `idle` | Same as Cancel. |
| `hands-free-paused` / `idle` (hands-free) | Start listening button; Ctrl/Cmd+Shift+Space | `hands-free-listening` | |
| `hands-free-listening` | VAD `end` while `draft.text` is non-empty **or** `pendingClips > 0` | `sending` | Today's behaviour, now through the draft. At the end of a first utterance STT has not returned yet, so the pending clip alone qualifies; if it settles to empty or noise, the empty-draft row applies (zero sends, back to `hands-free-listening`). |
| `hands-free-listening` | Send now button; Enter | `sending` | Send before the pause. |
| `hands-free-listening` | Cancel; Esc (draft not empty) | `hands-free-listening` | Draft discarded, mic stays open. |
| `hands-free-listening` | Pause listening button; Ctrl/Cmd+Shift+Space | `hands-free-paused` | Releases the mic. |
| any open state | Mic permission lost, device gone, worklet error | `error` | Draft kept. Existing recovery row. |
| `error` | Retry microphone / settings fixed | `idle` | |
| any | Mode change (menu) | `idle` of the new mode | Allowed only from `idle`, `hands-free-*` or `error`; the chip is disabled while capturing. |

Clips are never dropped: the single `queuedClip ??=` slot (`command-voice-loop.ts:428-430`) is
replaced by an ordered clip queue.

**Clip slots and edits (R-P1b-2).** When a clip closes, the composer reserves a **slot** for it:
an anchor at the end of the draft text at that moment, tagged with the clip's capture sequence
number (`clipSeq`) and the current `narrationGeneration`. The draft model is therefore a list of
segments, each either user text or a clip slot (`pending` / `text` / `failed`):

- A transcript fills **its own slot**, wherever that slot now sits, so an earlier clip that
  resolves after a later one lands before it; clips are never reordered.
- User edits change user-text segments and text already filled into slots. A late transcript
  never overwrites edited text: it only fills its still-empty slot.
- If the user deletes the text around a pending slot, the slot stays where the deletion
  collapsed (an empty anchor) and still fills there.
- A slot that settles to empty or noise-only text is removed without leaving a space.
- The textarea shows the segments joined with single spaces; pending slots are invisible in
  the text and counted in `pendingClips` (the "Transcribing…" indicator).

**Late results after Cancel or Exit (R-P1b-3).** Cancel, Esc-cancel, Exit and mode change
increment `narrationGeneration`. A `voice:transcribe` response whose generation differs from
the current one is dropped: it fills no slot, starts no send, and raises no error row. Undo
restores the discarded text only (pending slots of the discarded generation stay dropped).

### 1.2 Ptah voice output (`CommandVoiceOutputState`)

| State | Meaning |
|---|---|
| `silent` | Nothing queued to speak |
| `speaking` | Playing synthesized speech |
| `held` | Automatically paused because the mic is capturing; resumes on its own |
| `paused` | Paused by the user; resumes only on Resume |
| `muted` | Ptah's voice is off; text still streams; no audio is queued |

`skipped` is an event, not a resting state: it drops the rest of the current reply's audio,
shows "Skipped" for 2.5 s in the group's status text, then the state is `silent`. A newer reply
arriving after a skip follows the `silent` row below (so it is held, not played, while the mic
is capturing).

**Capture guard.** "The mic is capturing" means: `micState` is `narrating`, `narration-paused`,
`ptt-held` or `sending`, or `hands-free-listening` with detected speech or `pendingClips > 0`.
No transition may reach `speaking` while the mic is capturing; it reaches `held` instead.

| From | Trigger | To |
|---|---|---|
| `silent` | Speech audio ready (new reply, or a newer reply after Skip) | `held` if the mic is capturing, else `speaking` |
| `speaking` | Mic enters `narrating`, `ptt-held`, or speech starts in `hands-free-listening` (independent-speech check `isIndependentSpeech`, ≥ 250 ms, as today) | `held` |
| `held` | **Any** exit from capture or `sending` to a non-capturing state: send accepted, empty/noise draft, pending-input refusal, sending failed, Cancel, Esc, short PTT tap, mic `error` | `speaking`, from the **start of the interrupted sentence** (unless stale, next row) |
| `held` | Held audio invalidated as stale (P1 item 4: the turn it belongs to was superseded) | `silent` |
| `paused` | Paused audio invalidated as stale (same rule) | `silent`; the group shows "Quiet" and Resume is disabled |
| `speaking` / `held` | Pause button; Ctrl/Cmd+Shift+. | `paused` |
| `paused` | Resume button; Ctrl/Cmd+Shift+. | `held` if the mic is capturing, else `speaking` |
| `speaking` / `held` / `paused` | Skip button; Ctrl/Cmd+Shift+S | `silent` (shows "Skipped") |
| any | Mute button; Ctrl/Cmd+Shift+M | `muted` (queued audio dropped) |
| `muted` | Unmute | `silent`; the next new sentence follows the `silent` row (held while capturing) |
| any | Stop work confirmed | `silent` |

Barge-in no longer cuts and discards speech (`command-voice-loop.ts:371-386`); it holds it.
Synthesis keeps running while `held` so resume is instant.

### 1.3 How the two combine

Each cell says what happens to Ptah's voice while the mic is in that row, and what a new
"speech audio ready" event does.

| Mic \ Voice | `silent` | `speaking` | `held` | `paused` | `muted` |
|---|---|---|---|---|---|
| `idle`, `hands-free-paused`, `error` | new audio plays (`speaking`) | plays | resumes (`speaking`), unless stale → `silent` | stays paused; stale → `silent` | silent, nothing queued |
| `narrating`, `narration-paused`, `ptt-held` | new audio is **held** | becomes `held` | stays held | stays paused | silent |
| `hands-free-listening`, no speech and `pendingClips = 0` | new audio plays | plays | resumes | stays paused | silent |
| `hands-free-listening`, speech detected or `pendingClips > 0` | new audio is **held** | becomes `held` | stays held | stays paused | silent |
| `sending` | new audio is **held** | (n/a: was held on capture) | stays held until `sending` exits by any route, then resumes | stays paused | silent |

Work state is independent of both: Done while work runs sends a follow-up through
`submitDraft` (§1.5), never through a plain `commandSubmit`, and it never calls `chat:abort`.
Only Stop work → confirm calls abort.

### 1.4 End phrase

- Phrases: "that's all", "send it" (case-insensitive, trailing punctuation ignored).
- Only when they are the **last words of a clip**. Mid-sentence uses ("that's all the files")
  do not count.
- The phrase is removed from the draft before sending.
- Active in tap mode only. In PTT the release sends; in hands-free a pause sends.
- A draft that is only the end phrase is empty after removal: zero sends (§1.1 empty-draft row).

### 1.5 Submit path (`submitDraft`) and pending input (R-P1b-8, R-P1b-3, R-P1b-6)

Every send from the dock (Done, Enter, end phrase, PTT release, hands-free VAD end, Send now,
the composer Send icon, Retry send) calls one controller method, `submitDraft(text)`, after all
pending clips of the current generation settle. It replaces `CommandCenterPageComponent.
submitCommand` → `page.sendCommand` (`command-center-page.component.ts:357-372`) and the voice
loop's per-clip `sendTranscript`. It runs the same guard the voice loop runs today
(`command-voice-loop.ts:462-481`), in this order:

| Step | Condition | Result | Draft | Mic exit |
|---|---|---|---|---|
| 1 | Text blank after trim and end-phrase removal | `empty` — nothing sent | kept (blank) | §1.1 empty-draft row |
| 2 | `store.pendingInput()?.kind === 'question'` and `answerOrdinaryQuestion(text)` returns `true` (the controller's supported ordinary-question path, `command-center-page.controller.ts:154-158, 383-392`) | `answered` — question answered, **no chat send** | cleared | as accepted |
| 3 | `pendingInput().kind === 'question'` and the answer path returns `false` (unsupported question) | `refused` — assertive "Answer the pending question on the page. Your draft is kept." + Go to the request | kept | §1.1 refusal row |
| 4 | `pendingInput().kind === 'approval'` | `refused` — assertive "Approve or deny the request on the page. Your draft is kept." + Go to the request. **No voice or text approval decision** | kept | §1.1 refusal row |
| 5 | Otherwise `sendCommand(text, source)` → `coordinator.send` | `true`: `sent`. `false` or throw: `failed` | `sent`: cleared. `failed`: kept | accepted / sending-failed row |

- "Go to the request" scrolls to and focuses the page's pending question or approval card.
- **Acceptance** means `coordinator.send` resolved `true` (`session-coordinator.ts:308-352`:
  `sender.send` returned success and the session is marked running). While work runs this is a
  follow-up on the same session. The coordinator does not expose a separate "queued" result
  today; if the chat sender holds the message behind the active turn, it still resolves
  success, and the dock reports it as **"Queued as a follow-up. It sends when Ptah is ready."**
  only when the sender result carries a queued flag (implementation reads it if present; with
  no flag, the copy is "Sent as a follow-up."). Either way the draft is cleared exactly once,
  on that resolution, and `sending` exits on it.
- `source` is `'voice'` when any clip of the draft was spoken, else `'text'`, so the existing
  voice-turn arming (`voicePreSendSeq`, `armTypedTurn`) keeps working.
- No branch calls `chat:abort`.

## 2. Dock layout

**The query container is the dock, not the page.** `command-center-page.component.css:1-5`
puts the side rail (360px below 1280px, 440px at 1280–1535px, 540px at ≥ 1536px, resizable to
75%) in the same row as the dock, so at page widths of 1101–1536px the dock column is only
about 796–956px wide. Page-width queries would pick the single-row layout for a dock that
cannot hold it.

- `command-dock.component.ts` sets on its **host** element: `display: block; min-width: 0;
  container: command-dock / inline-size;`. The page's own `container-type` stays for page-level
  rules but no dock rule reads it.
- All dock rules use the named query `@container command-dock (...)`, so they always measure
  the dock's own inline width. Children of the host (the `.dock` grid) are what the queries
  restyle; a container cannot restyle itself.

| Dock inline width | `grid-template-areas` | `grid-template-columns` |
|---|---|---|
| > 1120px | `'draft draft draft draft' 'mic voice . work' 'status status status status'` | `auto auto minmax(0,1fr) auto` |
| 721–1120px | `'draft draft' 'mic mic' 'voice work' 'status status'` | `minmax(0, max-content) minmax(min-content, 1fr)` — the Voice group keeps its one-row width (≈451–466px) and Work takes the rest, wrapping inside its own area |
| ≤ 720px | `'draft' 'mic' 'voice' 'work' 'status'` | `minmax(0,1fr)`; Work row has a top divider and is right-aligned |

Measured in the prototype (Chromium, `@container command-dock`, both themes, all 16 state
presets): no control leaves the dock at dock widths 1408, 1000, 950, 800 and 400px. At 950px
and 800px every state keeps Voice on one 32px row and Work's three buttons on one row (Work
area 465px / 315px wide); only the Stop-work confirm wraps, inside the Work area (74px / 102px
tall). Screenshots: `prototype/screenshots/dark-stop-confirm-dock800.png`,
`light-narrating-dock950.png`, `light-send-failed-dock800.png`.

Shared values: dock `rounded-xl border border-base-300 bg-base-200 p-2` (unchanged); gaps
8px row / 16px column; groups `flex flex-wrap items-center gap-2`. Voice and Work groups start
with a 1px left border in `var(--glass-divider, var(--ptah-border-color))` plus 16px padding
(top border at ≤ 720px for Work). The fallback matters: `--glass-divider` exists only when
`data-glass='on'`, and the Electron dock omits `data-glass-surface` (`command-dock.component.ts:60`);
without it the border would fall back to `currentColor`. At 721–1120px the Voice group drops
its left divider (it starts a row) and the Work group keeps its own.

**Stop-work separation rule**: Stop work is the last control in the Work group. Between Mute
and Stop work there is always at least: the Work group's divider + 16px padding + 16px column
gap, plus the free `1fr` column at > 1120px; at ≤ 720px they are on different rows separated by a
divider. Stop work is never the first control a Tab from Mute reaches (Status and Start new come
first).

### 2.1 Idle, tap mode, work running, Ptah speaking

```
┌ dock ───────────────────────────────────────────────────────────────────────────────────────┐
│ ┌ composer ──────────────────────────────────────────────────────────────────────────────┐ │
│ │ Type or narrate a message for Ptah                                                [➤] │ │
│ └────────────────────────────────────────────────────────────────────────────────────────┘ │
│ (🎙 Narrate) ▯▯▯▯▯▯ Tap to narrate ⌄ │ Ptah voice ılı Speaking  ‖Pause ⏭Skip 🔊Mute       │ Status +Start new ▢Stop work │
│ Press Narrate or Ctrl+Shift+Space to talk.                         Session running. 2 agents working. │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

- Narrate: `ptahButton variant="primary" tone="warning" size="md"`, mic icon, min width 7.5rem.
- Meter: existing six bars, `bg-warning` dark / `text-state-need` light, dimmed to
  `base-content-muted` at 35% and `aria-hidden` while the mic is closed.
- Mode chip: `ptahButton variant="ghost" size="sm"` + chevron, opens a menu (§2.8).
- Composer: single line, `--glass-radius-inner` 14px, `border-base-content`, focus border = mic ink.
  Send is `ptahIconButton size="sm"`, disabled while the draft is blank.

### 2.2 Narrating (tap), work running, Ptah held

```
┌ dock ───────────────────────────────────────────────────────────────────────────────────────┐
│ ┃ ● Narrating 0:14                                                  (Sends as a follow-up) │
│ ┃ Compare the Grok and Kimi results, and check whether the budget monitor paused anything. │
│ ┃                                                                                          │
│ ┃ • • • Transcribing…        Press Enter or say "that's all" to send. Shift+Enter adds a line. Esc cancels. │
│ (✓ Done) (✕ Cancel) ▮▮▮▮▯▯ Tap to narrate ⌄(disabled) │ Ptah voice ▪▪▪ Held while you talk ‖Pause ⏭Skip 🔊Mute │ Status +Start new ▢Stop work │
│ Listening. Pauses won't send.                                      Session running. 2 agents working. │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

- The composer expands in place (no separate panel, so no second draft): `data-live`, border
  and a 3px inset left edge in mic ink, textarea min height 64px, auto-grows to 144px (6 lines)
  then scrolls.
- Head row: live dot (pulses with `ptah-pulse` keyframes, 1.4s) + state word + elapsed time
  (`tabular-nums`, muted). "Sends as a follow-up" badge (`ptahBadge` info tone) only when work is
  running. It is a badge, not a button.
- Foot row: pending-clip indicator (three dots + "Transcribing…") at the end of the text; hint
  text in `base-content-muted`.
- The Narrate button becomes Done in place (same element, focus stays); Cancel (`ghost`, x icon)
  appears after it.
- The stage caption shows the held sentence with a "Held" badge and muted text.

### 2.3 Paused in narration

Same as 2.2. Live dot stops pulsing (55% opacity), state word "Paused", meter bars low, status
line "Paused. Keep talking, or press Done." The draft and Done/Cancel are unchanged. This
state is deliberately quiet: no announcement, no colour change, no layout change.

### 2.4 Sending

Same frame as 2.2: Done shows `busy` ("Sending", `aria-busy`), Cancel disabled, textarea
`readonly`, live dot still. Status line: "Sending as a follow-up. Running work continues." (or
"Sending…" when nothing runs). After acceptance the composer collapses to 2.1, the caption shows
"You: …" (existing), held speech resumes, and a toast "Sent as a follow-up." (or "Queued as a
follow-up. It sends when Ptah is ready.", §1.5) appears only when work is running.

`sending` always ends; every exit returns the composer to an editable state:

| Outcome (§1.5) | Composer | Done / Send | Voice | Feedback |
|---|---|---|---|---|
| `sent` | cleared, collapses | idle state | held → speaking | "Sent." (polite), follow-up toast |
| `answered` | cleared, collapses | idle state | held → speaking | "Answer sent." (polite), toast "Answer sent to Ptah's question." |
| `empty` | blank, collapses | Send disabled | held → speaking | "Nothing to send yet." (polite) |
| `refused` | text kept, editable, collapses to 2.1 | Send enabled | held → speaking | assertive row + Go to the request (§2.9) |
| `failed` | text kept, editable, collapses to 2.1, focus to draft | Send and Retry send enabled | held → speaking | assertive row + error toast (§2.9) |

### 2.5 Push to talk held

```
│ ┃ ● Talking 0:03                                                    (Sends as a follow-up) │
│ ┃ Pause the Kimi investigator                                                              │
│ ┃ • • • Transcribing…                                       Release to send. Esc cancels. │
│ (🎙 Release to send)[pressed, 3px warning halo] (✕ Cancel) ▮▮▮▯▯▯ Push to talk ⌄(disabled) │ … │ … │
│ Talking. Release to send, Esc to cancel.                                                     │
```

Idle PTT label: "Hold to talk". The button is `aria-pressed="true"` while held.

### 2.6 Hands-free listening

```
│ composer (collapsed until speech starts, then expands as 2.2 with state word "Listening")   │
│ (🎙 Pause listening)[outline warning] ▮▮▯▯▯▯ Hands-free ⌄ │ Ptah voice ılı Speaking … │ … │
│ Listening. A pause sends.                                                                    │
```

With speech in the draft: "Send now" (primary warning, check icon) and Cancel appear before
Pause listening. When paused: button "Start listening" (primary warning), status "Listening
paused."

### 2.7 Stop work confirmation

```
│ … Mute │  ┌───────────────────────────────────────────────────────────────────────────┐ │
│        │  │ Stop all running work?  Ptah and 2 agents stop. Your draft stays.  (Stop work) Keep running │ │
│        │  └───────────────────────────────────────────────────────────────────────────┘ │
```

- `ptah-inline-confirm tone="danger"` replaces the Work group's buttons in place. It already
  focuses its cancel button on open, handles Esc, and returns focus to the opener on cancel.
- It always wraps (`inline-confirm.component.ts:31` uses `flex-wrap`); the dock never forces
  `nowrap` on it. It wraps inside `.area-work` at every width, radius `--glass-radius-inner`
  (14px) with a fallback of `0.875rem` outside glass themes.
- The detail text gets an id and the confirm group plus "Keep running" carry
  `aria-describedby` pointing to it, so the consequence is read with the safe choice.
- **Focus after Confirm**: the confirm handler moves focus to the Work group's Status button
  synchronously, *before* the confirm is removed. `PtahInlineConfirmComponent.ngOnDestroy`
  (`inline-confirm.component.ts:84-98`) restores `previousFocus` only when the active element is
  inside the destroyed group or `body`; with focus already on Status it does nothing, so focus
  never falls to `body` because the now-disabled Stop work cannot take it.
- confirmLabel "Stop work", cancelLabel "Keep running". The agent count in the detail comes
  from the running work nodes; with none besides Ptah: "Ptah stops. Your draft stays."
- At ≤ 720px the detail sits on its own line.
- Stop work is disabled (tooltip "Nothing is running") when `turnAbortable` is false.

### 2.8 Mode menu

`ptah-native-dropdown` above the chip (`placement="top-start"`, `hasBackdrop` +
`closeOnBackdropClick`, default `panelRole="listbox"`), items are `ptah-native-option`. The
deprecated CDK `ptah-dropdown` / `ptah-popover` are not used: their overlay portals conflict with
the VS Code webview sandbox. The chip is `aria-haspopup="listbox"`, `aria-expanded`, and
`aria-controls` the panel; the current mode has a check icon and `aria-selected="true"`; the
keyboard-active option uses `ptah-native-option`'s `isActive` highlight.

| Item | Description line |
|---|---|
| Tap to narrate | Talk freely. Press Done or say "that's all" to send. |
| Push to talk | Hold Space or the mic button. Release to send. |
| Hands-free | Always listening. A pause sends. |

Keyboard and dismissal (implemented in `CommandMicControlsComponent`, since the native
dropdown has no built-in list navigation):

- Opening (Enter, Space, ArrowUp, ArrowDown on the chip) moves the active option to the current
  mode.
- ArrowDown / ArrowUp move the active option and wrap; Home / End go to the first / last.
- Enter or Space chooses the active option, closes the panel and returns focus to the chip.
- Esc closes without a change and returns focus to the chip (consumed, `stopPropagation`).
- Tab closes without a change and lets focus move on.
- A click on the backdrop (outside the chip and panel) closes without a change; focus stays
  where the click put it.
- At dock widths ≤ 720px the panel aligns to the chip's end and is at most
  `min(300px, 100cqw - 16px)` wide so it stays inside the dock.

Choice persists in the voice settings (same store as the voice providers).

### 2.9 Errors

- Mic blocked / unavailable / worklet: existing `voice-recovery` row (`role="status"`) moves into
  the status line, with "Open Voice settings" or "Retry microphone". Narrate disabled. Text
  input keeps working.
- Failed clip: in the composer foot, `role="alert"` row in `text-state-err`: "Couldn't
  transcribe the last part." + Retry (re-sends the stored clip) + Remove. Done stays enabled
  and sends the rest of the draft; the failed clip is not sent.
- Provider missing: existing row, unchanged copy.
- **Sending failed** (§1.1, §1.5 step 5): the status line's mic side becomes a `role="alert"`
  row in `text-state-err`: "Couldn't send your draft. It's still here." + `Retry send`
  (`ptahButton variant="ghost" size="sm"`, runs `submitDraft` again). An error toast with the
  same message appears too (existing `CommandToast`, `tone: 'error'`). The draft keeps its text
  and focus moves to the draft. The row clears on the next send attempt or edit.
- **Pending input refused** (§1.5 steps 3–4): same row style, copy "Answer the pending question
  on the page. Your draft is kept." or "Approve or deny the request on the page. Your draft is
  kept." + `Go to the request`. No chat turn, no approval decision.
- **Pending question supported** (§1.5 step 2): while a supported ordinary question is pending,
  the composer head shows the badge "Answers Ptah's question" (`ptahBadge` need tone) instead of
  "Sends as a follow-up", so the user knows where the draft goes before sending.

## 3. Keyboard map

Scope: handled by a keydown listener on the Command Center page host (not `window`), so it
only works while the page has focus. Modifier shortcuts use Ctrl on Windows/Linux and Cmd on
macOS.

| Keys | Mode / state | Action | Works while typing in the draft? |
|---|---|---|---|
| Ctrl/Cmd+Shift+Space | Tap: idle | Start narrating | yes |
| Ctrl/Cmd+Shift+Space | Tap: narrating / paused | Done | yes |
| Ctrl/Cmd+Shift+Space (hold) | PTT | Talk while held, send on release | yes |
| Ctrl/Cmd+Shift+Space | Hands-free | Pause / start listening | yes |
| Space (hold) | PTT, idle | Talk while held, send on release | **no**: only when focus is on the page background, stage or dock background (not a field, button, link, select, or any `[role]` element such as overlay node labels, which use Space) |
| Enter | Draft focused, `event.isComposing` false | Send draft (Done in any capturing state) | yes |
| Shift+Enter | Draft focused | New line | yes |
| Enter | Capturing, focus on the page, stage or dock **background** only (the host or the dock element itself) | Done | n/a |
| Esc | Capturing (narrating, paused, PTT, hands-free with draft) | Cancel (discard, Undo toast) | yes |
| Esc | Mode menu or Stop confirm open | Close it (consumed first, `stopPropagation`) | n/a |
| ArrowUp / ArrowDown / Home / End, Enter / Space | Mode menu open | Move / choose (§2.8) | n/a |
| Esc | Idle with typed draft | Nothing (never discards typed text) | yes |
| Ctrl/Cmd+Shift+. | Voice speaking / held / paused | Pause / Resume Ptah voice | yes |
| Ctrl/Cmd+Shift+S | Voice speaking / held / paused | Skip the rest of the reply | yes |
| Ctrl/Cmd+Shift+M | any | Mute / Unmute Ptah voice | yes |
| (none) | — | Stop work has no shortcut, by design | — |

**Enter scope.** Enter never submits from an element that has its own Enter meaning or is
focusable for another reason: it is ignored when `event.isComposing` is true (IME candidate
selection) or `event.keyCode === 229`, and the background rule applies only when
`event.target` is the page host or the dock element itself. Any other focused element —
buttons, links, fields, `[role]` elements, and focusable regions such as `.work-list-region`
(`tabindex="0"` without a role, `command-center-page.component.css:22`) or anything matching
`[tabindex]` — is excluded. The same IME rule applies to Ctrl/Cmd+Shift+Space.

Conflict check: the renderer's global shortcuts are Ctrl/Cmd+T, Ctrl/Cmd+W, Ctrl+Tab
(`libs/frontend/chat/src/lib/services/keyboard-shortcuts.service.ts`); the Electron menu uses
Cmd/Ctrl+N, Cmd/Ctrl+O, Cmd/Ctrl+, (`apps/ptah-electron/src/menu/application-menu.ts`). None
overlap. Ctrl+Shift+Arrow (word selection) is avoided on purpose.

## 4. Accessibility

- **Groups**: each group is `role="group"` with `aria-label` "Microphone", "Ptah voice",
  "Work"; the dock keeps `aria-label="Command dock"`.
- **Focus order** (DOM = visual order): draft → Send → Narrate/Done → Cancel → meter (not
  focusable) → mode chip → Pause → Skip → Mute → Status → Start new → Stop work. Narrate turns
  into Done on the same element so focus never jumps. Stop confirm opens with focus on "Keep
  running" and returns focus to Stop work on cancel. On confirm, focus moves to Status
  **before** the confirm is destroyed (§2.7), so `ptah-inline-confirm`'s own restore does not
  drop it on `body`. After a failed send or a pending-input refusal, focus moves to the draft.
- **Labels**: Narrate/Done/Cancel are visible text buttons. Toggle buttons use `aria-pressed`
  (Mute, PTT button, Pause listening) through `ptahButton [selected]`. Mode chip
  `aria-label="Microphone mode: Tap to narrate"`, `aria-haspopup="listbox"`, `aria-expanded`,
  `aria-controls` (§2.8). Stop confirm detail is linked with `aria-describedby`.
  Draft `<label class="sr-only">Message draft</label>` + `aria-describedby` the status line.
  Meter keeps `role="meter"` with `aria-valuetext`, `aria-hidden` while the mic is closed.
- **Live regions**: one polite region in the dock (`role="status"`), one assertive
  (`role="alert"`) for errors only.

  | Event | Announcement | Region |
  |---|---|---|
  | Narrate starts | "Narrating. Pauses won't send." | polite, sent **before** the mic opens |
  | PTT starts | "Talking." | polite, before mic opens |
  | Sent | "Sent." then the existing caption announcer "You said: …" | polite |
  | Cancel | "Draft discarded. Undo is available." | polite |
  | Nothing to send | "Nothing to send yet." | polite |
  | Work stopped | "Work stopped." | polite |
  | Hands-free Start listening | "Listening. A pause sends." | polite, before the mic opens |
  | Hands-free Pause listening | "Listening paused." | polite (mic already released) |
  | Answer sent (pending question) | "Answer sent." | polite |
  | Queued follow-up | "Queued as a follow-up." | polite |
  | Mic error / failed clip | the error copy | assertive |
  | Sending failed | "Couldn't send your draft. It's still here." | assertive |
  | Pending input refused | "Answer the pending question on the page. Your draft is kept." / "Approve or deny the request on the page. Your draft is kept." | assertive |
  | VAD pause/resume, voice held/resumed, transcribed clips | not announced | — |

  **While the mic is open, polite announcements are suppressed** (errors excepted): a screen
  reader speaking through the speakers would be transcribed into the draft. The caption
  announcer (`command-caption-strip.component.ts`) applies the same rule to agent sentences
  while the mic is capturing and flushes the held ones afterwards.
- **Reduced motion** (`prefers-reduced-motion` and the store's `reducedMotion`): live dot and
  pending dots static, meter bars change without transition, composer expands without height
  animation, caption follows its existing reduced rules.
- **Target size**: every dock control ≥ 32px high (`--ptah-control-h-sm`); mic buttons 40px.
- **Focus ring token**: `outline: 2px solid var(--glass-focus, var(--ptah-focus-ring-color));
  outline-offset: 2px`. `--glass-focus` exists only under `data-glass='on'`; `anubis-light` and
  `anubis` resolve to the project ring (`--ptah-gold-strong` in `anubis-light`,
  `styles.css:1089`).
- **Contrast** (WCAG 2.2 AA: 4.5:1 text, 3:1 non-text). Measured with WCAG relative luminance
  from the theme values (oklch converted to sRGB):

  | Pair | `ptah-glass` (dark) | `anubis-light` |
  |---|---|---|
  | base-content on base-200 (labels, buttons) | 14.05 | 14.21 |
  | base-content-muted on base-200 (status line, hints) | 11.70 | 5.39 |
  | base-content-muted on base-100 (composer hint) | 13.07 | 6.04 |
  | mic ink on base-200 (meter, chip text, live label): dark `warning` #ff9f45, light `state-ink-need` #8f5200 | 7.72 | 5.21 |
  | mic ink on base-100 (composer edge, live label inside composer) | 8.63 | 5.83 |
  | warning-content on warning (Narrate/Done fill) | 8.99 | 5.66 |
  | state-ink-err on base-200 (Stop work ghost, confirm message) | 7.54 | 5.47 |
  | error-content on error (confirm "Stop work" fill; light uses `--ptah-btn-danger-fg` #131317) | 6.74 | 4.86 |
  | state-ink-run on base-200 (follow-up badge) | 8.22 | 5.42 |
  | focus ring on base-200: dark `var(--glass-focus, var(--ptah-focus-ring-color))` = base-content; light (`anubis-light`, not a glass theme) `--ptah-gold-strong` | 14.05 | 5.24 (from `styles.css:1079`, not re-measured) |

  Finding: light `warning` (#f77f00) on base-200 is **2.20:1**. The current HUD uses
  `text-warning` / `border-warning` for the mic icon and meter, which fails 1.4.11 in
  `anubis-light`. This spec uses `warning` only as a fill (with `warning-content` ink) and
  `text-state-need` for orange ink in light themes.

## 5. Copy

Sentence case, no trailing periods on buttons.

| Element | Copy |
|---|---|
| Narrate button | Narrate |
| Narrate tooltip | Start narrating (Ctrl+Shift+Space). Pauses won't send. |
| Done button / busy | Done / Sending |
| Done tooltip | Send your draft (Enter) |
| Cancel button / tooltip | Cancel / Discard this draft (Esc) |
| PTT button idle / held | Hold to talk / Release to send |
| PTT tooltip | Hold to talk. Release to send. |
| Hands-free button | Start listening / Pause listening |
| Hands-free send | Send now |
| Mode chip aria | Microphone mode: {mode} |
| Mode chip tooltip / disabled | Change how the microphone listens / Finish or cancel to change the mode |
| Mode names | Tap to narrate · Push to talk · Hands-free (descriptions in §2.8) |
| Draft placeholder idle / live | Type or narrate a message for Ptah / Start talking. Your words appear here. |
| Draft state word | Narrating / Paused / Talking / Listening / Sending |
| Follow-up badge | Sends as a follow-up |
| Pending clip | Transcribing… |
| Draft hint (tap) | Press Enter or say "that's all" to send. Shift+Enter adds a line. Esc cancels. |
| Draft hint (PTT) | Release to send. Esc cancels. |
| Draft hint (hands-free) | A pause sends. Enter sends now. Esc cancels. |
| Failed clip | Couldn't transcribe the last part. [Retry] [Remove] |
| Send icon aria / tooltip | Send message (Enter) / Send as a follow-up (Enter) while work runs |
| Voice group label | Ptah voice |
| Voice state | Speaking / Held while you talk / Paused / Muted / Quiet / Skipped |
| Pause / Resume | Pause / Resume |
| Pause tooltip | Pause Ptah's voice (Ctrl+Shift+.) |
| Resume tooltip | Resume from where it stopped (Ctrl+Shift+.) |
| Skip / tooltip | Skip / Skip the rest of this reply. The text stays in the conversation. (Ctrl+Shift+S) |
| Mute / Unmute | Mute / Unmute |
| Mute tooltip | Mute Ptah's voice. Replies still appear as text. (Ctrl+Shift+M) |
| Status / tooltip | Status / Ask Ptah for a status update |
| Start new / tooltip | Start new / Start a new Command Center session |
| Stop work / tooltip | Stop work / Stop Ptah and all running agents |
| Stop work disabled tooltip | Nothing is running |
| Confirm message | Stop all running work? |
| Confirm detail | Ptah and {n} agents stop. Your draft stays. (n = 0: Ptah stops. Your draft stays.) |
| Confirm buttons | Stop work / Keep running |
| Status line (tap idle) | Press Narrate or Ctrl+Shift+Space to talk. |
| Status line (PTT idle) | Hold Space or the mic button to talk. |
| Status line (hands-free idle / paused) | Press Start listening to begin. / Listening paused. |
| Status line (narrating / paused) | Listening. Pauses won't send. / Paused. Keep talking, or press Done. |
| Status line (PTT held) | Talking. Release to send, Esc to cancel. |
| Status line (hands-free) | Listening. A pause sends. |
| Status line (sending) | Sending as a follow-up. Running work continues. / Sending… |
| Status line (empty send) | Nothing to send yet. |
| Short PTT tap | Hold to talk. |
| Session part of status line | Session running. {n} agents working. / Session idle. (replaces "Command Center · {status}") |
| Toast: cancel | Draft discarded. [Undo] (6 s) |
| Toast: follow-up | Sent as a follow-up. / Queued as a follow-up. It sends when Ptah is ready. |
| Toast / row: send failed | Couldn't send your draft. It's still here. [Retry send] |
| Row: pending question refused | Answer the pending question on the page. Your draft is kept. [Go to the request] |
| Row: pending approval refused | Approve or deny the request on the page. Your draft is kept. [Go to the request] |
| Badge: supported question pending | Answers Ptah's question |
| Toast: answer sent | Answer sent to Ptah's question. |
| Toast: stopped | Work stopped. |
| Toast: muted | Ptah's voice is muted. Replies still appear as text. |
| Mic blocked | Microphone blocked. Allow it in Voice settings, or type instead. [Open Voice settings] |
| Mic unavailable | No microphone found. Connect one and retry. [Retry microphone] |

Shortcut text shows "Cmd" on macOS.

## 6. Component mapping

| Element | Today | Target |
|---|---|---|
| Dock grid and areas | `command-dock.component.ts` (`commandDockStyles`) | Same component; new `grid-template-areas` (§2); inputs reshaped to the new store signals |
| Narrate / Done / Cancel, PTT and hands-free buttons, mode chip + `ptah-native-dropdown` menu, mic meter, recovery row | `command-voice-hud.component.ts` (mic button, meter, Mute, Stop, Interrupt speech) | **Replace** with new `CommandMicControlsComponent` (`command-mic-controls.component.ts`). Meter markup moves as is. Mute, Stop and Interrupt speech leave this component. Delete the HUD (no V2 copy) |
| Pause/Resume, Skip, Mute, speaker wave, voice state text | Mute + "Interrupt speech" + speaker meter in the HUD | **New** `CommandVoiceOutputControlsComponent` |
| Draft composer (typed + spoken, live head/foot, pending and failed clips) | `<form>` + `<input>` in `command-session-controls.component.ts` | **New** `CommandDraftComposerComponent` (textarea via `ptahTextarea` if its auto-grow fits, else the existing input styling); owns the draft signal and `clearDraft(sent)` |
| Status, Start new, Stop work + confirm | Status/Start new in `command-session-controls.component.ts`; Stop in HUD | `CommandSessionControlsComponent` keeps Status and Start new, gains Stop work + `ptah-inline-confirm`; its input moves to the composer |
| Status line | `session-support` paragraph in session controls | Dock-level status line (mic status left, session right); polite/assertive regions |
| Held caption | `command-caption-strip.component.ts` | Same component; new caption role `held` (muted text + "Held" badge); announcer suppression while the mic is open |
| Store | `voiceState: CommandVoiceState`, `muted` | `micMode`, `micState: CommandMicState`, `voiceOutputState: CommandVoiceOutputState`, `draft` (segments with clip slots, `pendingClips`, `failedClip`, `narrationGeneration`), `sendError` (`failed` / `question` / `approval` / null). `thinking` moves to the existing turn status (`command-center-turn-status.ts`). `muted` now means Ptah voice muted; mic release is the mic state. **`voiceState` stays** as a read-only `computed()` derived from `micState`, `voiceOutputState` and turn status (capturing → `listening`, `speaking` → `speaking`, turn running with no audio → `thinking`, else `idle`), because `ptah-command-scene` binds `[voiceState]="page.store.voiceState()"` (`command-center-page.component.html:96, 169`) for its orb animation (`command-scene-renderer.spec.ts:187-296`); `CommandSceneComponent` is unchanged |
| Submit path | `CommandCenterPageComponent.submitCommand` → `page.sendCommand` (no pending-input check); voice loop `sendTranscript` with its own guard (`command-voice-loop.ts:462-481`) | One controller method `submitDraft(text, source)` (§1.5) with the pending-input guard, used by every dock send; returns `sent` / `answered` / `empty` / `refused` / `failed`. The voice loop's per-clip guard and `sendTranscript` call move into it |
| Voice loop | `command-voice-loop.ts`: always-open VAD, barge-in cut, single queued clip | Mode-aware capture; clip queue with capture-sequence slots and a `narrationGeneration` guard on every transcribe response; capture guard for `silent` → `held`; hold/resume playback at sentence marks (`playbackMarks`); stale invalidation from `held` and `paused`; end-phrase detection; no `sendTranscript` per clip in any mode (hands-free VAD end calls `submitDraft`) |
| Toasts | `CommandToast` in the store | Reused; add an optional `undo` action kind |

## Decisions

| # | Decision | Options considered | Evidence | Reversible |
|---|---|---|---|---|
| DS1 | One draft composer that expands in place while narrating, instead of a separate draft panel | (a) expand the existing text input; (b) separate panel above the dock | Brief asks for an editable draft that can be edited before sending; the text input already holds a draft (`session-controls` `draft` signal). One draft avoids two sources of truth | yes |
| DS2 | Narrate turns into Done on the same button; Cancel appears next to it | separate Done in the composer foot; both | Focus stays put; one primary action per surface (PROTOTYPING rule 4) | yes |
| DS3 | Mute in the dock now mutes Ptah's voice, not the mic | keep mic mute | Brief puts Mute in the voice output group; in tap and PTT modes the mic is closed when idle, so a mic mute is redundant; hands-free has Pause listening | yes |
| DS4 | Mic opens only while capturing (tap, PTT); always open only in hands-free | keep always-open mic | Tap-to-narrate default (user decision D2); privacy indicator and mic lock are held only when needed | yes |
| DS5 | Held speech resumes from the start of the interrupted sentence | resume mid-word; restart reply | User decision D3 "resume where it stopped"; sentence marks exist in the loop (`playbackMarks`); mid-word resume is hard to follow | yes |
| DS6 | Stop work: far end, own divider, ghost danger, inline confirm, no shortcut | modal dialog; hold-to-confirm | `ptah-inline-confirm` is the project pattern for destructive inline actions (used in five settings panels); focuses the safe choice first | yes |
| DS7 | Cancel discards with a 6 s Undo toast | confirm dialog; no undo | Brief: "Cancel discards"; Undo protects a long narration from an accidental Esc without adding a dialog | yes |
| DS8 | Space-hold PTT only when focus is not on a control; Ctrl/Cmd+Shift+Space works everywhere | Space anywhere | Buttons and overlay node labels use Space (`command-overlay.component.ts:100`); typing a space in the draft must not open the mic | yes |
| DS9 | Voice shortcuts Ctrl/Cmd+Shift+. / S / M, page-scoped | Alt+letters; arrows | Alt opens menus on Windows; Ctrl+Shift+Arrow selects words; no overlap with `keyboard-shortcuts.service.ts` or the Electron menu | yes |
| DS10 | Light-theme orange ink = `state-ink-need`; `warning` only as a fill | keep `text-warning` | Measured 2.20:1 for light `warning` on base-200 (fails 1.4.11); `state-need` measures 5.21:1 | yes |
| DS11 | Polite announcements suppressed while the mic is open | announce everything | A screen reader speaking through speakers would be transcribed into the draft | yes |
| DS12 | Prototype light theme = `anubis-light` (warm cream), dark = `ptah-glass` | `ptah-glass-light` (lavender) | Brief describes a light parchment theme with orange accent; the components use theme tokens only, so both light themes work | yes |
| DS14 | Dock layout breakpoints read the dock's own width through a named container on the `command-dock` host | page `:host` container; JS ResizeObserver | The rail shares the row (`command-center-page.component.css:1-5`); measured fit at 800 / 950px dock widths in the prototype | yes |
| DS15 | One `submitDraft` path with the pending-input guard for every dock send | keep `commandSubmit` for typed text and the guard only in the voice loop | R-P1b-8 applies to "a meaningful draft", typed or spoken; the voice loop's guard already exists to reuse | yes |
| DS16 | Keep `voiceState` as a derived signal instead of changing the 3D scene | update `CommandSceneComponent` to the split signals | Smaller change; scene and its specs stay untouched | yes |
| DS17 | "Queued as a follow-up" copy only when the sender reports a queued result | always say "Sent" | `coordinator.send` returns only a boolean today (`session-coordinator.ts:308-352`); no invented state | yes |
| DS13 | End phrases "that's all" and "send it", last words of a clip only, tap mode only | longer list; anywhere in the clip | Brief names "that's all"; restricting to clip end avoids false sends | yes |

## Open questions

1. **Hands-free end-of-turn silence.** Today 700 ms (`vad.ts:28`) splits thinking pauses. Keep
   700 ms for hands-free, or raise it (for example 1.2 s) now that tap mode covers long
   requests? Recommendation: 1.2 s, as a setting later.
2. **Held reply after a follow-up.** When the user sends a follow-up that changes the topic,
   should the held reply still resume? Recommendation: resume (user decision D3), with Skip
   one click away; P3's stale-speech invalidation can drop it when the turn is superseded.
3. **Warm mic.** Acquiring the mic on each Narrate adds ~100–300 ms and can clip the first
   word. Keep the stream open for 30 s after Done (OS mic indicator stays on), or pre-roll
   from a short ring buffer? Recommendation: 1 s pre-roll buffer while acquiring; no warm stream.
4. **Spoken cancel.** Add "cancel that" as a spoken Cancel? Recommendation: not in P1b
   (false-positive risk); revisit with the P2 intake classifier.
5. **Ctrl+Shift+Space and IMEs.** Some Chinese input methods use Ctrl+Shift+Space or
   Ctrl+Space. Make the narrate shortcut configurable in Voice settings? Recommendation: yes,
   in a later settings pass.

## Revision log

Round 1, answering `design-spec-review.md` (verdict REVISE).

| Finding | Severity | What changed |
|---|---|---|
| 1 | Serious | New §1.5 `submitDraft`: one submit path for every dock send, with the pending-input guard in order (blank → supported question via `answerOrdinaryQuestion` → unsupported question / approval refused with no chat send and no approval decision → `sendCommand`). §1.1 gains the refusal row, §1.3 drops plain `commandSubmit`, §2.9 adds the refusal rows and the "Answers Ptah's question" badge, §6 adds the Submit path row. Prototype: "Approval pending" and "Question pending" states. |
| 2 | Serious | §1.1 adds the sending-failed exit (back to `idle` / `hands-free-listening`, draft kept and editable, Done/Send re-enabled, held speech released, assertive announcement + toast). §2.4 adds an exit table covering all five outcomes; §2.9 adds the Retry send row. Prototype: "Send failed" state with Retry send. |
| 3 | Serious | §1.2 adds a capture guard and routes `silent` / post-Skip / post-Unmute audio to `held` while capturing; `held` resumes on any exit from capture or `sending`; stale invalidation added from `paused`. §1.3 matrix gains the `silent` column and splits hands-free rows by speech / `pendingClips`. §1.1 hands-free VAD end fires on `pendingClips > 0`; empty/noise drafts return to `hands-free-listening` with zero sends; §1.4 notes a phrase-only draft sends nothing. |
| 4 | Serious | §2 container moved from the page `:host` to a named `command-dock` container on the dock host; breakpoints now > 1120 / 721–1120 / ≤ 720px of dock width; two-row columns `minmax(0, max-content) minmax(min-content, 1fr)`; inline confirm always wraps (no `nowrap`). Prototype CSS updated the same way, with new 950px and 800px dock-width presets; checked with no overflow across 16 states × 5 widths × 2 themes; screenshots `dark-stop-confirm-dock800.png`, `light-narrating-dock950.png`, `light-send-failed-dock800.png`. Mode menu kept inside the dock at ≤ 720px. |
| 5 | Moderate | §2.8 targets `ptah-native-dropdown` + `ptah-native-option` (listbox), specifies ArrowUp/Down/Home/End, Enter/Space, Esc, Tab and backdrop dismissal; §3, §4 and sources updated. |
| 6 | Moderate | Dividers use `var(--glass-divider, var(--ptah-border-color))`; focus ring uses `var(--glass-focus, var(--ptah-focus-ring-color))`; `anubis-light` ring recorded as `--ptah-gold-strong` (5.24:1, cited from `styles.css:1079`). |
| 7 | Moderate | §1.1 adds clip slots keyed by capture sequence (out-of-order fills, edits never overwritten) and a `narrationGeneration` counter bumped by Cancel, Exit and mode change, dropping late transcripts. |
| 8 | Moderate | §2.7 moves focus to Status before the confirm is destroyed and links the detail with `aria-describedby`; §3 limits background Enter to the host or dock element, excludes `[tabindex]` regions and ignores `isComposing` / keyCode 229; §4 adds hands-free start/pause, answer, queued, send-failed and refusal announcements. |
| 9 | Moderate | §6 keeps `voiceState` as a derived `computed()` so `ptah-command-scene` is unchanged (DS16). |
| 10 | Minor | §1.5 defines acceptance as `coordinator.send` resolving `true`, clears the draft once on that resolution, and shows "Queued as a follow-up" only when the sender reports a queued result (DS17). |

Not changed: the ten lane-introduced constraints listed in the review stay as proposed and
remain for the Gate 1.7 reviewer. `prototype/README.md` was outside this round's write scope; its
width list predates the new 950 / 800px presets.
