# Command Center P1 and P1b implementation plan

Scope [user-requested] — P1 and P1b in the Angular renderer, Electron first with shared-host compatibility. P1c and P2–P4 are excluded. Requirements and approved behavior come from task-description §§P1/P1b, D9 and the revised design-spec. Parity references below are physical line numbers in parity-inventory.md.

## Architecture

- [user-requested] Put `filterTranscriptNoise` between STT and all downstream consumers. Recognize bounded audio-event tags and standalone filler tokens, preserve meaningful words, and strip a terminal end phrase only in Tap mode. Keep the rich transcript intact on the assistant side. Normalize lists, table rows and links before chunking, and remove narrowly identified bookkeeping clauses while preserving neighboring outcomes and actionable blockers. Keep the existing speech budget and sanitize before applying it.
- [lane-proposed] A pure `NarrationDraft` holds text and clip segments, with invisible pending anchors reserved on capture close. Apply textarea edits as a splice in visible offsets, collapsing covered anchors at the edit boundary in their original order. Preserve user text and already filled slot edits. Publish snapshots to the store. Keep retry PCM in the voice loop only, keyed by clip sequence, and release it on resolution, removal or lifecycle reset. Undo stores recoverable text, expires at six seconds, and starts fresh under the current generation.
- [user-requested] Split mic, output and Work. Tap pauses segment audio without submitting. PTT releases to send. Hands-free uses the existing VAD boundary. Capture lease and output lifecycle become independent. Only confirmed Stop work invokes abort. Preserve provider readiness, lock ownership, typed-turn arming, settled-reply matching, latency marks and text fallback.
- [lane-proposed] Persist mode through the renderer's existing AppStateManager preference pattern, a validated app-profile localStorage value with a Tap default and guarded reads/writes. The dock mode menu is the settings entry for this renderer preference. The existing provider configuration RPC configures providers through the host workspace and currently has no mic-mode slot. Keep the capture preference in AppStateManager to meet renderer scope and keep provider RPC contracts intact. Report storage write failure while retaining the selected mode for the current instance.
- [user-requested] Route Status through coordinator and sender with a per-send status context appended to the existing persona through `systemPrompt`. Do not store the context in user content, transcript, or tab state. Carry it with the same message through the current serialized/queued send path. Scope it to a Command Center tab and support the sender's existing start/continue branches where applicable.
- [lane-proposed] TTS queue owns sentence handles and independent capture/manual holds. Rewind the interrupted sentence on hold and restart it on resume. Keep synthesis results buffered in order. The voice loop submits stable speech groups (one per reply, pending prompt or work item), and projection changes advance the affected work item's epoch before draining new status. Queue events carry IDs, so captions and latency do not depend on FIFO marks that stale removals can shift.
- [user-requested] Page binds header ID/state to the selected Command Center session's tab and matching terminal pulse. Use the root run timestamp or matching running-session timestamp and existing renderer coarse clock for Duration. Read the clock only for a running selection with a valid anchor, even with a frozen snapshot. On terminal transition prefer the measured duration, then a terminal-time minus start fallback keyed to the same run. Preserve cost, token and agent formatting.
- [project-rule] Use signal inputs, outputs and computed projections with OnPush. Keep scene compatibility via derived `voiceState`. Dock owns layout and routes events. Replace HUD with Mic controls and Voice output controls. Composer renders store draft and delegates edits and submission. Work controls retain Status and Start new and own inline confirmation. Caption strip adds Held and suppresses polite announcements while capture is open. Implement design copy, focus, recovery and layout directly from revised §§2–6.

## Contracts

[lane-proposed] Target declarations below describe public deltas. Existing provider, work projection, caption text, turn-boundary and latency APIs retain their current types unless listed.

