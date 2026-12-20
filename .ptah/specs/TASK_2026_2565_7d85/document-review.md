# Independent document review — disposition

Reviewer verdict: **REVISE**, 28 findings. Every Blocking and Serious finding was re-verified
against the source line by line before being accepted; the verification results are below. The
documents were then corrected.

## Verification of the Blocking findings

| # | Claim | Verified? | Evidence |
|---|---|---|---|
| 1 | B1 "move only, zero statement changes" is impossible | **True** | `command-voice-loop.ts:184-189` — the constructor takes `store: CommandCenterStore`, `coordinator: CommandCenterSessionCoordinator`, `rpc`, `options` as four separate parameters. `grep -c 'this\.store\.'` = **89**. `:8` imports `summarizeVoiceProviders` from `../model/voice-provider-summary`, which §1.3 left in `command-center` — the move as written would make `voice` import `command-center` and break its own boundary test. `VoiceLoopOptions:43-70` is callbacks only, so it cannot be "renamed" into the port. |
| 2 | Ownership would be claimed after the microphone is already open | **True** | `openCapture` calls `getUserMedia` (`:569-575`) and `await capture.start()` (`:583`) **before** `setVoiceActive(true)` (`:625`) and `options.onCaptureOpened?.()` (`:643`), which is where `voiceSessions.activate` runs today (`command-center-voice.service.ts:127`). An async claim cannot run from that synchronous callback. Useful detail the reviewer did not note: `openCapture` already opens with `await this.providersReady()` (`:560`, an RPC) **before** any microphone access — that is the natural insertion point for a pre-open claim hook. |
| 3 | Release failure and hang are unspecified | **True** | No `finally`, no timeout and no `null` contract existed in §2.3. Accepted in full. |
| 4 | Eviction does not stop a still-streaming reply | **True** | `skipAll` (`tts-playback-queue.ts:185-191`) invalidates only groups already pending or active. The chunker, the reply-stream subscription and the armed-turn bookkeeping are outside the queue, so a sentence can still arrive after the skip. |

## Verification of selected Serious and Moderate findings

| # | Claim | Verified? | Evidence |
|---|---|---|---|
| 5 | The main chat panel has no `SESSION_CONTEXT`; "never `activeTabId()`" is wrong | **True** | The composer's own idiom is `this._sessionContext?.() ?? this.tabManager.activeTabId()`, repeated at ~14 sites. A component-scoped loop would also be destroyed on a tab switch, breaking B4/AC-9. |
| 9 | The instruction wrapper was never stated | **True** | `withCommandCenterStatus` (`message-sender.service.ts:1151-1162`) wraps in `<system-reminder>`, defuses literal tags with `.replace(/<(\/?)system-reminder>/gi, '<$1system_reminder>')`, and the bubble strips exactly that tag (`organisms/message-bubble.component.ts:476-487`). The design said "sibling" without mandating the wrapper. |
| 15 | The §1.1 legality argument is partly wrong | **True** | `pcm-capture.ts` imports no `@ptah-extension/*` module at all. `vad.ts:1-4` imports `DEFAULT_COMMAND_ENDPOINT_MS` and `clampCommandEndpointMs` from core — not `ClockService`. A legal `voice-types` (`type:util`) + `voice-ui` (`type:ui`) split therefore does exist for the presentational parts. One feature library remains the right call, but for coupling and simplicity reasons, not legality. |
| 16 | The state mockups do not match the real state set | **True** | `orbStateOf` produces eight states — `error, setup, needs, listening, transcribing, speaking, working, idle` — with first-match precedence documented at `command-orb-state.ts:128-131`, and listening/transcribing deliberately ranked **above** `needs`. `working` and `needs` had no mockup, and the mockup copy ("Speak, then pause") is not a string the code emits. |
| 17 | §4.6 contradicts itself | **True** | The prose promised an always-visible mute toggle; the mockup showed the group hidden. A genuine self-contradiction. |
| 21 | Wrong citation for `SESSION_CONTEXT` in canvas | **True** | `canvas-detail-transcript.component.ts:57-59` is signal inputs. Corrected. |

Findings the reviewer itself confirmed as sound and which therefore needed no change: the §5.1
runtime table, the `stripSpokenBlock` caller list, the `tts-playback-queue` line numbers, the
coalescing diff stat, the B3→B4 / B5 ∥ B6 / B7 sequencing, and the absence of private data.

## Disposition

