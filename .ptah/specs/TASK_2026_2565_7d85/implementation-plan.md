# Implementation plan — Live voice for normal chat sessions

Task: TASK_2026_2565_7d85. Branch: `feat/chat-live-voice`.
Read `task-description.md` for the acceptance criteria and `design-spec.md` for the design.
Implementation was released on 2026-12-22.

Revision 2 after the independent review (`document-review.md`): B1 is split into a refactor and a
move, the visual check runs per template batch, and the user-facing toggle is flag-gated until the
safety work lands.

Revision 3 after three product inputs: B3 builds the **voice-first stage** rather than a thin bar,
B5 adopts **PR #1953's** hiding mechanism and adds the `stop` turn, and the two settled product
answers removed G2's questions.

Revision 4 (2026-12-22) rechecks B1a, B1b and B2 against `main` after #1961 (reply coalescing) and
#1972 (thinking pause). The corrections are in place below and in design-spec §1.4, §2.3, §2.4 and
§9. The line numbers of B3 to B7 are rechecked when each batch starts.

Delivery: the batches land as separate commits on `feat/chat-live-voice`, in one pull request
against `main`, instead of one pull request each. Where a batch says "One PR", read "one commit".

## 0. Gate before any code

| Gate | Condition |
|---|---|
| G1 | `feat/voice-reply-coalescing` (TASK_2026_2553_03d0) **PR 1** is merged to `main` — **met**: #1961 merged on 2026-12-21 and #1972 on 2026-12-22. No open PR touches the voice folder. The local branch `feat/voice-reply-join-window` still changes `command-voice-loop.ts`; it is unpublished and has had no commit since 2026-12-20, so it does not block. A later merge of it must be redone on the moved file. |
| G2 | ~~Open questions~~ **Answered** — `task-description.md` §7 records the three product decisions, so nothing is pending here. |
| G3 | Local `main` is current and this worktree is rebased on it. |

Per CLAUDE.md, every batch:

- inner loop after each batch of edits: `npm run verify -- --related -p <projects>`, then
  `npm run verify -- -t lint,typecheck -p <projects>`;
- `npm run verify -- -t typecheck-templates -p ptah-extension-webview` whenever it changed a
  renderer template (B3, B4, B6, B7);
- **the scoped Electron visual check, both themes, in every batch that changes a renderer template**
  (B3, B4, B6, B7) — review finding 12; CLAUDE.md requires it before reporting any such PR ready,
  not once at the end;
- never a workspace-wide check and never `serve`, `dev`, `e2e` or `package`;
- push, then read CI with `gh pr checks` / `gh run view --log-failed` as the full gate.

