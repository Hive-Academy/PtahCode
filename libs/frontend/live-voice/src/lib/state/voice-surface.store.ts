import { computed, signal } from '@angular/core';
import {
  NarrationDraft,
  type NarrationDraftSnapshot,
} from '../model/narration-draft';
import type { VoiceSurfaceState } from '../engine/voice-surface.port';
import type {
  DraftSendError,
  VoiceSessionStatus,
  VoiceMicState,
  VoiceOutputState,
  VoiceState,
  VoiceProviderReadiness,
  VoiceToast,
  VoiceError,
  VoiceCaptionExit,
  VoiceCaption,
  VoiceMicMode,
} from './voice-state.types';

/** The voice state of one surface, as signals. The loop writes it; the surface's UI reads it. */
export class VoiceSurfaceStore implements VoiceSurfaceState {
  private readonly _sessionStatus = signal<VoiceSessionStatus>('idle');
  public readonly sessionStatus = this._sessionStatus.asReadonly();

  private readonly _micMode = signal<VoiceMicMode>('tap');
  public readonly micMode = this._micMode.asReadonly();

  private readonly _micState = signal<VoiceMicState>('idle');
  public readonly micState = this._micState.asReadonly();

  private readonly _voiceOutputState = signal<VoiceOutputState>('silent');
  public readonly voiceOutputState = this._voiceOutputState.asReadonly();

  /** Speech is queued or synthesizing, even before the first sentence is audible. */
  private readonly _voiceSpeechQueued = signal(false);
  public readonly voiceSpeechQueued = this._voiceSpeechQueued.asReadonly();

  private readonly _draft = signal<NarrationDraftSnapshot>(
    new NarrationDraft().snapshot(),
  );
  public readonly draft = this._draft.asReadonly();

  private readonly _sendError = signal<DraftSendError>(null);
  public readonly sendError = this._sendError.asReadonly();

  /** The device can remain open while a draft waits for transcription. */
  private readonly _captureOpen = signal(false);
  public readonly captureOpen = this._captureOpen.asReadonly();

  private readonly _voiceActive = signal(false);
  public readonly voiceActive = this._voiceActive.asReadonly();

  /** Ptah's voice is muted. The mic is released through the mic state, not here. */
  public readonly muted = computed(() => this._voiceOutputState() === 'muted');

  /**
   * Capturing → `listening`, audible output → `speaking`, a turn in flight with
   * no audio → `thinking`, otherwise `idle`. Active capture wins over output,
   * because opening the mic holds Ptah's voice.
   */
  public readonly voiceState = computed<VoiceState>(() => {
    const mic = this._micState();
    if (mic === 'narrating' || mic === 'ptt-held') return 'listening';
    if (this._voiceOutputState() === 'speaking') return 'speaking';
    if (mic === 'hands-free-listening') return 'listening';
    const session = this._sessionStatus();
    if (mic === 'sending' || session === 'running' || session === 'starting')
      return 'thinking';
    return 'idle';
  });

  private readonly _voiceError = signal<VoiceError | null>(null);
  public readonly voiceError = this._voiceError.asReadonly();

  private readonly _inputLevel = signal(0);
  public readonly inputLevel = this._inputLevel.asReadonly();

  private readonly _outputLevel = signal(0);
  public readonly outputLevel = this._outputLevel.asReadonly();

  private readonly _provider = signal<VoiceProviderReadiness>({
    transcription: false,
    synthesis: false,
  });
  public readonly provider = this._provider.asReadonly();

  private readonly _toast = signal<VoiceToast | null>(null);
  public readonly toast = this._toast.asReadonly();

  private readonly _caption = signal<VoiceCaption | null>(null);
  public readonly caption = this._caption.asReadonly();

  private readonly _captionExit = signal<VoiceCaptionExit>('fade');
  public readonly captionExit = this._captionExit.asReadonly();

  private captionSeq = 0;
  private lastLevelUpdateAt: number | null = null;

  public setSessionStatus(status: VoiceSessionStatus): void {
    this._sessionStatus.set(status);
  }

  public setMicMode(mode: VoiceMicMode): void {
    this._micMode.set(mode);
  }

  /** Capture that starts successfully clears the previous voice failure. */
  public setMicState(state: VoiceMicState): void {
    this._micState.set(state);
    if (
      state === 'narrating' ||
      state === 'ptt-held' ||
      state === 'hands-free-listening'
    )
      this._voiceError.set(null);
  }

  public setCaptureOpen(open: boolean): void {
    this._captureOpen.set(open);
  }

  public setVoiceActive(active: boolean): void {
    this._voiceActive.set(active);
  }

  public setVoiceOutputState(state: VoiceOutputState): void {
    this._voiceOutputState.set(state);
  }

  public setVoiceSpeechQueued(queued: boolean): void {
    this._voiceSpeechQueued.set(queued);
  }

  public setDraft(draft: NarrationDraftSnapshot): void {
    this._draft.set(draft);
  }

  public setSendError(error: DraftSendError): void {
    this._sendError.set(error);
  }

  public setVoiceError(error: VoiceError | null): void {
    this._voiceError.set(error === null ? null : { ...error });
  }

  /**
   * Meter snapshots are sampled at most twice per second, including when frames
   * arrive faster. Muting Ptah's voice does not touch the mic meter.
   */
  public updateLevels(input: number, output: number): void {
    const now = Date.now();
    if (this.lastLevelUpdateAt !== null && now - this.lastLevelUpdateAt < 500) {
      return;
    }
    this.lastLevelUpdateAt = now;
    this._inputLevel.set(this.clampLevel(input));
    this._outputLevel.set(this.clampLevel(output));
  }

  public resetLevels(): void {
    this._inputLevel.set(0);
    this._outputLevel.set(0);
    this.lastLevelUpdateAt = null;
  }

  public setProvider(readiness: VoiceProviderReadiness): void {
    this._provider.update((current) => ({
      ...current,
      ...readiness,
      stt:
        readiness.stt === undefined
          ? current.stt && {
              ...current.stt,
              ready: readiness.transcription,
              status: readiness.transcription
                ? ('Ready' as const)
                : current.stt.providerId === 'local'
                  ? ('Not downloaded' as const)
                  : ('No key' as const),
            }
          : readiness.stt,
      tts:
        readiness.tts === undefined
          ? current.tts && {
              ...current.tts,
              ready: readiness.synthesis,
              status: readiness.synthesis
                ? ('Ready' as const)
                : current.tts.providerId === 'local'
                  ? ('Not downloaded' as const)
                  : ('No key' as const),
            }
          : readiness.tts,
    }));
  }

  public setToast(toast: VoiceToast | null): void {
    this._toast.set(toast === null ? null : { ...toast });
  }

  /** Blank text clears the caption, so the strip never shows an empty plate. */
  public setCaption(role: VoiceCaption['role'], text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      this.clearCaption();
      return;
    }
    this._captionExit.set('fade');
    this._caption.set({ role, text: trimmed, seq: ++this.captionSeq });
  }

  public clearCaption(exit: VoiceCaptionExit = 'fade'): void {
    this._captionExit.set(exit);
    this._caption.set(null);
  }

  private clampLevel(level: number): number {
    return Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  }
}
