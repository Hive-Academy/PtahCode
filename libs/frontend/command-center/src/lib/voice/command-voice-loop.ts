import { ClaudeRpcService } from '@ptah-extension/core';
import {
  CommandCenterStore,
  type CommandMicMode,
  type CommandMicState,
  type CommandVoiceOutputState,
} from '../model/command-center.store';
import { summarizeVoiceProviders } from '../model/voice-provider-summary';
import { CommandCenterSessionCoordinator } from '../model/session-coordinator';
import {
  NarrationDraft,
  type ClipSlotId,
  type DraftSource,
} from '../model/narration-draft';
import { EnergyVad } from './vad';
import { endsInOpenClause } from './open-clause';
import { isEchoOfSpeech } from './speech-echo';
import {
  PcmCapture,
  type CaptureFactories,
  type PcmClip,
  CaptureError,
} from './pcm-capture';
import { SentenceChunker } from './sentence-chunker';
import { toSpokenText } from './spoken-text';
import { SubmitWindow } from './submit-window';
import {
  filterTranscriptNoise,
  splitNarrationEndPhrase,
} from './transcript-noise';
import {
  TtsPlaybackQueue,
  type AudioElementFactory,
  type SentencePlaybackEvent,
  type SpeechGroup,
  type SpeechSentence,
  browserAudioFactory,
} from './tts-playback-queue';

export type SubmitDraftResult =
  'empty' | 'answered' | 'refused' | 'sent' | 'failed';

export interface VoiceLoopOptions {
  /** Routes a finished draft: pending question, refusal, or an ordinary send. */
  readonly submitDraft: (
    text: string,
    source: DraftSource,
  ) => Promise<SubmitDraftResult>;
  readonly captureFactories?: CaptureFactories;
  readonly audioFactory?: AudioElementFactory;
  /** Identifies an armed turn so the service can correlate its terminal event. */
  readonly onVoiceSend?: (turnToken: number, minPulseSeq?: number) => void;
  /**
   * Publish the first presence synchronously, including push-to-talk starts.
   * `justActivated` is true only on the inactive-to-active transition, so a
   * later reopen in the same voice session (e.g. the next tap/ptt utterance)
   * does not re-baseline over a pulse an already-armed turn is waiting for.
   */
  readonly onCaptureOpened?: (justActivated: boolean) => void;
  readonly onTurnsAbandoned?: () => void;
  /** Optional echo rejection override; browser AEC plus playback-mode VAD handles the default. */
  readonly isIndependentSpeech?: (samples: Float32Array) => boolean;
  /** Silence that ends a hands-free utterance. Defaults to `DEFAULT_COMMAND_ENDPOINT_MS`. */
  readonly endpointMs?: number;
  /** Extra wait after a clip, in which more speech joins the same draft. Defaults to 600 ms. */
  readonly continueWindowMs?: number;
  /** A hands-free draft waits this long, idle, for a follow-up before sending. Defaults to 900 ms. */
  readonly idleJoinWindowMs?: number;
  readonly now?: () => number;
}

export interface VoiceLatencyMark {
  readonly kind: 'cold-worker' | 'warm';
  readonly ms: number;
}

interface QueuedTurn {
  readonly minPulseSeq: number | undefined;
  readonly origin: number | null;
}

interface CancelledDraft {
  readonly text: string;
  readonly source: DraftSource;
  readonly expiresAt: number;
}

/** Spec section 4: the agent line lingers after its audio ends, the user line after its send. */
const AGENT_CAPTION_LINGER_MS = 1200;
const USER_CAPTION_LINGER_MS = 800;
/** A final clip arrives from the worklet after endUtterance(); give it this long. */
const FINAL_CLIP_TIMEOUT_MS = 1500;
const UNDO_WINDOW_MS = 6000;
const PTT_MIN_HOLD_MS = 250;
/** After a hands-free clip, speech that starts inside this window joins the same draft. */
const DEFAULT_CONTINUE_WINDOW_MS = 600;
/**
 * A hands-free draft that finishes while idle waits this long for an
 * immediate follow-up utterance before it sends, so a short burst of quick
 * messages becomes one merged turn instead of several. Distinct from
 * `DEFAULT_CONTINUE_WINDOW_MS`, which joins speech within one still-open
 * draft, not across two already-finished ones. A manual (typed) send always
 * bypasses this window.
 */
const DEFAULT_IDLE_JOIN_WINDOW_MS = 900;
/** While the draft ends in an open clause, the send re-checks this often... */
const OPEN_CLAUSE_RECHECK_MS = 400;
/** ...and while speech has begun but the VAD has not yet confirmed it. */
const ONSET_RECHECK_MS = 100;
/** A pending onset defers the send at most this long, even when frames stop arriving. */
const ONSET_DEFER_MAX_MS = 1500;
/** ...and waits at most this long in total, so a dangling "and" cannot block the send. */
const OPEN_CLAUSE_HOLD_MAX_MS = 2500;
const RECENT_SPOKEN_LIMIT = 6;
const CAPTURING_STATES: readonly CommandMicState[] = [
  'narrating',
  'narration-paused',
  'ptt-held',
  'sending',
];

function sameGroup(a: SpeechGroup, b: SpeechGroup | null): boolean {
  return b !== null && a.key === b.key && a.epoch === b.epoch;
}

function slotKey(id: ClipSlotId): string {
  return `${id.generation}:${id.seq}`;
}

