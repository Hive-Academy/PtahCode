# B6a — Voice loop (reduced scope)

Continued from `.ptah/subagent-handoffs/toolu_01UwCT4b1o4KWg7f26NqyZZa.md` (design reused, not re-derived).
No git run. Controller, page and integration specs untouched (B6b/B10).

## Files changed

- MODIFIED `libs/frontend/command-center/src/lib/voice/command-voice-loop.ts` — rewritten on the B1–B5 APIs: NarrationDraft per-clip slots, finishDraft completion, sync cancel + undo, tap/ptt/hands-free modes, capture hold, output pause/skip/mute, per-work-id status epochs. Removed barge-in, `queuedClip`, `mute()`, `stop()`, `sendTranscript`, `answerOrdinaryQuestion`, `post-barge-in`.
- MODIFIED `libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts` — rewritten (33 tests).

## Exported API (B6b/B8/B9/B10 bind to this)

```ts
export type SubmitDraftResult = 'empty' | 'answered' | 'refused' | 'sent' | 'failed';
export interface VoiceLoopOptions {
  readonly submitDraft: (text: string, source: DraftSource) => Promise<SubmitDraftResult>;
  readonly captureFactories?: CaptureFactories;
  readonly audioFactory?: AudioElementFactory;
  readonly onVoiceSend?: (turnToken: number, minPulseSeq?: number) => void;
  readonly onTurnsAbandoned?: () => void;
  readonly isIndependentSpeech?: (samples: Float32Array) => boolean;
  readonly now?: () => number;
}
export interface VoiceLatencyMark { readonly kind: 'cold-worker' | 'warm'; readonly ms: number }
export class CommandVoiceLoop {
  constructor(store, coordinator, rpc, options: VoiceLoopOptions);
  start(): Promise<boolean>;                 // tap→narrating, ptt→ptt-held, hands-free→hands-free-listening; takes lock
  finishDraft(): Promise<SubmitDraftResult | null>; // shared completion; null = cancelled/STT failure
  editDraft(text: string): void;             // ignored while 'sending'
  cancelDraft(): void;                       // SYNC: tap/ptt release lock + capture.stop() now; toast action 'undo'
  undoCancel(): void;                        // 6 s window
  retryClip(id: ClipSlotId): Promise<void>;
  removeClip(id: ClipSlotId): void;
  startPtt(): Promise<boolean>;              // ptt mode only
  releasePtt(): Promise<void>;               // <250 ms, no speech → idle + 'Hold to talk.'
  pauseListening(): Promise<void>;           // hands-free only → 'hands-free-paused', lock released
  setMicMode(mode: CommandMicMode): Promise<boolean>; // false while narrating/narration-paused/ptt-held/sending
  toggleOutputPause(): void;
  interruptSpeech(): void;                   // skipCurrent, no queue wipe, no abort
  toggleOutputMute(): void;                  // output only; mic, lock, draft kept
  exit(): Promise<void>;                     // keeps output mute
  // retained for the controller:
  get speaksReplies(): boolean;
  showReplyCaption(text: string): void;
  getLatencyMarks(): readonly VoiceLatencyMark[];
  armTypedTurn(minPulseSeq?: number): void;  // controller calls it for EVERY accepted send; consumes the capture-end origin set during finishDraft
  onTurnBoundary(assistantText: string, turnToken: number): void; // reply group `reply:${token}`
  abandonTurn(turnToken: number, outcome?: 'failed' | 'aborted' | 'timed-out'): void;
  onProjection(root: string): void;          // drains StatusNarrator; group `status:${workId}` epoch++ + invalidate(epoch-1)
  onPendingPrompt(summary: string): void;
  retrySpeech(): void;
}
```

Private names kept for integration specs: `active` (voice session flag) and `onClip(clip)` (one arg; reserves the slot and awaits its transcription).

## Acceptance → tests (`command-voice-loop.spec.ts`)

| Acceptance | Test |
|---|---|
| R-P1-1 noise drop | `drops a noise-only clip and keeps meaningful speech`; `sends nothing when a finished draft held only noise` |
| R-P1b-2 order, no drops, edits kept | `keeps every clip in capture order when transcripts resolve out of order`; `keeps user edits when a later clip settles`; `captures a clip at VAD end without sending in tap mode` |
| R-P1b-3 Done/Enter | `Done waits for the open clip, sends once and releases the mic and lock`; `shares one completion between Done and Enter` |
| R-P1b-3 end phrase | `sends the narration when it ends with the end phrase in tap mode`; `does not treat the end phrase as a cue outside tap mode` |
| R-P1b-3 Cancel / late result / undo | `cancel discards the draft synchronously, drops late results and offers undo`; `ignores undo after the window closes`; `returns null and sends nothing when cancelled while clips are in flight` |
| R-P1b-3 empty = zero sends | `sends nothing when a finished draft held only noise` |
| R-P1b-3 failed send keeps draft | `keeps the draft when the send fails or throws`; STT: `stops on a failed clip, then retries it and sends`; `removes a failed clip and keeps the remaining text` |
| R-P1b-4 hold/resume, pause/skip/mute win | `holds a reply while the user narrates and resumes after the draft finishes`; `releases the hold when a draft is cancelled`; `keeps a user pause after the capture hold ends`; `skips the current speech without clearing the draft or aborting work`; `mutes Ptah output only, keeping the mic, lock and draft` |
| R-P1-3 superseded status | `drops superseded status speech for the same work item`; `does not speak status while the voice session is off` |
| R-P1b-8 routing via submitDraft | `routes the draft through submitDraft and keeps it unless accepted (answered/refused)` |
| R-P1b-1 modes | `refuses a mode switch while narrating and allows it at rest`; `treats a short push-to-talk tap…`; `sends on push-to-talk release after speech`; `sends at the hands-free pause and keeps listening`; `pauses hands-free listening by releasing the device and lock`; `keeps the hands-free mic open when a draft is cancelled` |
| Zero abort everywhere | `afterEach` asserts no `chat:abort` RPC and no `coordinator.stop()` in every test |
| Turns/latency/exit | `queues a second armed turn behind the first boundary`; `records cold-worker then warm latency from the capture end`; `exit clears the draft, output and turns but keeps output mute` |

