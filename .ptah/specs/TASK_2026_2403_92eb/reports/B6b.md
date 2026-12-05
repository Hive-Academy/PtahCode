# B6b — Controller, live clock and integration specs

Binds the controller to the B6a voice-loop API (`reports/B6a.md`). No git run. Voice loop,
`session-identity-and-lock.spec.ts`, `delegation-and-status.spec.ts` and page/dock components untouched.

## Files changed

- MODIFIED `libs/frontend/command-center/src/lib/components/command-center-page.controller.ts` — loop built with `submitDraft`; `voicePreSendSeq` removed; `muteVoice`/`toggleMuteVoice`/`stopVoice` removed; `stopWork`, `submitDraft`, `selectedSessionId`, `liveDurationMs` added; `sendCommand` arms the turn for every accepted send; exported pure `liveDurationAnchor`.
- MODIFIED `.../components/command-center-page.controller.spec.ts` — old-API cases rewritten; new `submitDraft routing`, `selectedSessionId`, `liveDurationMs (R-P1-6c)` blocks.
- MODIFIED `.../integration/voice-turn-loop.spec.ts` — mute → `toggleOutputMute`; Stop → `page.stopWork()`; sends go through `onClip` + `finishDraft()`.
- MODIFIED `.../integration/failure-and-fallback.spec.ts` — `setVoiceState` removed, clips typed as `PcmClip`, sends via `finishDraft()`, STT failure copy now `Transcription failed. Retry the clip or use text.` (also for a thrown STT RPC).

## Controller public API (B7–B10 bind to this)

```ts
submitDraft(text: string, source: DraftSource): Promise<SubmitDraftResult>;
// trim → 'empty' | pending question (shownInput kind 'question') → answerOrdinaryQuestion → 'answered',
// else setSendError('question') + warning toast 'Answer the pending question on the page. Your draft is kept.' → 'refused'
// | approval → setSendError('approval') + 'Approve or deny the request on the page. Your draft is kept.' → 'refused'
// | sendCommand → 'sent' (toast 'Sent as a follow-up.' when turnAbortable() at send; setSendError(null)) / 'failed' (setSendError('failed'); throw → 'failed')
stopWork(): Promise<void>;            // only path to coordinator.stop(): abandon armed turn 'aborted', clear turns, voice.interruptSpeech()
sendCommand(content: string): Promise<boolean>; // source param removed; arms voice.armTypedTurn(minPulseSeq) on every accepted send
readonly selectedSessionId: Signal<string | null>; // marked root tab claudeSessionId ?? store.sessionId()
readonly liveDurationMs: Signal<number | null>;
answerOrdinaryQuestion(id, answer): boolean; // kept (page.component.ts:322)
startVoice(), exit(), interruptSpeech(), retrySpeech(), openVoiceSettings(), answerPermission(), getLatencyMarks() // unchanged
export function liveDurationAnchor(root, nodes, now): number | null;
```

Mic/output controls are on `page.voice` directly (`toggleOutputMute`, `toggleOutputPause`, `finishDraft`, `cancelDraft`, …) per B6a.

## Acceptance → tests

| Acceptance | Test |
|---|---|
| §1.5 blank → empty | `submitDraft routing › returns empty for a blank draft and sends nothing` |
| supported question → answered | `› answers a pending supported question once instead of sending` |
| approval / unsupported question → refused, no chat send | `› refuses an approval with a page toast and no chat send`; `› refuses an unsupported question (no first question) with a page toast` |
| follow-up during running work, armTypedTurn, zero abort (R-P1b-6/8) | `› sends a draft during running work as a follow-up and arms its turn`; `afterEach` asserts no `coordinator.stop` / `chat:abort` |
| send false / throw | `› returns failed and keeps the send error when the send is refused or throws` |
| stopWork only path to stop | `routes start to the voice loop and Stop work to the coordinator only`; `mutes Ptah output without starting the mic or aborting work`; `clears armed turns on stopWork/exit`; integration `routes a confirmed Stop work through chat abort` |
| selectedSessionId late ID | `selectedSessionId › follows the marked root tab session and a late session ID` |
| R-P1-6c anchor selection | `liveDurationMs › anchors on the root run start and ticks without new snapshots`; `› prefers an agent start, and ignores a partial history start`; `› falls back to the earliest running owned-work start` |
| null anchor | `› is null without a valid anchor` |
| terminal settle-once | `› settles on the measured total at terminal`; `› captures elapsed once at terminal when nothing was measured` |
| session switch | `› shows each selected session its own value across a switch and back` |
| voice session flag | `marks the root voice session only after capture starts and clears it on exit`; `ends the voice loop when the marked session changes` |
| capture lock (4) + owned-lane narration | `session-identity-and-lock.spec.ts` and `delegation-and-status.spec.ts` suites PASS unchanged |

