import type {
  VoiceMicMode,
  VoiceMicState,
  VoiceProviderReadiness,
  VoiceSessionStatus,
  VoiceError,
  VoiceOutputState,
  DraftSendError,
} from './voice-state.types';

/** One state model for the dock orb and the stage orb (dock spec §3). */
export type OrbState =
  | 'error'
  | 'setup'
  | 'needs'
  | 'listening'
  | 'transcribing'
  | 'speaking'
  | 'working'
  | 'idle';

/** Ink family: gold "you", blue Ptah, orange attention, red error, neutral idle. */
export type OrbInk = 'you' | 'run' | 'need' | 'err' | 'idle';

/** Glyph shown in the orb core; the component maps it to a lucide icon. */
export type OrbGlyph =
  'mic' | 'mic-off' | 'question' | 'text-cursor' | 'audio-lines' | 'activity';

/** What a tap on the orb (or Ctrl+Shift+Space) does in the current state. */
export type OrbAction =
  | 'start'
  | 'finish'
  | 'pauseListening'
  | 'hold'
  | 'openVoiceSettings'
  | 'goToRequest'
  | 'retrySend'
  | null;

export interface OrbStateInput {
  readonly micMode: VoiceMicMode;
  readonly micState: VoiceMicState;
  readonly voiceOutputState: VoiceOutputState;
  readonly sessionStatus: VoiceSessionStatus;
  readonly draftText: string;
  readonly pendingClips: number;
  /** A supported question waits for the user (the draft answers it). */
  readonly answersQuestion: boolean;
  readonly sendError: DraftSendError;
  readonly voiceError: VoiceError | null;
  readonly provider: VoiceProviderReadiness;
  /** Work is running: a send goes out as a follow-up. */
  readonly followUp: boolean;
  readonly agents: number;
}

export interface OrbView {
  readonly state: OrbState;
  readonly ink: OrbInk;
  readonly glyph: OrbGlyph;
  /** Bold status word (status line). */
  readonly word: string;
  /** Muted status detail (status line). */
  readonly detail: string;
  readonly action: OrbAction;
  /** Ptah's voice is held or paused: the speaking animation freezes. */
  readonly held: boolean;
  /** Transcribing: the orb reports aria-busy and refuses taps. */
  readonly busy: boolean;
}

export const MOD_KEY =
  typeof navigator !== 'undefined' &&
  /Mac|iPhone|iPad/.test(navigator.platform ?? '')
    ? 'Cmd'
    : 'Ctrl';
export const ORB_SHORTCUT = `${MOD_KEY}+Shift+Space`;

const LISTENING: ReadonlySet<VoiceMicState> = new Set([
  'narrating',
  'narration-paused',
  'ptt-held',
  'hands-free-listening',
]);
const SPEAKING: ReadonlySet<VoiceOutputState> = new Set([
  'speaking',
  'held',
  'paused',
]);
const CAPTURE_ERRORS: ReadonlySet<VoiceError['kind']> = new Set([
  'mic-denied',
  'mic-unavailable',
  'worklet',
]);

function agentsPhrase(count: number): string {
  const n = Math.max(0, Math.floor(count));
  return `${n} ${n === 1 ? 'agent' : 'agents'}`;
}

function view(
  state: OrbState,
  ink: OrbInk,
  glyph: OrbGlyph,
  word: string,
  detail: string,
  action: OrbAction,
  extra: Partial<Pick<OrbView, 'held' | 'busy'>> = {},
): OrbView {
  return {
    state,
    ink,
    glyph,
    word,
    detail,
    action,
    held: extra.held ?? false,
    busy: extra.busy ?? false,
  };
}

function errorView(input: OrbStateInput): OrbView | null {
  const error = input.voiceError;
  if (error) {
    if (error.kind === 'mic-denied')
      return view(
        'error',
        'err',
        'mic-off',
        'Microphone blocked',
        'Tap to open Voice settings',
        'openVoiceSettings',
      );
    if (error.kind === 'assets')
      return view(
        'error',
        'err',
        'mic-off',
        'Speech files missing',
        'Tap to open Voice settings',
        'openVoiceSettings',
      );
    if (CAPTURE_ERRORS.has(error.kind))
      return view(
        'error',
        'err',
        'mic-off',
        'Microphone unavailable',
        'Tap to retry',
        'start',
      );
    return view(
      'error',
      'err',
      'mic-off',
      'Voice problem',
      `${error.message} Tap to retry`,
      'start',
    );
  }
  if (input.sendError === 'failed')
    return view(
      'error',
      'err',
      'mic-off',
      'Not sent',
      'Your draft is kept. Tap to retry',
      'retrySend',
    );
  return null;
}