## Checks

| Check | Result | Tail |
|---|---|---|
| `npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath …/command-voice-loop.spec.ts` (`.ptah/tmp/b6a-jest.log`) | PASS | `Tests: 33 passed, 33 total` |
| `node scripts/verify.mjs --exec --task b6a-tsc -- npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json` (`.ptah/tmp/b6a-tsc.log`) | PASS for write set (exit 2 from expected B6b errors only) | 0 errors in `command-voice-loop.ts`; 5 in the controller (below) |
| `npx eslint command-voice-loop.ts command-voice-loop.spec.ts` (`.ptah/tmp/b6a-lint.log`) | PASS (exit 0) | `1 problem (0 errors, 1 warning)`: `max-lines` 784 > 700 in `command-voice-loop.ts` |
| Extra: `tsc --project tsconfig.spec.json` (`.ptah/tmp/b6a-tsc-spec.log`) | 0 errors in `command-voice-loop.spec.ts` | 83 errors elsewhere (pre-existing harness typing, B6b/B10 files, shared libs) |

## Remaining errors (owner)

- `components/command-center-page.controller.ts:154` — `answerOrdinaryQuestion` not in `VoiceLoopOptions` (B6b: replace with `submitDraft`).
- `components/command-center-page.controller.ts:154`, `:178` — implicit `any` `transcript` (same option block; B6b).
- `components/command-center-page.controller.ts:361` — `voice.mute()` removed (B6b: drop `muteVoice`/`toggleMuteVoice`, use `toggleOutputMute`).
- `components/command-center-page.controller.ts:372` — `voice.stop()` removed (B6b: `stopWork()` = abandon armed turn, `interruptSpeech()`, `await coordinator.stop()`).
- Spec project: `command-center-page.component.spec.ts:450` `setVoiceState` (B10); `controller.spec.ts` (22), `voice-turn-loop.spec.ts` (10), `failure-and-fallback.spec.ts` (13) (B6b).

## Decisions

1. **Only newly failed clips block a finish.** Options: block on any failed clip / only on a clip that failed during this finish. Evidence: handoff notes "newly failed clip → back to recovery". A pre-existing failed clip is shown with Retry/Remove; Done sends the available text. Reversible (one condition in `runFinish`).
2. **STT failure on Done in tap keeps the mic open** (`narration-paused`); ptt releases and goes `idle`. Evidence: design-spec §1 transitions "back to the capturing state it came from (or idle for PTT)". Clips are settled before the device is closed, so tap can return to capture.
3. **Status narrations are drained and dropped while the session is off** (`active` false), so no backlog is spoken when voice starts. Reversible.
4. **Capture hold** = micState narrating/narration-paused/ptt-held/sending, or hands-free-listening with an open utterance or `pendingClips > 0` (design-spec "Capture guard").
5. **A throw from `submitDraft` sets `sendError('failed')` + toast "Sending failed. Your draft is kept."**; a resolved `'failed'` leaves the error UI to the controller (it sets `setSendError('failed')` per notes).
6. **Each reply gets its own group key `reply:${token}`** (no cross-reply invalidation); status uses `status:${workId}` with epoch++ and `invalidate(epoch-1)`; prompts share key `prompt`.
7. **`speechDetected` (VAD start seen) decides a "short PTT tap"**, together with < 250 ms hold.
8. **STT failure message** is now "Transcription failed. Retry the clip or use text." (Retry/Remove live on the clip row).

## Open items

- `max-lines` warning (784 > 700) on `command-voice-loop.ts`. Splitting (e.g. output/caption control into `voice/voice-output.ts`) needs a file outside this batch's exhaustive write set; propose for B6b or a follow-up.
- B6b must: build `submitDraft` in the controller, call `voice.armTypedTurn(minPulseSeq)` after every accepted send (voice or text — `onVoiceSend` no longer fires on its own), remove `voicePreSendSeq`, map latency type to `VoiceLatencyMark`.
- Integration specs `session-identity-and-lock` `capture lock` and `delegation-and-status` narration case were not run here (they need the B6b controller); the loop meets their contract (sync cancel, `active`, single-arg `onClip`, drain in `onProjection`).