/** Voice transport for the marked Command Center session across page visits. */
export class CommandVoiceLoop {
  private readonly vad = new EnergyVad();
  private readonly playback: TtsPlaybackQueue;
  private readonly draft = new NarrationDraft();
  /** Voice session eligibility for output and turns, independent of the mic device. */
  private active = false;
  private capture: PcmCapture | null = null;
  private pendingStream: MediaStream | null = null;
  private captureEpoch = 0;
  private starting: Promise<boolean> | null = null;
  private utteranceOpen = false;
  /** VAD ended an utterance whose clip the worklet has not returned yet. */
  private clipPending = false;
  private speechDetected = false;
  private pttPressedAt: number | null = null;
  private captureEndedAt: number | null = null;
  private finalClipWaiter: (() => void) | null = null;
  private completion: Promise<SubmitDraftResult | null> | null = null;
  private readonly retainedClips = new Map<string, PcmClip>();
  /** Outstanding transcriptions, keyed to the draft generation they belong to. */
  private readonly inFlight = new Map<Promise<void>, number>();
  private readonly submitWindow = new SubmitWindow();
  private cancelled: CancelledDraft | null = null;
  private outputMuted = false;
  private captureHold = false;
  private readonly groupEpochs = new Map<string, number>();
  private nextSentenceId = 0;
  private readonly sentenceOrigins = new Map<number, number>();
  private readonly synthFailedIds = new Set<number>();
  private pendingSendOrigin: number | null = null;
  private awaitingBoundary = false;
  private awaitingTurnToken: number | null = null;
  private currentReplyOrigin: number | null = null;
  private nextTurnToken = 0;
  private readonly queuedTurns: QueuedTurn[] = [];
  private firstReplyAfterStart = true;
  private lastReply = '';
  private captionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly latencyMarks: VoiceLatencyMark[] = [];
  private autoFinishTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the current open-clause hold began; null when the draft is not held. */
  private holdStartedAt: number | null = null;
  /** The last sentences played aloud, to tell the agent's own echo from the user's words. */
  private readonly recentSpoken: {
    text: string;
    group: SpeechGroup;
    seq: number;
  }[] = [];
  private spokenSeq = 0;
  /** `spokenSeq` when the utterance now captured began. */
  private utteranceSpokenFrom = 0;
  /** When the send began to wait for an unconfirmed onset; null when it does not wait. */
  private onsetDeferredSince: number | null = null;
  /** The speech the utterance now captured began over; `undefined` when the agent was silent. */
  private utteranceOverGroup: SpeechGroup | null | undefined = undefined;
  /** The group of the sentence that played last. */
  private lastSpokenGroup: SpeechGroup | null = null;
  private readonly clipOverGroup = new WeakMap<
    PcmClip,
    { group: SpeechGroup | null; spokenFrom: number }
  >();
  /** The latest clip ended in an open clause, read from the transcript before noise cleanup. */
  private lastClipOpenClause = false;
  /** Hands-free drafts waiting for a possible immediate follow-up before they send merged. */
  private pendingJoin: { texts: string[]; origin: number | null } | null =
    null;
  private joinTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor(
    private readonly store: CommandCenterStore,
    private readonly coordinator: CommandCenterSessionCoordinator,
    private readonly rpc: ClaudeRpcService,
    private readonly options: VoiceLoopOptions,
  ) {
    if (options.endpointMs !== undefined)
      this.vad.setSilenceHangoverMs(options.endpointMs);
    this.playback = new TtsPlaybackQueue(
      (text, sentence) => this.synthesize(text, sentence),
      options.audioFactory ?? browserAudioFactory,
      (_text, _error, sentence) => this.onSpeechFailure(sentence),
      (event) => this.onPlaybackState(event),
    );
  }

  // ---------------------------------------------------------------- output

  private async synthesize(
    text: string,
    sentence: SpeechSentence,
  ): Promise<Blob> {
    try {
      const result = await this.rpc.call(
        'voice:synthesize',
        { text },
        { timeout: 30_000 },
      );
      if (!result.success || !result.data?.ok)
        throw new Error('Speech unavailable');
      const { audioBase64, mimeType } = result.data;
      const binary = atob(audioBase64);
      if (!binary.length) throw new Error('Empty speech audio');
      const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
      return new Blob([bytes], { type: mimeType });
    } catch (error: unknown) {
      // degradation-audit: reported — the queue calls onFailure, which shows the retry toast
      this.synthFailedIds.add(sentence.id);
      throw error;
    }
  }

  private onSpeechFailure(sentence: SpeechSentence): void {
    const synthesis = this.synthFailedIds.delete(sentence.id);
    if (!this.active || this.outputMuted) return;
    this.reportSpeechFailure(synthesis ? 'tts' : 'playback');
  }

  private onPlaybackState(event: SentencePlaybackEvent): void {
    const { sentence } = event;
    if (event.state === 'playing') {
      this.rememberSpoken(sentence);
      this.lastSpokenGroup = sentence.group;
      if (this.active && !this.outputMuted)
        this.showCaption('agent', sentence.text);
      const origin = this.sentenceOrigins.get(sentence.id);
      if (origin !== undefined) {
        this.sentenceOrigins.delete(sentence.id);
        this.latencyMarks.push({
          kind: this.firstReplyAfterStart ? 'cold-worker' : 'warm',
          ms: Math.max(0, this.now() - origin),
        });
        this.firstReplyAfterStart = false;
      }
    } else if (event.state === 'held' || event.state === 'paused') {
      if (this.active && !this.outputMuted)
        this.showCaption('held', sentence.text);
    } else {
      this.sentenceOrigins.delete(sentence.id);
      this.synthFailedIds.delete(sentence.id);
      if (!this.playback.hasPending) {
        const caption = this.store.caption();
        if (caption && caption.role !== 'user')
          this.lingerCaption(AGENT_CAPTION_LINGER_MS);
      }
    }
    this.updateOutputState();
  }

  private rememberSpoken(sentence: SpeechSentence): void {
    this.recentSpoken.push({
      text: sentence.text,
      group: sentence.group,
      seq: this.spokenSeq++,
    });
    if (this.recentSpoken.length > RECENT_SPOKEN_LIMIT)
      this.recentSpoken.shift();
  }

  /** Applies a new hands-free endpoint; the next utterance end uses it. */
  public setEndpointMs(ms: number): void {
    this.vad.setSilenceHangoverMs(ms);
  }

  private updateOutputState(): void {
    let state: CommandVoiceOutputState;
    if (this.outputMuted) state = 'muted';
    else if (!this.playback.hasPending) state = 'silent';
    else if (this.playback.isPaused) state = 'paused';
    else if (this.playback.isPlaying) state = 'speaking';
    else if (this.captureHold) state = 'held';
    // Only synthesizing: "speaking" needs audible audio, so a gap between sentences keeps it.
    else
      state =
        this.store.voiceOutputState() === 'speaking' ? 'speaking' : 'silent';
    this.store.setVoiceOutputState(state);
  }

  private updateCaptureHold(): void {
    const mic = this.store.micState();
    const held =
      CAPTURING_STATES.includes(mic) ||
      (mic === 'hands-free-listening' &&
        (this.utteranceOpen || this.draft.snapshot().pendingClips > 0));
    this.captureHold = held;
    this.playback.setCaptureHold(held);
    this.updateOutputState();
  }

  private now(): number {
    return this.options.now?.() ?? performance.now();
  }

  private reportSpeechFailure(kind: 'tts' | 'playback'): void {
    const message =
      kind === 'tts'
        ? 'Speech synthesis failed. Text is still available; retry voice when ready.'
        : 'Speech playback failed. Text is still available; retry voice when ready.';
    this.store.setVoiceError({ kind, message });
    this.store.setToast({ message, tone: 'error', action: 'retry-speech' });
  }

  private showCaption(role: 'user' | 'agent' | 'held', text: string): void {
    this.clearCaptionTimer();
    this.store.setCaption(role, text);
  }

  /** The line stays readable for `ms` after its audio or send ends, then fades. */
  private lingerCaption(ms: number): void {
    this.clearCaptionTimer();
    this.captionTimer = setTimeout(() => {
      this.captionTimer = null;
      this.store.clearCaption('fade');
    }, ms);
  }

