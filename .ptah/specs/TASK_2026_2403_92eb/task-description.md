# Command Center elevation requirements

## Goal

Make Electron Command Center voice interaction responsive during work. Users control when a narration is complete, can hear and read current updates, and can follow up while work continues. Later phases add intake, prompt refinement and asynchronous delegation so Ptah can respond before workers begin making tool calls.

## Scope

Build P1 (trial fixes) and P1b (narration controls) in the first PR. Specify P2, P3 and P4 as later tasks. Verify the first PR in Electron and preserve shared-host compatibility for existing capabilities. The parity inventory supplies regression checks for the current dock, HUD and voice loop.

## Requirements per phase

### P1 · Trial fixes (build)

1. **R-P1-1** `user-requested` — Filter STT noise locally. **Given** an STT result consisting only of whitespace, audio events or filler, **when** it enters intake, **then** it is discarded before captions, draft insertion, question routing or chat submission, with zero model turns. `lane-proposed` — Exercise `[outro jingle]`, `[music]`, `(laughs)` and “um, uh” as noise-only fixtures. Given meaningful speech mixed with those tokens, the meaningful content survives.
2. **R-P1-2** `user-requested` — Supply status context privately. **Given** active work with session and tool IDs, **when** the user clicks Status and later reopens the session, **then** the user bubble, persisted user message and reopened user turn contain only the human-readable request. The model receives current status context merged with the Command Center persona via the existing `chat:continue` `systemPrompt` channel (`libs/frontend/chat/src/lib/services/message-sender.service.ts:1108-1133`). This uses the existing RPC contract.
3. **R-P1-3** `user-requested` — Invalidate superseded queued speech. **Given** a running-work update is waiting for synthesis, being synthesized, or waiting to play, **when** completion supersedes that update before it plays, **then** the outdated update never plays or appears as an audio caption, even after a late synthesis result or output resume. Unrelated queued reply content stays eligible.
4. **R-P1-4** `user-requested` — Normalize speech and captions. **Given** an assistant reply with Markdown bullets, ordered lists, a table and links, **when** it is prepared for speech, **then** synthesis input and speech captions preserve readable item text, meaningful table content and link labels while dropping Markdown markers, separators and link destinations. The conversation retains its regular rich-text rendering.
5. **R-P1-5** `user-requested` — Keep internal plumbing out of narration. **Given** a settled assistant reply or a status update contains budget-pause or pause-record bookkeeping alongside a user-relevant outcome or actionable blocker, **when** it is prepared for speech, **then** TTS and speech captions omit the bookkeeping and retain the outcome or blocker. Verify both status narration (`voice/status-narrator.ts:69`) and the assistant-reply path through `toSpokenText` (`voice/spoken-text.ts:28`) and `speak` (`voice/command-voice-loop.ts:560-561`).
6. **R-P1-6** `user-requested` — Show live elapsed duration, session identity and session state.

   a. **Given** the selected session starts without an ID, **when** an ID is available, **then** the ID badge shows the selected session’s ID and the `new` placeholder clears for that running session (`components/command-center-header.component.ts:29`, `:56`).

   b. **Given** the selected session starts work, **when** it runs and then ends, **then** the status badge shows running and then its terminal state. After switching sessions, the badge shows the newly selected session’s state (`components/command-center-header.component.ts:30`).

   c. **Given** the selected session is running and an existing running-session or root-node timestamp is available, **when** time advances without new tool events or stats snapshots, **then** Duration ticks in the renderer from that timestamp. When the run ends, Duration settles on the measured total and stops ticking. Switching sessions uses the selected session’s timing. P1 adds zero stats RPCs. The renderer clock uses the timestamp even when `durationMs` stays frozen (`components/command-session-stats.component.ts:49`).

### P1b · Narration controls (build)