| # | Severity | Disposition |
|---|---|---|
| 1 | Blocking | **Fixed.** B1 split into **B1a** (a real port refactor, with logic edits, Command Center specs rewired and kept green) and **B1b** (the file move). `summarizeVoiceProviders` moves into the library — it is pure and shaped by the state types that also move. "Zero statement changes" replaced by a reviewable invariant limited to B1b. design-spec §1.4 and §9 corrected; §9's "wholesale" wording removed. |
| 2 | Blocking | **Fixed.** design-spec §2.3 now specifies `beforeOpenCapture(): Promise<boolean>` at the existing `providersReady()` await, before any microphone access, with a cancel path when the claim loses and an `isOwner(token)` re-check after every await and on every reopen. Stated plainly as a Command Center logic change with its own tests, in B2. |
| 3 | Blocking | **Fixed.** Release timeout (1.5 s) with force-revoke, `try/finally`, explicit `claim()` → `null` cases, idempotent double release, and the claim-then-immediate-preempt case with its pending `getUserMedia` stream. Tests added. |
| 4 | Blocking | **Fixed.** Release now also detaches the reply-stream subscription and the chunker, clears armed turns and bumps the capture epoch. The "never two speakers" test is extended to a mid-stream reply. |
| 5 | Serious | **Fixed.** A root-scoped `ChatVoiceRegistry` keyed by tab id owns the loops, so speech survives a tab switch. The false "never `activeTabId()`" claim is replaced by the composer's real fallback idiom. |
| 6 | Serious | **Fixed.** New design-spec §3.6 gives the draft reconciliation rules and names the loop's `SubmitWindow` as the send path during transcription. |
| 7 | Serious | **Fixed.** Chat is **tap mode only** in v1, with no mode control, and the mockup copy is replaced by the real `orbStateOf` strings. |
| 8 | Serious | **Fixed.** Phase is derived from the retained transcript, not a counter; the instruction is stamped at dequeue, not at queue time; system-originated sends (the budget advisory) are excluded; rewind and queue re-submission are covered. |
| 9 | Serious | **Fixed.** `<system-reminder>` mandated, with the same tag defusing, and a history-reload test. |
| 10 | Serious | **Fixed.** A chat variant of the spoken format, explicitly one block per turn. Compliance marked unverified and added to the open questions. |
| 11 | Serious | **Fixed.** The toggle is flag-gated until the safety batch lands, so `main` carries no window in which the microphone ships without mute, failure handling and the privacy gate. |
| 12 | Serious | **Fixed.** The scoped Electron visual check, both themes, now runs in every batch that changes a renderer template (B3, B4, B6, B7), per CLAUDE.md. |
| 13 | Serious | **Fixed.** Dictation and voice send auto-expand the fold; exactly one live region renders. |
| 14 | Serious | **Fixed.** design-spec §6 now states the lane / sub-agent-lane bypass: those buttons check the owner and refuse while voice is held, with a test. |
| 15 | Moderate | **Fixed.** §1.1 rewritten as a coupling-and-simplicity trade-off, with the legal three-library split acknowledged. Library renamed `@ptah-extension/live-voice` to avoid confusion with backend `voice-contracts` / `voice-providers`. |
| 16 | Moderate | **Fixed.** §4 rebuilt from the real eight orb states with their precedence; `working`, `needs` and `setup` gained mockups. The product owner's requested scenarios (off, takeover) are kept but relabelled as composer-level scenarios, not orb states, and the §10 test wording is corrected. |
| 17 | Moderate | **Fixed.** Resolved in favour of the always-visible chat mute toggle; the mockup now matches. |
| 18 | Moderate | **Fixed.** A real one-time confirm gate before the first microphone open on a cloud STT provider, and copy that covers mixed local/cloud configuration. |
| 19 | Moderate | **Fixed.** The instruction is skipped while muted. |
| 20 | Moderate | **Fixed.** The claim is reduced to what is evidenced, and model compliance is listed as unverified. |
| 21 | Moderate | **Fixed.** Citation corrected. |
| 22 | Moderate | **Accepted.** Test added in B2. |
| 23 | Moderate | **Fixed.** B2's verify list includes the new library. |
| 24 | Minor | **Fixed.** §5.1 headline qualified. |
| 25 | Minor | **Fixed.** The fenced-block caveat is noted in §5.4. |
| 26 | Minor | **Fixed.** B5 is no longer called file-disjoint; the notice moved to the UI batch. |
| 27 | Minor | **Fixed.** `depends_on` set on the carrier through `ptah_task_update`. |
| 28 | Minor | No action — confirmation, not a finding. |

Nothing was disputed. One reviewer framing was sharpened rather than accepted verbatim: finding
15 concludes the chosen split is *wrong*; the verification shows it is *under-argued*, and §1.1
now argues it on coupling grounds instead of a legality claim that does not hold.

## Superseded by revision 3

Three of the corrections above were re-opened by product input on 2026-12-20, after this review.
Where they conflict, revision 3 wins:

| Review finding | Revision 2 correction | Revision 3 |
|---|---|---|
| 16 (state mockups), and the whole "one extra row" structure the mockups assumed | Thin voice bar, mockups of the bar | The card's middle becomes a **voice-first stage** (orb, caption, status, speech controls, transcript). The eight real `orbStateOf` states and their precedence — this finding's actual substance — are kept and are now mocked as full cards. |
| The §3.3 decision to drop the caption strip in chat | "Not rendered in chat — the reply is already in the transcript" | **Reversed.** The product requires a visible speaking state, so `ptah-voice-caption-strip` is rendered while Ptah speaks. The reasoning was sound but was overruled by the requirement. |
| 9 (instruction wrapper) | `<system-reminder>` wrapper plus defusing | **Extended**, not replaced: the wrapper stays, and PR #1953's clean-text/backend-text split is added as the primary layer, because a strip-only design fails after a reload. The finding was right and did not go far enough. |

Findings 17 and 19 were strengthened rather than superseded: the always-visible mute control is now
a product requirement (AC-28), not just a resolution of a self-contradiction, and suppressing the
instruction while muted is what makes dictation-only cost nothing.
