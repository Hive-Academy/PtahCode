import type {
  VoiceCaption,
  VoiceCaptionExit,
  VoiceMicMode,
  VoiceMicState,
  VoiceProviderReadiness,
  VoiceToast,
  VoiceError,
  VoiceOutputState,
  DraftSendError,
} from '../state/voice-state.types';
import type {
  DraftSource,
  NarrationDraftSnapshot,
} from '../model/narration-draft';
import type { CaptureFactories } from './pcm-capture';
import type { AudioElementFactory } from './tts-playback-queue';
import type { HandsFreePreset } from './turn-end';

export type SubmitDraftResult =
  'empty' | 'answered' | 'refused' | 'sent' | 'failed';

/** The voice state of one surface: everything the loop reads, and every write it makes. */
export interface VoiceSurfaceState {
  micMode(): VoiceMicMode;
  micState(): VoiceMicState;
  voiceOutputState(): VoiceOutputState;
  /** Reactive: a `computed` built on `hasPendingSpeechWork` tracks it. */
  voiceSpeechQueued(): boolean;
  provider(): VoiceProviderReadiness;
  caption(): VoiceCaption | null;
  toast(): VoiceToast | null;
  voiceError(): VoiceError | null;
  sendError(): DraftSendError;

  setMicMode(mode: VoiceMicMode): void;
  setMicState(state: VoiceMicState): void;
  setCaptureOpen(open: boolean): void;
  setVoiceActive(active: boolean): void;
  setVoiceOutputState(state: VoiceOutputState): void;
  setVoiceSpeechQueued(queued: boolean): void;
  setProvider(readiness: VoiceProviderReadiness): void;
  setCaption(role: VoiceCaption['role'], text: string): void;
  clearCaption(exit?: VoiceCaptionExit): void;
  setToast(toast: VoiceToast | null): void;
  setVoiceError(error: VoiceError | null): void;
  setSendError(error: DraftSendError): void;
  setDraft(draft: NarrationDraftSnapshot): void;
  updateLevels(input: number, output: number): void;
  resetLevels(): void;
}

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
  /** Extra wait after a clip, in which more speech joins the same draft. Defaults to 2700 ms. */
  readonly continueWindowMs?: number;
  /** Hands-free speed preset controlling class waits from pause start. Defaults to `'normal'`. */
  readonly handsFreePreset?: HandsFreePreset;
  readonly now?: () => number;
}

import type { SpeechScope, SpeechConsent } from './speech-send';
export type { SpeechScope, SpeechGrant, SpeechConsent } from './speech-send';
export type ClipConsent = SpeechConsent;

/** How `beforeSendClip` may get its answer. */
export interface ClipConsentOptions {
  /**
   * `false`: answer only from consent the user already gave and show no
   * question. A provider that would need a question answers `cancelled`, so
   * nothing is sent. Absent or `true`: ask when needed.
   */
  readonly askUser?: boolean;
}

/** What a surface (Command Center, a chat session) gives the voice loop that runs for it. */
/** The scope of one capture start: the press itself, and the voice session around it. */
export interface CaptureScope extends SpeechScope {
  /** True until the voice session ends. A release of the press does not end it. */
  readonly session: SpeechScope;
}

export interface VoiceSurfacePort extends VoiceLoopOptions {
  readonly state: VoiceSurfaceState;
  /**
   * Claims the app-wide voice. Runs before every microphone access, reopens
   * included, so it must be idempotent for a surface that already owns the
   * voice. `false` means the claim was lost: the loop opens nothing and
   * changes no state. Must not reject. `scope.valid()` turns false when the
   * pending start was cancelled, for example by a release of push-to-talk
   * while a question was open: the surface must then claim nothing. The
   * question about a cloud provider uses `scope.session` instead: a release
   * does not close it, so the user can still answer it and the answer is kept.
   */
  readonly beforeOpenCapture: (scope: CaptureScope) => Promise<boolean>;
  /**
   * Runs before each clip leaves the renderer, retries included, and again if
   * the host has another provider by then. `declined` and `unknown` keep the
   * clip as a failed one; `declined` also closes the microphone. Absent: every
   * clip is sent. A pause-time snapshot passes `{ askUser: false }`: it is
   * sent only when consent is already given, and the clip at VAD end asks.
   */
  readonly beforeSendClip: (
    scope: SpeechScope,
    options?: ClipConsentOptions,
  ) => Promise<ClipConsent>;
  /**
   * Runs before each sentence is sent to text-to-speech, and again if the host
   * has another provider by then. Replies and status messages both pass here.
   * `declined` and `unknown` send nothing, turn the output off and keep the
   * text on screen; turning the output on asks again. Absent: every sentence
   * is sent.
   */
  readonly beforeSynthesis: (scope: SpeechScope) => Promise<SpeechConsent>;
  /** False once another surface took the voice; checked after every await of a capture start. */
  readonly isStillOwner: () => boolean;
  /** A start failed or was cancelled while voice is not on: give up the claim, if any. */
  readonly onStartAbandoned?: () => void;
  /** The mic is open: hold other sends to this session. */
  readonly holdSends: () => void;
  /** The mic is closed: release that hold. Never aborts the turn. */
  readonly releaseSends: () => void;
}