1. **R-P1b-1** `user-requested` — Offer Tap to narrate, Push-to-talk and Hands-free in settings. **Given** a fresh profile, **when** Command Center opens, **then** Tap to narrate is selected and capture begins on Narrate. Given another mode is saved, reopening the app restores it. `lane-proposed` — In Push-to-talk, holding captures and releasing ends capture and submits via the same draft path. In Hands-free, VAD can end and submit an utterance automatically.
2. **R-P1b-2** `user-requested` — Keep tap narration open through pauses and accumulate clips in an editable draft. **Given** the user taps Narrate and speaks three valid clips separated by silence longer than the VAD threshold while STT or chat is busy, **when** results arrive, including out of order, **then** every clip is accounted for in capture order, the draft updates as transcription completes, existing edits survive subsequent arrivals, and silence triggers zero sends. Report transcription failures visibly and preserve the available draft for recovery. Capture and transcription must also account for valid clips in the other modes.
3. **R-P1b-3** `user-requested` — Complete narration explicitly. **Given** a tap narration with edited text and a final clip in flight, **when** the user clicks Done, presses Enter in the draft, or says the end phrase “that’s all” as a terminal cue, **then** the finalized draft sends once with the edits and final meaningful text, excluding the spoken cue. Empty and noise-only drafts send zero turns. A failed send retains the draft for retry. `lane-proposed` — **Given** an open draft, **when** the user selects Cancel, **then** discard it locally and ignore its late STT results.
4. **R-P1b-4** `user-requested` — Hold TTS while narrating and resume at the same position. **Given** audio is playing and response text is streaming, **when** narration starts, **then** playback holds and text continues streaming. When narration ends or is canceled, eligible playback resumes from the held position (`lane-proposed` exception when the user paused, skipped, or muted output). Narration start, completion and cancellation leave the reply and thread active and make zero abort calls.
5. **R-P1b-5** `user-requested` — Separate Mic, Voice output and Work controls. **Given** narration, audio and abortable work are active, **when** the user operates Mic (Narrate, Done, Cancel [`lane-proposed`]) or Voice output (Pause/Resume [`lane-proposed`], Skip, Mute), **then** the action affects its stated control group, subject to the automatic hold in R-P1b-4, and makes zero work abort calls. Skip dismisses the current spoken update. `lane-proposed` — Pause/Resume preserves position, and Mute suppresses output while capture and work continue. When Stop work in the visually separate Work group is selected, canceling confirmation makes zero abort calls and confirming makes one `chat:abort` call for the active session.
6. **R-P1b-6** `user-requested` — Send a draft during running work as a follow-up. **Given** an active reply or worker, **when** the user sends a valid narration, **then** the same session receives it once as a follow-up. The active reply, work and thread remain active and the operation makes zero abort calls. `lane-proposed` — If immediate acceptance is unavailable, visibly queue the follow-up for delivery through the existing queue.
7. **R-P1b-7** `lane-proposed` — Support keyboard and screen-reader operation. **Given** a keyboard-only or screen-reader user, **when** they choose a mode, edit or submit a draft, operate output or confirm or cancel Stop work, **then** each action is reachable with visible focus and an accessible name and state. Draft readiness, recording, send errors and confirmation are announced, focus returns to a usable control after confirmation, and Enter submits only in the intended context.
8. **R-P1b-8** `project-rule` — Preserve pending-input boundaries. **Given** a supported ordinary question or an approval request is pending, **when** a meaningful draft is submitted, **then** the supported question uses the existing answer path. An unsupported question or approval directs the user to the page and makes no generic chat send or voice approval decision.

### P2 · Intake and Understand (later)

1. **R-P2-1** `user-requested` — Route accepted voice and text by intent. **Given** representative chat, status, steer, new-work, answer and noise inputs, **when** intake classifies them, **then** each reaches its matching path, with no dispatch for noise and pending approvals still requiring the page.
2. **R-P2-2** `user-requested` — Refine new work (`lane-proposed` scope) while preserving intent. **Given** a conversational request with explicit constraints and an ambiguity, **when** Understand prepares it, **then** an editable “I heard” card (`lane-proposed`) shows the interpreted work, preserves the constraints, surfaces the ambiguity and passes user edits into the authorized request.