```ts
export function filterTranscriptNoise(text: string): string;
export function splitNarrationEndPhrase(text: string): { text: string; done: boolean };
export function stripMarkdown(text: string): string;
export function toSpokenText(text: string, kind?: SpokenTextKind): string;

export type CommandMicMode = 'tap' | 'ptt' | 'hands-free';
export type CommandMicState = 'idle' | 'narrating' | 'narration-paused' | 'sending'
  | 'ptt-held' | 'hands-free-listening' | 'hands-free-paused' | 'error';
export type CommandVoiceOutputState = 'silent' | 'speaking' | 'held' | 'paused' | 'muted';
export type DraftSource = 'voice' | 'text';
export type SubmitDraftResult = 'empty' | 'answered' | 'refused' | 'sent' | 'failed';
export type DraftSendError = 'question' | 'approval' | 'failed' | null;
export interface ClipSlotId { readonly generation: number; readonly seq: number }
export type DraftSegment = { readonly kind: 'user'; readonly text: string }
  | { readonly kind: 'clip'; readonly id: ClipSlotId; readonly state: 'pending' | 'text' | 'failed'; readonly text: string };
export interface NarrationDraftSnapshot {
  readonly generation: number;
  readonly revision: number;
  readonly segments: readonly DraftSegment[];
  readonly text: string;
  readonly pendingClips: number;
  readonly failedClip: boolean;
  readonly source: DraftSource;
}
export class NarrationDraft {
  snapshot(): NarrationDraftSnapshot;
  edit(text: string): void;
  reserveClip(): ClipSlotId;
  settleClip(id: ClipSlotId, result: { state: 'text'; text: string } | { state: 'failed' }): boolean;
  retryClip(id: ClipSlotId): boolean;
  removeClip(id: ClipSlotId): boolean;
  clearAccepted(generation: number, revision: number): boolean;
  reset(text?: string, source?: DraftSource): void;
}
// AppStateManager public additions, with CommandMicMode defined at the core boundary
readonly commandCenterMicMode: Signal<CommandMicMode>;
setCommandCenterMicMode(mode: CommandMicMode): boolean;

// CommandCenterStore public additions/replacements
readonly micMode: Signal<CommandMicMode>;
readonly micState: Signal<CommandMicState>;
readonly voiceOutputState: Signal<CommandVoiceOutputState>;
readonly draft: Signal<NarrationDraftSnapshot>;
readonly sendError: Signal<DraftSendError>;
readonly voiceState: Signal<CommandVoiceState>;
readonly muted: Signal<boolean>;
setMicMode(mode: CommandMicMode): void;
setMicState(state: CommandMicState): void;
setVoiceOutputState(state: CommandVoiceOutputState): void;
setDraft(draft: NarrationDraftSnapshot): void;
setSendError(error: DraftSendError): void;
// Caption role union adds 'held'. CommandToast.action adds 'undo'.

export interface SpeechGroup { readonly key: string; readonly epoch: number }
export interface SpeechSentence {
  readonly id: number;
  readonly group: SpeechGroup;
  readonly text: string;
}
export type SentencePlaybackEvent =
  | { state: 'playing' | 'held' | 'paused' | 'ended' | 'discarded'; sentence: SpeechSentence };
export interface PlaybackHandle {
  play(): Promise<void>;
  stop(): void;
  onEnded(callback: () => void, onError: (error: unknown) => void): void;
}
export class TtsPlaybackQueue {
  constructor(synthesize: Synthesize, audioFactory?: AudioElementFactory,
    onFailure?: PlaybackFailure, onState?: (event: SentencePlaybackEvent) => void);
  get isPlaying(): boolean;
  get hasPending(): boolean;
  enqueue(sentence: SpeechSentence): void;
  setCaptureHold(held: boolean): void;
  setPaused(paused: boolean): void;
  setMuted(muted: boolean): void;
  invalidate(group: SpeechGroup): void;
  skipCurrent(): void;
  clear(): void;
}
export interface StatusNarration {
  readonly workId: string;
  readonly state: CommandWorkState;
  readonly text: string;
}
// StatusNarrator
drain(): StatusNarration[];

// MessageSenderService in message-sender.service.ts
send(content: string, options?: SendMessageOptions & {
  ownerToken?: string;
  idleOnly?: boolean;
  readonly commandCenterStatusContext?: string;
}): Promise<SendOutcome>;
// Extend the inline intersections in private startNewConversation and continueConversation
// with the same optional field while preserving their existing ownerToken/idleOnly fields.
// CommandCenterSessionCoordinator
send(content: string, statusContext?: string): Promise<boolean>;
sendStatusTurn(content: string): Promise<boolean>;
startVoice(): void; // Engage the capture lock for the selected tab
stopVoiceLocally(): void; // Release the capture lock and reset capture levels
stop(): Promise<void>; // Confirmed Work abort only

// VoiceLoopOptions replaces sendTranscript and answerOrdinaryQuestion with
readonly submitDraft: (text: string, source: DraftSource) => Promise<SubmitDraftResult>;
// CommandVoiceLoop public control surface
start(): Promise<boolean>;
finishDraft(): Promise<SubmitDraftResult | null>;
editDraft(text: string): void;
cancelDraft(): void;
undoCancel(): void;
retryClip(id: ClipSlotId): Promise<void>;
removeClip(id: ClipSlotId): void;
startPtt(): Promise<boolean>;
releasePtt(): Promise<void>;
pauseListening(): Promise<void>;
setMicMode(mode: CommandMicMode): Promise<boolean>;
toggleOutputPause(): void;
interruptSpeech(): void;
toggleOutputMute(): void;
exit(): Promise<void>;

// CommandCenterPageController
submitDraft(text: string, source: DraftSource): Promise<SubmitDraftResult>;
stopWork(): Promise<void>;
readonly selectedSessionId: Signal<string | null>;
readonly liveDurationMs: Signal<number | null>;
// CommandSessionStatsComponent
readonly liveDurationMs: InputSignal<number | null>;
readonly hasDuration: Signal<boolean>; // Live value or measured snapshot duration
// CommandCaptionStripComponent
readonly micOpen: InputSignal<boolean>;
```

[lane-proposed] Define the mode union in core and import/re-export it in the Command Center store. The AppState signal is read-only. The controller loads and persists mode following successful loop transition. Store draft snapshot is read-only to the UI. Increment generation on Cancel, Exit/session change and mode change. Increment revision for draft mutations. Preserve text and filled slots on allowed mode changes, retire outstanding anchors and announce any interrupted transcription. The same capture generation owns frame callbacks, device acquisition and transcribe completions. Commit clearing by matching generation and revision; a stale accepted submission cannot erase a new session's draft.

