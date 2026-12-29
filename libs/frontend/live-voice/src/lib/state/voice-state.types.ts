import type { CommandMicMode } from '@ptah-extension/core';

/** How the microphone opens: tap, push-to-talk or hands-free. */
export type VoiceMicMode = CommandMicMode;

export type VoiceSessionStatus =
  'idle' | 'starting' | 'running' | 'stopped' | 'error';

/** What the microphone is doing; independent of Ptah's voice output and of Work. */
export type VoiceMicState =
  | 'idle'
  | 'narrating'
  | 'narration-paused'
  | 'sending'
  | 'ptt-held'
  | 'hands-free-listening'
  | 'hands-free-paused'
  | 'error';

/** What Ptah's voice output is doing; `muted` means Ptah's voice is muted, not the mic. */
export type VoiceOutputState =
  'silent' | 'speaking' | 'held' | 'paused' | 'muted';

/** Why the last draft submission did not go through, or null. */
export type DraftSendError = 'question' | 'approval' | 'failed' | null;

/**
 * Scene-facing summary derived from mic, output and turn state. Read-only: the
 * orb animation in `ptah-command-scene` binds it.
 */
export type VoiceState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'stopped'
  | 'error';

export interface VoiceProviderReadiness {
  readonly transcription: boolean;
  readonly synthesis: boolean;
  readonly stt?: VoiceProviderDirection | null;
  readonly tts?: VoiceProviderDirection | null;
}

export interface VoiceProviderDirection {
  readonly providerId: 'local' | 'elevenlabs';
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly ready: boolean;
  readonly status: 'Ready' | 'Not downloaded' | 'No key';
}

export interface VoiceToast {
  readonly message: string;
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly action?: 'retry-speech' | 'retry-decline' | 'undo';
}

export type VoiceErrorKind =
  | 'mic-denied'
  | 'mic-unavailable'
  | 'worklet'
  /** Local speech files are missing; the message says how to repair it. */
  | 'assets'
  | 'stt'
  | 'tts'
  | 'playback'
  | 'chat';

export interface VoiceError {
  readonly kind: VoiceErrorKind;
  readonly message: string;
}

/** One line of the stage caption: what Ptah is saying now, or what the user said. */
export interface VoiceCaption {
  readonly role: 'user' | 'agent' | 'status' | 'held';
  readonly text: string;
  /** Rises on every set, so the strip can crossfade between two equal sentences. */
  readonly seq: number;
}

/** How the caption leaves: `fade` after a linger, `cut` on barge-in or stop. */
export type VoiceCaptionExit = 'fade' | 'cut';