### P3 · Speaker and workers (later)

1. **R-P3-1** `user-requested` — Reply before dispatch. **Given** an understood request is ready to dispatch, **when** the speaker accepts it, **then** the first meaningful speaker response arrives within two seconds of acceptance, before worker dispatch. `lane-proposed` — Measure that target at the first visible response. With voice output available, queue the same update for speech and measure playback latency separately.
2. **R-P3-2** `user-requested` — Delegate asynchronously. **Given** representative tasks routed to a child session, a CLI lane and a background subagent, **when** each worker starts, **then** the speaker acknowledges that work is running and can answer a second user turn while the worker remains active.
3. **R-P3-3** `user-requested` — Track work and narrate current updates. **Given** workers emit repeated progress, completion and blocker events, **when** events reach the work ledger, **then** status answers reflect current worker states, related progress is coalesced, blockers take priority over routine progress, and superseded states do not play.

### P4 · Work detail, cost and steering (later)

1. **R-P4-1** `user-requested` — Bind the detail conversation to selection. **Given** a parent and Explore worker with distinct conversations, **when** the user selects each node, **then** the right panel shows the corresponding conversation or an explicit empty state for that node.
2. **R-P4-2** `user-requested` — Use a cheaper tier for read-only investigations. **Given** read-only Explore work comparable to the trial, **when** it is delegated, **then** worker metadata shows a lower-cost investigator tier than the orchestration tier and usage is attributable to each worker for comparison.
3. **R-P4-3** `user-requested` — Steer running work by voice. **Given** a running worker and a voice instruction targeting its scope, **when** the instruction is accepted, **then** the speaker acknowledges it, the intended worker receives it, and unrelated work stays active.

## Non-goals

- Building P2, P3 or P4 in the first PR.
- Authorizing or denying approvals by voice.
- Choosing a transport, model vendor, component layout or implementation for later phases in this spec.

## Risks and open questions

- STT cannot recover words it fails to recognize. Report incomplete clips and test late results, overlapping clips, and edits around clip boundaries.
- Follow-up behavior depends on busy-session send semantics. Verify delivery and ordering in Electron alongside the active reply and pending-input cases.
- Paused audio and late synthesis can carry superseded updates. Exercise both before playback resumes.
- Verify the clock anchor and terminal-state projection against Electron session events, including switching and reopening a session. Trial observations came from sampled frames, with no audio transcription.
- Measure P3’s response timing in Electron and define a separate playback target once synthesis measurements are available.

## Decisions

| Decision | Options | Evidence | Reversible |
| --- | --- | --- | --- |
| Build P1 and P1b first | First PR or all phases together | Fixed user scope in context.md:24 | A later scope decision can reprioritize P2–P4 |
| Default to Tap to narrate and hold/resume speech | Tap, Push-to-talk or Hands-free default. Hold/resume or cut audio | Fixed user choices in context.md:20–23 | Users can change mode. Changing hold behavior requires a product decision |
| Push-to-talk releases to submit, Hands-free uses VAD submission | Mode-native completion or require explicit Done in every mode | Current hands-free VAD sends on silence. The explicit completion requirement applies to Tap to narrate | Yes, by revising mode semantics |
| Keep mic release accessible through Mic and make Voice output Mute output-only | Separate capture and output controls or retain combined mute | Current mute releases capture and stops playback. The requested control groups separate those effects | Yes, subject to control parity |
| Measure two-second response from accepted intake to visible speaker response | Measure visible response or audible playback from intake | Context diagram sets a two-second speaker reply target. The current loop invokes speech synthesis separately | Yes, before P3 acceptance is finalized |