[lane-proposed] UI contracts below list the new grouped bindings. Existing provider/readiness, meter, status, theme and settings bindings keep their input types where reused. Avoid a generic action bus. The dock adapts child outputs to the page controller/voice methods.

```ts
// CommandDraftComposerComponent
readonly draft: InputSignal<NarrationDraftSnapshot>;
readonly micState: InputSignal<CommandMicState>;
readonly followUp: InputSignal<boolean>;
readonly answersQuestion: InputSignal<boolean>;
readonly draftEdit: OutputEmitterRef<string>;
readonly submit: OutputEmitterRef<void>;
readonly retryClip: OutputEmitterRef<ClipSlotId>;
readonly removeClip: OutputEmitterRef<ClipSlotId>;
focusDraft(): void;
// CommandMicControlsComponent
readonly mode: InputSignal<CommandMicMode>;
readonly state: InputSignal<CommandMicState>;
readonly hasDraft: InputSignal<boolean>;
readonly start: OutputEmitterRef<void>;
readonly finish: OutputEmitterRef<void>;
readonly cancel: OutputEmitterRef<void>;
readonly pttStart: OutputEmitterRef<void>;
readonly pttEnd: OutputEmitterRef<void>;
readonly pttCancel: OutputEmitterRef<void>;
readonly pauseListening: OutputEmitterRef<void>;
readonly modeChange: OutputEmitterRef<CommandMicMode>;
// CommandVoiceOutputControlsComponent
readonly state: InputSignal<CommandVoiceOutputState>;
readonly outputLevel: InputSignal<number>;
readonly togglePause: OutputEmitterRef<void>;
readonly skip: OutputEmitterRef<void>;
readonly toggleMute: OutputEmitterRef<void>;
// CommandSessionControlsComponent, now Work
readonly turnAbortable: InputSignal<boolean>;
readonly runningAgents: InputSignal<number>;
readonly stopWork: OutputEmitterRef<void>;
// CommandDockComponent
readonly micMode: InputSignal<CommandMicMode>;
readonly micState: InputSignal<CommandMicState>;
readonly voiceOutputState: InputSignal<CommandVoiceOutputState>;
readonly draft: InputSignal<NarrationDraftSnapshot>;
readonly sendError: InputSignal<DraftSendError>;
readonly answersQuestion: InputSignal<boolean>;
readonly runningAgents: InputSignal<number>;
readonly draftEdit: OutputEmitterRef<string>;
readonly submit: OutputEmitterRef<void>;
readonly retryClip: OutputEmitterRef<ClipSlotId>;
readonly removeClip: OutputEmitterRef<ClipSlotId>;
readonly finish: OutputEmitterRef<void>;
readonly cancel: OutputEmitterRef<void>;
readonly pttStart: OutputEmitterRef<void>;
readonly pttEnd: OutputEmitterRef<void>;
readonly pttCancel: OutputEmitterRef<void>;
readonly pauseListening: OutputEmitterRef<void>;
readonly modeChange: OutputEmitterRef<CommandMicMode>;
readonly togglePause: OutputEmitterRef<void>;
readonly stopWork: OutputEmitterRef<void>;
readonly goToRequest: OutputEmitterRef<void>;
focusDraft(): void;
```

## Data flow

1. [user-requested] Narrate or PTT begins capture via the existing provider/capture boundary and engages the coordinator send lock once capture starts. Hands-free only holds output on independent speech or pending clips. Apply the existing echo/subthreshold guard when audio is playing. Capture closes a PCM clip at the relevant VAD boundary, including final close on Done/release. Record capture-end latency before STT and reserve the slot before the request.
2. [lane-proposed] Each clip resolves independently. Validate generation and slot, filter noise, then detect a tap-only terminal cue in the filtered clip. Publish meaningful text/caption or remove the empty anchor. Repeated Done/Enter/cue shares the current completion. Finish includes pending work and detaches the device/lock for tap and PTT. Hands-free returns to listening after completion, with new frame segmentation gated while sending. If a clip newly fails during completion, leave the draft editable and report it. A subsequent explicit Done can send the surviving text or the user can Retry/Remove the failed slot. Cancel, PTT loss, Exit and session changes prevent late edits and release resources. Undo restores available text and provenance without reviving old requests.
3. [project-rule] Every dock submission goes through finish and controller `submitDraft`. Trim, accept the supported ordinary question once using its request ID, refuse unsupported question or approval with on-page focus action, otherwise send through coordinator with the original text/voice source. Only sent or answered clears the matching draft. Treat false/throw as failure with editable restoration and retry. Use existing busy send queue and turn boundary, preserve tab/workspace checks, and show queued wording only when an actual queued result is available. With the current boolean acceptance, use “Sent as a follow-up.” Release automatic output hold on every completion exit except resumed active capture when appropriate.
4. [user-requested] Settled assistant reply and work changes pass through speech normalization and sentence chunking. Synthesis can finish during hold. At capture/manual hold stop/revoke the active handle, retain the sentence and blob, and emit held/paused rather than terminal. On release restart that sentence, then drain in order. Manual pause survives capture release. Skip discards the current group, including unresolved fragments; Mute suppresses output and clears playback without touching capture. Revalidate epochs at synth resolution and playback start, suppress obsolete status captions, and leave unrelated groups eligible. Keep active reply text streaming and retain text-only captions and speech retry. Record first audible start once per sentence for latency.