## Checks

| Check | Result | Tail |
|---|---|---|
| jest, 6 specs (`.ptah/tmp/b6b-jest.log`) | FAIL only in out-of-set `accessibility-list.spec.ts` | `Tests: 1 failed, 88 passed, 89 total`; controller, voice-turn-loop, failure-and-fallback, session-identity-and-lock, delegation-and-status PASS |
| `tsc -p tsconfig.lib.json` via verify lock (`.ptah/tmp/b6b-tsc.log`) | PASS | exit 0, 0 errors |
| extra `tsc -p tsconfig.spec.json` (`.ptah/tmp/b6b-tsc-spec.log`) | 0 errors in the 4 write-set files | others pre-existing / B10 |
| eslint 4 files (`.ptah/tmp/b6b-lint.log`) | PASS (exit 0) | only "No cached ProjectGraph… enforce-module-boundaries skipped" warnings; `@ptah-extension/chat-ui` import mirrors `command-session-stats.component.ts:14` |

## Remaining errors (owner)

- `integration/accessibility-list.spec.ts:35-36` — spies on removed `page.voice.mute` / `stop` (B10; not in this write set).
- `components/command-center-page.component.html:177` `page.stopVoice()`, `:178` `page.toggleMuteVoice()` — removed methods; template-only so `tsc` misses them; `typecheck-templates` will flag (B10).
- `components/command-center-page.component.spec.ts:164-168` mock `stopVoice`/`toggleMuteVoice`; `:450` `setVoiceState` (B10).

## Decisions

1. **Run anchor source.** No explicit "root run start" field exists on `TabState`/`TerminalTurnPulse`. Options: tab `commandCenterOrigin.createdAt` / first message timestamp / `agentOrigin.startedAt` / owned-node `startedAt`. Chosen order: `agentOrigin.startedAt` → first message `timestamp` only when history reaches the session start (`olderHistoryCursor` not a string) → earliest running owned-work node `startedAt`. All validated with the work-projection `validStart` rule (finite, > 0, ≤ now + 30 s). Evidence: `chat-types.ts:563,639`, `work-projection.ts:89-95`; Duration is session-lifetime (`SessionStatsEntry.durationMs`). Reversible (one function).
2. **Running** = marked root tab `streaming` OR projection root `running` (delegated work keeps the root running, `work-projection.ts:206`).
3. **Terminal value** = measured `durationMsOf(sessionStats)` first, else elapsed captured once per (session key, anchor) by an effect at the running→terminal transition of the same selection; never on a switch. Session key = `claudeSessionId ?? tabId`.
4. **`sendCommand` drops its `source` parameter**; `submitDraft` keeps `source` per contract (the loop already set the reply origin). Page call `sendCommand(text)` still compiles.
5. **Refusal toasts use tone `warning`** (store has no politeness field; the "assertive" announcement is B9/B10's concern).
6. **Voice session flag** is deactivated only on exit / marked-session change (handoff); output mute no longer touches it.

## Open items

- B10: rewire page template/dock to `stopWork`, `submitDraft`, `voice.toggleOutputMute`; fix `accessibility-list.spec.ts` and page spec mocks.
- `max-lines` warning on `command-voice-loop.ts` (B6a open item) unchanged.
- Module-boundary lint rule was skipped locally (no project graph); CI will check it.