CLI lanes run focused checks only
(`npx jest --config <project>/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
`npx tsc --noEmit --project <tsconfig>`, `npx eslint <files>`) and never commit, push or open a PR.

---

## B1a — Parameterise the engine onto a surface port

One PR. **This batch contains real logic edits** (review finding 1); the earlier
"move only" framing was false against the code.

In `libs/frontend/command-center`, author `VoiceSurfacePort` and `VoiceSurfaceState`
(design-spec §1.4) by enumerating all **100** `this.store.*` uses plus the two coordinator calls,
`startVoice()` and `stopVoiceLocally()`. Change the constructor from four
parameters to `(port, rpc)`. Add the `beforeOpenCapture()` / `isStillOwner()` call sites of
design-spec §2.3 — including at the existing `await this.providersReady()` seam
in `openCapture`, which is the only point before microphone access. Add a thin
`commandCenterVoiceSurface` adapter function implementing the port over `CommandCenterStore` and
`CommandCenterSessionCoordinator`; neither of those classes changes.

Bounded diff, enforced at review: constructor signature, `this.store.x` → `this.port.state.x`,
`this.options.x` → `this.port.x`, the two coordinator calls → `this.port.holdSends()` /
`releaseSends()`, and the new hook call sites. **No
control-flow statement changes** — every `if`, loop, `await` and `return` stays byte-identical
apart from the receiver rename.

Tests: `command-voice-loop.spec.ts` (60 kB) has its construction rewired (`:11,68` build a
`CommandCenterStore` today) and its **assertions left untouched**; a changed assertion is a review
rejection. Same for `command-center-voice.service.spec.ts` and `voice-turn-loop.spec.ts`. New:
`beforeOpenCapture` resolves before any `getUserMedia`; a lost claim opens no microphone and
changes no state; `isStillOwner` is re-checked after every await and on every reopen in tap and
push-to-talk modes.

Verify: `npm run verify -- --related -p command-center` then `-t lint,typecheck -p command-center`.

---

## B1b — Extract `@ptah-extension/live-voice`

One PR, straight after B1a. Now a true move.

Create `libs/frontend/live-voice` with `project.json` tags
`["scope:webview", "type:feature", "platform:angular"]`, the `tsconfig.base.json` path, a
`jest.config.ts`, an `eslint.config.mjs` and `src/index.ts`. `git mv` so history follows, changing
only import paths and the renames in design-spec §1.2:

- `src/lib/engine/`: `pcm-capture`, `vad`, `tts-playback-queue`, `sentence-chunker`, `spoken-text`,
  `open-clause`, `speech-echo`, `submit-window`, `transcript-noise`,
  `voice-session-loop.ts` (from `command-voice-loop.ts`), `voice-surface.port.ts`, each with its
  spec.
- `src/lib/model/`: `narration-draft.ts`.
- `src/lib/state/`: `orb-state.ts`, `voice-state.types.ts`, **`voice-provider-summary.ts`** (it
  must move, or `live-voice` would import `command-center` — `command-voice-loop.ts:8`,`:659`,`:666`),
  and the three functions cut out of `command-dock.component.ts` (`dockAlertOf` `:355`,
  `resolveDockKeydown` `:416`, `isBackgroundSpace` `:451`).
- `src/lib/ui/`: `voice-orb`, `voice-mic-controls`, `voice-output-controls`, `voice-caption-strip`,
  `voice-draft-composer`.

`command-center.store.ts` re-exports the moved types under their old names, so no Command Center
call site changes.

Tests: every moved spec runs **unmodified except for import paths**. New: a boundary test asserting
`live-voice` imports none of `chat`, `chat-ui`, `command-center`, `canvas`.

Verify: `npm run verify -- --related -p live-voice,command-center` then `-t lint,typecheck` on both.

Risk: a large diff. Mitigation: it is a move — `git diff -M --stat` and `git log --follow` make it
reviewable, and a logic diff is a rejection, not a judgement call.

---

## B2 — One voice owner in `chat-state`

One PR. Command Center user-visible behaviour unchanged; it becomes the first client.

Rename `command-center-voice-session.service.ts` → `voice-owner.service.ts` and widen it to the API
of design-spec §2.2: keyed `VoicePresence` (`ownerTabId`, `surface`), `VoiceOwner`, `VoiceControls`
with `release(reason)`, `ClaimRefusal`, token-guarded mutators, and the ordered claim and release of
§2.3–2.4 **including the 1.5 s release timeout, the `try/finally` and the force-revoke**. Keep it
dependency-free — `chat-state` is `type:data-access`.

Then: `CommandCenterVoiceService` claims and releases through it (replacing `activate`/`deactivate`
at `:127`,`:572` and the `publishPresence` effect at `:236`), wiring its `beforeOpenCapture` to
`claim()`; `chat-attention-source.service.ts:458` reads `owner()?.tabId`;
`command-center-voice-indicator.component.ts` reads the keyed presence.
`CommandCenterSendLockService` and `registerVisibleTab` are **not** touched.

Tests: single owner; idempotent re-claim; each `ClaimRefusal`; token-guarded mutators no-op when
stale; a claim during a handover queues; **release rejects**, **release hangs → force-revoke at
1.5 s**, **double release**, **claim-then-immediate-preempt with a pending `getUserMedia` stream**;
a force-revoked token never reports as owner again; release detaches the reply stream and chunker,
clears armed turns and bumps the epoch, so no sentence arrives after a mid-stream preemption (the
loop speaks from the terminal pulse, so this means: a pulse that lands after the release speaks
nothing); a preempted draft stays editable, which `exit()` does not do today (it resets the draft);
notification-sound suppression still holds for a chat owner (review finding 22); nothing written to
`localStorage` or the tab envelope. Existing `command-center-voice.service.spec.ts` and
`command-center-page.controller.spec.ts` stay green.

Verify: `npm run verify -- --related -p chat-state,command-center,live-voice,chat` then
`-t lint,typecheck` on the same four (review finding 23 added `live-voice`).

---

## B3 — Chat voice surface and the voice-first stage, behind a flag

One PR. Depends on B1b and B2. **The toggle ships disabled behind a flag** and is enabled in B7
(review finding 11), so `main` never carries a window in which the microphone is reachable without
mute, failure handling and the privacy gate.

In `libs/frontend/chat`: a root-scoped **`ChatVoiceRegistry`** holding at most one
`VoiceSessionLoop` plus its `ChatVoiceSurface` adapter, keyed by owning tab id, disposing on
release, tab close and `pagehide` (design-spec §2.6 — it must not be component-scoped, or a tab
switch would stop the speech). The composer binds by tab id; it never constructs the loop. Tab
resolution uses the composer's real idiom, `this._sessionContext?.() ?? this.tabManager.activeTabId()`,
because the main chat panel provides no `SESSION_CONTEXT`.

Session header: the toggle of design-spec §3.3, four states, `aria-pressed`, Electron-only,
refused with `send-locked` while the Command Center holds the session's send lock. End voice sits
beside it.

Composer: `voiceMode()` plus `[attr.data-composer-layout]="voiceMode() ? 'voice-first' : null"`,
and the **voice stage** of design-spec §3.4 in place of the textarea's position — caption line
(`ptah-voice-caption-strip`, rendered only while speaking), centred orb (`size="md"`, 72 px), one
`role="status"` word-and-detail region, the speech-control group and the typing toggle — with the
textarea below it as the live transcript, the toolbar unchanged beneath that, and the
`dockAlertOf` alert row in `ptah-alert`. The sr-only announcer keeps its debounce.
`ptah-composer-voice-button` is **removed from this template only**; the toolbar comment at
`:362-363` is updated. `voice-orb` gains its `size` input (`sm` / `md` / `lg`, default `lg`), so
the Command Center is untouched. Chat is **tap mode only**; no mode control. Draft reconciliation
per design-spec §3.7, including send-during-transcribing through `SubmitWindow`.

Tests: toggle states and Electron-only rendering; **with voice on the card carries
`data-composer-layout="voice-first"` and renders the orb, caption line, status region and speech
controls while keeping the full toolbar; with voice off neither the attribute nor the stage
exists** (AC-14, AC-14a); the caption line renders only while speaking and its visual layer is
`aria-hidden`; a chat claim evicts a Command Center owner and the reverse; the stage renders only
for the owning tab (two `SESSION_CONTEXT` injectors for the split-view case); **speech continues
across a tab switch** and the registry keeps one loop; every rule of §3.7 including a restored
slot-less draft; a send never races a pending transcription; the mic button is absent from the main
composer and **present** in the lane and sub-agent-lane composers (AC-R2);
`chat-input.component.spec.ts`, `chat-input.command-center-lock.spec.ts` and
`chat-input.streaming-fold.spec.ts` pass with only the `chat-voice-btn` assertions removed.

Help-text sweep (product decision 5, AC-29, design-spec §6.3), in this same PR because it is the
PR that removes the button: reword `apps/ptah-docs/src/content/docs/settings/search-and-voice.md:19`
so it names the voice input of a chat session and the Command Center instead of "the chat
microphone"; retarget or replace `chat-input.streaming-fold.spec.ts:573-585` ("puts the Dictate
transcript into the draft"); leave the `Dictate` / `Stop recording` labels and
`composer-voice-button.component.spec.ts` alone, since the component still serves the lane
composers. No shortcut, accelerator or palette entry named the button, so none changes here. As the
batch's last step re-run the six greps of §6.3 (`Dictate`, `dictate`, `dictation`, `chat-voice-btn`,
`Stop recording`, `microphone`) over `apps/`, `docs/` and `libs/`; a hit outside the §6.3 table
blocks the PR.

Verify: `--related -p chat,live-voice`; `-t lint,typecheck -p chat,live-voice`;
`-t typecheck-templates -p ptah-extension-webview`; **scoped visual check, both themes**. The docs
app is content-only here, so no docs build is run.

**As built (2026-12-22):** the "As built in B3" note in design-spec §3.3 lists the differences: the
toggle is in the composer's top strip, the pressed toggle ends voice, and the auto-expand and the
remembered mute of B4 are already in place.

---

## B4 — Speech controls, persistent mute, the fold, shortcuts

One PR. Touches `chat-input.component.ts` again, so it follows B3 rather than running beside it.

Wire `ptah-voice-output-controls` in the stage with the **always-visible, `aria-pressed` mute
toggle** — the product-mandated dictation-without-spoken-replies control (AC-28, design-spec §4.10,
§6.1); keep the mute flag across claims for the app run (today `exit()` un-mutes); carry the voice
state into `ptah-composer-compact-bar` with a 24 px orb (`size="sm"`) and Pause; **auto-expand the
fold on dictation or a voice send**, and render exactly one live region (design-spec §3.6); bind
`Ctrl/Cmd+Shift+Space`, `+.`, `+S`, `+M` and `Escape` through the relocated `resolveDockKeydown`,
with **no bare-`Space` push-to-talk**.

Tests: Pause stops speech without closing the mic or ending voice (AC-6); Stop and Pause never share
a target and are both reachable while streaming; **the mute control is visible in every state,
reports `aria-pressed`, keeps the microphone open, and survives a claim handover within one app
run** while resetting on a fresh service (AC-28); the muted state shows no caption line; dictation
while folded auto-expands and the draft is visible; exactly one `role="status"` region in both fold
states; each shortcut fires and is advertised by `aria-keyshortcuts`; `Escape` cancels without
sending; the 400 px and 639 px stage rules shrink the orb and drop the detail without wrapping.

Verify: as B3, including the visual check.

---

## B5 — Reply narration

One PR. Depends on B2. Mostly file-disjoint from B3/B4 (`message-sender.service.ts`,
`command-center-persona.ts`, transcript specs) — but **not fully**: the blockless-reply notice
renders in the voice stage, so that one piece lands in B4's files and is sequenced after it (review
finding 26).

**Read PR #1953 (`fix/handoff-predecessor-id`) before starting**, specifically
`session-handoff.service.ts:1072` (`displayPrompt: request.prompt`) and `:1137-1168` (the
`defuse` helper and the appended block). That is the mechanism this batch reuses.

Author the **chat variant** of the spoken format in `command-center-persona.ts` with the text given
verbatim in design-spec §5.3 — the Command Center's hard constraints kept, its manager framing
dropped, "exactly one block per turn, in the first text segment" added — plus the `reminder` and
`stop` lines. Keep `COMMAND_CENTER_SPOKEN_FORMAT` unchanged for the Command Center.

Add `withSpokenFormat(prompt, phase)` beside `withCommandCenterStatus` (`:1151-1162`) with the
same `<system-reminder>` wrapper and the same literal-tag defusing. Apply it in `chat:start`
(`:886-912`), `runContinueConversation` (`:1335-1351`) and `submitQueuedFollowUp`
(`:1084-1099`) — and **apply the clean-text split**: the optimistic message and the persisted
`rawContent` (`:874`, `:1321`) are written from the clean prompt while only the RPC payload carries
the augmented string. One value, two destinations; no new field on the message type.

Gating per design-spec §5.2: stamped **at dequeue**, not at queue time; **excluded** for
system-originated sends (the budget advisory, `follow-up-queue.service.ts:598`); **not** sent while
muted; phase **derived from the retained transcript**, not a counter, so queue re-submission
(`:1383`) and rewind are both handled; and a single `phase: 'stop'` turn on the first send after
live voice goes off. Cite the exact `compaction-lifecycle.service.ts` member the `full` reset
subscribes to.

Tests: appended only while this tab owns voice and is unmuted; absent for a non-voice session
(AC-10); stamped at dequeue, so a message queued with voice on and delivered after a handover
carries nothing; system-originated sends excluded; queue re-submission does not double-count;
`full` restored after a rewind that removed it and after a compaction.

**Hiding, one test per surface (AC-10a):** the persisted `rawContent` is the clean prompt, so the
block is absent from the live bubble, **after a reload**, from tab titles and session names, from
message previews and summaries, and from a queued entry's preview; a user-written lookalike tag
survives while the real block is stripped; a literal `</system-reminder>` in the user's own text
cannot truncate the block early.

**Stop, per AC-10b:** the first send after voice goes off carries `phase: 'stop'` exactly once;
nothing after that; a straggler block written later is still hidden.

Also: **one adapter-level test per runtime** that the trailing block reaches the prompt payload
intact (`claude-sdk`, `codex-app-server`, ACP, Ptah CLI); a reply with a block renders, copies,
summarises and recaps without it; a blockless reply speaks `toSpokenText(text,'reply')` as the
**supported fallback** and three in a row show the notice; the coalescing durable-write path of
design-spec §9.

Verify: `--related -p chat,chat-state,shared` then `-t lint,typecheck` on the same.

---

## B6 — Session indicators

One PR. File-disjoint from B3–B5 (`chat-ui` sidebar tab, `canvas` pane header, the titlebar chip).

The per-session voice icon of design-spec §4.13 on `SidebarTabComponent` and the canvas pane header,
visually distinct from the streaming dot, with an accessible name; the titlebar chip names the
owning session and acts on either surface.

Tests: the icon appears only on the owning session and clears on handover; it renders beside, not
instead of, the streaming indicator; accessible names for speaking and listening; the chip's stop
and mute act on a chat owner as well as a Command Center one (AC-8); speech continues across a tab
switch and the icon stays put (AC-9).

Verify: `--related -p chat-ui,canvas,chat`; `-t lint,typecheck`;
`-t typecheck-templates -p ptah-extension-webview`; **scoped visual check, both themes**.

---

## B7 — Failure, privacy, access, layout, themes; then enable the flag

One PR. The closing pass, and the batch that turns the feature on.

Wire every failure variant of design-spec §7 through `dockAlertOf`; implement the **privacy gate**
of §8 — a confirm step before the first `getUserMedia` of the app run on a cloud STT provider, with
copy that resolves all four local/cloud combinations, remembered for the run and not persisted;
gate the lane and sub-agent-lane buttons on `voiceOwner.owner()` (§6.2); complete the container
rules of §3.7 and the reduced-motion rules; sweep accessible names, focus return and the announcer
debounce. **Then remove the B3 flag.**

Tests: each failure variant renders its state, action and retained draft; synthesis failure keeps
voice on and degrades to text; no provider configured never opens the microphone; the cloud gate
blocks `getUserMedia` until confirmed and asks once per app run; all four configuration cases
produce the right copy; `local` makes no network call; the lane buttons are disabled while voice is
held and normal otherwise; 400 px, 639 px and a stacked split show no wrap off-screen; reduced
motion removes the animations.

**Mandatory Electron visual check** under the verify lock, scenarios for the changed surface only:
`node scripts/verify.mjs --exec --task voice-visual -- <scenario command>`. Capture the eight
`orbStateOf` states (design-spec §4.2–4.9), muted (§4.10) and the two composer scenarios (§4.11,
§4.12) in `ptah-glass` and `anubis-light`, **and one chat-stage / Command-Center-dock pair** so the
"very similar" requirement (B7, AC-14a) can be judged against the dock rather than asserted. Curated before-and-after images in a PR comment; PNGs under
`.ptah/specs/**` stay git-ignored and are never force-added. Never the full e2e suite.

Verify: `--related -p chat,live-voice,chat-ui`; `-t lint,typecheck`;
`-t typecheck-templates -p ptah-extension-webview`; visual check.

---

## Sequencing

```
G1 ─► B1a ─► B1b ─► B2 ─┬─► B3 ─► B4 ─┬─► B5(notice) ─┐
                        ├─► B5(core) ──┘               ├─► B7 (enables the flag)
                        └─► B6 ────────────────────────┘
```

B1a → B1b → B2 are strictly serial. B3 → B4 are serial (both edit `chat-input.component.ts`).
B5's core and B6 are file-disjoint from them and from each other and may run as parallel lanes once
B2 has landed; B5's voice-bar notice waits for B4. B7 closes and flips the flag. Per CLAUDE.md,
never start a check on a project while a lane is editing that project's files.

## Risks

| Risk | Mitigation |
|---|---|
| B1a's refactor silently changes loop behaviour | Bounded diff (receiver rename only, no control-flow change) and unchanged spec assertions; a changed assertion is a rejection |
| B1b's diff is large enough to hide a logic change | It is a move: `git diff -M`, moved specs unmodified |
| The claim hook regresses Command Center capture | B1a tests it directly; a lost claim must open no microphone and change no state |
| The stage does not read as "very similar" to the dock | B7's visual check captures a chat/dock pair side by side for a human judgement, not a self-assessment |
| The instruction leaks into a bubble or a title | B5 has one hiding test per surface, including after a reload, which is the surface a strip-only design fails |
| A release hangs and wedges live voice | 1.5 s timeout and force-revoke, tested |
| Coalescing merges late | B1a is the only blocked batch; nothing starts until the feature is released anyway |
| A model ignores the instruction | §5.5 fallback is the **decided** behaviour: read the written reply, notice after three. Compliance is unverified, but non-compliance is not a blocker |
| Per-turn token cost | Measured: 130 / 33 / 22 input tokens by phase, skipped entirely while muted (design-spec §5.3) |
| Losing text-only dictation | Settled: a visible mute control inside the voice input, remembered for the app run, no instruction while muted (AC-28) |
| Microphone reachable before the safety work | B3 ships behind a flag; B7 enables it |

## Rollback

Each batch is its own PR and reverts independently. The feature is user-invisible until B7 flips the
flag, so reverting B7 alone disables it while leaving the refactor and the owner in place.