## Batches

[project-rule] Write sets are exhaustive and file-disjoint. Paths headed C are relative to `libs/frontend/command-center/src/lib/`. Run the listed focused commands from the worktree root, sequentially. All three projects use `tsconfig.lib.json` for library checks and Jest uses `tsconfig.spec.json`. Keep heavy checks sequential and use CLAUDE.md's shared limiter where required. CI checks Angular template compilation. No local Nx, builds or verify wrappers. Electron checks below are acceptance scripts for implementation, not results of this planning turn.

[lane-proposed] Land B2–B3 public contract changes with their consumers. Land B4’s coordinator API migration with B5–B6 and affected B8–B10 bindings so obsolete callers and store writers disappear together. B4 alone owns `session-coordinator.ts` and `integration/session-identity-and-lock.spec.ts`. Land B8–B10 together when removing the old HUD/composer bindings. Work can be authored in the order below. Run pure specs as their inputs become available and run the affected project type checks after assembling the corresponding dependent changes. Avoid transitional compatibility shims.

### B1 — Transcript filtering and draft model

- [lane-proposed] Write set (command-center; estimated 4–6k tokens read + write) — `voice/transcript-noise.ts`, `voice/transcript-noise.spec.ts`, `model/narration-draft.ts`, `model/narration-draft.spec.ts`.
- [lane-proposed] Read set — voice/command-voice-loop.ts:398–500, 644–718; design-spec.md:34–97, 151–188; task-description.md:15, 30–32.
- [lane-proposed] Contracts — filterTranscriptNoise(text): string, splitNarrationEndPhrase(text), NarrationDraft.reserveClip/settleClip/clearAccepted/reset.
- [lane-proposed] Dependencies — none.
- [user-requested] Acceptance and parity — R-P1-1, R-P1b-2/3. Test whitespace, [outro jingle], [music], (laughs), “um, uh”, mixed meaningful speech, legitimate brackets and phrase-only/embedded phrases. Resolve three slots in reverse order, edit across a pending anchor, delete filled text, retry/remove a failed slot, and reject a late result after reset. Parity rows 28–31 receive model coverage here and end-to-end coverage in B6.
- Required Skills: none

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/transcript-noise.spec.ts libs/frontend/command-center/src/lib/model/narration-draft.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/voice/transcript-noise.ts libs/frontend/command-center/src/lib/voice/transcript-noise.spec.ts libs/frontend/command-center/src/lib/model/narration-draft.ts libs/frontend/command-center/src/lib/model/narration-draft.spec.ts
```

### B2 — Spoken normalization and status entries

- [lane-proposed] Write set (command-center; estimated 5–8k tokens read + write) — `voice/spoken-text.ts`, `voice/spoken-text.spec.ts`, `voice/sentence-chunker.ts`, `voice/sentence-chunker.spec.ts`, `voice/status-narrator.ts`, `voice/status-narrator.spec.ts`.
- [lane-proposed] Read set — voice/spoken-text.ts:1–92; voice/sentence-chunker.ts:1–103; voice/status-narrator.ts:1–108; voice/command-voice-loop.ts:549–625.
- [lane-proposed] Contracts — toSpokenText(text, kind?): string; stripMarkdown(text): string; drain(): StatusNarration[].
- [lane-proposed] Dependencies — none.
- [user-requested] Acceptance and parity — R-P1-4/5 and R-P1-3 metadata. Fixture for unordered/ordered lists, table headers/cells/separator, link labels/destinations, code/diffs and mixed pause bookkeeping with useful outcome/blocker. Ensure chunking retains reading order, generated status and normal replies use the filter, and empty normalized statuses enqueue nothing. Parity row 33, with playback assertions in B6.
- Required Skills: none

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts libs/frontend/command-center/src/lib/voice/sentence-chunker.spec.ts libs/frontend/command-center/src/lib/voice/status-narrator.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/voice/spoken-text.ts libs/frontend/command-center/src/lib/voice/spoken-text.spec.ts libs/frontend/command-center/src/lib/voice/sentence-chunker.ts libs/frontend/command-center/src/lib/voice/sentence-chunker.spec.ts libs/frontend/command-center/src/lib/voice/status-narrator.ts libs/frontend/command-center/src/lib/voice/status-narrator.spec.ts
```

### B3 — Sentence playback lifecycle

