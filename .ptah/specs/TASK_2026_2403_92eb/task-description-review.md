Verdict: APPROVED

## Round 1 re-check

1. Resolved. R-P1-6 is split: the ID badge shows the selected session id and clears `new` (`command-center-header.component.ts:29`, `shortSessionId` fallback at `:56`); the status badge shows running, then the terminal state, including after a switch (`:30`); Duration ticks in the renderer from an existing running-session or root-node timestamp while tool events and stats snapshots stay fixed, then settles, and a frozen `durationMs` is not the clock (`command-session-stats.component.ts:49`). P1 adds zero stats RPCs. Spot-check: `:29` is `Session {{ shortSessionId() }}`, `:56` is `|| 'new'`, `:30` is `sessionStatus()`, `:49` starts the Duration tile; `durationMsOf` reads snapshot `durationMs` (`session-stats-view.ts:200-202`; `rpc-session.types.ts:498-499`).

2. Resolved. The session-status row cites the ID chip (`:29`, `:56`), the status badge (`:30`), and Duration (`command-session-stats.component.ts:49-50`), and its test advances the renderer clock with tool events and stats snapshots held fixed. Cost (`:28-36`), tokens (`:37-45`), and agents (`:46-47`) are separate keep rows. Those ranges match the three tiles.

3. Resolved. R-P1-5 requires TTS and speech captions to drop budget-pause and pause-record bookkeeping and keep the outcome or blocker, on status narration (`status-narrator.ts:69`, which speaks `` `${node.label} ${action}.` `` through `toSpokenText`) and on the settled reply path (`toSpokenText` at `spoken-text.ts:28`; `speak` of the assistant text at `command-voice-loop.ts:560-561`).

4. Resolved. R-P1-2 requires the bubble, the persisted user message, and the reopened user turn to contain only the human-readable request, with current status context merged with the Command Center persona on the existing `chat:continue` `systemPrompt` channel (`message-sender.service.ts:1108-1133`). Spot-check: `rawContent: content` at `:1111`, `prompt: content` at `:1128`, and `systemPrompt` beside it at `:1124-1133`. No new RPC.

5. Resolved. Header provider readiness (`command-center-header.component.ts:24-27`) and Voice settings (`:37`), plus the mic-blocked alert (`:20-22`), are keep rows with missing-provider and denied-mic checks and continued text entry. Spot-check: `:24-27` is the provider button, `:37` is Voice settings, `:21-22` is the alert and Open Voice settings.

6. Resolved. Accept input while busy cites `command-voice-loop.ts:423` (`onClip`) and `:428` (the busy hold; the single slot is assigned at `:429`). `:640` stays on the typed-turn row (`queuedTypedTurns`).

## Lane-introduced constraints

These stay lane-introduced. The revision tags the lane clauses `lane-proposed` (or `project-rule`) instead of folding them into `user-requested`.

- R-P1-1: noise filter is `user-requested`. The fixtures `[outro jingle]`, `[music]`, `(laughs)`, and “um, uh”, and keeping mixed meaningful speech, are `lane-proposed` (`task-description.md:15`).
- R-P1b-1: the three settings and the Tap-to-narrate default stay `user-requested` (`context.md:20-21`). Push-to-talk hold/release submit and Hands-free VAD submit are `lane-proposed` (`task-description.md:30`). Reversible in the Decisions table.
- R-P1b-3: Done, Enter, and “that’s all” stay `user-requested`. Cancel discarding the draft and dropping late STT is `lane-proposed` (`task-description.md:32`).
- R-P1b-4: hold, then resume, with text still streaming, is the fixed decision (`context.md:22-23`). Staying paused when the user has paused, skipped, or muted output is the `lane-proposed` exception (`task-description.md:33`).
- R-P1b-5: separating Mic, Voice output, and Work is `user-requested`. Cancel, Pause/Resume, Mute as output-only, and the Stop confirmation before one `chat:abort` are `lane-proposed` (`task-description.md:34`). Today’s mute still stops capture and releases the lock (`command-voice-loop.ts:659-672`).
- R-P1b-6: a draft during work is a follow-up and not an abort (`user-requested`). A visible queue when immediate acceptance is unavailable is `lane-proposed` (`task-description.md:35`) and uses the existing follow-up queue, not a new backend contract.
- R-P1b-7: keyboard and screen-reader operation is `lane-proposed` (`task-description.md:36`). It is not in the user request or the fixed decisions.
- R-P1b-8: still `project-rule` (`task-description.md:37`). It preserves the pending-question and on-page approval boundary and is not a user request.
- R-P2-2: refining the user’s words stays `user-requested`. Limiting that to new work and the editable “I heard” card are `lane-proposed` (`task-description.md:42`).
- R-P3-1: a speaker reply within two seconds stays `user-requested` (`context.md` diagram target). Measuring the first visible response, with playback latency separate, is `lane-proposed` (`task-description.md:46`) and is recorded in the Decisions table.

`ui-ux-designer` and `angular-frontend-patterns` are both present. This pass is a spec re-check, so neither skill’s production workflow was applied.