function listeningView(input: OrbStateInput): OrbView | null {
  const { micState: mic, micMode: mode } = input;
  if (LISTENING.has(mic) || (mic === 'sending' && mode === 'hands-free')) {
    if (mode === 'ptt')
      return view(
        'listening',
        'you',
        'mic',
        'Listening',
        'Release to send. Esc cancels',
        'hold',
      );
    if (mode === 'hands-free')
      return view(
        'listening',
        'you',
        'mic',
        'Listening',
        'A pause sends. Tap to pause listening',
        'pauseListening',
      );
    const detail =
      mic === 'narration-paused'
        ? 'Paused. Keep talking, or tap when you are done'
        : 'Tap again when you are done';
    return view('listening', 'you', 'mic', 'Listening', detail, 'finish');
  }
  if (mic === 'sending' || input.pendingClips > 0)
    return view(
      'transcribing',
      'you',
      'text-cursor',
      'Transcribing',
      'Turning your words into text',
      null,
      { busy: true },
    );
  return null;
}

function talkAction(mode: VoiceMicMode): OrbAction {
  return mode === 'ptt' ? 'hold' : 'start';
}

function talkHint(mode: VoiceMicMode): string {
  if (mode === 'ptt') return 'Hold the orb or Space to talk';
  if (mode === 'hands-free') return `Tap or ${ORB_SHORTCUT} to listen`;
  return `Tap or ${ORB_SHORTCUT} to talk`;
}

/**
 * Derives the orb state from the store inputs the dock already receives (dock spec §3).
 * First match wins: error, no voice, listening/transcribing, needs you, speaking, working, idle.
 * Listening and transcribing rank above "needs you" so a spoken answer can be finished.
 */
export function orbStateOf(input: OrbStateInput): OrbView {
  const error = errorView(input);
  if (error) return error;
  if (!input.provider.transcription || !input.provider.synthesis)
    return view(
      'setup',
      'need',
      'mic-off',
      'Voice not set up',
      'Tap to open Voice settings',
      'openVoiceSettings',
    );
  const capture = listeningView(input);
  if (capture) return capture;
  const mode = input.micMode;
  if (
    input.sendError === 'question' ||
    input.sendError === 'approval' ||
    input.answersQuestion
  ) {
    const detail =
      input.sendError === 'approval'
        ? 'A request waits for approval. Tap to go to it'
        : '1 question waiting. Tap to answer';
    return view(
      'needs',
      'need',
      'question',
      'Ptah needs you',
      detail,
      'goToRequest',
    );
  }
  const working =
    input.followUp ||
    input.sessionStatus === 'running' ||
    input.sessionStatus === 'starting';
  if (SPEAKING.has(input.voiceOutputState)) {
    const held = input.voiceOutputState !== 'speaking';
    const detail =
      working && input.agents > 0
        ? `${agentsPhrase(input.agents)} still working`
        : 'Tap to talk. Ptah holds its voice';
    return view(
      'speaking',
      'run',
      'audio-lines',
      held ? 'Voice paused' : 'Ptah is speaking',
      detail,
      talkAction(mode),
      { held },
    );
  }
  if (working) {
    const detail =
      input.agents > 0
        ? `${agentsPhrase(input.agents)}. Tap to add a follow-up`
        : 'Tap to add a follow-up';
    return view(
      'working',
      'run',
      'activity',
      'Working',
      detail,
      talkAction(mode),
    );
  }
  if (input.draftText.trim() !== '')
    return view(
      'idle',
      'you',
      'mic',
      'Draft ready',
      'Send it, or tap to add more',
      talkAction(mode),
    );
  if (input.micState === 'hands-free-paused')
    return view(
      'idle',
      'idle',
      'mic',
      'Listening paused',
      talkHint(mode),
      talkAction(mode),
    );
  const detail =
    input.voiceOutputState === 'muted'
      ? `Ptah's voice is muted. ${talkHint(mode)}`
      : talkHint(mode);
  return view('idle', 'idle', 'mic', 'Ready', detail, talkAction(mode));
}

/** Tooltip for the orb: the action plus its shortcut where one applies. */
export function orbTooltipOf(orb: OrbView): string {
  switch (orb.action) {
    case 'start':
      return orb.state === 'speaking'
        ? `Talk over Ptah (${ORB_SHORTCUT})`
        : `Start talking (${ORB_SHORTCUT})`;
    case 'finish':
      return `Finish (${ORB_SHORTCUT})`;
    case 'pauseListening':
      return `Pause listening (${ORB_SHORTCUT})`;
    case 'hold':
      return `Hold to talk. Release to send (${ORB_SHORTCUT})`;
    case 'openVoiceSettings':
      return 'Open Voice settings';
    case 'goToRequest':
      return 'Go to the request';
    case 'retrySend':
      return 'Retry send';
    default:
      return 'Transcribing, please wait';
  }
}