- [lane-proposed] Write set (command-center; estimated 4–7k tokens read + write) — `voice/tts-playback-queue.ts`, `voice/tts-playback-queue.spec.ts`.
- [lane-proposed] Read set — voice/tts-playback-queue.ts:1–176; voice/command-voice-loop.ts:88–207, 363–402, 555–634; design-spec.md:98–145.
- [lane-proposed] Contracts — enqueue(SpeechSentence), setCaptureHold(boolean), setPaused(boolean), invalidate(SpeechGroup), skipCurrent(). Retain `get isPlaying(): boolean` for active audio and `get hasPending(): boolean` for active audio or any eligible unfinished sentence, including held, paused or synthesizing entries. `onState` continues to report sentence transitions.
- [lane-proposed] Dependencies — B2 sentence provenance contract.
- [user-requested] Acceptance and parity — R-P1-3, R-P1b-4/5. Use deferred synth and fake handles. Exercise stale waiting/in-flight/ready entries, held and manually paused resume, late play/ended/error callbacks, getter values during active audio, capture hold, pause, invalidation and drain, unrelated eligibility, restart at sentence start, skip group, output-only mute and object URL release. Parity rows 11–13, 33–35 at queue boundary.
- Required Skills: none

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/tts-playback-queue.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/voice/tts-playback-queue.ts libs/frontend/command-center/src/lib/voice/tts-playback-queue.spec.ts
```

### B4 — Coordinator and private status transport

- [lane-proposed] Write set (command-center, chat; estimated 7–11k tokens read + write) — `model/session-coordinator.ts`, `model/session-coordinator.spec.ts`, `integration/delegation-and-status.spec.ts`, `integration/session-identity-and-lock.spec.ts`, `libs/frontend/chat/src/lib/services/message-sender.service.ts`, `libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts`.
- [lane-proposed] Read set — model/session-coordinator.ts:18–53, 247–381; model/status-context.ts:1–120; chat-state/src/lib/command-center-persona.ts:1–100; integration/session-identity-and-lock.spec.ts:1–64; chat sender:1090–1140 for context routing. At implementation, use the inline options signatures at 643–646, 701–704 and 900–904.
- [lane-proposed] Contracts — `send(content, statusContext?): Promise<boolean>`. Add `commandCenterStatusContext?: string` to the inline `SendMessageOptions & { … }` intersections in `message-sender.service.ts` for `send`, `startNewConversation` and `continueConversation`. The shared `SendMessageOptions` stays in chat-types. Remove `setMuted` and `setVoiceState` from `startVoice` (265–266), remove `mute()` and its writes (271–272), and remove `setVoiceState` from `stopVoiceLocally` (278) and `stop` (293). `startVoice(): void` engages the lock. `stopVoiceLocally(): void` releases it and resets capture levels. B6 owns the mic and output signal transitions. `stop(): Promise<void>` handles confirmed Work abort independently of capture and output.
- [lane-proposed] Dependencies — no upstream contract dependencies. Run the capture-path integration spec after assembling the B6 consumers.
- [user-requested] Acceptance and parity — R-P1-2, R-P1b-5/6. Check human request in optimistic, persisted and reopened messages and persona plus context in existing systemPrompt. Ensure ordinary sends lack status context and busy queued Status keeps context attached to its own send. Keep tab/source ownership in confirmed abort, report RPC failure without falsely setting stopped, and keep capture/output alive. Prove same-session follow-up, new session lock release and workspace guard. Preserve the existing identity, reopen and New-action assertions in `session-identity-and-lock.spec.ts`. Replace the lock-on-mute case with configured capture acquiring the lock, Done and Cancel in tap mode and mic deactivation in continuous capture releasing the device and lock as appropriate to mode with zero `chat:abort` calls, and output Mute leaving capture, lock and draft intact. Verify capture reacquires the lock after release. Parity rows 7–9, 19–21, 31, 36.
- Required Skills: angular-developer

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts
npx jest --config libs/frontend/chat/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/chat/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/model/session-coordinator.ts libs/frontend/command-center/src/lib/model/session-coordinator.spec.ts libs/frontend/command-center/src/lib/integration/delegation-and-status.spec.ts libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts libs/frontend/chat/src/lib/services/message-sender.service.ts libs/frontend/chat/src/lib/services/message-sender.command-center.spec.ts
```

### B5 — Mode persistence and renderer state