  /** Skip, mute and exit remove the line at once. */
  private cutCaption(): void {
    this.clearCaptionTimer();
    if (this.store.caption()) this.store.clearCaption('cut');
  }

  private clearCaptionTimer(): void {
    if (this.captionTimer === null) return;
    clearTimeout(this.captionTimer);
    this.captionTimer = null;
  }

  /** Next epoch of a speech group; older sentences of the same key are dropped. */
  private nextGroup(key: string): SpeechGroup {
    const epoch = (this.groupEpochs.get(key) ?? 0) + 1;
    this.groupEpochs.set(key, epoch);
    if (epoch > 1) this.playback.invalidate({ key, epoch: epoch - 1 });
    return { key, epoch };
  }

  /** Enqueues already-spoken text sentence by sentence; the first carries the latency origin. */
  private enqueueSpoken(
    spoken: string,
    group: SpeechGroup,
    origin: number | null = null,
  ): void {
    if (!spoken || !this.active || this.outputMuted) return;
    const chunker = new SentenceChunker();
    let first = true;
    for (const text of [...chunker.push(spoken), ...chunker.flush()]) {
      const id = ++this.nextSentenceId;
      if (first && origin !== null) this.sentenceOrigins.set(id, origin);
      first = false;
      this.playback.enqueue({ id, group, text });
    }
    this.updateOutputState();
  }

  private speakStatus(text: string, key: string): void {
    if (!this.active || this.outputMuted) return;
    const spoken = toSpokenText(text, 'status');
    if (spoken) this.enqueueSpoken(spoken, this.nextGroup(key));
  }

  /** True when a finished reply will be spoken aloud rather than only shown. */
  public get speaksReplies(): boolean {
    return this.active && !this.outputMuted && this.store.provider().synthesis;
  }

  /**
   * Resolves once a finish that is currently calling `submitDraft` knows its
   * outcome — the draft is already cleared on a send, or kept with
   * `sendError` set on a failure — and resolves immediately when no send is
   * in flight. Unlike `micState() === 'sending'`, which a finish sets well
   * before it reaches `submitDraft`, awaiting this tells a caller the real
   * outcome of `submitDraft` instead of guessing it from mic state.
   */
  public sendSettled(): Promise<void> {
    return this.submitWindow.settled();
  }

  /**
   * Shows an unspoken reply excerpt as the agent caption. It replaces any pending
   * linger, so an earlier user line cannot fade the reply out early, and then
   * lingers and fades like a spoken agent line (no audio end will clear it).
   */
  public showReplyCaption(text: string): void {
    this.showCaption('agent', text);
    this.lingerCaption(AGENT_CAPTION_LINGER_MS);
  }

  public getLatencyMarks(): readonly VoiceLatencyMark[] {
    return [...this.latencyMarks];
  }

  public toggleOutputMute(): void {
    this.outputMuted = !this.outputMuted;
    this.playback.setMuted(this.outputMuted);
    if (this.outputMuted && this.store.caption()?.role !== 'user')
      this.cutCaption();
    this.updateOutputState();
  }

  public toggleOutputPause(): void {
    if (this.outputMuted) return;
    this.playback.setPaused(!this.playback.isPaused);
    this.updateOutputState();
  }

