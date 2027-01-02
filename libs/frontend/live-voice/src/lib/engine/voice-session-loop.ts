import { ClaudeRpcService } from '@ptah-extension/core';
import type {
  VoiceMicMode,
  VoiceMicState,
  VoiceOutputState,
} from '../state/voice-state.types';
import { summarizeVoiceProviders } from '../state/voice-provider-summary';
import {
  NarrationDraft,
  type ClipSlotId,
  type DraftSource,
} from '../model/narration-draft';
import {
  DEFAULT_MIN_UTTERANCE_MS,
  DEFAULT_PLAYBACK_START_MS,
  DEFAULT_SPEECH_START_MS,
  EnergyVad,
  LEGACY_MIN_UTTERANCE_MS,
  LEGACY_PLAYBACK_START_MS,
  LEGACY_SPEECH_START_MS,
} from './vad';
import { endsInOpenClause } from './open-clause';
import {
  classifyDraftSegments,
  DEFAULT_HANDS_FREE_PRESET,
  SNAPSHOT_PAUSE_DELAY_MS,
  snapshotAllowed,
  snapshotProviderAllowed,
  waitForClass,
  type HandsFreePreset,
} from './turn-end';
import {
  isControlWord,
  isEchoOfSpeech,
  isEchoTail,
  isQuestion,
} from './speech-echo';
import {
  CAPTURE_PRE_ROLL_MS,
  PcmCapture,
  type PcmClip,
  CaptureError,
} from './pcm-capture';
import { SentenceChunker } from './sentence-chunker';
import {
  authoredSpokenDirectives,
  cleanSpokenChunk,
  ignoredSpokenBlock,
  spokenBlocks,
  toSpokenText,
} from './spoken-text';
import { SubmitWindow } from './submit-window';
import {
  sendSpeech,
  scopeAnd,
  transcriptionRequest,
  synthesisRequest,
  type SpeechScope,
} from './speech-send';
import {
  filterTranscriptNoise,
  isAcknowledgement,
  splitNarrationEndPhrase,
} from './transcript-noise';
import {
  TtsPlaybackQueue,
  type SentencePlaybackEvent,
  type SpeechGroup,
  type SpeechSentence,
  browserAudioFactory,
} from './tts-playback-queue';
import type {
  VoiceSurfacePort,
  SubmitDraftResult,
  VoiceLoopOptions,
} from './voice-surface.port';
import {
  type SpeechRemainder,
  type SpeechRemainderEntry,
} from '../state/live-speech';

export type { SubmitDraftResult, VoiceLoopOptions, VoiceSurfacePort };

export interface VoiceLatencyMark {
  readonly kind: 'cold-worker' | 'warm';
  readonly ms: number;
}

interface QueuedTurn {
  readonly minPulseSeq: number | undefined;
  readonly origin: number | null;
  /** The 'reply' group epoch reserved at the moment this turn was armed. */
  readonly replyEpoch: number;
  /** The unique attempt id reserved at the moment this turn was armed. */
  readonly replyAttempt: number;
  /** True when a queued hands-free 'user' arm deferred its epoch bump until first speech. */
  readonly pendingBump?: boolean;
  /** True when this queued turn came from a `'backend'` arm. */
  readonly backend?: boolean;
  /** Client message id when known, so a steered boundary collapses only its own arm. */
  readonly clientMessageId?: string;
}

interface CancelledDraft {
  readonly text: string;
  readonly source: DraftSource;
  readonly expiresAt: number;
}

interface TrackedSentence {
  readonly id: number;
  readonly text: string;
  played?: boolean;
}

interface ReplyRecord {
  text: string;
  sentences: TrackedSentence[];
  /** The 'reply' group epoch this reply is valid under, kept across a retry's own re-key. */
  readonly epoch: number;
  status: 'active' | 'failed' | 'retrying';
  /** The opening block of a turn: its Retry ends with the turn, as it is stale after the work. */
  opening?: true;
  /** Streamed reply chunk(s) of a turn: Retry survives turn end for unplayed failed sentences. */
  streamed?: true;
  /** An opening whose turn ended: if it still fails, nothing offers its Retry. */
  stale?: true;
  /**
   * Set to a fresh, ever-increasing value each time this record becomes
   * `'failed'`. "The most recent failure owns Retry" means the most recent
   * failure *event*, not the highest attempt id: two attempts can fail out
   * of their own creation order (`MAX_IN_FLIGHT` lets a later attempt's
   * sentence settle before an earlier one's), so Retry's selection compares
   * this, not `attempt` (TASK_2026_2553_03d0 round 5c, re-confirmed round 6).
   */
  failedAt: number;
}

/** Per-block speech group and sticky cut/close state for the current streamed turn. */
interface StreamBlockEntry {
  readonly group: SpeechGroup;
  readonly epoch: number;
  cut: boolean;
  /**
   * The listener cut it: Stop, Skip, mute or barge-in. Such a block stays
   * silent at the turn end, heard or not; any other cut with nothing heard
   * reads the visible text instead.
   */
  userCut?: boolean;
  closed: boolean;
  /**
   * The sentences of this block that were queued for playback, in order, each
   * with what became of it. The turn end needs them after the reply record has
   * dropped an ended sentence.
   */
  readonly sentences: StreamSentence[];
  /** The Retry attempt that speaks this block's failed sentences again. */
  retryAttempt?: number;
  /** A sentence of that Retry failed. */
  retryFailed?: boolean;
  /** A sentence of that Retry started playing. */
  retryHeard?: boolean;
}

interface StreamSentence {
  readonly id: number;
  readonly text: string;
  /** waiting: queued or playing; retried: a Retry speaks it again. */
  state: 'waiting' | 'done' | 'failed' | 'cut' | 'retried';
  /** The listener heard it start, so a later cut does not make it unplayed. */
  heard: boolean;
}

const collapse = (text: string): string => text.replace(/\s+/g, ' ').trim();

/** What follows `prefix` in `text`, ignoring spacing; null when `text` does not start with it. */
function textAfter(text: string, prefix: string): string | null {
  const bare = (value: string): string => value.replace(/\s+/g, '');
  if (!bare(text).startsWith(bare(prefix))) return null;
  let left = bare(prefix).length;
  let at = 0;
  while (left > 0 && at < text.length) {
    if (!/\s/.test(text[at])) left--;
    at++;
  }
  return text.slice(at).trim();
}

/** The speech group key of an opening block: a new user send, Stop, Skip and barge-in cut it on their own. */
const OPENING_KEY = 'reply:opening';
const isReplyKey = (key: string): boolean =>
  key === 'reply' || key === 'reply:retry' || key === OPENING_KEY;

/** Spec section 4: the agent line lingers after its audio ends, the user line after its send. */
const AGENT_CAPTION_LINGER_MS = 1200;
const USER_CAPTION_LINGER_MS = 800;
/** A final clip arrives from the worklet after endUtterance(); give it this long. */
const FINAL_CLIP_TIMEOUT_MS = 1500;
const LATE_CLIP_MESSAGE =
  'The last words did not arrive in time and were left out.';
const UNDO_WINDOW_MS = 6000;
const PTT_MIN_HOLD_MS = 250;
/** Hands-free clips shorter than the legacy 250 ms bar drop known STT cough/thud hallucinations. */
const SHORT_CLIP_HALLUCINATION_MAX_MS = LEGACY_MIN_UTTERANCE_MS;

type DroppedReason =
  'short' | 'noise' | 'echo' | 'control' | 'acknowledgement' | 'late';

interface OverGroupInfo {
  readonly group: SpeechGroup | null;
  /** True when agent audio was playing at the onset, not only queued, held or paused. */
  readonly overPlayback: boolean;
  /** True when speech was playing, held or still being synthesized at the onset. */
  readonly overPending: boolean;
  /** When the voice itself began, without the pre-roll that `clipStart` includes. */
  readonly speechStart: number;
  /** The newest turn with reply speech at the onset; the clip never cuts a later one. */
  readonly newestTurn: number;
  readonly spokenFrom: number;
  readonly clipStart: number;
  readonly clipEnd: number;
  readonly voicedMs?: number;
}

interface ProcessedTranscript {
  readonly rawTranscript: string;
  readonly text: string;
  readonly openClause: boolean;
  readonly done: boolean;
  readonly droppedReason?: DroppedReason;
  /** The control word that cut the audio without being sent. */
  readonly controlWord?: string;
}

type SnapshotOutcome =
  | { readonly ok: true; readonly processed: ProcessedTranscript }
  | {
      readonly ok: false;
      readonly consent?: 'cancelled';
      readonly remediation?: string;
    };

interface PendingSnapshot {
  readonly seq: number;
  readonly exits: number;
  readonly captureEpoch: number;
  readonly generation: number;
  readonly pauseStartedAt: number;
  cancelled: boolean;
  adopted?: {
    readonly slot: ClipSlotId;
    readonly clip: PcmClip;
    readonly exits: number;
  };
  status: 'pending' | 'done' | 'failed';
  result?: ProcessedTranscript;
  promise: Promise<SnapshotOutcome>;
}
/**
 * After a hands-free clip, speech that starts inside this window joins the same draft.
 * Used only as a fallback before the Voice settings "Wait before sending" value arrives
 * via {@link VoiceSessionLoop.setContinueWindowMs}; in practice that value (its default
 * total hands-free wait is about 4 s: VAD endpoint plus this window) always wins. This
 * window, not the VAD endpoint, carries the configurable wait: the clip has already
 * ended and transcription already started by the time this window opens, so
 * transcription stays as responsive as before, and speech that resumes inside the
 * window still joins the same draft.
 */
export const DEFAULT_CONTINUE_WINDOW_MS = 2700;
/** While the draft ends in an open clause, the send re-checks this often... */
const OPEN_CLAUSE_RECHECK_MS = 400;
/** ...and while speech has begun but the VAD has not yet confirmed it. */
const ONSET_RECHECK_MS = 100;
/** A pending onset defers the send at most this long, even when frames stop arriving. */
const ONSET_DEFER_MAX_MS = 1500;
/**
 * ...and waits at most this long in total, so a dangling "and" cannot block the send.
 * Only a draft already recognized as an open clause pays this cost, so a complete
 * sentence is never slowed down by it. Added to the now-larger default wait above, an
 * open clause already waits clearly longer than a complete sentence, so this value is
 * unchanged.
 */
const OPEN_CLAUSE_HOLD_MAX_MS = 2500;
const RECENT_SPOKEN_LIMIT = 6;
/**
 * A sentence that ended this long before a clip's own capture window still
 * counts as a possible echo of that clip: the output device, the room and
 * the echo-cancellation path all add their own delay after the sentence's
 * own `endedAt`, which is not itself measured (TASK_2026_2553_03d0
 * CodeRabbit #1961 finding 1 follow-up).
 */
const ECHO_TAIL_TOLERANCE_MS = 250;
/** A 1–2 word clip is the echo of an ended sentence only when its voice began this soon after. */
const SHORT_ECHO_TAIL_MS = 200;
/** An "okay" over playback answers a question that is playing or ended at most this long ago. */
const ANSWER_WINDOW_MS = 3000;
const CAPTURING_STATES: readonly VoiceMicState[] = [
  'narrating',
  'narration-paused',
  'ptt-held',
  'sending',
];

function sameGroup(a: SpeechGroup, b: SpeechGroup | null): boolean {
  return (
    b !== null &&
    a.key === b.key &&
    a.epoch === b.epoch &&
    a.attempt === b.attempt
  );
}

function slotKey(id: ClipSlotId): string {
  return `${id.generation}:${id.seq}`;
}

/** Local speech files are missing; the message says how to repair it. */
class SpeechFilesMissingError extends Error {}

/** The queue dropped the sentence before its text was sent. The queue ignores it. */
class SpeechCancelledError extends Error {}

/** The surface did not approve sending this text to the speech provider. */
class SpeechNotApprovedError extends Error {
  public constructor(public readonly reason: 'declined' | 'unknown') {
    super('The text was not sent for speech.');
  }
}