- [lane-proposed] Write set (command-center, core; estimated 5–9k tokens read + write) — `model/command-center.store.ts`, `model/command-center.store.spec.ts`, `libs/frontend/core/src/lib/services/app-state.service.ts`, `libs/frontend/core/src/lib/services/app-state.service.spec.ts`.
- [lane-proposed] Read set — model/command-center.store.ts:1–155, 251–328; app-state.service.ts:108–119, 506–512, 775–792, 1188–1203; controller:57–69; design-spec.md:574–588.
- [lane-proposed] Contracts — CommandMicMode and AppStateManager.commandCenterMicMode/setCommandCenterMicMode; store split signals and derived voiceState.
- [lane-proposed] Dependencies — B1 and B3 contracts and B4’s removal of coordinator writes to the legacy voice state and mute fields.
- [user-requested] Acceptance and parity — R-P1b-1/4/5. Test fresh, invalid value and restart for all modes, storage failure fallback and scene state mapping. Keep levels and caption cleanup independent of output mute. Parity rows 14, 18, 34.
- Required Skills: angular-frontend-patterns

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/model/command-center.store.spec.ts
npx jest --config libs/frontend/core/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/core/src/lib/services/app-state.service.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx tsc --noEmit --project libs/frontend/core/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/model/command-center.store.ts libs/frontend/command-center/src/lib/model/command-center.store.spec.ts libs/frontend/core/src/lib/services/app-state.service.ts libs/frontend/core/src/lib/services/app-state.service.spec.ts
```

### B6 — Voice orchestration and controller

- [lane-proposed] Write set (command-center; estimated 10–12k tokens read + write) — `voice/command-voice-loop.ts`, `voice/command-voice-loop.spec.ts`, `components/command-center-page.controller.ts`, `components/command-center-page.controller.spec.ts`, `integration/voice-turn-loop.spec.ts`, `integration/failure-and-fallback.spec.ts`.
- [lane-proposed] Read set — voice/command-voice-loop.ts:88–207, 251–500, 501–718; components/command-center-page.controller.ts:57–245, 325–466; components/command-center-turn-status.ts:15–30, 73–153; voice/pcm-capture.ts:1–200; voice/vad.ts:1–80; design-spec.md:34–188.
- [lane-proposed] Contracts — VoiceLoopOptions.submitDraft; loop finishDraft/exit and mic/output methods; controller submitDraft/stopWork/selectedSessionId/liveDurationMs. Use B3’s `isPlaying` getter for the VAD echo/subthreshold guard and `hasPending` for caption linger and state settling. Use `onState` for sentence-level caption transitions.
- [lane-proposed] Dependencies — B1–B5.
- [user-requested] Acceptance and parity — R-P1-1/3/4/5/6, R-P1b-1–6/8. Extend the controller’s selected-session projection for display and keep trackTurnStatus responsible for turn failure/settlement side effects. In the controller spec, test anchor selection from the root run timestamp with fallback to the matching running-session timestamp, a null live duration with no valid anchor, ticking with a frozen or absent snapshot, and terminal settlement that prefers measured duration or captures elapsed once per run. Switch sessions and back to verify no cross-session anchor reuse, the settled run remains stable, and a late session ID update applies only to the matching selection. Test configured mic start, capture lock acquire/release/reacquire, no abort on mic paths, independent output mute and retry settings. Exercise device/worklet/STT errors and text fallback. Exercise three clips during STT and chat busy, reordered results, silence, capture echo, hands-free first clip, short and long PTT, and zero model calls for noise/cancel/phrase-only. Exercise pending question once, unsupported and approval refusal without chat/RPC, normal same-session follow-up, send false/throw, busy stale resolution and session switch. Test typed-turn serialization and matching replies, normalized speech, progress invalidation, caption start/linger/text fallback, output retry and timeout cleanup, and capture-end latency under overlapping narration. Parity rows 7–8, 10–14, 17–18, 20–22, 26–37.
- Required Skills: angular-frontend-patterns

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/voice/command-voice-loop.ts libs/frontend/command-center/src/lib/voice/command-voice-loop.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.ts libs/frontend/command-center/src/lib/components/command-center-page.controller.spec.ts libs/frontend/command-center/src/lib/integration/voice-turn-loop.spec.ts libs/frontend/command-center/src/lib/integration/failure-and-fallback.spec.ts
```

### B7 — Header, duration and captions

- [lane-proposed] Write set (command-center; estimated 4–8k tokens read + write) — `components/command-center-header.component.ts`, `components/command-center-header.component.spec.ts`, `components/command-session-stats.component.ts`, `components/command-session-stats.component.spec.ts`, `components/command-caption-strip.component.ts`, `components/command-caption-strip.component.spec.ts`.
- [lane-proposed] Read set — components/command-center-header.component.ts:1–100; command-session-stats.component.ts:18–92; command-caption-strip.component.ts:1–160; page HTML:2–15, 121–160; design-spec.md:439–507, 574–585.
- [lane-proposed] Contracts — CommandSessionStatsComponent.liveDurationMs; update `hasDuration` at line 70 to `liveDurationMs() !== null || durationMsOf(snapshot()) !== null`; CommandCaptionStripComponent.micOpen; existing header sessionId/sessionStatus and settings outputs.
- [lane-proposed] Dependencies — B5–B6.
- [user-requested] Acceptance and parity — R-P1-6, R-P1b-4/7. Test selected ID transition, running and terminal badge, and a visible ticking Duration tile with an absent snapshot or one lacking measured duration, including a live value of zero. Test live duration taking precedence over a frozen measured snapshot and measured duration after settlement. Verify absent/positive agent count, known subtotal and estimated cost, token count/estimated and missing tiles. Verify readiness and blocked mic alert/settings, held caption styling, mic-open announcement suppression and existing linger/reduced motion. Parity rows 15–16, 22–25, 34.
- Required Skills: angular-frontend-patterns

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts libs/frontend/command-center/src/lib/components/command-session-stats.component.spec.ts libs/frontend/command-center/src/lib/components/command-caption-strip.component.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/components/command-center-header.component.ts libs/frontend/command-center/src/lib/components/command-center-header.component.spec.ts libs/frontend/command-center/src/lib/components/command-session-stats.component.ts libs/frontend/command-center/src/lib/components/command-session-stats.component.spec.ts libs/frontend/command-center/src/lib/components/command-caption-strip.component.ts libs/frontend/command-center/src/lib/components/command-caption-strip.component.spec.ts
```

### B8 — Mic and output controls

- [lane-proposed] Write set (command-center; estimated 5–9k tokens read + write) — `components/command-mic-controls.component.ts`, `components/command-mic-controls.component.spec.ts`, `components/command-voice-output-controls.component.ts`, `components/command-voice-output-controls.component.spec.ts`, `components/command-voice-hud.component.ts` (delete), `components/command-voice-hud.component.spec.ts` (delete).
- [lane-proposed] Read set — components/command-voice-hud.component.ts:1–112; components/command-dock.component.ts:45–98; design-spec.md:232–278, 300–325, 350–399, 439–584.
- [lane-proposed] Contracts — CommandMicControlsComponent.mode/state and explicit PTT start/end/cancel; CommandVoiceOutputControlsComponent.state and togglePause/skip/toggleMute.
- [lane-proposed] Dependencies — B5–B6; co-land with B10.
- [user-requested] Acceptance and parity — R-P1b-1/4/5/7. Move meters with accessible values and quiet/held/paused feedback. Test all modes, listbox keyboard, menu dismissal and focus, same-button Narrate/Done, pointer capture/lost capture, disabled mode changes, permission/provider recovery and output controls. Remove HUD and port its behavioral tests. Parity rows 7–8, 10–12, 14, 17–18.
- Required Skills: angular-frontend-patterns, frontend-design

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-mic-controls.component.spec.ts libs/frontend/command-center/src/lib/components/command-voice-output-controls.component.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/components/command-mic-controls.component.ts libs/frontend/command-center/src/lib/components/command-mic-controls.component.spec.ts libs/frontend/command-center/src/lib/components/command-voice-output-controls.component.ts libs/frontend/command-center/src/lib/components/command-voice-output-controls.component.spec.ts
```

