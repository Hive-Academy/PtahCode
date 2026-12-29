import {
  DEFAULT_COMMAND_ENDPOINT_MS,
  clampCommandEndpointMs,
} from '@ptah-extension/core';

/** Every start is followed by exactly one end or discard, unless reset() is called. */
export type VadTransition = 'start' | 'end' | 'discard' | null;

/** Intra-utterance silence/resumption transitions carried alongside `VadTransition`. */
export type VadPauseKind = 'pause' | 'resume';

export interface VadPauseTransition {
  readonly kind: VadPauseKind;
  readonly atMs: number;
}

/** Onset confirmation time while the agent is not speaking; see `EnergyVadOptions.speechStartMs`. */
export const DEFAULT_SPEECH_START_MS = 120;
/**
 * Onset confirmation time while the agent is speaking; see
 * `EnergyVadOptions.playbackStartMs`. Also used outside this file
 * (voice-session-loop.ts) to size the echo-detection window around a
 * captured clip: do not copy this number elsewhere (TASK_2026_2553_03d0
 * CodeRabbit #1961 finding 1 follow-up).
 */
export const DEFAULT_PLAYBACK_START_MS = 300;

export interface EnergyVadOptions {
  speechThreshold?: number;
  noiseFloor?: number;
  speechStartMs?: number;
  playbackStartMs?: number;
  silenceHangoverMs?: number;
  minUtteranceMs?: number;
}

/** Frame-driven RMS detector. The caller owns capture and the clock. */
export class EnergyVad {
  private readonly options: Required<EnergyVadOptions>;
  private aboveSince: number | null = null;
  private belowSince: number | null = null;
  private dipSince: number | null = null;
  private speechSince: number | null = null;
  private pausedSince: number | null = null;
  private pauseDirty = false;
  private pendingPauseTransition: VadPauseTransition | null = null;
  private lastTime = -Infinity;

  public constructor(options: EnergyVadOptions = {}) {
    this.options = {
      speechThreshold: options.speechThreshold ?? 0.02,
      noiseFloor: options.noiseFloor ?? 0.008,
      speechStartMs: options.speechStartMs ?? DEFAULT_SPEECH_START_MS,
      playbackStartMs: options.playbackStartMs ?? DEFAULT_PLAYBACK_START_MS,
      silenceHangoverMs:
        options.silenceHangoverMs ?? DEFAULT_COMMAND_ENDPOINT_MS,
      minUtteranceMs: options.minUtteranceMs ?? 250,
    };
  }

  public get isSpeaking(): boolean {
    return this.speechSince !== null;
  }

  /** Applies a new endpoint to the next utterance end; an utterance in progress keeps counting. */
  public setSilenceHangoverMs(ms: number): void {
    this.options.silenceHangoverMs = clampCommandEndpointMs(ms);
  }

  /** Loud audio has begun (initially or after a pause), but not for long enough to confirm yet. */
  public get isOnsetPending(): boolean {
    return (
      (this.speechSince === null || this.pausedSince !== null) &&
      this.aboveSince !== null
    );
  }

  public get isPaused(): boolean {
    return this.pausedSince !== null;
  }

  /** Active audio arrived after a pause without yet confirming a full resume onset. */
  public get isPauseDirty(): boolean {
    return this.pauseDirty;
  }

  public get pausedAt(): number | null {
    return this.pausedSince;
  }

  public get speechStartedAt(): number | null {
    return this.speechSince;
  }

  public get minUtteranceMs(): number {
    return this.options.minUtteranceMs;
  }

  /** Returns and clears any `pause` or `resume` produced by the last `processFrame`. */
  public consumePauseTransition(): VadPauseTransition | null {
    const next = this.pendingPauseTransition;
    this.pendingPauseTransition = null;
    return next;
  }

  public reset(): void {
    this.aboveSince = null;
    this.belowSince = null;
    this.dipSince = null;
    this.speechSince = null;
    this.pausedSince = null;
    this.pauseDirty = false;
    this.pendingPauseTransition = null;
    this.lastTime = -Infinity;
  }

  public processFrame(
    samples: Float32Array,
    timeMs: number,
    playbackMode = false,
  ): VadTransition {
    this.pendingPauseTransition = null;
    if (
      !Number.isFinite(timeMs) ||
      timeMs < this.lastTime ||
      samples.length === 0
    ) {
      return null;
    }
    this.lastTime = timeMs;
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    const rms = Math.sqrt(sum / samples.length);
    const active =
      rms > Math.max(this.options.noiseFloor, this.options.speechThreshold);
    const onset = playbackMode
      ? this.options.playbackStartMs
      : this.options.speechStartMs;
    const dipAllowance = Math.min(onset / 2, 60);
    if (active) {
      if (this.dipSince !== null && timeMs - this.dipSince > dipAllowance) {
        this.aboveSince = null;
      }
      this.dipSince = null;
      this.belowSince = null;
      this.aboveSince ??= timeMs;
      if (this.speechSince === null && timeMs - this.aboveSince >= onset) {
        this.speechSince = this.aboveSince;
        this.pausedSince = null;
        this.pauseDirty = false;
        return 'start';
      }
      if (this.pausedSince !== null) {
        if (timeMs - this.aboveSince >= onset) {
          this.pausedSince = null;
          this.pauseDirty = false;
          this.pendingPauseTransition = {
            kind: 'resume',
            atMs: this.aboveSince,
          };
        } else {
          this.pauseDirty = true;
        }
      }
      return null;
    }
    if (rms < this.options.noiseFloor) {
      this.aboveSince = null;
      this.dipSince = null;
    } else {
      this.dipSince ??= timeMs;
      if (timeMs - this.dipSince > dipAllowance) this.aboveSince = null;
    }
    this.belowSince ??= timeMs;
    if (
      this.speechSince !== null &&
      timeMs - this.belowSince >= this.options.silenceHangoverMs
    ) {
      const valid =
        this.belowSince - this.speechSince >= this.options.minUtteranceMs;
      this.aboveSince = null;
      this.dipSince = null;
      this.speechSince = null;
      this.belowSince = null;
      this.pausedSince = null;
      this.pauseDirty = false;
      return valid ? 'end' : 'discard';
    }
    if (
      this.speechSince !== null &&
      (this.pausedSince === null || this.pauseDirty)
    ) {
      this.pausedSince = this.belowSince;
      this.pauseDirty = false;
      this.pendingPauseTransition = { kind: 'pause', atMs: this.pausedSince };
    }
    return null;
  }
}