/** Voice transport for the marked Command Center session across page visits. */
export class VoiceSessionLoop {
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
  /** True when the current/closing utterance began via VAD start (speech-level energy). */
  private utteranceHadVadStart = false;
  /** Clips that passed VAD start and may trigger a drop notice if discarded post-STT. */
  private readonly vadStartedClips = new WeakSet<PcmClip>();
  /** VAD ended an utterance whose clip the worklet has not returned yet. */
  private clipPending = false;
  private ignoreClosingClip = false;
  private speechDetected = false;
  private pttPressedAt: number | null = null;
  private pttPressId: number | null = null;
  private nextPttPressId = 0;
  private captureEndedAt: number | null = null;
  private finalClipWaiter: (() => void) | null = null;
  private completion: Promise<SubmitDraftResult | null> | null = null;
  private readonly retainedClips = new Map<string, PcmClip>();
  /** Outstanding transcriptions, keyed to the draft generation they belong to. */
  private readonly inFlight = new Map<Promise<void>, number>();
  private nonRetrySettledSeq = 0;
  private readonly submitWindow = new SubmitWindow();
  /** Rises on every exit, so a finish that still waits for a transcript sends nothing after one. */
  private exits = 0;
  /** The draft generation that opened the submit window, so a stale send cannot close a later one. */
  private submitWindowOwnerGeneration: number | null = null;
  private cancelled: CancelledDraft | null = null;
  private outputMuted = false;
  private captureHold = false;
  private readonly groupEpochs = new Map<string, number>();
  /** Unique id for the next speech group, orthogonal to `groupEpochs`: it tells apart distinct
   *  replies that share one epoch (every 'backend' arm, TASK_2026_2553_03d0 defect 2), so Skip,
   *  Stop and Retry can target one specific reply instead of the whole shared epoch. */
  private nextAttempt = 0;
  private nextSentenceId = 0;
  private readonly sentenceOrigins = new Map<number, number>();
  private pendingSendOrigin: number | null = null;
  private awaitingBoundary = false;
  private awaitingTurnToken: number | null = null;
  private currentReplyOrigin: number | null = null;
  /** The 'reply' group epoch reserved for the turn now awaited; null while none is. */
  private currentReplyEpoch: number | null = null;
  /** The attempt id reserved for the turn now awaited; null while none is. */
  private currentReplyAttempt: number | null = null;
  /** Client message id of the turn now awaited, when known. */
  private currentClientMessageId: string | null = null;
  /** True when the currently awaited turn was promoted from `queuedTurns`. */
  private currentWasQueued = false;
  /** Highest 'reply' epoch reserved so far, keeping queued hands-free arms monotonic. */
  private reservedReplyEpoch = 0;
  /** True while the awaited turn has a deferred 'user' bump waiting for its first speech. */
  private currentPendingBump = false;
  private nextTurnToken = 0;
  private readonly queuedTurns: QueuedTurn[] = [];
  private firstReplyAfterStart = true;
  /**
   * One record per reply currently reachable by Retry, keyed by its current attempt id
   * (TASK_2026_2553_03d0 round 6). `'active'` while still in the queue with no failure seen
   * yet; `'failed'` once a sentence of it fails, kept until it is retried to success, retried
   * to a new failure (re-keyed under the new attempt), superseded by a newer user send, or the
   * loop exits; `'retrying'` while its own retry attempt is in flight, during which Retry has
   * no target at all. A record exists only once at least one sentence of it was actually
   * enqueued; a reply that chunks to nothing, or that mute/inactivity drops before enqueuing,
   * never gets one.
   */
  private readonly replies = new Map<number, ReplyRecord>();
  private lastEnqueuedSentences: TrackedSentence[] = [];
  private readonly streamBlocks = new Map<string, StreamBlockEntry>();
  private readonly failedSentenceIds = new Set<number>();
  private retryingDiscard = false;
  /** True while a listener action (Stop, Skip, mute, barge-in) cuts speech. */
  private userCutting = false;
  private nextFailureSeq = 0;
  private captionTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly latencyMarks: VoiceLatencyMark[] = [];
  // Compare speech onset, not when transcription resolves. A late snapshot
  // or clip captured before the restore must not authorize an automatic send.
  private draftRestoredAt: number | null = null;
  private autoFinishTimer: ReturnType<typeof setTimeout> | null = null;
  /** When the current open-clause hold began; null when the draft is not held. */
  private holdStartedAt: number | null = null;
  /**
   * The last sentences played aloud, to tell the agent's own echo from the
   * user's words. `endedAt` is `undefined` while the sentence is still
   * playing (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up).
   */
  private readonly recentSpoken: {
    id: number;
    text: string;
    group: SpeechGroup;
    seq: number;
    startedAt: number;
    endedAt: number | undefined;
    /** False while it plays, and for a sentence that was held, paused or cut. */
    playedToEnd: boolean;
  }[] = [];
  private spokenSeq = 0;
  /** `spokenSeq` when the utterance now captured began. */
  private utteranceSpokenFrom = 0;
  /**
   * The earliest moment the utterance now captured could actually have
   * begun, given the capture's own pre-roll and the VAD's onset
   * confirmation time: a sentence that ended at or after this moment is
   * still a possible echo even if it is of a different attempt and the
   * sequence test above does not reach it (TASK_2026_2553_03d0 CodeRabbit
   * #1961 finding 1 follow-up).
   */
  private utteranceClipStart = 0;
  /**
   * When the utterance now captured actually ended, closing its own echo
   * window at the other end: a reply that only starts well after this is
   * not a candidate for this clip's echo filter, however long the clip
   * itself later takes to transcribe or retry (TASK_2026_2553_03d0
   * CodeRabbit #1961 finding 1 follow-up #2).
   */
  private utteranceClipEnd = 0;
  /** When the send began to wait for an unconfirmed onset; null when it does not wait. */
  private onsetDeferredSince: number | null = null;
  /** The speech the utterance now captured began over; `undefined` when the agent was silent. */
  private utteranceOverGroup: SpeechGroup | null | undefined = undefined;
  /** Agent audio was playing when the utterance now captured began. */
  private utteranceOverPlayback = false;
  /** Speech was playing or queued when the utterance now captured began. */
  private utteranceOverPending = false;
  /** The newest turn that has put reply speech in the queue. */
  private newestReplyTurn = 0;
  /** `newestReplyTurn` when the utterance now captured began. */
  private utteranceNewestTurn = 0;
  /** When the voice of the utterance now captured began. */
  private utteranceSpeechStart = 0;
  /** The last "Stopped." notice; an empty push-to-talk release must not replace it. */
  private controlNotice: ReturnType<VoiceSurfacePort['state']['toast']> = null;
  /** Voiced duration (ms) of the latest VAD-ended utterance, passed to the clip's transcript check. */
  private utteranceClipVoicedMs: number | undefined = undefined;
  /** The group of the sentence that played last. */
  private lastSpokenGroup: SpeechGroup | null = null;
  private readonly clipOverGroup = new WeakMap<PcmClip, OverGroupInfo>();
  /** The latest clip ended in an open clause, read from the transcript before noise cleanup. */
  private lastClipOpenClause = false;
  /** Live continue window from Voice settings; `undefined` until `setContinueWindowMs` runs. */
  private continueWindowMsOverride: number | undefined;
  private handsFreePreset: HandsFreePreset = DEFAULT_HANDS_FREE_PRESET;
  private snapshotTimer: ReturnType<typeof setTimeout> | null = null;
  private autoFinishMicrotaskToken = 0;
  private pauseStartedAt: number | null = null;
  private lastPauseStartedAt: number | null = null;
  private nextSnapshotSeq = 0;
  private activeSnapshot: PendingSnapshot | null = null;
  private readonly adoptedSnapshots = new WeakMap<PcmClip, PendingSnapshot>();
  private readonly slotRawText = new Map<string, string>();

  public constructor(
    private readonly port: VoiceSurfacePort,
    private readonly rpc: ClaudeRpcService,
  ) {
    if (port.endpointMs !== undefined)
      this.vad.setSilenceHangoverMs(port.endpointMs);
    if (port.handsFreePreset !== undefined)
      this.handsFreePreset = port.handsFreePreset;
    this.syncVadForMode();
    this.playback = new TtsPlaybackQueue(
      (text, sentence, scope) => this.synthesize(text, sentence, scope),
      port.audioFactory ?? browserAudioFactory,
      (_text, error, sentence, stage) =>
        this.onSpeechFailure(error, sentence, stage),
      (event) => this.onPlaybackState(event),
    );
  }

  // ---------------------------------------------------------------- output

  private async synthesize(
    text: string,
    _sentence: SpeechSentence,
    queueScope: SpeechScope,
  ): Promise<Blob> {
    const exits = this.exits;
    const scope = scopeAnd(
      queueScope,
      () => this.active && this.exits === exits && this.port.isStillOwner(),
    );
    if (!scope.valid()) throw new SpeechCancelledError();
    const outcome = await sendSpeech(
      this.rpc,
      synthesisRequest({ text }),
      async () => {
        const consent = await this.port.beforeSynthesis(scope);
        return typeof consent === 'string'
          ? consent
          : {
              providerId: consent.providerId,
              valid: () => consent.valid() && scope.valid(),
            };
      },
      30_000,
    );
    if (outcome.kind === 'not-sent') {
      if (outcome.reason === 'cancelled' || !scope.valid())
        throw new SpeechCancelledError();
      throw new SpeechNotApprovedError(outcome.reason);
    }
    const result = outcome.result;
    if (result.data?.ok === false && result.data.remediation)
      throw new SpeechFilesMissingError(result.data.remediation);
    if (!result.success || !result.data?.ok)
      throw new Error('Speech unavailable');
    const { audioBase64, mimeType } = result.data;
    const binary = atob(audioBase64);
    if (!binary.length) throw new Error('Empty speech audio');
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    return new Blob([bytes], { type: mimeType });
  }

  /**
   * No text goes to the cloud after a refusal. Only an explicit refusal mutes
   * output; a failed settings read (`unknown`) keeps output unmuted and offers
   * Retry so the next sentence tries again.
   */
  private onSpeechNotApproved(
    reason: 'declined' | 'unknown',
    showRetry: boolean,
  ): void {
    if (reason === 'declined' && !this.outputMuted) this.toggleOutputMute();
    const message =
      reason === 'declined'
        ? 'Replies are not spoken, because sending them to the speech provider was declined. The text stays on screen. Turn the sound on to be asked again.'
        : 'Could not read the voice settings, so replies are not spoken. The text stays on screen.';
    this.port.state.setToast(
      reason === 'unknown' && showRetry
        ? { message, tone: 'error', action: 'retry-speech' }
        : { message, tone: 'error' },
    );
  }

  private onSpeechFailure(
    error: unknown,
    sentence: SpeechSentence,
    stage: 'synthesis' | 'playback',
  ): void {
    this.failedSentenceIds.add(sentence.id);
    // Identifies the specific reply that failed by its unique attempt id, not
    // by the shared 'reply' epoch several backend replies can share, so a
    // later, unrelated reply's own boundary cannot clobber what Retry acts on
    // (TASK_2026_2553_03d0 round 5 #2). Left as `'failed'` rather than
    // deleted here: a multi-sentence reply shares one attempt across several
    // sentences, and a later sentence of this same attempt can still fail
    // after this one does (round 5c). `onPlaybackState`'s terminal branch
    // deletes the record once nothing of this attempt is left in the queue.
    const { key, attempt } = sentence.group;
    const isReply = isReplyKey(key);
    let staleOpening = false;
    if (isReply) {
      const record = this.replies.get(attempt);
      // No record for this attempt means it has already been replaced by its
      // own retry (or otherwise cleared): this failure is stale and nothing
      // in the UI still refers to it, so report nothing for it (round 7
      // finding 1's late-result case).
      if (!record) return;
      if (record.stale) {
        staleOpening = true;
        // The opening of a turn that ended: its failure is not worth a Retry.
        this.replies.delete(attempt);
        if (!(error instanceof SpeechNotApprovedError)) return;
      } else {
        const failedSentence = record.sentences.find(
          (entry) => entry.id === sentence.id,
        );
        if (failedSentence) {
          failedSentence.played = false;
          record.text = this.unplayedReplyText(record.sentences);
        }
        record.status = 'failed';
        record.failedAt = ++this.nextFailureSeq;
        // The record that was just marked `'failed'` is now the newest failure
        // at its epoch, so any other `'failed'` record at that epoch is
        // provably superseded; once its own queue has also drained, nothing
        // can ever select or re-fail it again, so it is safe to drop now
        // rather than let it sit in the map forever (round 7 finding 3).
        for (const [otherAttempt, other] of this.replies) {
          if (
            other !== record &&
            other.status === 'failed' &&
            other.epoch === record.epoch &&
            !this.playback.hasAttempt(otherAttempt)
          )
            this.replies.delete(otherAttempt);
        }
      }
    }
    if (error instanceof SpeechNotApprovedError) {
      if (this.active && !this.outputMuted)
        this.onSpeechNotApproved(error.reason, isReply && !staleOpening);
      return;
    }
    if (!this.active || this.outputMuted) return;
    // A non-reply failure (e.g. a pending-prompt status message) has nothing
    // for Retry to act on, so its toast must not offer the action
    // (TASK_2026_2553_03d0 round 6 finding 4).
    this.reportSpeechFailure(
      stage === 'synthesis' ? 'tts' : 'playback',
      isReply,
      error instanceof SpeechFilesMissingError ? error.message : null,
    );
  }

  private onPlaybackState(event: SentencePlaybackEvent): void {
    const { sentence } = event;
    if (event.state === 'playing') {
      this.rememberSpoken(sentence);
      this.lastSpokenGroup = sentence.group;
      this.markStreamSentence(sentence, 'playing', false);
      if (isReplyKey(sentence.group.key)) {
        const record = this.replies.get(sentence.group.attempt);
        const playedSentence =
          record?.opening || record?.streamed
            ? record.sentences.find((entry) => entry.id === sentence.id)
            : undefined;
        if (record && playedSentence) {
          playedSentence.played = true;
          const nextText = this.unplayedReplyText(record.sentences);
          if (nextText) record.text = nextText;
        }
      }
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
      this.closeSpokenEntry(sentence);
      if (isReplyKey(sentence.group.key)) {
        const record = this.replies.get(sentence.group.attempt);
        const parkedSentence = record?.sentences.find(
          (entry) => entry.id === sentence.id,
        );
        if (record && parkedSentence) {
          parkedSentence.played = false;
          record.text = this.unplayedReplyText(record.sentences);
        }
      }
      if (this.active && !this.outputMuted)
        this.showCaption('held', sentence.text);
    } else {
      this.closeSpokenEntry(sentence, event.state === 'ended');
      this.sentenceOrigins.delete(sentence.id);
      // Nothing of this attempt is left anywhere in the queue (active or
      // pending): a multi-sentence reply shares one attempt across several
      // sentences, so this only fires once the last of them has settled. A
      // record that never failed leaves immediately; a `'failed'` one stays
      // for Retry (TASK_2026_2553_03d0 round 6).
      const { key, epoch, attempt } = sentence.group;
      const failedDiscard =
        event.state === 'discarded' &&
        this.failedSentenceIds.delete(sentence.id);
      this.markStreamSentence(sentence, event.state, failedDiscard);
      if (
        event.state === 'discarded' &&
        !this.retryingDiscard &&
        !failedDiscard
      ) {
        this.cutStreamBlocks(
          (entry) =>
            (entry.group.key === key &&
              entry.group.epoch === epoch &&
              entry.group.attempt === attempt) ||
            // A skipped Retry sentence cuts the block it speaks again.
            entry.retryAttempt === attempt,
        );
      }
      if (isReplyKey(key)) {
        const record = this.replies.get(attempt);
        if (record && event.state === 'ended') {
          record.sentences = record.sentences.filter(
            (entry) => entry.id !== sentence.id,
          );
          const nextText = this.unplayedReplyText(record.sentences);
          if (nextText) record.text = nextText;
        }
        if (
          !this.playback.hasAttempt(attempt) &&
          (record?.status !== 'failed' || this.isSupersededFailure(record))
        )
          this.replies.delete(attempt);
      }
      if (!this.playback.hasPending) {
        const caption = this.port.state.caption();
        if (caption && caption.role !== 'user')
          this.lingerCaption(AGENT_CAPTION_LINGER_MS);
      }
    }
    this.updateOutputState();
  }

  private rememberSpoken(sentence: SpeechSentence): void {
    this.recentSpoken.push({
      id: sentence.id,
      text: sentence.text,
      group: sentence.group,
      seq: this.spokenSeq++,
      startedAt: this.now(),
      endedAt: undefined,
      playedToEnd: false,
    });
    if (this.recentSpoken.length > RECENT_SPOKEN_LIMIT)
      this.recentSpoken.shift();
  }

  /** Closes the still-open `recentSpoken` entry this sentence played, if any is left. */
  private closeSpokenEntry(
    sentence: SpeechSentence,
    playedToEnd = false,
  ): void {
    const entry = this.recentSpoken.find(
      (candidate) =>
        candidate.id === sentence.id && candidate.endedAt === undefined,
    );
    if (!entry) return;
    entry.endedAt = this.now();
    entry.playedToEnd = playedToEnd;
  }

  /**
   * Enqueues a reply or status message and, only if at least one sentence was
   * actually enqueued, creates or re-keys its `ReplyRecord` (TASK_2026_2553_03d0
   * round 6). `replace`, when given, removes that other attempt's record first
   * — used by a retry to re-key the failed record it is retrying under its own
   * new attempt id, so the same record (not a second one) ends up `'failed'`
   * again if this retry itself fails, and leaves the map the moment it does
   * not. Unlike `recentSpoken`, the map is not size-capped: a fixed-size cap
   * could evict a record whose synthesis is still in flight (round 5b #1), so
   * only an actual lifecycle event may remove one.
   */
  private submitReply(
    text: string,
    group: SpeechGroup,
    epoch: number,
    status: 'active' | 'retrying',
    origin: number | null,
    replace?: number,
  ): void {
    const enqueued = this.enqueueSpoken(text, group, origin);
    const sentences = enqueued > 0 ? this.takeEnqueuedSentences(text) : [];
    // A retry of an opening is still an opening.
    const replaced =
      replace === undefined ? undefined : this.replies.get(replace);
    if (replace !== undefined) this.replies.delete(replace);
    if (enqueued > 0)
      this.replies.set(group.attempt, {
        text,
        sentences,
        epoch,
        status,
        failedAt: 0,
        ...(replaced?.opening && { opening: true as const }),
        ...(replaced?.streamed && { streamed: true as const }),
      });
  }

  private takeEnqueuedSentences(fallbackText: string): TrackedSentence[] {
    const captured = this.lastEnqueuedSentences;
    this.lastEnqueuedSentences = [];
    return captured.length > 0 ? captured : [{ id: -1, text: fallbackText }];
  }

  private unplayedReplyText(sentences: readonly TrackedSentence[]): string {
    return sentences
      .filter((entry) => !entry.played)
      .map((entry) => entry.text)
      .join(' ');
  }

  /** Applies a new hands-free endpoint; the next utterance end uses it. */
  public setEndpointMs(ms: number): void {
    this.vad.setSilenceHangoverMs(ms);
  }