### B9 — Draft composer and Work controls

- [lane-proposed] Write set (command-center; estimated 5–9k tokens read + write) — `components/command-draft-composer.component.ts`, `components/command-draft-composer.component.spec.ts`, `components/command-session-controls.component.ts`, `components/command-session-controls.component.spec.ts`.
- [lane-proposed] Read set — components/command-session-controls.component.ts:1–110; design-spec.md:232–299, 326–349, 380–399, 401–507, 514–584.
- [lane-proposed] Contracts — CommandDraftComposerComponent draftEdit/submit/retryClip/removeClip/focusDraft; CommandSessionControlsComponent turnAbortable/runningAgents/stopWork.
- [lane-proposed] Dependencies — B5–B6; co-land with B10.
- [user-requested] Acceptance and parity — R-P1b-2/3/5/6/7/8. Test draft editing and retained failed send, retry/removal of failed clips, pending and question badges, sending read-only, Enter/Shift+Enter and IME exclusions. Test Status and Start new, inline confirm safe initial focus and return, Escape consumption, no shortcut, one confirm output and zero cancel output. Parity rows 9, 19–21, 26–27, 34.
- Required Skills: angular-frontend-patterns, frontend-design

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-draft-composer.component.spec.ts libs/frontend/command-center/src/lib/components/command-session-controls.component.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/components/command-draft-composer.component.ts libs/frontend/command-center/src/lib/components/command-draft-composer.component.spec.ts libs/frontend/command-center/src/lib/components/command-session-controls.component.ts libs/frontend/command-center/src/lib/components/command-session-controls.component.spec.ts
```

### B10 — Dock and page integration

- [lane-proposed] Write set (command-center; estimated 8–12k tokens read + write) — `components/command-dock.component.ts`, `components/command-dock.component.spec.ts`, `components/command-center-page.component.ts`, `components/command-center-page.component.html`, `components/command-center-page.component.spec.ts`, `integration/accessibility-list.spec.ts`.
- [lane-proposed] Read set — components/command-dock.component.ts:1–99; command-center-page.component.ts:95–160, 305–405; command-center-page.component.html:1–52, 92–200; design-spec.md:190–230, 380–507, 629–645.
- [lane-proposed] Contracts — CommandDockComponent typed event surface; controller submitDraft(text, source), stopWork(), selectedSessionId, liveDurationMs.
- [lane-proposed] Dependencies — B4–B9.
- [user-requested] Acceptance and parity — R-P1-2/6 and R-P1b-1–8. Wire each dock path to unified finish, focus the pending card on Go to the request, restore draft focus on failed send, wire Undo, bind the selected ID/timing and mic-open caption input. Test page-host shortcut scope, keyup matching, Escape precedence, repeat and IME, background versus focusable Enter, stop confirmation and session switch. Electron: execute parity rows 7–9, 11–12, 14–22, 26–29, 31–37 through the rendered surface. Check light and dark at dock widths 1408/1000/950/800/400, rail resizing, wrapping confirm and clipped menu, focus contrast, reduced motion and screen-reader feedback against §§2–5. Cover webview text/settings and existing host behavior with mocked bridges.
- Required Skills: angular-frontend-patterns, frontend-design

```powershell
npx jest --config libs/frontend/command-center/jest.config.ts --runInBand --coverage=false --runTestsByPath libs/frontend/command-center/src/lib/components/command-dock.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/integration/accessibility-list.spec.ts
npx tsc --noEmit --project libs/frontend/command-center/tsconfig.lib.json
npx eslint libs/frontend/command-center/src/lib/components/command-dock.component.ts libs/frontend/command-center/src/lib/components/command-dock.component.spec.ts libs/frontend/command-center/src/lib/components/command-center-page.component.ts libs/frontend/command-center/src/lib/components/command-center-page.component.html libs/frontend/command-center/src/lib/components/command-center-page.component.spec.ts libs/frontend/command-center/src/lib/integration/accessibility-list.spec.ts
```

## Risks

- [lane-proposed] A terminal STT cue can resolve before an earlier clip. Latch completion once, include all already reserved slots and any open final clip, and verify every accepted clip is represented once. On capture startup cancellation, release any stream obtained after invalidation.
- [lane-proposed] A bookkeeping filter can swallow legitimate budget blockers. Match known internal action phrases, remove only their clause, and verify mixed outcomes and blockers in both narration origins. Stale tracking is for structured work updates with known work IDs. Ordinary reply prose remains eligible.
- [lane-proposed] A generic queued send may defer execution or capture a mutable options object. Verify sender routing and per-request context retention in B4, including actual Electron continuation and queued delivery. Bind completion effects to the initiating tab/workspace and never log or persist the context as user text.
- [lane-proposed] Use the same time base for the coarse renderer clock and selected run anchor to avoid invalid elapsed values.
- [lane-proposed] The approved design assigns persistent mode to provider settings. The existing provider store is host-backed and uses a provider-specific RPC schema. This plan uses the existing renderer AppStateManager preference pattern for the dock setting to keep the implementation in renderer libs. The mode is profile-local. Cross-host shared provider configuration and mic-mode storage have different lifecycles.
- [project-rule] Focused TypeScript checking skips external Angular templates. B10 includes browser/Electron validation and component fixture coverage for layout and keyboard behavior. The coordinating CI gate still needs Angular template compilation.

## Decisions

| Rule | Decision | Options considered | Evidence | Reversible |
| --- | --- | --- | --- | --- |
| user-requested | Remove mic Stop alias, destructive automatic barge-in and single-slot clip retention | Approved removals or previous behavior | decisions.md D9; parity lines 10, 13, 30 | Behavior is approved. Future changes need product direction |
| user-requested | Tap default, three independent control groups, sentence-boundary resume | Approved design choices | context.md:20–24; design-spec §§1–3 and DS5 | User-selectable mode; interaction changes require design revision |
| lane-proposed | Store mode as a validated renderer profile preference | AppStateManager localStorage pattern or extend host provider config and schema | app-state.service.ts:779–786, 1188–1196; provider handler:685–765; renderer scope | Yes, migrate the preference if storage moves |
| lane-proposed | Single draft model with immutable snapshots and pending slots | Append completed STT strings or reserve anchors | design-spec:78–97 and revision finding 7 | Yes, internal representation |
| lane-proposed | Work-item epochs and sentence events | Per-item epochs or clear entire queue on projection change | R-P1-3; status-narrator.ts:47–74 and current playback generation | Yes, queue internals |
| project-rule | Extend sender options and carry context privately with each Status send | Send-scoped option or embed context in user text/tab state | sender:1108–1133; design and R-P1-2 | Yes, internal option; wire contract stays stable |
| lane-proposed | Keep 700 ms hands-free segmentation and acquire mic on demand | Current VAD or new threshold setting; cold capture or warm stream | vad.ts and design-spec:53–73, 612–627 | Yes; record capture startup behavior in Electron |
| lane-proposed | On new STT failure, first completion returns to recovery; explicit retry of Done sends surviving text | Immediately send partial or allow recovery first | design-spec §1.1 sending failure row and §2.9 Done stays enabled | Yes |
| project-rule | Run focused checks and validate Electron before shared-host smoke | Focused project checks and rendered verification | CLAUDE.md:59–65 and user verification commands | Yes, commands can be retargeted to changed files |

### Additional files consulted

Beyond the requested inputs and focus files, the plan used `CLAUDE.md`; Command Center `components/command-center-page.component.ts`, `.html`, `components/command-center-turn-status.ts`, `voice/pcm-capture.ts`, and `voice/vad.ts`; the `jest.config.ts` and `tsconfig.lib.json` files in command-center, chat and core; `libs/backend/rpc-handlers/src/lib/handlers/voice-rpc.handlers.ts:685–780`; and workspace skills under `.claude/skills/{angular-frontend-patterns,angular-developer,frontend-design,ui-ux-designer}/SKILL.md`. Targeted search also sampled `package.json` for Angular 22, `libs/frontend/core/src/lib/services/app-state.service.ts`, its spec and services barrel for preference persistence and exports, Voice provider config declarations and consumer references, and Command Center test references for HUD/voice-loop migration. `AGENTS.md` was absent at the worktree root.

## Revision log

- Round 1 · [user-requested] Addressed findings 1–6. B4 owns the coordinator writer removal and mic-lock integration regression, and B5 depends on that migration. B3 and B6 share the retained playback getters. The status-context field is scoped to the sender’s inline options intersections. B7 covers the live Duration visibility gate, and B6 owns the clock lifecycle cases.

Round 1 also consulted `implementation-plan-review.md` and `libs/frontend/command-center/src/lib/integration/session-identity-and-lock.spec.ts`. The sender read included its option signatures at lines 643–646, 701–704 and 900–904.