  /** Cancels the speech the user spoke over; a newer reply of the same key stays. */
  private cancelSpeechGroup(group: SpeechGroup): void {
    this.playback.invalidate(group);
    if (this.store.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /** Skips the current reply's audio; later queued speech still plays. */
  public interruptSpeech(): void {
    this.playback.skipCurrent();
    if (this.store.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /** Stop work: every queued and active reply or status falls silent; mute is unchanged. */
  public silenceSpeech(): void {
    this.playback.skipAll();
    if (this.store.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /**
   * True while Stop work has something of the voice layer's own to act on,
   * with no backend turn. Reads the store's signals (not the playback/buffer
   * fields directly) so a `computed` built on this stays reactive.
   */
  public get hasPendingSpeechWork(): boolean {
    const output = this.store.voiceOutputState();
    return (
      output === 'speaking' || output === 'paused' || output === 'held' ||
      this.store.voiceJoinPending()
    );
  }

  /** Stop work: a buffered-but-unsent join window is kept, not dropped or sent late. */
  public cancelPendingJoin(): void {
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    const pending = this.pendingJoin;
    this.pendingJoin = null;
    this.store.setVoiceJoinPending(false);
    if (pending) {
      this.draft.edit(pending.texts.join('\n'));
      this.publishDraft();
      this.store.setToast({
        message: 'Stopped. Your last message was kept as a draft.',
        tone: 'info',
      });
    }
    // Nothing to close here: the submit window only opens around sendNow's
    // real call (see its own comment), and that never started — Stop fired
    // during the buffering/debounce wait itself.
  }

  public retrySpeech(): void {
    if (!this.lastReply) return;
    this.store.setVoiceError(null);
    this.enqueueSpoken(this.lastReply, this.nextGroup('reply:retry'));
  }

  public onPendingPrompt(summary: string): void {
    this.speakStatus(summary, 'prompt');
  }

  // ----------------------------------------------------------------- turns

  /** The voice service arms a turn for every accepted send. */
  public armTypedTurn(minPulseSeq?: number): void {
    const origin = this.pendingSendOrigin;
    this.pendingSendOrigin = null;
    if (!this.active) return;
    if (this.awaitingBoundary) {
      this.queuedTurns.push({ minPulseSeq, origin });
      return;
    }
    this.beginAwaitingTurn({ minPulseSeq, origin });
  }

  private beginAwaitingTurn(turn: QueuedTurn): void {
    this.awaitingBoundary = true;
    this.awaitingTurnToken = ++this.nextTurnToken;
    this.currentReplyOrigin = turn.origin;
    this.options.onVoiceSend?.(this.awaitingTurnToken, turn.minPulseSeq);
  }

  /**
   * Called after the assistant stream and its tool calls settle. Pass
   * `speak: false` when the caller already showed the reply as a caption and
   * the text itself must not be spoken (e.g. a recap cut to its character
   * cap, unreadable aloud mid-sentence or mid-word).
   */
  public onTurnBoundary(
    assistantText: string,
    turnToken: number,
    speak = true,
  ): void {
    if (
      !this.active ||
      turnToken !== this.awaitingTurnToken ||
      !this.awaitingBoundary
    )
      return;
    this.awaitingBoundary = false;
    this.awaitingTurnToken = null;
    if (this.store.voiceError()?.kind === 'chat')
      this.store.setVoiceError(null);
    if (speak) {
      this.lastReply = toSpokenText(assistantText, 'reply');
      // A stable, shared key: a newer reply's epoch bump invalidates any
      // older, still-unplayed reply (R2) instead of giving each turn its own
      // never-collapsed group.
      this.enqueueSpoken(
        this.lastReply || 'The turn finished without a spoken reply.',
        this.nextGroup('reply'),
        this.lastReply ? this.currentReplyOrigin : null,
      );
    }
    this.finishTurn();
  }

  public abandonTurn(
    turnToken: number,
    outcome?: 'failed' | 'aborted' | 'timed-out',
  ): void {
    if (turnToken !== this.awaitingTurnToken) return;
    this.awaitingTurnToken = null;
    if (outcome === 'failed' || outcome === 'timed-out') {
      const message =
        outcome === 'timed-out'
          ? 'The turn stopped responding. Please try again.'
          : 'The turn could not finish. Please try again.';
      this.store.setVoiceError({ kind: 'chat', message });
      this.speakStatus(message, 'reply');
    }
    this.finishTurn();
  }

  /** Stop work: the awaited turn and every queued one end without narration. */
  public abandonAllTurns(): void {
    this.queuedTurns.length = 0;
    this.cancelPendingJoin();
    if (this.awaitingTurnToken !== null)
      this.abandonTurn(this.awaitingTurnToken, 'aborted');
  }

  private finishTurn(): void {
    this.awaitingBoundary = false;
    this.currentReplyOrigin = null;
    if (this.store.caption()?.role === 'user' && !this.playback.hasPending)
      this.lingerCaption(USER_CAPTION_LINGER_MS);
    const next = this.queuedTurns.shift();
    if (next && this.active) this.beginAwaitingTurn(next);
    // A hands-free burst that arrived mid-turn merged into one buffer instead
    // of queuing per-message (R1); send it now that the turn it waited on ended.
    if (this.pendingJoin) void this.flushJoin();
  }

  // ------------------------------------------------------------------ input

  public async start(): Promise<boolean> {
    if (this.capture) return true;
    if (this.store.micState() === 'sending') return false;
    // PTT opens only under a hold; a bare start (Retry microphone) only clears the error.
    if (this.store.micMode() === 'ptt' && this.pttPressedAt === null) {
      this.store.setVoiceError(null);
      this.settleMic('idle');
      return false;
    }
    if (!this.starting) {
      const starting = this.openCapture().finally(() => {
        if (this.starting === starting) this.starting = null;
      });
      this.starting = starting;
    }
    return this.starting;
  }

  private async openCapture(): Promise<boolean> {
    const epoch = ++this.captureEpoch;
    if (!(await this.providersReady())) return false;
    if (epoch !== this.captureEpoch) return false;
    const factories = this.options.captureFactories;
    const capture = new PcmCapture(
      (samples, timeMs) => this.onFrame(samples, timeMs),
      (clip) => this.onCaptureClip(clip, epoch),
      {
        audioContext: () =>
          factories ? factories.audioContext() : new AudioContext(),
        getUserMedia: async (constraints) => {
          const stream = await (
            factories ?? navigator.mediaDevices
          ).getUserMedia(constraints);
          if (epoch !== this.captureEpoch) {
            stream.getTracks().forEach((track) => track.stop());
            throw new CaptureError('unavailable');
          }
          // The browser owns a live mic while the worklet module loads.
          this.pendingStream = stream;
          return stream;
        },
      },
    );
    try {
      await capture.start();
    } catch (error: unknown) {
      // degradation-audit: reported — typed capture failure is shown to the user with a text fallback
      // A cancelled start (Stop, reset) reports nothing: the user ended voice on purpose.
      if (epoch !== this.captureEpoch) return false;
      const reason =
        error instanceof CaptureError ? error.reason : 'unavailable';
      const voiceError =
        reason === 'denied'
          ? {
              kind: 'mic-denied' as const,
              message: 'Microphone permission was denied.',
            }
          : reason === 'worklet'
            ? {
                kind: 'worklet' as const,
                message: 'Voice capture could not start.',
              }
            : {
                kind: 'mic-unavailable' as const,
                message: 'Microphone is unavailable.',
              };
      this.store.setVoiceError(voiceError);
      this.store.setMicState('error');
      this.store.setToast({ message: voiceError.message, tone: 'error' });
      return false;
    } finally {
      if (epoch === this.captureEpoch) this.pendingStream = null;
    }
    if (epoch !== this.captureEpoch) {
      // A stream obtained after release or exit is closed at once.
      // degradation-audit: optional-capability - the stream is discarded either way
      await capture.stop().catch(() => undefined);
      return false;
    }
    this.capture = capture;
    this.store.setCaptureOpen(true);
    this.store.setVoiceError(null);
    this.store.setSendError(null);
    const justActivated = !this.active;
    if (justActivated) {
      this.active = true;
      this.store.setVoiceActive(true);
      this.firstReplyAfterStart = true;
    }
    this.coordinator.startVoice();
    this.vad.reset();
    this.utteranceOpen = false;
    this.speechDetected = false;
    const mode = this.store.micMode();
    this.store.setMicState(
      mode === 'tap'
        ? 'narrating'
        : mode === 'ptt'
          ? 'ptt-held'
          : 'hands-free-listening',
    );
    this.updateCaptureHold();
    this.options.onCaptureOpened?.(justActivated);
    return true;
  }

  private async providersReady(): Promise<boolean> {
    let config;
    try {
      config = await this.rpc.call(
        'voice:getProviderConfig',
        {},
        { timeout: 10_000 },
      );
    } catch {
      // degradation-audit: reported — provider failure is shown as a safe settings prompt
      config = null;
    }
    if (!config?.success || !config.data?.ok) {
      this.store.setProvider(summarizeVoiceProviders(null));
      this.store.setToast({
        message: 'Voice provider unavailable. Open voice settings or use text.',
        tone: 'error',
      });
      return false;
    }
    const summary = summarizeVoiceProviders(config.data.config);
    this.store.setProvider(summary);
    if (!summary.transcription || !summary.synthesis) {
      this.store.setToast({
        message:
          'Set up the selected voice providers in voice settings, or use text.',
        tone: 'error',
      });
      return false;
    }
    return true;
  }

  public cancelPendingStart(): void {
    if (!this.starting) return;
    this.captureEpoch++;
    this.starting = null;
    this.pendingStream?.getTracks().forEach((track) => track.stop());
    this.pendingStream = null;
  }

  /** Closes the mic device and releases the capture lock synchronously; resolves when stopped. */
  private releaseDevice(): Promise<void> {
    if (this.starting) this.cancelPendingStart();
    else this.captureEpoch++;
    const capture = this.capture;
    this.capture = null;
    this.store.setCaptureOpen(false);
    this.utteranceOpen = false;
    this.clipPending = false;
    this.speechDetected = false;
    this.clearAutoFinish();
    this.holdStartedAt = null;
    this.lastClipOpenClause = false;
    this.onsetDeferredSince = null;
    this.utteranceOverGroup = undefined;
    this.vad.reset();
    if (!capture) return Promise.resolve();
    this.coordinator.stopVoiceLocally();
    this.store.resetLevels();
    // degradation-audit: optional-capability - a device that fails to stop is already released from the loop
    return capture.stop().catch(() => undefined);
  }

  private onFrame(samples: Float32Array, timeMs: number): void {
    const capture = this.capture;
    if (!capture) return;
    const playing = this.playback.isPlaying;
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const rms = Math.sqrt(energy / samples.length);
    this.store.updateLevels(Math.min(1, rms * 5), playing ? 1 : 0);
    // Hands-free keeps listening while a send is admitted; its clips park for the next draft.
    if (
      this.store.micState() === 'sending' &&
      this.store.micMode() !== 'hands-free'
    )
      return;
    const transition = this.vad.processFrame(samples, timeMs, playing);
    const tap = this.store.micMode() === 'tap';
    if (transition === 'start') {
      if (playing && !(this.options.isIndependentSpeech?.(samples) ?? true)) {
        this.vad.reset();
        return;
      }
      // More speech inside the continue window joins the draft: nothing is sent yet.
      this.clearAutoFinish();
      this.holdStartedAt = null;
      this.lastClipOpenClause = false;
      // The sentence being spoken over already played, so its own echo counts too.
      this.utteranceSpokenFrom =
        playing || this.playback.hasPending
          ? Math.max(0, this.spokenSeq - 1)
          : this.spokenSeq;
      this.onsetDeferredSince = null;
      this.utteranceOverGroup =
        playing || this.playback.hasPending ? this.lastSpokenGroup : undefined;
      capture.beginUtterance();
      this.utteranceOpen = true;
      this.speechDetected = true;
      if (tap) this.store.setMicState('narrating');
      this.updateCaptureHold();
    } else if (transition === 'end') {
      if (!this.utteranceOpen) return;
      this.utteranceOpen = false;
      this.captureEndedAt = this.now();
      this.clipPending = true;
      capture.endUtterance();
      if (tap) this.store.setMicState('narration-paused');
      this.updateCaptureHold();
    } else if (transition === 'discard') {
      if (!this.utteranceOpen) return;
      this.utteranceOpen = false;
      capture.discardUtterance();
      this.updateCaptureHold();
      // A cough inside the continue window must not leave the draft unsent.
      this.rearmAutoFinish();
    }
  }

  private onCaptureClip(clip: PcmClip | null, epoch: number): void {
    const waiter = this.finalClipWaiter;
    this.finalClipWaiter = null;
    if (epoch === this.captureEpoch) this.clipPending = false;
    if (clip && epoch === this.captureEpoch) {
      if (this.utteranceOverGroup !== undefined)
        this.clipOverGroup.set(clip, {
          group: this.utteranceOverGroup,
          spokenFrom: this.utteranceSpokenFrom,
        });
      this.utteranceOverGroup = undefined;
      void this.onClip(clip);
      if (
        !waiter &&
        this.store.micMode() === 'hands-free' &&
        this.store.micState() === 'hands-free-listening'
      )
        this.scheduleAutoFinish();
    } else if (!clip && !waiter && epoch === this.captureEpoch) {
      this.rearmAutoFinish();
    }
    waiter?.();
  }

  /** Hands-free: a draft that waits for speech that never came still gets its send check. */
  private rearmAutoFinish(): void {
    if (
      this.active &&
      this.store.micMode() === 'hands-free' &&
      this.store.micState() === 'hands-free-listening' &&
      !this.utteranceOpen &&
      this.autoFinishTimer === null &&
      (this.draft.snapshot().text.trim() !== '' ||
        this.draft.snapshot().pendingClips > 0)
    )
      this.scheduleAutoFinish();
  }

  private clearAutoFinish(): void {
    if (this.autoFinishTimer === null) return;
    clearTimeout(this.autoFinishTimer);
    this.autoFinishTimer = null;
  }

  private scheduleAutoFinish(
    delayMs = this.options.continueWindowMs ?? DEFAULT_CONTINUE_WINDOW_MS,
  ): void {
    this.clearAutoFinish();
    this.autoFinishTimer = setTimeout(() => {
      this.autoFinishTimer = null;
      void this.autoFinishCheck();
    }, delayMs);
  }

  /**
   * Hands-free send gate. The VAD already waited for the endpoint and the continue window
   * passed. The draft goes out unless it ends in an open clause ("... and", a comma) and the
   * hold limit is not used up: then the loop waits for the rest of the thought.
   */
  private async autoFinishCheck(): Promise<void> {
    const ready = (): boolean =>
      this.active &&
      this.store.micMode() === 'hands-free' &&
      this.store.micState() === 'hands-free-listening' &&
      !this.utteranceOpen &&
      !this.clipPending &&
      this.autoFinishTimer === null;
    // Speech that has begun but is not yet confirmed by the VAD still joins this draft.
    let deferCapped = false;
    const onsetPending = (): boolean => {
      if (deferCapped) return false;
      if (
        !this.active ||
        this.store.micMode() !== 'hands-free' ||
        !this.vad.isOnsetPending
      ) {
        this.onsetDeferredSince = null;
        return false;
      }
      const now = this.now();
      this.onsetDeferredSince ??= now;
      // Frames can stop (mic muted, context suspended): the onset then never confirms.
      if (now - this.onsetDeferredSince >= ONSET_DEFER_MAX_MS) {
        // The cap is spent for this onset; a later one starts a fresh count.
        this.onsetDeferredSince = null;
        deferCapped = true;
        return false;
      }
      this.scheduleAutoFinish(ONSET_RECHECK_MS);
      return true;
    };
    if (this.autoFinishTimer === null && onsetPending()) return;
    if (!ready()) return;
    const generation = this.draft.snapshot().generation;
    await this.settleInFlight(generation);
    // Speech that arrived meanwhile owns the next check; a retired draft has nothing to send.
    if (this.autoFinishTimer === null && onsetPending()) return;
    if (!ready() || this.draft.snapshot().generation !== generation) return;
    // A manual send that ran meanwhile and kept the draft is for the user to retry.
    if (this.completion || this.store.sendError()) return;
    if (
      this.lastClipOpenClause ||
      endsInOpenClause(this.draft.snapshot().text)
    ) {
      const now = this.now();
      this.holdStartedAt ??= now;
      const remainingMs = OPEN_CLAUSE_HOLD_MAX_MS - (now - this.holdStartedAt);
      if (remainingMs > 0) {
        this.scheduleAutoFinish(Math.min(OPEN_CLAUSE_RECHECK_MS, remainingMs));
        return;
      }
    }
    this.holdStartedAt = null;
    this.onsetDeferredSince = null;
    this.lastClipOpenClause = false;
    void this.startFinish(true);
  }

  /** Reserves the clip's slot in capture order, then transcribes it; parked while submitting. */
  private async onClip(clip: PcmClip): Promise<void> {
    if (!this.active || this.submitWindow.park(clip)) return;
    const slot = this.draft.reserveClip();
    this.retainedClips.set(slotKey(slot), clip);
    this.publishDraft();
    this.updateCaptureHold();
    await this.track(this.transcribe(slot, clip), slot.generation);
  }

  private async track(work: Promise<void>, generation: number): Promise<void> {
    this.inFlight.set(work, generation);
    try {
      await work;
    } finally {
      this.inFlight.delete(work);
    }
  }

  private async transcribe(slot: ClipSlotId, clip: PcmClip): Promise<void> {
    let transcript: string | null = null;
    try {
      const result = await this.rpc.call('voice:transcribe', clip, {
        timeout: 30_000,
      });
      if (result.success && result.data?.ok)
        transcript = result.data.transcript;
    } catch {
      // degradation-audit: reported — a failed clip stays in the draft with Retry and Remove
      transcript = null;
    }
    // The sent snapshot is read-only: a result that arrives mid-submit applies after it.
    if (this.submitWindow.isOpen) await this.submitWindow.settled();
    // A result for a cancelled or retired draft is dropped.
    if (slot.generation !== this.draft.snapshot().generation) return;
    if (transcript === null) {
      this.draft.settleClip(slot, { state: 'failed' });
      this.publishDraft();
      const message = 'Transcription failed. Retry the clip or use text.';
      this.store.setVoiceError({ kind: 'stt', message });
      this.store.setToast({ message, tone: 'error' });
      this.updateCaptureHold();
      return;
    }
    let text = filterTranscriptNoise(transcript.trim());
    // The cleanup removes a trailing comma or joiner dash, so read the tail before it.
    const openClause = text !== '' && endsInOpenClause(transcript);
    const over = this.clipOverGroup.get(clip);
    const overGroup = over?.group;
    this.clipOverGroup.delete(clip);
    if (text && over !== undefined && overGroup !== undefined) {
      // The user spoke over the agent. The agent's own voice heard again is dropped;
      // real words cancel that speech for good, instead of resuming the same sentence.
      // A reply that began while the clip was transcribed is not the one spoken over.
      // Echo may come from that group or from any sentence played since the utterance began.
      const spokenOver = this.recentSpoken
        .filter(
          (entry) =>
            entry.seq >= over.spokenFrom ||
            (overGroup !== null && sameGroup(entry.group, overGroup)),
        )
        .map((entry) => entry.text);
      if (isEchoOfSpeech(text, spokenOver)) text = '';
      else if (
        overGroup !== null &&
        this.playback.hasPending &&
        sameGroup(overGroup, this.lastSpokenGroup)
      )
        this.cancelSpeechGroup(overGroup);
    }
    let done = false;
    if (this.store.micMode() === 'tap')
      ({ text, done } = splitNarrationEndPhrase(text));
    this.retainedClips.delete(slotKey(slot));
    if (text) {
      this.lastClipOpenClause = openClause;
      this.draft.settleClip(slot, { state: 'text', text });
      this.showCaption('user', text);
    } else {
      this.draft.removeClip(slot);
    }
    this.publishDraft();
    this.updateCaptureHold();
    if (done) void this.finishDraft();
  }

  /** Waits for the transcriptions of one draft generation; a cancelled draft's are not awaited. */
  private async settleInFlight(generation: number): Promise<void> {
    for (;;) {
      const pending = [...this.inFlight]
        .filter(([, owner]) => owner === generation)
        .map(([work]) => work);
      if (pending.length === 0) return;
      await Promise.all(pending);
    }
  }

  private failedSlots(): Set<string> {
    const keys = new Set<string>();
    for (const segment of this.draft.snapshot().segments)
      if (segment.kind === 'clip' && segment.state === 'failed')
        keys.add(slotKey(segment.id));
    return keys;
  }

  /** Ends an open utterance, or one VAD already ended, and waits (bounded) for its final clip. */
  private async closeUtterance(): Promise<void> {
    const capture = this.capture;
    const ending = this.utteranceOpen;
    if (!capture || (!ending && !this.clipPending)) return;
    this.utteranceOpen = false;
    if (ending) this.captureEndedAt = this.now();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arrived = new Promise<void>((resolve) => {
      this.finalClipWaiter = resolve;
      timer = setTimeout(resolve, FINAL_CLIP_TIMEOUT_MS);
    });
    if (ending) capture.endUtterance();
    await arrived;
    if (timer !== null) clearTimeout(timer);
    this.finalClipWaiter = null;
  }

  private publishDraft(): void {
    this.store.setDraft(this.draft.snapshot());
  }

  /** Hands-free paused during a send (device already released) stays paused afterwards. */
  private restingMicState(): CommandMicState {
    if (this.store.micMode() !== 'hands-free') return 'idle';
    if (this.capture) return 'hands-free-listening';
    return this.store.micState() === 'hands-free-paused'
      ? 'hands-free-paused'
      : 'idle';
  }

  private settleMic(state: CommandMicState): void {
    this.store.setMicState(state);
    if (state === 'idle') this.store.resetLevels();
    this.updateCaptureHold();
  }

  /** Done, Enter, Send now, the end phrase and PTT release all finish through here. */
  public finishDraft(): Promise<SubmitDraftResult | null> {
    return this.startFinish(false);
  }

  /**
   * `auto`: a hands-free send at a pause or of parked clips. An empty draft then ends
   * silently, and a draft with any failed clip waits for the user's Retry or Remove.
   */
  private startFinish(auto: boolean): Promise<SubmitDraftResult | null> {
    if (this.completion) return this.completion;
    this.clearAutoFinish();
    this.holdStartedAt = null;
    this.lastClipOpenClause = false;
    this.onsetDeferredSince = null;
    const completion: Promise<SubmitDraftResult | null> = this.runFinish(
      auto,
    ).finally(() => {
      // A finish retired by exit or cancel no longer owns the mic, window or slot.
      if (this.completion !== completion) return;
      this.completion = null;
      // Every exit path, including a generation change mid-finish, leaves 'sending'
      // with the device released outside hands-free, so state and device agree.
      if (this.store.micState() === 'sending') {
        if (this.store.micMode() !== 'hands-free') void this.releaseDevice();
        this.settleMic(this.restingMicState());
      }
      // `sendNow` owns opening and closing the submit window around the
      // real send itself (see its own comment), so there is nothing left
      // to release here.
    });
    this.completion = completion;
    return completion;
  }

  /** Clips that closed while a draft was submitting start the next draft, in capture order. */
  private releaseParkedClips(previous: SubmitDraftResult | null): void {
    const clips = this.submitWindow.close();
    if (clips.length === 0 || !this.active) return;
    for (const clip of clips) void this.onClip(clip);
    // Only a settled send continues hands-free; a kept (failed/refused) draft waits for the user.
    if (
      this.store.micState() === 'hands-free-listening' &&
      (previous === 'sent' || previous === 'empty')
    )
      this.scheduleAutoFinish();
  }

  private async runFinish(auto: boolean): Promise<SubmitDraftResult | null> {
    const mode = this.store.micMode();
    const from = this.store.micState();
    const generation = this.draft.snapshot().generation;
    const failedBefore = this.failedSlots();
    this.store.setSendError(null);
    this.settleMic('sending');
    await this.closeUtterance();
    await this.settleInFlight(generation);
    if (this.draft.snapshot().generation !== generation) return null;
    const failedNow = this.failedSlots();
    const newlyFailed = [...failedNow].some((key) => !failedBefore.has(key));
    if (newlyFailed || (auto && failedNow.size > 0)) {
      // A clip failed STT: nothing is sent; tap returns to narration, PTT releases.
      // Only a manual send goes out around a failure the user had already seen.
      if (mode === 'tap' && this.capture) {
        this.settleMic(from === 'narrating' ? 'narration-paused' : from);
      } else {
        if (mode !== 'hands-free') await this.releaseDevice();
        this.settleMic(this.restingMicState());
      }
      return null;
    }
    if (mode !== 'hands-free') await this.releaseDevice();
    const snapshot = this.draft.snapshot();
    if (snapshot.generation !== generation) return null;
    const text = snapshot.text.trim();
    if (!text) {
      if (!auto)
        this.store.setToast({ message: 'Nothing to send yet.', tone: 'info' });
      this.settleMic(this.restingMicState());
      return 'empty';
    }
    this.pendingSendOrigin =
      snapshot.source === 'voice' ? this.captureEndedAt : null;
    let result: SubmitDraftResult;
    let threw = false;
    // `sendNow` itself owns the submit window, scoped to the real send only
    // (see its own comment) — opening it here too would park a clip that, for
    // the buffered `auto` branch, should instead join the same buffer (R1).
    try {
      result = await this.dispatchOrJoin(text, snapshot.source, auto);
    } catch {
      // degradation-audit: reported — the draft is kept and the failure is shown with retry
      result = 'failed';
      threw = true;
    }
    // An exit or cancel retired this draft mid-send; the next draft owns the mic state.
    if (this.draft.snapshot().generation !== snapshot.generation) return result;
    this.pendingSendOrigin = null;
    if (threw) {
      this.store.setSendError('failed');
      this.store.setToast({
        message: 'Sending failed. Your draft is kept.',
        tone: 'error',
      });
    }
    if (result === 'sent' || result === 'answered') {
      this.draft.clearAccepted(snapshot);
      this.publishDraft();
      if (this.store.caption()?.role === 'user' && !this.playback.hasPending)
        this.lingerCaption(USER_CAPTION_LINGER_MS);
    }
    this.settleMic(this.restingMicState());
    // Closes the window sendNow opened for an immediate send (a no-op for the
    // buffered `auto` branch, whose real send — and so its own close — is
    // still ahead, in flushJoin). Runs after clearAccepted above so
    // sendSettled() never resolves while the draft still shows the sent text.
    this.releaseParkedClips(result);
    return result;
  }

  /**
   * Marks the current reply group stale, then actually dispatches `text` —
   * the one call site both the idle join-window flush and an immediate send
   * (a turn already in flight, or a manual send) go through, so a newer
   * confirmed message always invalidates an older, still-unplayed reply (R2),
   * whichever path sent it.
   *
   * Opens the submit window around the real network call only — not the
   * buffering/debounce that may precede it for an `auto` finish, so a clip
   * arriving while a burst is still merging joins the same buffer (R1)
   * instead of being parked; only a clip arriving during this actual call
   * is parked. The caller closes it (via `releaseParkedClips`), since only
   * the caller knows whether a failure needs restoring first (`flushJoin`)
   * so a parked clip is replayed after that restore, not racing ahead of it.
   */
  private sendNow(text: string, source: DraftSource): Promise<SubmitDraftResult> {
    this.nextGroup('reply');
    this.submitWindow.open();
    return this.options.submitDraft(text, source);
  }

  /** Sends `pending`'s merged text now; a failure restores it as an editable draft. */
  private async flushJoin(): Promise<void> {
    const pending = this.pendingJoin;
    if (!pending) return;
    this.pendingJoin = null;
    this.store.setVoiceJoinPending(false);
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    const mergedText = pending.texts.join('\n');
    // Restore the first message's capture-end as the latency origin for this
    // deferred real send; runFinish already cleared it once dispatchOrJoin's
    // synthetic resolve returned.
    this.pendingSendOrigin = pending.origin;
    let result: SubmitDraftResult = 'failed';
    try {
      result = await this.sendNow(mergedText, 'voice');
    } finally {
      this.pendingSendOrigin = null;
      if (result === 'failed') {
        // Mirrors cancelPendingJoin: a failed send must not lose the merged text.
        this.draft.edit(mergedText);
        this.publishDraft();
        this.store.setSendError('failed');
        this.store.setToast({
          message: 'Sending failed. Your draft is kept.',
          tone: 'error',
        });
      }
      // Closes the window sendNow opened, replaying any clip parked during
      // the real send — after the restore above, so it is appended in
      // capture order rather than racing ahead of it.
      this.releaseParkedClips(result);
    }
  }

  /**
   * A manual send (or a non-voice path) flushes any open hands-free buffer
   * first, then itself. Does not close the submit window sendNow opened:
   * runFinish, the only caller, does that itself once its own `clearAccepted`
   * has run, so `sendSettled()` (and so `submitWindow.close()`'s parked-clip
   * replay) never fires while the draft still shows the just-sent text.
   */
  private async flushJoinThenSend(
    text: string,
    source: DraftSource,
  ): Promise<SubmitDraftResult> {
    if (this.pendingJoin) await this.flushJoin();
    return this.sendNow(text, source);
  }

  /**
   * Every explicit finish — Done, Enter, PTT release, the end phrase, a
   * manual typed send — goes out immediately, unchanged: the user already
   * confirmed that one. Only `auto`, the silence-triggered hands-free finish
   * with nothing else confirming it, joins the pending buffer: a turn
   * already in flight (`awaitingBoundary`) flushes it via `finishTurn` once
   * that turn ends, so several quick ambient messages become one follow-up
   * turn; truly idle, it (re)starts `DEFAULT_IDLE_JOIN_WINDOW_MS` so an
   * immediate follow-up merges into the same send instead of opening its own
   * turn. Resolves 'sent' as soon as the draft is accepted into the buffer —
   * the caller's own cleanup (clearing the draft, releasing the mic) does
   * not need to wait for the real network call.
   */
  private dispatchOrJoin(
    text: string,
    source: DraftSource,
    auto: boolean,
  ): Promise<SubmitDraftResult> {
    if (!auto) return this.flushJoinThenSend(text, source);
    if (this.pendingJoin) this.pendingJoin.texts.push(text);
    // The first message's capture-end is the latency origin for the merged
    // send: `pendingSendOrigin` is cleared the moment this call returns, long
    // before the deferred real send reads it, so it must be kept here instead.
    else this.pendingJoin = { texts: [text], origin: this.pendingSendOrigin };
    this.store.setVoiceJoinPending(true);
    // The real send is deferred to flushJoin; the submit window stays
    // closed until then — sendNow is the only thing that opens it, and it
    // only opens around the real network call (see its own comment).
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    if (!this.awaitingBoundary) {
      this.joinTimer = setTimeout(
        () => {
          this.joinTimer = null;
          void this.flushJoin();
        },
        this.options.idleJoinWindowMs ?? DEFAULT_IDLE_JOIN_WINDOW_MS,
      );
    }
    return Promise.resolve('sent');
  }

  public editDraft(text: string): void {
    if (this.store.micState() === 'sending') return;
    this.draft.edit(text);
    this.store.setSendError(null);
    this.publishDraft();
  }

  /** Discards the draft now; the mic device and lock are released synchronously (tap, PTT). */
  public cancelDraft(): void {
    const snapshot = this.draft.snapshot();
    if (this.utteranceOpen && this.capture) {
      this.capture.discardUtterance();
      this.utteranceOpen = false;
      this.vad.reset();
    }
    this.pttPressedAt = null;
    this.clearAutoFinish();
    this.holdStartedAt = null;
    this.lastClipOpenClause = false;
    this.onsetDeferredSince = null;
    if (this.store.micMode() !== 'hands-free') void this.releaseDevice();
    this.completion = null;
    this.cancelled = snapshot.text.trim()
      ? {
          text: snapshot.text,
          source: snapshot.source,
          expiresAt: this.now() + UNDO_WINDOW_MS,
        }
      : null;
    this.draft.reset();
    this.retainedClips.clear();
    this.submitWindow.discard();
    this.publishDraft();
    this.store.setSendError(null);
    this.settleMic(this.restingMicState());
    if (this.cancelled)
      this.store.setToast({
        message: 'Draft discarded.',
        tone: 'info',
        action: 'undo',
      });
  }

  /** No-op while sending; the cancelled text stays so Undo works once the send settles. */
  public undoCancel(): void {
    if (this.store.micState() === 'sending') return;
    const current = this.draft.snapshot();
    // Undo never overwrites words or clips that arrived after the cancel; the offer stays
    // for when the new draft is sent or cleared (NR-01).
    if (current.text.trim() || current.segments.some((s) => s.kind === 'clip'))
      return;
    const cancelled = this.cancelled;
    this.cancelled = null;
    if (!cancelled || this.now() > cancelled.expiresAt) return;
    this.draft.reset(cancelled.text, cancelled.source);
    this.publishDraft();
    if (this.store.toast()?.action === 'undo') this.store.setToast(null);
  }

  /** No-op while sending; a transcript that lands mid-submit waits for it (see transcribe). */
  public async retryClip(id: ClipSlotId): Promise<void> {
    if (this.store.micState() === 'sending') return;
    const clip = this.retainedClips.get(slotKey(id));
    if (!clip || !this.draft.retryClip(id)) return;
    this.store.setVoiceError(null);
    this.publishDraft();
    await this.track(this.transcribe(id, clip), id.generation);
  }

  public removeClip(id: ClipSlotId): void {
    if (this.store.micState() === 'sending') return;
    this.retainedClips.delete(slotKey(id));
    if (this.draft.removeClip(id)) this.publishDraft();
    this.updateCaptureHold();
  }

  public async startPtt(): Promise<boolean> {
    if (this.store.micMode() !== 'ptt' || this.capture) return false;
    this.pttPressedAt = this.now();
    const started = await this.start();
    if (!started) this.pttPressedAt = null;
    return started;
  }

  public async releasePtt(): Promise<void> {
    if (this.store.micState() !== 'ptt-held') {
      // A release before the mic opens cancels that pending start.
      if (this.pttPressedAt !== null) this.cancelPendingStart();
      this.pttPressedAt = null;
      return;
    }
    const pressedAt = this.pttPressedAt;
    this.pttPressedAt = null;
    const short =
      pressedAt !== null && this.now() - pressedAt < PTT_MIN_HOLD_MS;
    if (short && !this.speechDetected) {
      if (this.utteranceOpen) this.capture?.discardUtterance();
      await this.releaseDevice();
      this.settleMic('idle');
      this.store.setToast({ message: 'Hold to talk.', tone: 'info' });
      return;
    }
    await this.finishDraft();
  }

  /**
   * Hands-free only: releases the mic and its lock without touching the draft. During a
   * send the send still settles; clips parked so far go to the next draft unsent.
   */
  public async pauseListening(): Promise<void> {
    if (this.store.micMode() !== 'hands-free') return;
    if (this.utteranceOpen) this.capture?.discardUtterance();
    await this.releaseDevice();
    this.settleMic('hands-free-paused');
  }

  /** Refused while a capture or send is in progress; retires pending clip anchors. */
  public async setMicMode(mode: CommandMicMode): Promise<boolean> {
    if (CAPTURING_STATES.includes(this.store.micState())) return false;
    if (mode === this.store.micMode()) return true;
    if (this.utteranceOpen) this.capture?.discardUtterance();
    await this.releaseDevice();
    const snapshot = this.draft.snapshot();
    this.draft.reset(snapshot.text, snapshot.source);
    this.retainedClips.clear();
    this.publishDraft();
    this.store.setMicMode(mode);
    this.settleMic('idle');
    return true;
  }

  public async exit(): Promise<void> {
    this.active = false;
    this.store.setVoiceActive(false);
    this.options.onTurnsAbandoned?.();
    this.resetTurnState();
    this.completion = null;
    this.recentSpoken.length = 0;
    this.lastSpokenGroup = null;
    this.draft.reset();
    this.retainedClips.clear();
    // A pending merge buffer's timer must not fire and send after exit.
    if (this.joinTimer) {
      clearTimeout(this.joinTimer);
      this.joinTimer = null;
    }
    this.pendingJoin = null;
    this.store.setVoiceJoinPending(false);
    this.submitWindow.discard();
    this.cancelled = null;
    this.pttPressedAt = null;
    this.publishDraft();
    this.store.setSendError(null);
    if (this.store.toast()?.action === 'undo') this.store.setToast(null);
    this.playback.clear();
    if (this.outputMuted) this.toggleOutputMute();
    this.cutCaption();
    const released = this.releaseDevice();
    this.settleMic('idle');
    await released;
  }

  private resetTurnState(): void {
    this.awaitingBoundary = false;
    this.awaitingTurnToken = null;
    this.currentReplyOrigin = null;
    this.pendingSendOrigin = null;
    this.queuedTurns.length = 0;
    this.sentenceOrigins.clear();
    this.synthFailedIds.clear();
  }
}