  /** Applies a new continue window; the next scheduled auto-finish uses it. */
  public setContinueWindowMs(ms: number): void {
    this.continueWindowMsOverride = ms;
  }

  /** Applies the hands-free speed preset controlling class waits from pause start. */
  public setHandsFreePreset(preset: HandsFreePreset): void {
    this.handsFreePreset = preset;
  }

  private updateOutputState(): void {
    let state: VoiceOutputState;
    if (this.outputMuted) state = 'muted';
    else if (!this.playback.hasPending) state = 'silent';
    else if (this.playback.isPaused) state = 'paused';
    else if (this.playback.isPlaying) state = 'speaking';
    else if (this.captureHold) state = 'held';
    // Only synthesizing: "speaking" needs audible audio, so a gap between sentences keeps it.
    else
      state =
        this.port.state.voiceOutputState() === 'speaking'
          ? 'speaking'
          : 'silent';
    this.port.state.setVoiceOutputState(state);
    // Reactive and true as soon as something is queued or synthesizing, even
    // before `state` itself turns audible — so Stop stays visible and able
    // to cancel it through that gap, not only once audio actually starts.
    this.port.state.setVoiceSpeechQueued(this.playback.hasPending);
  }

  private updateCaptureHold(): void {
    const mic = this.port.state.micState();
    const held =
      CAPTURING_STATES.includes(mic) ||
      (mic === 'hands-free-listening' &&
        (this.utteranceOpen || this.draft.snapshot().pendingClips > 0));
    this.captureHold = held;
    this.playback.setCaptureHold(held);
    this.updateOutputState();
  }

  private now(): number {
    return this.port.now?.() ?? performance.now();
  }

  private reportSpeechFailure(
    kind: 'tts' | 'playback',
    showRetry: boolean,
    remediation: string | null,
  ): void {
    const message =
      remediation ??
      (kind === 'tts'
        ? 'Speech synthesis failed. Text is still available; retry voice when ready.'
        : 'Speech playback failed. Text is still available; retry voice when ready.');
    this.port.state.setVoiceError({
      kind: remediation ? 'assets' : kind,
      message,
    });
    this.port.state.setToast(
      showRetry
        ? { message, tone: 'error', action: 'retry-speech' }
        : { message, tone: 'error' },
    );
  }

  private showCaption(role: 'user' | 'agent' | 'held', text: string): void {
    this.clearCaptionTimer();
    this.port.state.setCaption(role, text);
  }

  /** The line stays readable for `ms` after its audio or send ends, then fades. */
  private lingerCaption(ms: number): void {
    this.clearCaptionTimer();
    this.captionTimer = setTimeout(() => {
      this.captionTimer = null;
      this.port.state.clearCaption('fade');
    }, ms);
  }

  /** Skip, mute and exit remove the line at once. */
  private cutCaption(): void {
    this.clearCaptionTimer();
    if (this.port.state.caption()) this.port.state.clearCaption('cut');
  }

  private clearCaptionTimer(): void {
    if (this.captionTimer === null) return;
    clearTimeout(this.captionTimer);
    this.captionTimer = null;
  }

  /**
   * Next epoch of a speech group; older sentences of the same key are
   * dropped. `keepAttempt`, when given, is an attempt this bump must not
   * invalidate (its own active sentence keeps playing) nor any attempt
   * after it, even though the threshold would otherwise reach that far
   * (TASK_2026_2553_03d0 CodeRabbit #1961 finding 2 follow-up).
   */
  private nextGroup(key: string, keepAttempt?: number): SpeechGroup {
    const epoch = (this.groupEpochs.get(key) ?? 0) + 1;
    this.groupEpochs.set(key, epoch);
    const attempt = ++this.nextAttempt;
    // The threshold is this attempt minus one, not this attempt itself: the
    // new group must survive its own invalidation, not be born stale.
    if (epoch > 1) {
      const through =
        keepAttempt === undefined
          ? attempt - 1
          : Math.min(attempt - 1, keepAttempt - 1);
      this.playback.invalidate({ key, epoch: epoch - 1, attempt: through });
    }
    return { key, epoch, attempt };
  }

  /**
   * Enqueues already-spoken text sentence by sentence; the first carries the
   * latency origin. Returns how many sentences were actually enqueued, so a
   * caller that needs to know whether anything will really be heard (e.g.
   * `submitReply`) does not have to chunk the text a second time.
   */
  private enqueueSpoken(
    spoken: string,
    group: SpeechGroup,
    origin: number | null = null,
  ): number {
    this.lastEnqueuedSentences = [];
    if (!spoken || !this.active || this.outputMuted) return 0;
    const chunker = new SentenceChunker();
    let first = true;
    let count = 0;
    for (const text of [...chunker.push(spoken), ...chunker.flush()]) {
      const id = ++this.nextSentenceId;
      if (first && origin !== null) this.sentenceOrigins.set(id, origin);
      first = false;
      this.lastEnqueuedSentences.push({ id, text });
      this.playback.enqueue({ id, group, text });
      count++;
    }
    if (count > 0)
      this.newestReplyTurn = Math.max(this.newestReplyTurn, group.turn ?? 0);
    this.updateOutputState();
    return count;
  }

  private speakStatus(text: string, key: string): void {
    if (!this.active || this.outputMuted) return;
    const spoken = toSpokenText(text, 'status');
    if (spoken) this.enqueueSpoken(spoken, this.nextGroup(key));
  }

  /** Speech that is still open, or whose clip has not reached the draft yet. */
  public get hasUnfinishedSpeech(): boolean {
    return (
      this.utteranceOpen || this.clipPending || this.finalClipWaiter !== null
    );
  }

  /** True when a finished reply will be spoken aloud rather than only shown. */
  public get speaksReplies(): boolean {
    return (
      this.active && !this.outputMuted && this.port.state.provider().synthesis
    );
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
    if (this.outputMuted)
      this.cutByListener(() => {
        this.cutStreamBlocks();
        this.playback.setMuted(true);
      });
    else this.playback.setMuted(false);
    if (this.outputMuted && this.port.state.caption()?.role !== 'user')
      this.cutCaption();
    this.updateOutputState();
  }

  public toggleOutputPause(): void {
    if (this.outputMuted) return;
    this.playback.setPaused(!this.playback.isPaused);
    this.updateOutputState();
  }

  private cutStreamBlocks(
    predicate: (entry: StreamBlockEntry) => boolean = () => true,
  ): void {
    for (const entry of this.streamBlocks.values()) {
      if (!predicate(entry)) continue;
      entry.cut = true;
      if (this.userCutting) entry.userCut = true;
    }
  }

  /** Runs a cut that the listener asked for, so the blocks it reaches know who cut them. */
  private cutByListener(cut: () => void): void {
    const was = this.userCutting;
    this.userCutting = true;
    try {
      cut();
    } finally {
      this.userCutting = was;
    }
  }

