# TASK_2026_2403_92eb — Elevate the Command Center

Worktree: `C:\projects\PtahCode\.claude-worktrees\command-center-live-voice`
Branch: `feat/command-center-live-voice` (from `main` @ 61f80b5169)
Type: FEATURE · Depth: Full · Host: Electron first (renderer `apps/ptah-extension-webview`)

## User request (verbatim intent)

1. Analyze a live trial video of the Command Center (`tmp/voice command trial.mp4`, 3:37,
   voice mode, main checkout). Elevate the experience to be more interactive and live.
2. Add proper workflow stages that analyze and enhance the user's words and prompts, filter out
   noise, and let the agent respond **before** it makes lots of tool calls.
3. A "speaker" orchestrator agent that interactively delegates work to child sessions, CLI lanes
   and subagents, says the work is running, and stays in a live conversation with the user.
4. A dynamic way to narrate and then stop voice input **without** stopping the reply or the
   thread, so users control when they speak and when they finish.

## User decisions (AskUserQuestion, 2026-12-05)

- Default mic mode: **Tap to narrate** (tap Narrate, talk freely, pauses do not end the turn,
  Done / Enter / "that's all" sends). Push-to-talk and hands-free stay as settings.
- Ptah voice while the user narrates: **Hold, then resume** (TTS pauses while the user talks and
  resumes where it stopped; text keeps streaming).
- Scope: **Spec P1–P4, build P1 + P1b in the first PR.**

## Trial evidence (frames every 5 s; audio not transcribed)

| # | Observed | Code cause |
|---|---|---|
| 1 | STT returned `[outro jingle]`; it was sent as a user turn; Ptah worked 58 s / 4 tools on it | `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts:456-494` only trims, then `sendTranscript` |
| 2 | Status button showed raw `<COMMAND_CENTER_STATUS_CONTEXT>` (session + tool ids) as a "You" bubble | `libs/frontend/command-center/src/lib/model/session-coordinator.ts:361-364` prepends the block to user content; persona in `libs/frontend/chat-state/src/lib/command-center-persona.ts` |
| 3 | Orchestrator blocked ~2.5 min: "Ptah is thinking · Preparing a concise update"; no proactive updates | Explore subagents run synchronously inside the orchestrator turn (speaker cannot talk) |
| 4 | TTS said "both investigators are still running" after both nodes showed completed | no stale-speech invalidation in `tts-playback-queue.ts` / voice loop |
| 5 | Caption/TTS read markdown list items ("- Running: the comparison of Grok, K…") | `voice/sentence-chunker.ts:13 stripMarkdown` does not strip list markers / tables; see also `voice/spoken-text.ts` |
| 6 | Ptah narrated internal plumbing ("budget monitor paused them", "marked pause records dismissed") | background events surface in the transcript |
| 7 | Header Duration stuck 39.4 s while work showed 2m45s; "Session new" chip while running | stats/duration source in `components/command-session-stats.component.ts` / header — needs investigation |
| 8 | Node "Explore" selected, right panel still showed Ptah's conversation | node detail binding |
| 9 | $0.89 → $4.50, 570k → 7.6M tokens for two read-only Explore investigators | investigators on orchestrator-tier model |

### Current voice-input mechanics (cause of the narration request)

- Always-open mic with energy VAD: silence ends the utterance (`command-voice-loop.ts:398-413`),
  so a thinking pause splits a request.
- Barge-in: user speech while TTS plays for ≥250 ms cuts playback and discards queued synthesis
  (`command-voice-loop.ts:371-386`).
- Only one clip is queued while busy (`queuedClip ??=`, `command-voice-loop.ts:428-430`): later
  speech is dropped.
- "Stop" calls `chat:abort` (kills the thread, `session-coordinator.ts:286-306`) and sits next to
  "Mute" (releases mic lock) in the dock (`components/command-dock.component.ts`,
  `components/command-voice-hud.component.ts`).

## Target architecture (all phases)

```
Mic/Text ─► Intake gate ─► Understand ─► Speaker reply (≤2s) ─► Dispatch (async)
               │               │              ▲                      │
           drop noise    refine prompt        └── work events ◄──────┘
```

- **P1 — Trial defect fixes**: items 1, 2, 4, 5, 6, 7 above.
- **P1b — Narration controls**: tap-to-narrate (default) / push-to-talk / hands-free modes;
  live editable draft that accumulates clips; Done / Enter / end phrase sends; TTS
  hold-and-resume while narrating (no barge-in cut); no dropped clips; three independent control
  groups: Mic (Narrate/Done), Voice output (Pause/Skip/Mute), Work (Stop work, confirm, separated).
  A draft sent while work runs is a follow-up/steer, never an abort.
- **P1c — Right rail redesign** (user request 2026-12-05): the right sidebar (selected node header,
  Live / Work / Stats / Display tabs, node detail, work list, rail display) is re-architected to
  support smaller details, more white space and a predictable view; node selection always binds the
  panel to that node's own conversation (trial item #8). Built in PR 2.
- **P2 — Intake + Understand stage**: intent classification (chat | status | steer | new-work |
  answer | noise), prompt refinement, "I heard: …" editable card for new work, noise dropped.
- **P3 — Speaker/worker split**: dispatch-only speaker, async delegation to child sessions, CLI
  lanes and background subagents, a work ledger, event-driven narration with priority/debounce,
  status answered from the ledger.
- **P4 — Polish**: node-selection conversation binding, cheaper investigator tiers, voice steering
  of running work.

### Phase table

| Phase | Task ID | Pull request | State |
|---|---|---|---|
| P1 + P1b | TASK_2026_2403_92eb | #1682 | merged 2026-12-06 |
| P1c (rail) | TASK_2026_2403_92eb | #1699 (branch `feat/command-center-rail`) | in review |
| P2 | — | — | specified only |
| P3 (orchestrator-only role: tool deny list, read cap, background-only subagents, Hands-on toggle) | TASK_2026_2452_d902 | PR pending (branch `feat/command-center-orchestrator-only`) | in review; speaker/worker split, work ledger and event narration still specified only |
| P4 | — | — | specified only |

## Lane limits observed this run

| Lane | Family | Cause | Reset |
|---|---|---|---|
| grok | grok | HTTP 402 "Grok Build usage balance exhausted" (rail design review lane d67c3bd1, 2026-12-05 17:50Z) | reset unknown — skip for the rest of this run |
| kimi | kimi | rail code review lane exited after 2m without deliverable; resume exited in 5s with no output (2026-12-06 ~15:55Z, 5h window was 76%) | fell back to antigravity-Gemini for the PR 2 review |

## Lane rules (repeat in every lane brief)

- Work only inside the worktree above. Do not run `npm run verify` or `nx`. Focused checks only:
  `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath <specs>`,
  `npx tsc --noEmit --project <tsconfig>`, `npx eslint <changed files>`.
- Do not commit, push, or open PRs. Electron first.