  /**
   * Cancels the speech the user spoke over and, when it is a reply, every
   * block and reply of the same reply epoch that exists now, up to the newest
   * turn that had speech when the user began. A later turn is still spoken.
   */
  private cancelSpeechGroup(group: SpeechGroup, newestTurn: number): void {
    this.cutByListener(() => {
      if (isReplyKey(group.key))
        this.cancelReplyEpoch(this.replyEpochOf(group), newestTurn);
      this.playback.invalidate(group);
    });
    if (this.port.state.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /** Turns count as well as the epoch: backend replies of several turns share one epoch. */
  private cancelReplyEpoch(epoch: number, newestTurn: number): void {
    this.cutStreamBlocks(
      (entry) => entry.epoch === epoch && (entry.group.turn ?? 0) <= newestTurn,
    );
    // One pass, so no queued block starts to play between two cuts.
    this.playback.discardGroups(
      (queued) =>
        isReplyKey(queued.key) &&
        this.replyEpochOf(queued) === epoch &&
        (queued.turn ?? 0) <= newestTurn,
    );
  }

  /** The turn that streams now. Chat arms a turn only at its end, so its token is the next one. */
  private streamingTurn(): number {
    return this.awaitingBoundary ? this.nextTurnToken : this.nextTurnToken + 1;
  }

  /** The 'reply' epoch a group speaks for; a retry counts its own epochs, so it carries the reply's. */
  private replyEpochOf(group: SpeechGroup): number {
    return group.replyEpoch ?? group.epoch;
  }

  /**
   * Cuts the streamed blocks of the awaited turn. Matched by attempt, not by a
   * key threshold: blocks of an earlier turn can still wait under the same key.
   */
  private cutTurnStream(): void {
    const attempts = new Set(
      [...this.streamBlocks.values()].map((entry) => entry.group.attempt),
    );
    if (attempts.size === 0) return;
    this.cutStreamBlocks();
    this.playback.discardGroups((group) => attempts.has(group.attempt));
    if (
      this.lastSpokenGroup &&
      attempts.has(this.lastSpokenGroup.attempt) &&
      this.port.state.caption()?.role !== 'user'
    )
      this.cutCaption();
    this.updateOutputState();
  }

  /** Skips the current reply's audio; later queued speech still plays. */
  public interruptSpeech(): void {
    this.cutByListener(() => this.playback.skipCurrent());
    if (this.port.state.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /** Stop work: every queued and active reply or status falls silent; mute is unchanged. */
  public silenceSpeech(): void {
    this.cutByListener(() => {
      this.cutStreamBlocks();
      this.playback.skipAll();
    });
    if (this.port.state.caption()?.role !== 'user') this.cutCaption();
    this.updateOutputState();
  }

  /**
   * True while Stop work has something of the voice layer's own to act on,
   * with no backend turn. Reads the store's `voiceSpeechQueued` signal (not
   * the playback queue directly) so a `computed` built on this stays
   * reactive, and reflects a reply the instant it is queued or synthesizing,
   * even before its audio is actually audible.
   */
  public get hasPendingSpeechWork(): boolean {
    return this.port.state.voiceSpeechQueued();
  }

  public retrySpeech(): void {
    // The target is the `'failed'` record at the live 'reply' epoch with the
    // most recent `failedAt` — the most recent failure *event*, not the
    // highest attempt id, since attempts can fail out of their own creation
    // order (TASK_2026_2553_03d0 round 5c, round 6). A superseded or
    // already-retried record is never a candidate, so there is no fallback
    // to "whatever was last spoken" (round 6 findings 1–2). While any record
    // of this epoch is `'retrying'`, Retry has no target at all: a second
    // click before the first click's own retry resolves must not cancel it
    // and speak something else instead (round 6 finding 1).
    let target: { attempt: number; record: ReplyRecord } | null = null;
    const epoch = this.replyEpoch();
    for (const [attempt, record] of this.replies) {
      if (record.epoch !== epoch) continue;
      if (record.status === 'retrying') {
        target = null;
        break;
      }
      if (
        record.status === 'failed' &&
        (!target || record.failedAt > target.record.failedAt)
      )
        target = { attempt, record };
    }
    if (!target) return;
    // Mirrors `enqueueSpoken`'s own guard: a retry that cannot actually
    // speak must not clear the error or release the pin either, or a muted
    // click would silently lose track of what to retry (TASK_2026_2553_03d0
    // round 5b #2) — the next click, once unmuted, must still find this
    // same reply, not fall back to whatever was last spoken.
    if (!this.active || this.outputMuted) return;
    this.port.state.setVoiceError(null);
    // The action is consumed on dispatch, not left clickable while this
    // retry is itself in flight or after it succeeds (TASK_2026_2553_03d0
    // round 7 finding 2).
    if (this.port.state.toast()?.action === 'retry-speech')
      this.port.state.setToast(null);
    // Its own key (R2): bumping it only ever invalidates an earlier retry,
    // never the live 'reply' group, so retrying an old backend completion
    // can never cancel a newer reply already speaking under 'reply'. Re-keyed
    // under this new attempt id (not a second record), so if this retry
    // itself fails, the same record becomes `'failed'` again and the next
    // Retry click can still find it; if it succeeds, it leaves the map.
    // Only the old attempt's still-queued sentences are dropped: one of
    // them already playing keeps playing to its own end, with no overlap
    // from the retry's own speech (TASK_2026_2553_03d0 CodeRabbit #1961
    // finding 1). `nextGroup`'s own invalidation must not reach
    // `target.attempt` either, or that same active sentence would be
    // stopped right after, breaking the guarantee just stated: a
    // multi-sentence reply can still have a sibling of `target.attempt`
    // playing when a later sibling's failure made the record retryable
    // (CodeRabbit #1961 finding 2 follow-up).
    this.retryingDiscard = true;
    try {
      this.playback.discardQueued(target.attempt);
    } finally {
      this.retryingDiscard = false;
    }
    const group: SpeechGroup = {
      ...this.nextGroup('reply:retry', target.attempt),
      replyEpoch: target.record.epoch,
    };
    for (const entry of this.streamBlocks.values()) {
      if (
        entry.group.attempt !== target.attempt &&
        entry.retryAttempt !== target.attempt
      )
        continue;
      entry.retryAttempt = group.attempt;
      entry.retryFailed = false;
      entry.retryHeard = false;
      for (const sentence of entry.sentences)
        if (sentence.state === 'failed' || sentence.state === 'waiting')
          sentence.state = 'retried';
    }
    this.submitReply(
      target.record.text,
      group,
      target.record.epoch,
      'retrying',
      null,
      target.attempt,
    );
  }

  /**
   * True once some other `'failed'` record at the same epoch has a newer
   * `failedAt`: `record` can then never again be Retry's target, so once its
   * own queue has also drained there is nothing left for it to do in the map
   * (TASK_2026_2553_03d0 round 7 finding 3).
   */
  private isSupersededFailure(record: ReplyRecord): boolean {
    for (const other of this.replies.values()) {
      if (
        other !== record &&
        other.status === 'failed' &&
        other.epoch === record.epoch &&
        other.failedAt > record.failedAt
      )
        return true;
    }
    return false;
  }

  public onPendingPrompt(summary: string): void {
    this.speakStatus(summary, 'prompt');
  }

  // ----------------------------------------------------------------- turns

  /**
   * The voice service arms a turn for every accepted send, human or
   * backend-started (a lane, a child or a peer). `context.origin` says
   * which: only `'user'` may cancel or drop anything already speaking or
   * queued, per the design decision for TASK_2026_2553_03d0 defect 2. A
   * `'backend'` arm never invalidates; it reads the live 'reply' epoch
   * without bumping it, so its own reply still queues and speaks in order,
   * and a later user send can still supersede it like any other.
   */
  public armTypedTurn(
    minPulseSeq: number | undefined,
    context: {
      origin: 'user' | 'backend';
      joinedRunningTurn?: boolean;
      clientMessageId?: string;
    },
  ): void {
    const capturedAt = this.pendingSendOrigin;
    this.pendingSendOrigin = null;
    if (!this.active) return;
    let epoch: number;
    // A fresh identity for this one arm, independent of `epoch`: several
    // 'backend' arms share one epoch (they never bump it), so `attempt` is
    // what lets Skip, Stop and Retry tell them apart (TASK_2026_2553_03d0
    // round 5 #1, #2).
    const attempt = ++this.nextAttempt;
    const deferBump =
      context.origin === 'user' &&
      this.awaitingBoundary &&
      !context.joinedRunningTurn &&
      this.port.state.micMode() === 'hands-free';
    if (context.origin === 'user') {
      // Reserved now, at the confirmed-arm moment, not at dispatch: a send
      // that is later refused or fails never arms, so it never invalidates
      // an older, still-valid reply (R2's own admission must still succeed
      // first). Queued hands-free follow-ups reserve a monotonic epoch here
      // and defer applying the bump/invalidation until they first speak, so
      // the currently running turn's reply is not dropped while it finishes.
      epoch = this.reserveNextReplyEpoch();
      if (!deferBump) this.applyReplyBump(epoch, attempt - 1);
    } else if (this.awaitingBoundary && !context.joinedRunningTurn) {
      epoch = this.queuedBackendReplyEpoch();
    } else {
      epoch = this.replyEpoch();
    }
    if (this.awaitingBoundary) {
      if (context.joinedRunningTurn) {
        if (
          this.currentReplyEpoch === null ||
          epoch >= this.currentReplyEpoch
        ) {
          this.currentReplyEpoch = epoch;
          this.currentReplyAttempt = attempt;
          this.currentPendingBump = false;
          if (capturedAt !== null) this.currentReplyOrigin = capturedAt;
        }
        return;
      }
      this.queuedTurns.push({
        minPulseSeq,
        origin: capturedAt,
        replyEpoch: epoch,
        replyAttempt: attempt,
        ...(deferBump ? { pendingBump: true } : {}),
        ...(context.origin === 'backend' ? { backend: true } : {}),
        ...(context.clientMessageId !== undefined
          ? { clientMessageId: context.clientMessageId }
          : {}),
      });
      return;
    }
    this.beginAwaitingTurn({
      minPulseSeq,
      origin: capturedAt,
      replyEpoch: epoch,
      replyAttempt: attempt,
      ...(context.clientMessageId !== undefined
        ? { clientMessageId: context.clientMessageId }
        : {}),
    });
  }

  /**
   * Collapses the matching queued turn (or the most recently armed one when
   * no id is given) into the currently awaited running turn when the backend
   * steered that send into the running turn instead of starting a second turn.
   * One terminal pulse then serves both, and the combined reply takes the
   * newest joined epoch even when other turns remain queued.
   */
  public collapseJoinedTurn(clientMessageId?: string): boolean {
    if (!this.active || !this.awaitingBoundary) return false;
    let index = -1;
    if (clientMessageId !== undefined) {
      index = this.queuedTurns.findIndex(
        (turn) => turn.clientMessageId === clientMessageId,
      );
    } else if (this.queuedTurns.length > 0) {
      index = this.queuedTurns.length - 1;
    }
    if (index < 0) return false;
    const [joined] = this.queuedTurns.splice(index, 1);
    if (
      this.currentReplyEpoch === null ||
      joined.replyEpoch > this.currentReplyEpoch
    ) {
      this.currentReplyEpoch = joined.replyEpoch;
      this.currentReplyAttempt = joined.replyAttempt;
      this.currentPendingBump = Boolean(joined.pendingBump);
      if (joined.origin !== null) this.currentReplyOrigin = joined.origin;
    } else if (joined.replyEpoch === this.currentReplyEpoch) {
      this.currentReplyAttempt = joined.replyAttempt;
      this.currentPendingBump =
        this.currentPendingBump || Boolean(joined.pendingBump);
      if (joined.origin !== null) this.currentReplyOrigin = joined.origin;
    }
    return true;
  }

  /**
   * Retires the currently awaited turn when a late steer notification for it
   * arrives after the running turn's terminal pulse already promoted it from
   * `queuedTurns`. Returns the retired turn token so the host can remove its
   * armed turn entry and advance cleanly to any remaining queued turn.
   */
  public retireJoinedAwaitingTurn(clientMessageId: string): number | null {
    if (
      !this.active ||
      !this.awaitingBoundary ||
      !this.currentWasQueued ||
      this.currentClientMessageId !== clientMessageId
    ) {
      return null;
    }
    const token = this.awaitingTurnToken;
    this.awaitingTurnToken = null;
    this.finishTurn();
    return token;
  }

  private beginAwaitingTurn(turn: QueuedTurn, wasQueued = false): void {
    this.awaitingBoundary = true;
    this.awaitingTurnToken = ++this.nextTurnToken;
    this.currentReplyOrigin = turn.origin;
    this.currentReplyEpoch =
      wasQueued && turn.backend
        ? Math.min(turn.replyEpoch, this.replyEpoch())
        : turn.replyEpoch;
    this.currentReplyAttempt =
      wasQueued && turn.backend ? ++this.nextAttempt : turn.replyAttempt;
    this.currentClientMessageId = turn.clientMessageId ?? null;
    this.currentWasQueued = wasQueued;
    this.currentPendingBump = Boolean(turn.pendingBump);
    this.port.onVoiceSend?.(this.awaitingTurnToken, turn.minPulseSeq);
  }

  private queuedBackendReplyEpoch(): number {
    let newest = this.replyEpoch();
    if (this.currentPendingBump && this.currentReplyEpoch !== null)
      newest = Math.max(newest, this.currentReplyEpoch);
    for (const turn of this.queuedTurns) {
      if (turn.pendingBump && turn.replyEpoch > newest)
        newest = turn.replyEpoch;
    }
    return newest;
  }

  private reserveNextReplyEpoch(): number {
    const next = Math.max(this.replyEpoch(), this.reservedReplyEpoch) + 1;
    this.reservedReplyEpoch = next;
    return next;
  }

  private applyPendingBump(): void {
    if (!this.currentPendingBump) return;
    this.currentPendingBump = false;
    const targetEpoch = this.currentReplyEpoch;
    if (targetEpoch === null || targetEpoch <= this.replyEpoch()) return;
    // Refresh the attempt id after computing the invalidation threshold so
    // openings or retries created between arm time and first speech are still
    // invalidated while this turn's own closing reply survives.
    const attempt = ++this.nextAttempt;
    this.currentReplyAttempt = attempt;
    this.applyReplyBump(targetEpoch, attempt - 1);
  }

  private applyReplyBump(targetEpoch: number, attemptThreshold: number): void {
    // A retry plays under its own 'reply:retry' key (R2), so the 'reply'
    // bump below would not reach it on its own: both groups are
    // invalidated together, in one batch, before either one pumps the
    // queue, so a ready retry or a ready backend reply cannot slip in a
    // play() between the two thresholds being raised (TASK_2026_2553_03d0
    // round 6 finding 5). Both use `attemptThreshold` (`attempt - 1`), not
    // the new turn's own `attempt` — that belongs to the new reply and must
    // survive — so every reply reserved before this moment is dropped,
    // however many 'backend' arms shared the baseline epoch, and the new
    // one escapes it.
    const previous = this.replyEpoch();
    const retryEpoch = this.groupEpochs.get('reply:retry');
    const opening = {
      key: OPENING_KEY,
      epoch: previous,
      attempt: attemptThreshold,
    };
    this.groupEpochs.set('reply', targetEpoch);
    if (targetEpoch > this.reservedReplyEpoch)
      this.reservedReplyEpoch = targetEpoch;
    this.cutStreamBlocks(
      (entry) =>
        entry.epoch <= previous && entry.group.attempt <= attemptThreshold,
    );
    this.playback.invalidateMany(
      retryEpoch === undefined
        ? [
            { key: 'reply', epoch: previous, attempt: attemptThreshold },
            opening,
          ]
        : [
            { key: 'reply', epoch: previous, attempt: attemptThreshold },
            {
              key: 'reply:retry',
              epoch: retryEpoch,
              attempt: attemptThreshold,
            },
            opening,
          ],
    );
    // A `'failed'` record sitting outside the live queue never generates
    // its own discard callback, so a superseded one is swept here; an
    // `'active'` or `'retrying'` record of a stale epoch is still in the
    // queue and was just deleted by the invalidation above, through the
    // normal terminal path (TASK_2026_2553_03d0 round 6 finding 3).
    let sweptFailure = false;
    for (const [staleAttempt, record] of this.replies) {
      if (record.status === 'failed' && record.epoch <= previous) {
        this.replies.delete(staleAttempt);
        sweptFailure = true;
      }
    }
    // Nothing is left for Retry to act on once its record is swept
    // (TASK_2026_2553_03d0 round 7 finding 2).
    if (sweptFailure && this.port.state.toast()?.action === 'retry-speech')
      this.port.state.setToast(null);
  }

  /**
   * The group this turn's reply or failure status speaks under: the 'reply'
   * epoch reserved when it was armed, if a newer confirmed send has not
   * already moved past it (R2); `null` when a newer send superseded it — the
   * text still reached the user through the durable chat write, just not
   * aloud. Shared by every turn, human or retroactive, by design.
   */
  private replyGroupForTurn(): SpeechGroup | null {
    const epoch = this.currentReplyEpoch;
    const attempt = this.currentReplyAttempt;
    if (epoch === null || attempt === null || epoch !== this.replyEpoch())
      return null;
    return { key: 'reply', epoch, attempt, turn: this.nextTurnToken };
  }

  /**
   * The live 'reply' epoch, defaulting to 0 before any turn has ever armed
   * it: a `'backend'` arm (see `armTypedTurn`) never calls `nextGroup` and
   * so never sets the map's entry on its own, unlike every `'user'` arm.
   */
  private replyEpoch(): number {
    return this.groupEpochs.get('reply') ?? 0;
  }

  /**
   * Speaks an opening block while the turn still works: the user hears what
   * the agent is about to do. It never ends the turn, never changes the awaited
   * token or the turn queue and never touches the microphone, so the closing
   * block still speaks once, at the turn end. It speaks under its own
   * 'reply:opening' key with an attempt of its own: a newer user send, Stop,
   * Skip, barge-in and mute cut it, but Skip on it never makes the closing
   * block or a queued reply stale, and a failure of its synthesis pins Retry
   * to it alone. With `turnToken` the turn must still be the awaited one and
   * not superseded; without it (a chat turn is armed only once it is finished)
   * it follows the live epoch like a backend reply. Text must come from
   * {@link spokenBlocks}. A `'dropped'` opening was not heard and is never
   * spoken later.
   */
  public speakOpening(text: string, turnToken?: number): 'spoken' | 'dropped' {
    if (!text || !this.active || this.outputMuted) return 'dropped';
    let epoch = this.replyEpoch();
    if (turnToken !== undefined) {
      if (turnToken !== this.awaitingTurnToken || !this.awaitingBoundary)
        return 'dropped';
      this.applyPendingBump();
      const group = this.replyGroupForTurn();
      if (!group) return 'dropped';
      epoch = group.epoch;
    }
    // Its own key: Skip or barge-in on the opening raises only this key's
    // threshold, so the closing block and any reply queued behind it stay valid.
    const group: SpeechGroup = {
      key: OPENING_KEY,
      epoch,
      attempt: ++this.nextAttempt,
      turn: this.streamingTurn(),
    };
    this.submitReply(text, group, epoch, 'active', this.currentReplyOrigin);
    const record = this.replies.get(group.attempt);
    if (!record) return 'dropped';
    record.opening = true;
    // The opening is the first audio of this send; the closing block adds no second latency mark.
    this.currentReplyOrigin = null;
    return 'spoken';
  }

  /**
   * Speaks one streamed sentence chunk of `blockKey` as the model writes.
   * Each `blockKey` owns one 'reply:opening' speech group with a sticky cut
   * flag so barge-in, Skip, Stop, mute, or a newer user send drops all later
   * chunks of that block. An empty `closesBlock` chunk closes the group
   * without enqueuing audio or applying a pending bump.
   */
  public speakStreamChunk(
    blockKey: string,
    text: string,
    closesBlock: boolean,
    turnToken?: number,
  ): 'spoken' | 'dropped' {
    if (!blockKey || !this.active) return 'dropped';
    if (
      turnToken !== undefined &&
      (turnToken !== this.awaitingTurnToken || !this.awaitingBoundary)
    )
      return 'dropped';
    let entry = this.streamBlocks.get(blockKey);
    if (entry && (entry.cut || entry.closed)) {
      // A cut block still ends: an open entry of it must not stand for a later block.
      if (closesBlock) entry.closed = true;
      return 'dropped';
    }
    if (!text) {
      if (closesBlock && entry) entry.closed = true;
      return 'dropped';
    }
    if (this.outputMuted) {
      if (entry) {
        entry.cut = true;
        entry.userCut = true;
      } else {
        const mutedEpoch = this.replyEpoch();
        this.streamBlocks.set(blockKey, {
          group: {
            key: OPENING_KEY,
            epoch: mutedEpoch,
            attempt: ++this.nextAttempt,
          },
          epoch: mutedEpoch,
          cut: true,
          userCut: true,
          closed: closesBlock,
          sentences: [],
        });
      }
      return 'dropped';
    }
    let epoch = this.replyEpoch();
    if (turnToken !== undefined) {
      this.applyPendingBump();
      const turnGroup = this.replyGroupForTurn();
      if (!turnGroup) return 'dropped';
      epoch = turnGroup.epoch;
    }
    if (entry && entry.epoch !== epoch) {
      entry.cut = true;
      return 'dropped';
    }
    if (!entry) {
      entry = {
        group: {
          key: OPENING_KEY,
          epoch,
          attempt: ++this.nextAttempt,
          turn: this.streamingTurn(),
        },
        epoch,
        cut: false,
        closed: false,
        sentences: [],
      };
      this.streamBlocks.set(blockKey, entry);
    }
    const enqueued = this.enqueueSpoken(
      text,
      entry.group,
      this.currentReplyOrigin,
    );
    if (enqueued === 0) {
      if (closesBlock) entry.closed = true;
      return 'dropped';
    }
    const added = this.takeEnqueuedSentences(text);
    for (const sentence of added)
      entry.sentences.push({
        id: sentence.id,
        text: sentence.text,
        state: 'waiting',
        heard: false,
      });
    const existing = this.replies.get(entry.group.attempt);
    const sentences = existing ? [...existing.sentences, ...added] : added;
    this.replies.set(entry.group.attempt, {
      text: this.unplayedReplyText(sentences),
      sentences,
      epoch,
      status: existing?.status === 'failed' ? 'failed' : 'active',
      failedAt: existing?.failedAt ?? 0,
      streamed: true,
    });
    if (closesBlock) entry.closed = true;
    // The first streamed audio of this send carries its latency mark.
    this.currentReplyOrigin = null;
    return 'spoken';
  }

  /**
   * Called after the assistant stream and its tool calls settle. Pass
   * `speak: false` when the caller already showed the reply as a caption and
   * the text itself must not be spoken (e.g. a recap cut to its character
   * cap, unreadable aloud mid-sentence or mid-word).
   *
   * `remainder` comes from `SpeechStreamLedger.remainderAtTurnEnd`: when any
   * chunk was heard live (`heardAny`), every remaining block is spoken; when
   * nothing was heard live and the reply has authored blocks, only the last
   * block is spoken. When `skipCurrent` consumed every authored block
   * (`remainder.blocks` is empty while `spokenBlocks(assistantText).length > 0`),
   * nothing more is spoken and no empty fallback is played.
   */
  public onTurnBoundary(
    assistantText: string,
    turnToken: number,
    speak = true,
    remainder?: SpeechRemainder,
  ): void {
    if (
      !this.active ||
      turnToken !== this.awaitingTurnToken ||
      !this.awaitingBoundary
    )
      return;
    this.awaitingBoundary = false;
    this.awaitingTurnToken = null;
    this.dropFailedOpenings();
    if (this.port.state.voiceError()?.kind === 'chat')
      this.port.state.setVoiceError(null);
    if (speak) {
      const authored = spokenBlocks(assistantText);
      const rawEntries: readonly SpeechRemainderEntry[] = remainder?.entries
        ? remainder.entries
        : (remainder ? remainder.blocks : authored).map((text) => ({ text }));
      const blocks = rawEntries
        .filter(
          (entry) =>
            !(entry.blockKey && this.streamBlocks.get(entry.blockKey)?.cut),
        )
        .map((entry) => entry.text);
      const heardAny = remainder?.heardAny ?? false;
      const remaining =
        blocks.length === 0 ? [] : heardAny ? blocks : blocks.slice(-1);
      // A block that never closed was played as it streamed, up to its last
      // finished sentence. What the stream still held back is spoken now, and
      // the visible paragraph is read only when the block did not play.
      const unclosed =
        authored.length === 0 ? this.heardUnclosedBlock(assistantText) : null;
      const finished =
        (authored.length > 0 && remaining.length === 0) ||
        (unclosed !== null && !unclosed.rest);
      const spokenText =
        authored.length > 0
          ? remaining.join(' ')
          : unclosed
            ? unclosed.rest
            : // A reply of only an unclosed block has no prose: read the block.
              toSpokenText(assistantText, 'reply') ||
              (this.unclosedBlocks(assistantText).pop() ?? '');
      this.applyPendingBump();
      const group = this.replyGroupForTurn();
      if (group && !finished) {
        // The text actually enqueued below, fallback included: pinning
        // `spokenText` itself would remember an empty string whenever there
        // is no spoken content, so a failure of the fallback sentence would
        // pin Retry to '' and it would silently do nothing
        // (TASK_2026_2553_03d0 round 5b #3).
        const spokenOrFallback =
          spokenText || 'The turn finished without a spoken reply.';
        // `submitReply` only creates a record once this is actually
        // enqueued (TASK_2026_2553_03d0 round 6 finding 2): a muted or
        // inactive turn enqueues nothing, so it never leaks one.
        this.submitReply(
          spokenOrFallback,
          group,
          group.epoch,
          'active',
          spokenText ? this.currentReplyOrigin : null,
        );
      }
      // A result written after prose on one line is not an authored block and
      // is never read aloud. The caption keeps it from being lost.
      const missed =
        authored.length > 0 ? ignoredSpokenBlock(assistantText) : '';
      if (missed && group) this.showReplyCaption(missed);
    } else {
      this.applyPendingBump();
    }
    this.finishTurn();
  }

  /** Keeps what became of a streamed sentence on its block, beyond the reply record. */
  private markStreamSentence(
    sentence: { readonly id: number; readonly group: SpeechGroup },
    state: 'ended' | 'discarded' | 'held' | 'paused' | 'playing',
    failed: boolean,
  ): void {
    // The sentences of a Retry are not listed on the block: their fate is.
    for (const entry of this.streamBlocks.values()) {
      if (entry.retryAttempt !== sentence.group.attempt) continue;
      if (state === 'playing') entry.retryHeard = true;
      else if (state === 'discarded' && failed) entry.retryFailed = true;
    }
    for (const entry of this.streamBlocks.values()) {
      const item = entry.sentences.find((other) => other.id === sentence.id);
      if (!item) continue;
      if (state === 'playing') item.heard = true;
      else if (state === 'ended') item.state = 'done';
      else if (state === 'discarded') {
        if (failed) item.state = 'failed';
        // Retry drops the queued sentences itself and speaks them again.
        else if (!this.retryingDiscard) item.state = 'cut';
      }
      return;
    }
  }

  /** The unclosed authored blocks of `text`, cleaned and with spacing collapsed. */
  private unclosedBlocks(text: string): string[] {
    return authoredSpokenDirectives(text, { allowUnboundedTail: true })
      .filter((match) => !match.complete)
      .map((match) => collapse(cleanSpokenChunk(match.content)))
      .filter(Boolean);
  }

  /**
   * True when the listener got the block: each sentence played or still
   * waits, or (after a cut) something of it was heard and nothing failed. A
   * failed sentence, a block cut before anything started, or a Retry that
   * failed with nothing heard did not play.
   */
  private streamBlockPlayed(entry: StreamBlockEntry): boolean {
    if (entry.sentences.some((sentence) => sentence.state === 'failed'))
      return false;
    if (entry.retryFailed && !entry.retryHeard) return false;
    if (entry.cut)
      return (
        entry.retryHeard === true ||
        entry.sentences.some(
          (sentence) => sentence.state === 'done' || sentence.heard,
        )
      );
    return entry.sentences.every(
      (sentence) =>
        sentence.state === 'done' ||
        sentence.state === 'waiting' ||
        sentence.state === 'retried',
    );
  }

  /**
   * The unclosed block of `text` that the streamed sentences of one block
   * lead, with the part of it that no sentence covers yet (none after a cut:
   * the listener stopped it). A block the listener cut is silent whether or
   * not it was heard. Null when that block did not play, and also when
   * the played text does not lead the block: the rest cannot be told safely,
   * so the visible text is read, not lost. The newest block is tried first:
   * the unclosed block of the text belongs to the last message.
   */
  private heardUnclosedBlock(text: string): { rest: string } | null {
    const blocks = this.unclosedBlocks(text);
    let mutedByListener = false;
    let matchedUnplayed = false;
    for (const entry of [...this.streamBlocks.values()].reverse()) {
      if (entry.closed) continue;
      const offered = entry.sentences
        .map((sentence) => sentence.text)
        .join(' ');
      // Muted before a sentence was queued: nothing to match against the text.
      if (!offered) {
        if (entry.userCut) mutedByListener = true;
        continue;
      }
      const rest = blocks
        .map((block) => textAfter(block, offered))
        .find((after) => after !== null);
      if (rest === undefined || rest === null) continue;
      // The listener cut this block: it stays silent, heard or not.
      if (entry.userCut) return { rest: '' };
      if (!this.streamBlockPlayed(entry)) {
        matchedUnplayed = true;
        continue;
      }
      return { rest: entry.cut ? '' : rest };
    }
    // Only when no block matched, and only for a block that is there to silence.
    // A block that matched but did not play is not that block: its text is read.
    return mutedByListener && !matchedUnplayed && blocks.length > 0
      ? { rest: '' }
      : null;
  }

  public abandonTurn(
    turnToken: number,
    outcome?: 'failed' | 'aborted' | 'timed-out',
  ): void {
    if (turnToken !== this.awaitingTurnToken) return;
    this.awaitingTurnToken = null;
    this.dropFailedOpenings();
    if (outcome === 'aborted') this.cutTurnStream();
    if (outcome === 'failed' || outcome === 'timed-out') {
      const message =
        outcome === 'timed-out'
          ? 'The turn stopped responding. Please try again.'
          : 'The turn could not finish. Please try again.';
      this.port.state.setVoiceError({ kind: 'chat', message });
      this.applyPendingBump();
      const group = this.replyGroupForTurn();
      if (group) {
        const spoken = toSpokenText(message, 'status');
        // Submitted the same way a reply is, so a failure of this status
        // sentence's own synthesis pins Retry to it instead of leaving a
        // stale, unrelated earlier pin in place (round 5b #3), and it only
        // creates a record once actually enqueued (round 6 finding 2).
        if (spoken)
          this.submitReply(spoken, group, group.epoch, 'active', null);
      }
    }
    this.finishTurn();
  }

  /** A failed opening is stale once its turn ended; Retry must not replay it after the work. */
  private dropFailedOpenings(): void {
    let dropped = false;
    for (const [attempt, record] of this.replies) {
      if (!record.opening) continue;
      if (record.status === 'failed') {
        this.replies.delete(attempt);
        dropped = true;
      } else record.stale = true;
    }
    const failedLeft = [...this.replies.values()].some(
      (record) => record.status === 'failed',
    );
    if (
      dropped &&
      !failedLeft &&
      this.port.state.toast()?.action === 'retry-speech'
    )
      this.port.state.setToast(null);
  }

  /** Stop work: the awaited turn and every queued one end without narration. */
  public abandonAllTurns(): void {
    this.queuedTurns.length = 0;
    if (this.awaitingTurnToken !== null)
      this.abandonTurn(this.awaitingTurnToken, 'aborted');
    this.currentPendingBump = false;
    this.reservedReplyEpoch = this.replyEpoch();
  }

  private finishTurn(): void {
    this.awaitingBoundary = false;
    this.currentReplyOrigin = null;
    this.currentReplyEpoch = null;
    this.currentReplyAttempt = null;
    this.currentClientMessageId = null;
    this.currentWasQueued = false;
    this.currentPendingBump = false;
    this.streamBlocks.clear();
    if (this.port.state.caption()?.role === 'user' && !this.playback.hasPending)
      this.lingerCaption(USER_CAPTION_LINGER_MS);
    const next = this.queuedTurns.shift();
    if (next && this.active) this.beginAwaitingTurn(next, true);
  }

  // ------------------------------------------------------------------ input

  public async start(): Promise<boolean> {
    if (this.capture) return true;
    if (this.port.state.micState() === 'sending') return false;
    // PTT opens only under a hold; a bare start (Retry microphone) only clears the error.
    if (this.port.state.micMode() === 'ptt' && this.pttPressedAt === null) {
      this.port.state.setVoiceError(null);
      this.settleMic('idle');
      return false;
    }
    if (!this.starting) {
      const starting = this.openCapture().finally(() => {
        if (this.starting === starting) this.starting = null;
        // A press that ended before its start did leaves no claim behind. A newer
        // start keeps the claim it shares with this one.
        if (!this.active && !this.starting) this.port.onStartAbandoned?.();
      });
      this.starting = starting;
    }
    return this.starting;
  }

  private async openCapture(): Promise<boolean> {
    const epoch = ++this.captureEpoch;
    if (!(await this.providersReady())) return false;
    if (epoch !== this.captureEpoch) return false;
    const exits = this.exits;
    if (
      !(await this.port.beforeOpenCapture({
        valid: () => epoch === this.captureEpoch,
        // The question about the provider outlives a release: its answer is stored.
        session: { valid: () => this.exits === exits },
      }))
    )
      return false;
    if (!this.ownsCapture(epoch)) return false;
    const factories = this.port.captureFactories;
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
          if (!this.ownsCapture(epoch)) {
            stream.getTracks().forEach((track) => track.stop());
            throw new CaptureError('unavailable');
          }
          // The browser owns a live mic while the worklet module loads.
          this.pendingStream = stream;
          return stream;
        },
      },
      () => void this.onCaptureLost(capture),
    );
    try {
      await capture.start();
    } catch (error: unknown) {
      // degradation-audit: reported — typed capture failure is shown to the user with a text fallback
      // A cancelled start (Stop, reset) reports nothing: the user ended voice on purpose.
      if (!this.ownsCapture(epoch)) return false;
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
      this.port.state.setVoiceError(voiceError);
      this.port.state.setMicState('error');
      this.port.state.setToast({ message: voiceError.message, tone: 'error' });
      return false;
    } finally {
      if (epoch === this.captureEpoch) this.pendingStream = null;
    }
    if (!this.ownsCapture(epoch)) {
      // A stream obtained after release or exit is closed at once.
      // degradation-audit: optional-capability - the stream is discarded either way
      await capture.stop().catch(() => undefined);
      return false;
    }
    this.capture = capture;
    this.port.state.setCaptureOpen(true);
    this.port.state.setVoiceError(null);
    this.port.state.setSendError(null);
    const justActivated = !this.active;
    if (justActivated) {
      this.active = true;
      this.port.state.setVoiceActive(true);
      this.firstReplyAfterStart = true;
    }
    this.port.holdSends();
    this.syncVadForMode();
    this.vad.reset();
    this.utteranceOpen = false;
    this.utteranceHadVadStart = false;
    this.utteranceClipVoicedMs = undefined;
    this.speechDetected = false;
    const mode = this.port.state.micMode();
    this.port.state.setMicState(
      mode === 'tap'
        ? 'narrating'
        : mode === 'ptt'
          ? 'ptt-held'
          : 'hands-free-listening',
    );
    this.updateCaptureHold();
    this.port.onCaptureOpened?.(justActivated);
    return true;
  }

  /** The open microphone went away. Words already spoken are kept; Retry opens it again. */
  private async onCaptureLost(capture: PcmCapture): Promise<void> {
    if (this.capture !== capture) return;
    await this.closeUtterance();
    if (this.capture !== capture) return;
    void this.releaseDevice();
    this.port.state.setVoiceError({
      kind: 'mic-unavailable',
      message: 'The microphone was disconnected. Your draft is kept.',
    });
    // A running send settles its own microphone state.
    if (this.port.state.micState() !== 'sending') this.settleMic('error');
  }

  /** True while the capture start of `epoch` is not cancelled and this surface still owns the voice. */
  private ownsCapture(epoch: number): boolean {
    return epoch === this.captureEpoch && this.port.isStillOwner();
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
      this.port.state.setProvider(summarizeVoiceProviders(null));
      this.port.state.setToast({
        message: 'Voice provider unavailable. Open voice settings or use text.',
        tone: 'error',
      });
      return false;
    }
    const summary = summarizeVoiceProviders(config.data.config);
    this.port.state.setProvider(summary);
    if (!summary.transcription || !summary.synthesis) {
      this.port.state.setToast({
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
    this.port.state.setCaptureOpen(false);
    this.utteranceOpen = false;
    this.clipPending = false;
    this.ignoreClosingClip = false;
    this.finalClipWaiter?.();
    this.finalClipWaiter = null;
    this.speechDetected = false;
    this.invalidatePauseAndSnapshot();
    this.lastPauseStartedAt = null;
    this.utteranceOverGroup = undefined;
    this.utteranceHadVadStart = false;
    this.utteranceClipVoicedMs = undefined;
    this.vad.reset();
    if (!capture) return Promise.resolve();
    this.port.releaseSends();
    this.port.state.resetLevels();
    // degradation-audit: optional-capability - a device that fails to stop is already released from the loop
    return capture.stop().catch(() => undefined);
  }

  private syncVadForMode(): void {
    const handsFree = this.port.state.micMode() === 'hands-free';
    this.vad.setThresholds(
      handsFree
        ? {
            speechStartMs: DEFAULT_SPEECH_START_MS,
            playbackStartMs: DEFAULT_PLAYBACK_START_MS,
            minUtteranceMs: DEFAULT_MIN_UTTERANCE_MS,
          }
        : {
            speechStartMs: LEGACY_SPEECH_START_MS,
            playbackStartMs: LEGACY_PLAYBACK_START_MS,
            minUtteranceMs: LEGACY_MIN_UTTERANCE_MS,
          },
    );
  }

  private onFrame(samples: Float32Array, timeMs: number): void {
    const capture = this.capture;
    if (!capture) return;
    this.syncVadForMode();
    const playing = this.playback.isPlaying;
    let energy = 0;
    for (const sample of samples) energy += sample * sample;
    const rms = Math.sqrt(energy / samples.length);
    this.port.state.updateLevels(Math.min(1, rms * 5), playing ? 1 : 0);
    // Hands-free keeps listening while a send is admitted; its clips park for the next draft.
    if (
      this.port.state.micState() === 'sending' &&
      this.port.state.micMode() !== 'hands-free'
    )
      return;
    const wasPauseDirty = this.vad.isPauseDirty;
    const transition = this.vad.processFrame(samples, timeMs, playing);
    const pauseTransition = this.vad.consumePauseTransition();
    const tap = this.port.state.micMode() === 'tap';
    if (
      this.utteranceOpen &&
      this.port.state.micMode() === 'hands-free' &&
      (this.vad.isPauseDirty || (wasPauseDirty && transition === 'end'))
    ) {
      this.invalidatePauseAndSnapshot();
    }
    if (transition === 'start') {
      if (playing && !(this.port.isIndependentSpeech?.(samples) ?? true)) {
        this.vad.reset();
        if (this.port.state.micMode() === 'hands-free') {
          this.notifyDroppedClip('echo');
        }
        return;
      }
      // More speech inside the continue window joins the draft: nothing is sent yet.
      this.invalidatePauseAndSnapshot();
      // The sentence being spoken over already played, so its own echo counts too.
      this.utteranceSpokenFrom =
        playing || this.playback.hasPending
          ? Math.max(0, this.spokenSeq - 1)
          : this.spokenSeq;
      // The onset just confirmed can only mean speech began this long ago at
      // the very latest: the VAD took this many ms of continuous activity to
      // confirm it, and the clip itself can carry this much pre-roll audio
      // from before that. A sentence that ended no earlier than this is
      // still a possible echo, whether or not the agent is still speaking
      // right now (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up).
      this.utteranceSpeechStart =
        this.now() -
        (playing ? this.vad.playbackStartMs : this.vad.speechStartMs);
      this.utteranceClipStart = this.utteranceSpeechStart - CAPTURE_PRE_ROLL_MS;
      this.utteranceNewestTurn = this.newestReplyTurn;
      this.controlNotice = null;
      this.onsetDeferredSince = null;
      this.utteranceOverGroup =
        playing || this.playback.hasPending ? this.lastSpokenGroup : undefined;
      this.utteranceOverPlayback = playing;
      this.utteranceOverPending = playing || this.playback.hasPending;
      this.utteranceClipVoicedMs = undefined;
      // PcmCapture assigns a new id here and filters older worklet replies.
      if (this.clipPending || this.finalClipWaiter) this.abandonClosingClip();
      this.ignoreClosingClip = false;
      capture.beginUtterance();
      this.utteranceOpen = true;
      this.utteranceHadVadStart = true;
      this.speechDetected = true;
      if (tap) this.port.state.setMicState('narrating');
      this.updateCaptureHold();
    } else if (transition === 'end') {
      if (!this.utteranceOpen) return;
      this.clearSnapshotTimer();
      this.lastPauseStartedAt = this.pauseStartedAt ?? this.lastPauseStartedAt;
      this.pauseStartedAt = null;
      this.utteranceOpen = false;
      this.captureEndedAt = this.now();
      this.utteranceClipEnd = this.captureEndedAt;
      this.utteranceClipVoicedMs = this.vad.lastUtteranceMs ?? undefined;
      this.clipPending = true;
      capture.endUtterance();
      if (tap) this.port.state.setMicState('narration-paused');
      this.updateCaptureHold();
    } else if (transition === 'discard') {
      if (!this.utteranceOpen) return;
      this.utteranceOpen = false;
      this.utteranceHadVadStart = false;
      this.utteranceClipVoicedMs = undefined;
      this.invalidatePauseAndSnapshot();
      capture.discardUtterance();
      this.updateCaptureHold();
      if (this.port.state.micMode() === 'hands-free') {
        this.notifyDroppedClip('short');
      }
      // A cough inside the continue window must not leave the draft unsent.
      this.rearmAutoFinish();
    } else if (
      pauseTransition &&
      this.utteranceOpen &&
      this.port.state.micMode() === 'hands-free'
    ) {
      if (pauseTransition.kind === 'pause') {
        this.invalidatePauseAndSnapshot();
        this.pauseStartedAt = pauseTransition.atMs;
        this.lastPauseStartedAt = pauseTransition.atMs;
        const speechStart = this.vad.speechStartedAt;
        const longEnough =
          speechStart === null ||
          pauseTransition.atMs - speechStart >= this.vad.minUtteranceMs;
        if (
          longEnough &&
          !this.hasExplicitContinueWindow() &&
          snapshotAllowed(this.port.state.provider())
        )
          this.scheduleSnapshot(pauseTransition.atMs);
      } else {
        this.invalidatePauseAndSnapshot();
      }
    }
  }

  private onCaptureClip(clip: PcmClip | null, epoch: number): void {
    if (epoch !== this.captureEpoch || this.ignoreClosingClip) return;
    const waiter = this.finalClipWaiter;
    this.finalClipWaiter = null;
    const hadVadStart = this.utteranceHadVadStart;
    this.utteranceHadVadStart = false;
    this.clipPending = false;
    if (clip) {
      if (hadVadStart) this.vadStartedClips.add(clip);
      if (
        this.activeSnapshot &&
        !this.activeSnapshot.cancelled &&
        this.activeSnapshot.status !== 'failed' &&
        !this.vad.isPauseDirty
      ) {
        this.adoptedSnapshots.set(clip, this.activeSnapshot);
        this.activeSnapshot = null;
      }
      const voicedMs = this.utteranceClipVoicedMs;
      this.utteranceClipVoicedMs = undefined;
      // Recorded even with no group (the agent silent at onset): a sentence
      // can still end right before onset and its tail reach the clip
      // (TASK_2026_2553_03d0 CodeRabbit #1961 finding 1 follow-up).
      this.clipOverGroup.set(clip, {
        group: this.utteranceOverGroup ?? null,
        overPlayback: this.utteranceOverPlayback,
        overPending: this.utteranceOverPending,
        speechStart: this.utteranceSpeechStart,
        newestTurn: this.utteranceNewestTurn,
        spokenFrom: this.utteranceSpokenFrom,
        clipStart: this.utteranceClipStart,
        clipEnd: this.utteranceClipEnd,
        voicedMs,
      });
      this.utteranceOverGroup = undefined;
      void this.onClip(clip);
      if (
        !waiter &&
        this.port.state.micMode() === 'hands-free' &&
        this.port.state.micState() === 'hands-free-listening' &&
        this.hasExplicitContinueWindow()
      )
        this.scheduleAutoFinish();
    } else if (!waiter) {
      this.rearmAutoFinish();
    }
    waiter?.();
  }

  private hasExplicitContinueWindow(): boolean {
    return (
      this.continueWindowMsOverride !== undefined ||
      this.port.continueWindowMs !== undefined
    );
  }

  private clearSnapshotTimer(): void {
    if (this.snapshotTimer === null) return;
    clearTimeout(this.snapshotTimer);
    this.snapshotTimer = null;
  }

  private invalidatePauseAndSnapshot(): void {
    this.clearSnapshotTimer();
    this.clearAutoFinish();
    this.pauseStartedAt = null;
    this.holdStartedAt = null;
    this.onsetDeferredSince = null;
    this.lastClipOpenClause = false;
    if (this.activeSnapshot) {
      this.activeSnapshot.cancelled = true;
      this.activeSnapshot = null;
    }
  }

  private scheduleSnapshot(pauseAt: number): void {
    this.clearSnapshotTimer();
    this.snapshotTimer = setTimeout(() => {
      this.snapshotTimer = null;
      this.startSnapshot(pauseAt);
    }, SNAPSHOT_PAUSE_DELAY_MS);
  }

  private startSnapshot(pauseAt: number): void {
    if (
      !this.active ||
      this.port.state.micMode() !== 'hands-free' ||
      !this.utteranceOpen ||
      this.pauseStartedAt !== pauseAt ||
      !this.capture ||
      !snapshotAllowed(this.port.state.provider())
    )
      return;
    const clip = this.capture.snapshot();
    if (!clip) return;
    const speechStart = this.vad.speechStartedAt;
    const voicedMs =
      speechStart !== null ? Math.max(0, pauseAt - speechStart) : undefined;
    const over: OverGroupInfo = {
      group: this.utteranceOverGroup ?? null,
      overPlayback: this.utteranceOverPlayback,
      overPending: this.utteranceOverPending,
      speechStart: this.utteranceSpeechStart,
      newestTurn: this.utteranceNewestTurn,
      spokenFrom: this.utteranceSpokenFrom,
      clipStart: this.utteranceClipStart,
      clipEnd: this.now(),
      voicedMs,
    };
    this.clipOverGroup.set(clip, over);
    if (this.activeSnapshot) this.activeSnapshot.cancelled = true;
    const snap: PendingSnapshot = {
      seq: ++this.nextSnapshotSeq,
      exits: this.exits,
      captureEpoch: this.captureEpoch,
      generation: this.draft.snapshot().generation,
      pauseStartedAt: pauseAt,
      cancelled: false,
      status: 'pending',
      promise: null as unknown as Promise<SnapshotOutcome>,
    };
    this.activeSnapshot = snap;
    snap.promise = this.runSnapshotTranscribe(snap, clip, over);
  }

  private async runSnapshotTranscribe(
    snap: PendingSnapshot,
    clip: PcmClip,
    over: OverGroupInfo,
  ): Promise<SnapshotOutcome> {
    const scope: SpeechScope = {
      valid: () => {
        if (
          snap.cancelled ||
          this.draft.snapshot().generation !== snap.generation
        )
          return false;
        if (snap.adopted) {
          return (
            this.active &&
            this.exits === snap.adopted.exits &&
            this.retainedClips.get(slotKey(snap.adopted.slot)) ===
              snap.adopted.clip &&
            this.port.isStillOwner()
          );
        }
        return (
          this.active &&
          this.exits === snap.exits &&
          this.captureEpoch === snap.captureEpoch &&
          this.port.isStillOwner()
        );
      },
    };
    let transcript: string | null = null;
    let remediation: string | undefined;
    try {
      const outcome = await sendSpeech(
        this.rpc,
        transcriptionRequest(clip),
        async () => {
          // Never asks: a provider that needs a question waits for the clip
          // at VAD end, which asks once.
          const answer = await this.port.beforeSendClip(scope, {
            askUser: false,
          });
          if (typeof answer === 'string') return 'cancelled';
          return snapshotProviderAllowed(answer.providerId)
            ? {
                providerId: answer.providerId,
                valid: () => answer.valid() && scope.valid(),
              }
            : 'cancelled';
        },
        30_000,
      );
      if (outcome.kind === 'not-sent') {
        this.clipOverGroup.delete(clip);
        snap.status = 'failed';
        if (this.activeSnapshot === snap) this.activeSnapshot = null;
        return { ok: false, consent: 'cancelled' };
      } else {
        const result = outcome.result;
        if (result.success && result.data?.ok) {
          transcript = result.data.transcript;
        } else if (result.data?.ok === false) {
          remediation = result.data.remediation;
        }
      }
    } catch {
      transcript = null;
    }
    if (this.submitWindow.isOpen) await this.submitWindow.settled();
    const stillValid = snap.adopted
      ? !snap.cancelled &&
        this.draft.snapshot().generation === snap.generation &&
        this.retainedClips.get(slotKey(snap.adopted.slot)) === snap.adopted.clip
      : scope.valid();
    if (!stillValid) {
      this.clipOverGroup.delete(clip);
      return { ok: false, consent: 'cancelled' };
    }
    if (transcript === null) {
      this.clipOverGroup.delete(clip);
      snap.status = 'failed';
      if (this.activeSnapshot === snap) this.activeSnapshot = null;
      return { ok: false, remediation };
    }
    this.clipOverGroup.delete(clip);
    const processed = this.processTranscript(transcript, over);
    snap.status = 'done';
    snap.result = processed;
    const draft = this.draft.snapshot();
    if (
      this.activeSnapshot === snap &&
      this.utteranceOpen &&
      !this.vad.isPauseDirty &&
      draft.generation === snap.generation &&
      draft.pendingClips === 0 &&
      !draft.failedClip
    ) {
      this.scheduleClassWait(
        snap.pauseStartedAt,
        processed.text ? processed.rawTranscript : undefined,
      );
    }
    return { ok: true, processed };
  }

  private draftSegmentsForClass(pendingRawTail?: string): string[] {
    const segments: string[] = [];
    for (const segment of this.draft.snapshot().segments) {
      if (segment.kind === 'user') {
        if (segment.text.trim()) segments.push(segment.text);
      } else if (segment.state === 'text' && segment.text.trim()) {
        segments.push(
          this.slotRawText.get(slotKey(segment.id)) ?? segment.text,
        );
      }
    }
    if (pendingRawTail?.trim()) segments.push(pendingRawTail);
    return segments;
  }

  private scheduleClassWait(pauseAt: number, pendingRawTail?: string): void {
    const segments = this.draftSegmentsForClass(pendingRawTail);
    if (segments.length === 0) return;
    const kind = classifyDraftSegments(segments);
    const waitMs = waitForClass(kind, this.handsFreePreset);
    const delayMs = Math.max(0, pauseAt + waitMs - this.now());
    this.scheduleAutoFinish(delayMs);
  }

  /** Hands-free: a draft that waits for speech that never came still gets its send check. */
  private rearmAutoFinish(): void {
    if (
      this.active &&
      this.port.state.micMode() === 'hands-free' &&
      this.port.state.micState() === 'hands-free-listening' &&
      !this.utteranceOpen &&
      this.autoFinishTimer === null &&
      !this.port.state.sendError() &&
      (this.draft.snapshot().text.trim() !== '' ||
        this.draft.snapshot().pendingClips > 0)
    ) {
      if (this.hasExplicitContinueWindow()) {
        this.scheduleAutoFinish();
      } else if (
        this.draft.snapshot().pendingClips === 0 &&
        !this.draft.snapshot().failedClip
      ) {
        const anchor =
          this.lastPauseStartedAt ?? this.captureEndedAt ?? this.now();
        this.scheduleClassWait(anchor);
      }
    }
  }

  private rearmAfterEarlyClipExit(exits: number): void {
    if (
      this.exits === exits &&
      !this.draft.snapshot().failedClip &&
      !this.port.state.sendError()
    ) {
      this.rearmAutoFinish();
    }
  }

  private clearAutoFinish(): void {
    this.autoFinishMicrotaskToken++;
    if (this.autoFinishTimer !== null) {
      clearTimeout(this.autoFinishTimer);
      this.autoFinishTimer = null;
    }
  }

  private scheduleAutoFinish(
    delayMs = this.continueWindowMsOverride ??
      this.port.continueWindowMs ??
      DEFAULT_CONTINUE_WINDOW_MS,
  ): void {
    this.clearAutoFinish();
    if (delayMs <= 0 && !this.hasExplicitContinueWindow()) {
      const token = ++this.autoFinishMicrotaskToken;
      queueMicrotask(() => {
        if (this.autoFinishMicrotaskToken !== token) return;
        void this.autoFinishCheck();
      });
      return;
    }
    this.autoFinishTimer = setTimeout(() => {
      this.autoFinishTimer = null;
      void this.autoFinishCheck();
    }, delayMs);
  }

  /**
   * Hands-free send gate. In class-wait mode, sends once the pause-to-class wait
   * expires (adopting an open utterance's snapshot or waiting for settled clips).
   * When an explicit continue window is configured, holds open clauses up to the max.
   */
  private async autoFinishCheck(): Promise<void> {
    const snapshotReady = (): boolean =>
      this.active &&
      this.port.state.micMode() === 'hands-free' &&
      this.port.state.micState() === 'hands-free-listening' &&
      this.utteranceOpen &&
      !this.clipPending &&
      !this.vad.isPauseDirty &&
      this.activeSnapshot?.status === 'done' &&
      this.draft.snapshot().generation === this.activeSnapshot.generation &&
      this.draft.snapshot().pendingClips === 0 &&
      this.autoFinishTimer === null;
    const clipReady = (): boolean =>
      this.active &&
      this.port.state.micMode() === 'hands-free' &&
      this.port.state.micState() === 'hands-free-listening' &&
      !this.utteranceOpen &&
      !this.clipPending &&
      this.autoFinishTimer === null;
    // Speech that has begun (initially or after a pause) still joins this draft.
    let deferCapped = false;
    const onsetPending = (): boolean => {
      if (deferCapped) return false;
      if (
        !this.active ||
        this.port.state.micMode() !== 'hands-free' ||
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

    if (snapshotReady()) {
      const exits = this.exits;
      const snap = this.activeSnapshot;
      if (!snap || snap.status !== 'done' || !snap.result) return;
      if (this.submitWindow.isOpen) await this.submitWindow.settled();
      if (this.exits !== exits) return;
      if (this.autoFinishTimer === null && onsetPending()) return;
      if (!snapshotReady() || this.activeSnapshot !== snap) return;
      if (this.completion || this.port.state.sendError()) return;
      const result = snap.result;
      const hasContent =
        result.text !== '' || this.draft.snapshot().text.trim() !== '';
      if (!hasContent) return;
      this.activeSnapshot = null;
      snap.cancelled = true;
      this.clearSnapshotTimer();
      this.pauseStartedAt = null;
      this.lastPauseStartedAt = null;
      this.holdStartedAt = null;
      this.onsetDeferredSince = null;
      this.lastClipOpenClause = false;
      if (result.text) {
        if (
          this.draftRestoredAt !== null &&
          this.utteranceSpeechStart >= this.draftRestoredAt
        )
          this.draftRestoredAt = null;
        const slot = this.draft.reserveClip();
        this.slotRawText.set(slotKey(slot), result.rawTranscript);
        this.draft.settleClip(slot, { state: 'text', text: result.text });
        this.showCaption('user', result.text);
        this.publishDraft();
      } else if (
        this.utteranceHadVadStart &&
        this.port.state.micMode() === 'hands-free'
      ) {
        this.notifyDroppedClip(
          result.droppedReason ?? 'noise',
          result.controlWord,
        );
      }
      this.utteranceOpen = false;
      this.utteranceHadVadStart = false;
      this.utteranceOverGroup = undefined;
      this.captureEndedAt = this.now();
      this.capture?.discardUtterance();
      this.vad.reset();
      this.updateCaptureHold();
      void this.startFinish(true);
      return;
    }

    if (!clipReady()) return;
    const generation = this.draft.snapshot().generation;
    const exits = this.exits;
    await this.settleInFlight(generation);
    // A check from before a handover must not send in the session that follows it.
    if (this.exits !== exits) return;
    // Speech that arrived meanwhile owns the next check; a retired draft has nothing to send.
    if (this.autoFinishTimer === null && onsetPending()) return;
    if (!clipReady() || this.draft.snapshot().generation !== generation) return;
    // A manual send that ran meanwhile and kept the draft is for the user to retry.
    if (this.completion || this.port.state.sendError()) return;
    if (this.hasExplicitContinueWindow()) {
      if (
        this.lastClipOpenClause ||
        endsInOpenClause(this.draft.snapshot().text)
      ) {
        const now = this.now();
        this.holdStartedAt ??= now;
        const remainingMs =
          OPEN_CLAUSE_HOLD_MAX_MS - (now - this.holdStartedAt);
        if (remainingMs > 0) {
          this.scheduleAutoFinish(
            Math.min(OPEN_CLAUSE_RECHECK_MS, remainingMs),
          );
          return;
        }
      }
    }
    this.holdStartedAt = null;
    this.onsetDeferredSince = null;
    this.lastClipOpenClause = false;
    this.lastPauseStartedAt = null;
    void this.startFinish(true);
  }

  /** Reserves the clip's slot in capture order, then transcribes it; parked while submitting. */
  private async onClip(clip: PcmClip): Promise<void> {
    if (!this.active || this.submitWindow.park(clip)) return;
    await this.addClip(clip);
  }

  private async addClip(clip: PcmClip): Promise<void> {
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

  private dropUnsentClip(slot: ClipSlotId, clip: PcmClip): void {
    if (this.retainedClips.get(slotKey(slot)) !== clip) return;
    this.retainedClips.delete(slotKey(slot));
    this.slotRawText.delete(slotKey(slot));
    if (this.draft.removeClip(slot)) this.publishDraft();
    this.updateCaptureHold();
    this.port.state.setToast({
      message:
        'Voice ended before the recording was sent. The recording was dropped.',
      tone: 'info',
    });
  }

  private async transcribe(
    slot: ClipSlotId,
    clip: PcmClip,
    fromRetry = false,
  ): Promise<void> {
    const speechStart = this.clipOverGroup.get(clip)?.speechStart ?? this.now();
    const nonRetrySettledBefore = this.nonRetrySettledSeq;
    let transcript: string | null = null;
    let remediation: string | undefined;
    let consent: 'declined' | 'unknown' | null = null;
    const exits = this.exits;
    const adopted = this.adoptedSnapshots.get(clip);
    this.adoptedSnapshots.delete(clip);
    let adoptedProcessed: ProcessedTranscript | null = null;
    let adoptedCancelled = false;
    if (adopted) {
      adopted.adopted = { slot, clip, exits };
      const snapOutcome = await adopted.promise;
      if (slot.generation !== this.draft.snapshot().generation) return;
      if (snapOutcome.ok) {
        adoptedProcessed = snapOutcome.processed;
      } else if (snapOutcome.consent === 'cancelled') {
        adoptedCancelled = true;
      } else if (!this.active) {
        remediation = snapOutcome.remediation;
      }
    }
    if (
      adoptedProcessed === null &&
      (adopted === undefined || adoptedCancelled || this.active)
    ) {
      const scope: SpeechScope = {
        valid: () =>
          this.active &&
          this.exits === exits &&
          this.retainedClips.get(slotKey(slot)) === clip &&
          this.port.isStillOwner(),
      };
      try {
        const outcome = await sendSpeech(
          this.rpc,
          transcriptionRequest(clip),
          async () => {
            const answer = await this.port.beforeSendClip(scope);
            return typeof answer === 'string'
              ? answer
              : {
                  providerId: answer.providerId,
                  valid: () => answer.valid() && scope.valid(),
                };
          },
          30_000,
        );
        if (outcome.kind === 'not-sent') {
          if (!scope.valid()) {
            this.dropUnsentClip(slot, clip);
            this.rearmAfterEarlyClipExit(exits);
            return;
          }
          if (outcome.reason === 'declined') {
            consent = 'declined';
            this.closeRefusedMic();
          } else if (outcome.reason === 'unknown') consent = 'unknown';
          else {
            this.dropUnsentClip(slot, clip);
            this.rearmAfterEarlyClipExit(exits);
            return;
          }
        } else {
          const result = outcome.result;
          if (result.success && result.data?.ok)
            transcript = result.data.transcript;
          else if (result.data?.ok === false)
            remediation = result.data.remediation;
        }
      } catch {
        // degradation-audit: reported — a failed clip stays in the draft with Retry and Remove
        transcript = null;
      }
    }
    // The sent snapshot is read-only: a result that arrives mid-submit applies after it.
    if (this.submitWindow.isOpen) await this.submitWindow.settled();
    // A result for a cancelled or retired draft is dropped.
    if (slot.generation !== this.draft.snapshot().generation) return;
    if (adoptedProcessed === null && transcript === null) {
      if (this.draft.settleClip(slot, { state: 'failed' })) {
        this.publishDraft();
        const message =
          remediation ??
          (consent === 'declined'
            ? 'This part was not sent for transcription. The microphone is off. Retry the part or remove it.'
            : consent === 'unknown'
              ? 'Could not read the voice settings. Retry the part or remove it.'
              : 'Transcription failed. Retry the clip or use text.');
        this.port.state.setVoiceError({
          kind: remediation ? 'assets' : 'stt',
          message,
        });
        this.port.state.setToast({ message, tone: 'error' });
      }
      this.updateCaptureHold();
      this.rearmAfterEarlyClipExit(exits);
      return;
    }
    const over = this.clipOverGroup.get(clip);
    this.clipOverGroup.delete(clip);
    const processed =
      adoptedProcessed ?? this.processTranscript(transcript as string, over);
    const {
      text,
      rawTranscript,
      openClause,
      done,
      droppedReason,
      controlWord,
    } = processed;
    this.retainedClips.delete(slotKey(slot));
    const vadStarted = this.vadStartedClips.delete(clip);
    const fresh =
      this.draftRestoredAt === null || speechStart >= this.draftRestoredAt;
    if (text) {
      this.lastClipOpenClause = openClause;
      this.slotRawText.set(slotKey(slot), rawTranscript);
      if (this.draft.settleClip(slot, { state: 'text', text }) && fresh)
        this.draftRestoredAt = null;
      if (this.exits === exits) this.showCaption('user', text);
      if (!fromRetry) this.nonRetrySettledSeq++;
    } else {
      this.slotRawText.delete(slotKey(slot));
      const removed = this.draft.removeClip(slot);
      if (
        removed &&
        !done &&
        vadStarted &&
        this.active &&
        this.exits === exits &&
        // A control word cut the audio, so every mode says why nothing was sent.
        (this.port.state.micMode() === 'hands-free' ||
          droppedReason === 'control')
      ) {
        this.notifyDroppedClip(droppedReason ?? 'noise', controlWord);
      }
    }
    this.publishDraft();
    this.updateCaptureHold();
    if (done && this.exits === exits && fresh) {
      void this.finishDraft();
      return;
    }
    const draft = this.draft.snapshot();
    const liveSnapshotDone =
      this.utteranceOpen &&
      this.pauseStartedAt !== null &&
      !this.vad.isPauseDirty &&
      this.activeSnapshot?.status === 'done' &&
      this.activeSnapshot.generation === slot.generation &&
      !this.activeSnapshot.cancelled &&
      Boolean(this.activeSnapshot.result);
    if (
      (!fromRetry ||
        this.nonRetrySettledSeq > nonRetrySettledBefore ||
        liveSnapshotDone) &&
      this.active &&
      this.port.state.micMode() === 'hands-free' &&
      this.port.state.micState() === 'hands-free-listening' &&
      !this.clipPending &&
      !this.hasExplicitContinueWindow() &&
      !this.port.state.sendError() &&
      draft.pendingClips === 0 &&
      !draft.failedClip
    ) {
      if (!this.utteranceOpen) {
        if (draft.text.trim()) {
          const anchor =
            this.lastPauseStartedAt ?? this.captureEndedAt ?? this.now();
          this.scheduleClassWait(anchor);
        } else {
          this.clearAutoFinish();
        }
      } else if (liveSnapshotDone && this.activeSnapshot?.result) {
        const snapResult = this.activeSnapshot.result;
        this.scheduleClassWait(
          this.activeSnapshot.pauseStartedAt,
          snapResult.text ? snapResult.rawTranscript : undefined,
        );
      }
    }
  }

  private notifyDroppedClip(reason: DroppedReason, controlWord = ''): void {
    const current = this.port.state.toast();
    if (current && (current.tone === 'error' || current.action !== undefined))
      return;
    const message =
      reason === 'short'
        ? 'Clip was too short and was ignored.'
        : reason === 'echo'
          ? 'Ignored audio matching playback.'
          : reason === 'control'
            ? `Stopped. Say it again to send "${controlWord}".`
            : reason === 'acknowledgement'
              ? 'Ignored a short acknowledgement over playback.'
              : reason === 'late'
                ? LATE_CLIP_MESSAGE
                : 'No speech heard; clip was ignored.';
    this.port.state.setToast({ message, tone: 'info' });
    if (reason === 'control') this.controlNotice = this.port.state.toast();
  }

  private processTranscript(
    rawTranscript: string,
    over: OverGroupInfo | undefined,
  ): ProcessedTranscript {
    const trimmed = rawTranscript.trim();
    const handsFree = this.port.state.micMode() === 'hands-free';
    const shortClip =
      handsFree &&
      over?.voicedMs !== undefined &&
      over.voicedMs < SHORT_CLIP_HALLUCINATION_MAX_MS;
    let text = filterTranscriptNoise(trimmed, {
      shortClip,
      overPlayback: handsFree && over?.overPlayback === true,
    });
    if (!text) {
      return {
        rawTranscript: trimmed,
        text: '',
        openClause: false,
        done: false,
        droppedReason: 'noise',
      };
    }
    // The cleanup removes a trailing comma or joiner dash, so read the tail before it.
    const openClause = endsInOpenClause(rawTranscript);
    const overGroup = over?.group;
    let droppedReason: DroppedReason | undefined;
    let controlWord: string | undefined;
    if (over !== undefined && overGroup !== undefined) {
      // The user spoke over the agent. The agent's own voice heard again is dropped;
      // real words cancel that speech for good, instead of resuming the same sentence.
      // A reply that began while the clip was transcribed is not the one spoken over.
      // Echo may come from that group, from any sentence played since the
      // utterance began, or from a sentence still within the clip's own
      // capture window even if it is of neither (TASK_2026_2553_03d0
      // CodeRabbit #1961 finding 1 follow-up). The window is closed at both
      // ends: a candidate must also have started no later than this clip's
      // own capture end — strictly, with no tail pad, since nothing played
      // after capture ended could have contributed audio to it, unlike the
      // lower bound below, where the pad covers a sentence's own acoustic
      // tail still audible briefly after its "ended" event fires
      // (CodeRabbit #1961 finding 1 follow-up #2, #4).
      const inWindow = this.recentSpoken.filter(
        (entry) =>
          entry.startedAt <= over.clipEnd &&
          (entry.seq >= over.spokenFrom ||
            (overGroup !== null && sameGroup(entry.group, overGroup)) ||
            entry.endedAt === undefined ||
            entry.endedAt >= over.clipStart - ECHO_TAIL_TOLERANCE_MS),
      );
      const spokenOver = inWindow.map((entry) => entry.text);
      // One or two words match by chance far more easily, and a quick answer often repeats
      // the last words. So an ended sentence counts only while its sound still hangs in the
      // room, and a question that was heard to its end never counts.
      const audible = inWindow.filter(
        (entry) =>
          entry.endedAt === undefined ||
          (entry.endedAt >= over.speechStart - SHORT_ECHO_TAIL_MS &&
            !(entry.playedToEnd && isQuestion(entry.text))),
      );
      const activeSpokenOver = audible.map((entry) => entry.text);
      // The agent is silent, but the last words of its last sentence can still arrive.
      const lastSpoken = audible.at(-1);
      const echoTail =
        handsFree &&
        overGroup === null &&
        lastSpoken?.playedToEnd === true &&
        isEchoTail(text, lastSpoken.text);
      const echo =
        isEchoOfSpeech(text, spokenOver) ||
        echoTail ||
        (overGroup !== null &&
          isEchoOfSpeech(text, activeSpokenOver, { overPlayback: true }));
      // "Stop" over the agent always cuts it. When the agent said the same word it may be
      // an echo, so it is not sent and the notice asks the user to repeat it.
      const control = over.overPending && isControlWord(text);
      const acknowledgement =
        handsFree &&
        over.overPlayback &&
        isAcknowledgement(text) &&
        !this.answersQuestion(over);
      if (acknowledgement) {
        droppedReason = 'acknowledgement';
        text = '';
      } else if (echo) {
        if (control)
          controlWord = text.replace(/^[\s\p{P}]+|[\s\p{P}]+$/gu, '');
        droppedReason = control ? 'control' : 'echo';
        text = '';
      }
      // It also cuts a newer reply that is still being synthesized and was not heard yet.
      if (control && this.playback.hasPending) {
        this.cutByListener(() =>
          this.cancelReplyEpoch(this.replyEpoch(), over.newestTurn),
        );
        this.updateOutputState();
      }
      if (
        !acknowledgement &&
        (!echo || control) &&
        overGroup !== null &&
        sameGroup(overGroup, this.lastSpokenGroup)
      ) {
        if (this.playback.hasPending)
          this.cancelSpeechGroup(overGroup, over.newestTurn);
        else
          this.cutByListener(() =>
            this.cutStreamBlocks(
              (entry) =>
                !entry.closed &&
                isReplyKey(overGroup.key) &&
                (entry.group.turn ?? 0) <= over.newestTurn &&
                entry.epoch === this.replyEpochOf(overGroup),
            ),
          );
      }
    }
    let done = false;
    if (text && this.port.state.micMode() === 'tap')
      ({ text, done } = splitNarrationEndPhrase(text));
    return {
      rawTranscript: rawTranscript.trim(),
      text,
      openClause,
      done,
      droppedReason,
      controlWord,
    };
  }

  /** True when a question was playing at the onset of the clip, or ended just before it. */
  private answersQuestion(over: OverGroupInfo): boolean {
    return this.recentSpoken.some(
      (entry) =>
        entry.startedAt <= over.clipEnd &&
        (entry.endedAt === undefined ||
          entry.endedAt >= over.speechStart - ANSWER_WINDOW_MS) &&
        isQuestion(entry.text),
    );
  }

  /** The user refused to send speech: what the microphone still hears has nowhere to go. */
  private closeRefusedMic(): void {
    if (!this.capture && !this.starting) return;
    if (this.utteranceOpen) this.capture?.discardUtterance();
    void this.releaseDevice();
    if (this.port.state.micMode() === 'hands-free')
      this.settleMic('hands-free-paused');
    // A running send settles its own microphone state.
    else if (this.port.state.micState() !== 'sending') this.settleMic('idle');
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

  private abandonClosingClip(): void {
    this.clipPending = false;
    this.ignoreClosingClip = true;
    this.utteranceHadVadStart = false;
    this.finalClipWaiter?.();
    this.finalClipWaiter = null;
  }

  /** Ends an open utterance, or one VAD already ended, and waits (bounded) for its final clip. */
  private async closeUtterance(): Promise<void> {
    const capture = this.capture;
    const ending = this.utteranceOpen;
    if (!capture || (!ending && !this.clipPending)) return;
    this.utteranceOpen = false;
    if (ending) {
      this.captureEndedAt = this.now();
      this.utteranceClipEnd = this.captureEndedAt;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const arrived = new Promise<void>((resolve) => {
      this.finalClipWaiter = resolve;
      timer = setTimeout(() => {
        if (this.finalClipWaiter === resolve) {
          this.abandonClosingClip();
          this.notifyDroppedClip('late');
        } else resolve();
      }, FINAL_CLIP_TIMEOUT_MS);
    });
    if (ending) capture.endUtterance();
    await arrived;
    if (timer !== null) clearTimeout(timer);
  }

  private publishDraft(): void {
    this.port.state.setDraft(this.draft.snapshot());
  }

  /** Hands-free paused during a send (device already released) stays paused afterwards. */
  private restingMicState(): VoiceMicState {
    if (this.port.state.micMode() !== 'hands-free') return 'idle';
    if (this.capture) return 'hands-free-listening';
    return this.port.state.micState() === 'hands-free-paused'
      ? 'hands-free-paused'
      : 'idle';
  }

  private settleMic(state: VoiceMicState): void {
    this.port.state.setMicState(state);
    if (state === 'idle') this.port.state.resetLevels();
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
    if (auto && this.draftRestoredAt !== null) return Promise.resolve(null);
    this.draftRestoredAt = null;
    this.clearSnapshotTimer();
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
      if (this.port.state.micState() === 'sending') {
        if (this.port.state.micMode() !== 'hands-free')
          void this.releaseDevice();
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
    // After a handover they still join the kept draft; an ordinary exit already dropped them.
    for (const clip of clips) void this.addClip(clip);
    if (clips.length === 0 || !this.active) return;
    // Only a settled send continues hands-free; a kept (failed/refused) draft waits for the user.
    if (
      this.port.state.micState() === 'hands-free-listening' &&
      (previous === 'sent' || previous === 'empty') &&
      this.hasExplicitContinueWindow()
    )
      this.scheduleAutoFinish();
  }

  private async runFinish(auto: boolean): Promise<SubmitDraftResult | null> {
    const mode = this.port.state.micMode();
    const from = this.port.state.micState();
    const generation = this.draft.snapshot().generation;
    const exits = this.exits;
    const retired = (): boolean =>
      this.draft.snapshot().generation !== generation || this.exits !== exits;
    const failedBefore = this.failedSlots();
    this.port.state.setSendError(null);
    this.settleMic('sending');
    await this.closeUtterance();
    await this.settleInFlight(generation);
    if (retired()) return null;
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
    if (retired()) return null;
    const text = snapshot.text.trim();
    if (!text) {
      const toast = this.port.state.toast();
      // The notice of words left out explains the empty draft better.
      if (
        !auto &&
        toast?.message !== LATE_CLIP_MESSAGE &&
        (toast === null || toast !== this.controlNotice)
      )
        this.port.state.setToast({
          message: 'Nothing to send yet.',
          tone: 'info',
        });
      this.settleMic(this.restingMicState());
      return 'empty';
    }
    this.pendingSendOrigin =
      snapshot.source === 'voice' ? this.captureEndedAt : null;
    let result: SubmitDraftResult;
    let threw = false;
    try {
      result = await this.sendNow(text, snapshot.source);
    } catch {
      // degradation-audit: reported — the draft is kept and the failure is shown with retry
      result = 'failed';
      threw = true;
    }
    // An exit or cancel retired this draft mid-send; the next draft owns the mic state.
    if (this.draft.snapshot().generation !== snapshot.generation) {
      // sendNow already opened the submit window; release it here too, or a
      // clip parked during the send would keep it closed forever and hang
      // every future transcribe() call that awaits submitWindow.settled().
      // But only when it is still OUR window: exit()/cancelDraft() already
      // discard the window themselves when they retire this generation, and
      // a later send can have reopened it for its own, newer generation by
      // the time this stale call resumes — closing that one here would
      // resolve its sendSettled() early and park its clips too soon.
      if (this.submitWindowOwnerGeneration === snapshot.generation)
        this.releaseParkedClips(result);
      return result;
    }
    this.pendingSendOrigin = null;
    if (threw) {
      this.port.state.setSendError('failed');
      this.port.state.setToast({
        message: 'Sending failed. Your draft is kept.',
        tone: 'error',
      });
    }
    if (result === 'sent' || result === 'answered') {
      this.draft.clearAccepted(snapshot);
      this.pruneSlotRawText();
      this.publishDraft();
      if (
        this.port.state.caption()?.role === 'user' &&
        !this.playback.hasPending
      )
        this.lingerCaption(USER_CAPTION_LINGER_MS);
    }
    this.settleMic(this.restingMicState());
    // Runs after clearAccepted above so sendSettled() never resolves while
    // the draft still shows the sent text.
    this.releaseParkedClips(result);
    return result;
  }

  /** Opens the submit window around the real network call, so a clip that arrives mid-send parks instead of starting a second draft. */
  private sendNow(
    text: string,
    source: DraftSource,
  ): Promise<SubmitDraftResult> {
    this.submitWindowOwnerGeneration = this.draft.snapshot().generation;
    this.submitWindow.open();
    return this.port.submitDraft(text, source);
  }

  private pruneSlotRawText(): void {
    const keep = new Set<string>();
    for (const segment of this.draft.snapshot().segments) {
      if (segment.kind === 'clip') keep.add(slotKey(segment.id));
    }
    for (const key of this.slotRawText.keys()) {
      if (!keep.has(key)) this.slotRawText.delete(key);
    }
  }

  public editDraft(
    text: string,
    options?: { readonly restored: boolean },
  ): void {
    if (this.port.state.micState() === 'sending') return;
    this.draftRestoredAt = options?.restored ? this.now() : null;
    if (options?.restored) this.clearAutoFinish();
    this.draft.edit(text);
    this.slotRawText.clear();
    this.port.state.setSendError(null);
    this.publishDraft();
  }

  /** Discards the draft now; the mic device and lock are released synchronously (tap, PTT). */
  public cancelDraft(): void {
    this.draftRestoredAt = null;
    const snapshot = this.draft.snapshot();
    if (this.clipPending || this.finalClipWaiter) this.abandonClosingClip();
    if (this.utteranceOpen && this.capture) {
      this.capture.discardUtterance();
      this.utteranceOpen = false;
      this.utteranceHadVadStart = false;
      this.vad.reset();
    }
    this.pttPressedAt = null;
    this.pttPressId = null;
    this.invalidatePauseAndSnapshot();
    this.lastPauseStartedAt = null;
    if (this.port.state.micMode() !== 'hands-free') void this.releaseDevice();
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
    this.slotRawText.clear();
    this.submitWindow.discard();
    this.publishDraft();
    this.port.state.setSendError(null);
    this.settleMic(this.restingMicState());
    if (this.cancelled)
      this.port.state.setToast({
        message: 'Draft discarded.',
        tone: 'info',
        action: 'undo',
      });
  }

  /** No-op while sending; the cancelled text stays so Undo works once the send settles. */
  public undoCancel(): void {
    if (this.port.state.micState() === 'sending') return;
    const current = this.draft.snapshot();
    // Undo never overwrites words or clips that arrived after the cancel; the offer stays
    // for when the new draft is sent or cleared (NR-01).
    if (current.text.trim() || current.segments.some((s) => s.kind === 'clip'))
      return;
    const cancelled = this.cancelled;
    this.cancelled = null;
    if (!cancelled || this.now() > cancelled.expiresAt) return;
    this.draft.reset(cancelled.text, cancelled.source);
    this.slotRawText.clear();
    this.publishDraft();
    if (this.port.state.toast()?.action === 'undo')
      this.port.state.setToast(null);
  }

  /** No-op while sending; a transcript that lands mid-submit waits for it (see transcribe). */
  public async retryClip(id: ClipSlotId): Promise<void> {
    if (this.port.state.micState() === 'sending') return;
    const clip = this.retainedClips.get(slotKey(id));
    if (!clip) return;
    if (!this.active) {
      this.dropUnsentClip(id, clip);
      return;
    }
    if (!this.draft.retryClip(id)) return;
    this.port.state.setVoiceError(null);
    this.publishDraft();
    await this.track(this.transcribe(id, clip, true), id.generation);
  }

  public removeClip(id: ClipSlotId): void {
    if (this.port.state.micState() === 'sending') return;
    this.retainedClips.delete(slotKey(id));
    this.slotRawText.delete(slotKey(id));
    if (this.draft.removeClip(id)) this.publishDraft();
    this.updateCaptureHold();
  }

  public async startPtt(): Promise<boolean> {
    if (
      this.port.state.micMode() !== 'ptt' ||
      this.capture ||
      this.starting ||
      this.pttPressedAt !== null
    )
      return false;
    this.controlNotice = null;
    const pressId = ++this.nextPttPressId;
    this.pttPressId = pressId;
    this.pttPressedAt = this.now();
    const started = await this.start();
    if (this.pttPressId !== pressId) return false;
    if (!started) {
      this.pttPressedAt = null;
      this.pttPressId = null;
    }
    return started;
  }

  public async releasePtt(): Promise<void> {
    if (this.port.state.micState() !== 'ptt-held') {
      // A release before the mic opens cancels that pending start.
      if (this.pttPressedAt !== null) this.cancelPendingStart();
      this.pttPressedAt = null;
      this.pttPressId = null;
      return;
    }
    const pressedAt = this.pttPressedAt;
    this.pttPressedAt = null;
    this.pttPressId = null;
    const short =
      pressedAt !== null && this.now() - pressedAt < PTT_MIN_HOLD_MS;
    if (short && !this.speechDetected) {
      if (this.utteranceOpen) this.capture?.discardUtterance();
      await this.releaseDevice();
      this.settleMic('idle');
      this.port.state.setToast({ message: 'Hold to talk.', tone: 'info' });
      return;
    }
    await this.finishDraft();
  }

  /**
   * Hands-free only: releases the mic and its lock without touching the draft. During a
   * send the send still settles; clips parked so far go to the next draft unsent.
   */
  public async pauseListening(): Promise<void> {
    if (this.port.state.micMode() !== 'hands-free') return;
    if (this.utteranceOpen) this.capture?.discardUtterance();
    await this.releaseDevice();
    this.settleMic('hands-free-paused');
  }

  /** Refused while a capture or send is in progress; retires pending clip anchors. */
  public async setMicMode(mode: VoiceMicMode): Promise<boolean> {
    if (CAPTURING_STATES.includes(this.port.state.micState())) return false;
    if (mode === this.port.state.micMode()) return true;
    if (this.utteranceOpen) this.capture?.discardUtterance();
    await this.releaseDevice();
    const snapshot = this.draft.snapshot();
    this.draft.reset(snapshot.text, snapshot.source);
    this.retainedClips.clear();
    this.slotRawText.clear();
    this.publishDraft();
    this.port.state.setMicMode(mode);
    this.syncVadForMode();
    this.settleMic('idle');
    return true;
  }

  /**
   * Ends the voice session. `keepDraft` is for a handover to another surface:
   * the draft stays as editable text, clips still in transcription fill their
   * slots later, and nothing is sent. A send already handed over settles as usual.
   */
  public async exit(options: { keepDraft?: boolean } = {}): Promise<void> {
    const keepDraft = options.keepDraft === true;
    this.exits++;
    this.active = false;
    this.invalidatePauseAndSnapshot();
    this.lastPauseStartedAt = null;
    this.port.state.setVoiceActive(false);
    this.port.onTurnsAbandoned?.();
    this.resetTurnState();
    // The mic state then stays 'sending', so no edit, mode change or new start can
    // touch the draft before the send settles and clears its own words.
    const stillSending = keepDraft && this.submitWindow.isOpen;
    if (!stillSending) {
      this.completion = null;
      this.submitWindow.discard();
    }
    if (keepDraft) {
      // Clips still in transcription need these lines for their echo check.
      for (const entry of this.recentSpoken) entry.endedAt ??= this.now();
    } else this.recentSpoken.length = 0;
    this.lastSpokenGroup = null;
    // A pin or cached text from this session must never leak into the next
    // one (TASK_2026_2553_03d0 round 5b #4); an ordinary turn-to-turn
    // transition must not clear these, so this lives here, not in
    // `resetTurnState()`.
    this.replies.clear();
    if (!keepDraft) {
      this.draftRestoredAt = null;
      this.draft.reset();
      this.retainedClips.clear();
      this.slotRawText.clear();
    }
    this.cancelled = null;
    this.pttPressedAt = null;
    this.pttPressId = null;
    this.publishDraft();
    this.port.state.setSendError(null);
    if (this.port.state.toast()?.action === 'undo')
      this.port.state.setToast(null);
    // Nothing is left for Retry to act on once the map above is cleared
    // (TASK_2026_2553_03d0 round 7 finding 2).
    if (this.port.state.toast()?.action === 'retry-speech')
      this.port.state.setToast(null);
    this.playback.clear();
    this.failedSentenceIds.clear();
    if (this.outputMuted) this.toggleOutputMute();
    this.cutCaption();
    const released = this.releaseDevice();
    this.settleMic(stillSending ? 'sending' : 'idle');
    await released;
  }

  private resetTurnState(): void {
    this.awaitingBoundary = false;
    this.awaitingTurnToken = null;
    this.currentReplyOrigin = null;
    this.currentReplyEpoch = null;
    this.currentReplyAttempt = null;
    this.currentClientMessageId = null;
    this.currentWasQueued = false;
    this.currentPendingBump = false;
    this.reservedReplyEpoch = this.replyEpoch();
    this.pendingSendOrigin = null;
    this.queuedTurns.length = 0;
    this.streamBlocks.clear();
    this.sentenceOrigins.clear();
  }
}
