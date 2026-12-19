import { Injectable, computed, signal } from '@angular/core';
import type { CommandMicMode } from '@ptah-extension/core';
import { NarrationDraft, type NarrationDraftSnapshot } from './narration-draft';

export type { CommandMicMode };

export type CommandSessionStatus =
  'idle' | 'starting' | 'running' | 'stopped' | 'error';

/** What the microphone is doing; independent of Ptah's voice output and of Work. */
export type CommandMicState =
  | 'idle'
  | 'narrating'
  | 'narration-paused'
  | 'sending'
  | 'ptt-held'
  | 'hands-free-listening'
  | 'hands-free-paused'
  | 'error';

/** What Ptah's voice output is doing; `muted` means Ptah's voice is muted, not the mic. */
export type CommandVoiceOutputState =
  'silent' | 'speaking' | 'held' | 'paused' | 'muted';

/** Why the last draft submission did not go through, or null. */
export type DraftSendError = 'question' | 'approval' | 'failed' | null;

/**
 * Scene-facing summary derived from mic, output and turn state. Read-only: the
 * orb animation in `ptah-command-scene` binds it.
 */
export type CommandVoiceState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'speaking'
  | 'muted'
  | 'stopped'
  | 'error';

export type CommandWorkState =
  | 'idle'
  | 'unknown'
  | 'queued'
  | 'starting'
  | 'running'
  | 'awaiting input'
  | 'completed'
  | 'failed'
  | 'cancelled';

export interface CommandWorkNode {
  readonly id: string;
  readonly kind: 'root' | 'child' | 'agent';
  readonly agentKind?: 'cli' | 'sdk';
  readonly parentId: string | null;
  readonly label: string;
  readonly providerId: string | null;
  readonly state: CommandWorkState;
  readonly startedAt?: number;
  readonly updatedAt?: number;
  readonly task?: string;
  readonly tabId?: string;
  /** Agent nodes only. SDK: `agentId ?? parentToolUseId`; CLI: the monitored agent id. */
  readonly agentId?: string;
  /** SDK agent nodes only: the session that spawned the subagent. */
  readonly parentSessionId?: string;
}

export interface CommandWorkEdge {
  readonly fromId: string;
  readonly toId: string;
}

export interface CommandPendingInput {
  readonly id: string;
  readonly kind: 'question' | 'approval';
  readonly title: string;
  readonly description: string;
  /** Set for a browser approval: the card shows the site and all of the description. */
  readonly browserOrigin?: unknown;
  readonly needsFullText?: boolean;
}

export interface CommandProviderReadiness {
  readonly transcription: boolean;
  readonly synthesis: boolean;
  readonly stt?: CommandProviderDirection | null;
  readonly tts?: CommandProviderDirection | null;
}

export interface CommandProviderDirection {
  readonly providerId: 'local' | 'elevenlabs';
  readonly providerLabel: string;
  readonly modelLabel: string;
  readonly ready: boolean;
  readonly status: 'Ready' | 'Not downloaded' | 'No key';
}

export interface CommandToast {
  readonly message: string;
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly action?: 'retry-speech' | 'retry-decline' | 'undo';
}

export type CommandVoiceErrorKind =
  | 'mic-denied'
  | 'mic-unavailable'
  | 'worklet'
  | 'stt'
  | 'tts'
  | 'playback'
  | 'chat';

export interface CommandVoiceError {
  readonly kind: CommandVoiceErrorKind;
  readonly message: string;
}

export type CommandTheme = 'light' | 'dark';

/** One line of the stage caption: what Ptah is saying now, or what the user said. */
export interface CommandCaption {
  readonly role: 'user' | 'agent' | 'status' | 'held';
  readonly text: string;
  /** Rises on every set, so the strip can crossfade between two equal sentences. */
  readonly seq: number;
}

/** How the caption leaves: `fade` after a linger, `cut` on barge-in or stop. */
export type CommandCaptionExit = 'fade' | 'cut';

/** Session and voice state shared across Command Center visits. */
@Injectable({ providedIn: 'root' })
export class CommandCenterStore {
  private readonly _markedTabId = signal<string | null>(null);
  public readonly markedTabId = this._markedTabId.asReadonly();

  private readonly _sessionId = signal<string | null>(null);
  public readonly sessionId = this._sessionId.asReadonly();

  private readonly _workspace = signal<string | null>(null);
  public readonly workspace = this._workspace.asReadonly();

  private readonly _sessionStatus = signal<CommandSessionStatus>('idle');
  public readonly sessionStatus = this._sessionStatus.asReadonly();

  private readonly _micMode = signal<CommandMicMode>('tap');
  public readonly micMode = this._micMode.asReadonly();

  private readonly _micState = signal<CommandMicState>('idle');
  public readonly micState = this._micState.asReadonly();

  private readonly _voiceOutputState =
    signal<CommandVoiceOutputState>('silent');
  public readonly voiceOutputState = this._voiceOutputState.asReadonly();

  /** A hands-free join window is open, waiting for a possible follow-up before it sends. */
  private readonly _voiceJoinPending = signal(false);
  public readonly voiceJoinPending = this._voiceJoinPending.asReadonly();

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
  public readonly voiceState = computed<CommandVoiceState>(() => {
    const mic = this._micState();
    if (mic === 'narrating' || mic === 'ptt-held') return 'listening';
    if (this._voiceOutputState() === 'speaking') return 'speaking';
    if (mic === 'hands-free-listening') return 'listening';
    const session = this._sessionStatus();
    if (mic === 'sending' || session === 'running' || session === 'starting')
      return 'thinking';
    return 'idle';
  });

  private readonly _voiceError = signal<CommandVoiceError | null>(null);
  public readonly voiceError = this._voiceError.asReadonly();

  private readonly _inputLevel = signal(0);
  public readonly inputLevel = this._inputLevel.asReadonly();

  private readonly _outputLevel = signal(0);
  public readonly outputLevel = this._outputLevel.asReadonly();

  private readonly _nodes = signal<readonly CommandWorkNode[]>([]);
  public readonly nodes = this._nodes.asReadonly();

  private readonly _edges = signal<readonly CommandWorkEdge[]>([]);
  public readonly edges = this._edges.asReadonly();

  private readonly _selectedId = signal<string | null>(null);
  public readonly selectedId = this._selectedId.asReadonly();

  private readonly _pendingInput = signal<CommandPendingInput | null>(null);
  public readonly pendingInput = this._pendingInput.asReadonly();

  private readonly _provider = signal<CommandProviderReadiness>({
    transcription: false,
    synthesis: false,
  });
  public readonly provider = this._provider.asReadonly();

  private readonly _toast = signal<CommandToast | null>(null);
  public readonly toast = this._toast.asReadonly();

  private readonly _theme = signal<CommandTheme>('dark');
  public readonly theme = this._theme.asReadonly();

  private readonly _reducedMotion = signal(false);
  public readonly reducedMotion = this._reducedMotion.asReadonly();

  private readonly _caption = signal<CommandCaption | null>(null);
  public readonly caption = this._caption.asReadonly();

  private readonly _captionExit = signal<CommandCaptionExit>('fade');
  public readonly captionExit = this._captionExit.asReadonly();

  private captionSeq = 0;
  private lastLevelUpdateAt: number | null = null;

  public setSession(
    markedTabId: string | null,
    sessionId: string | null,
    workspace: string | null,
  ): void {
    if (markedTabId !== this._markedTabId()) {
      this._voiceError.set(null);
      this._toast.set(null);
      this._sendError.set(null);
    }
    this._markedTabId.set(markedTabId);
    this._sessionId.set(sessionId);
    this._workspace.set(workspace);
  }

  public setSessionStatus(status: CommandSessionStatus): void {
    this._sessionStatus.set(status);
  }

  public setMicMode(mode: CommandMicMode): void {
    this._micMode.set(mode);
  }

  /** Capture that starts successfully clears the previous voice failure. */
  public setMicState(state: CommandMicState): void {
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

  public setVoiceOutputState(state: CommandVoiceOutputState): void {
    this._voiceOutputState.set(state);
  }

  public setVoiceJoinPending(pending: boolean): void {
    this._voiceJoinPending.set(pending);
  }

  public setDraft(draft: NarrationDraftSnapshot): void {
    this._draft.set(draft);
  }

  public setSendError(error: DraftSendError): void {
    this._sendError.set(error);
  }

  public setVoiceError(error: CommandVoiceError | null): void {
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

  /** Keep only the dedicated root and its descendants, regardless of input order. */
  public setProjection(
    rootId: string,
    nodes: readonly CommandWorkNode[],
    edges: readonly CommandWorkEdge[],
  ): void {
    const included = new Set([rootId]);
    let changed: boolean;
    do {
      changed = false;
      for (const node of nodes) {
        if (
          node.parentId !== null &&
          included.has(node.parentId) &&
          !included.has(node.id)
        ) {
          included.add(node.id);
          changed = true;
        }
      }
    } while (changed);

    this._nodes.set(
      nodes
        .filter((node) => included.has(node.id))
        .map((node) => ({ ...node })),
    );
    this._edges.set(
      edges
        .filter((edge) => included.has(edge.fromId) && included.has(edge.toId))
        .map((edge) => ({ ...edge })),
    );
    const selectedId = this._selectedId();
    if (selectedId !== null && !included.has(selectedId)) {
      this._selectedId.set(null);
    }
  }

  public select(id: string | null): void {
    this._selectedId.set(
      id !== null && this._nodes().some((node) => node.id === id) ? id : null,
    );
  }

  public setPendingInput(input: CommandPendingInput | null): void {
    this._pendingInput.set(input === null ? null : { ...input });
  }

  public setProvider(readiness: CommandProviderReadiness): void {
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

  public setToast(toast: CommandToast | null): void {
    this._toast.set(toast === null ? null : { ...toast });
  }

  public setTheme(theme: CommandTheme): void {
    this._theme.set(theme);
  }

  public setReducedMotion(reduced: boolean): void {
    this._reducedMotion.set(reduced);
  }

  /** Blank text clears the caption, so the strip never shows an empty plate. */
  public setCaption(role: CommandCaption['role'], text: string): void {
    const trimmed = text.trim();
    if (!trimmed) {
      this.clearCaption();
      return;
    }
    this._captionExit.set('fade');
    this._caption.set({ role, text: trimmed, seq: ++this.captionSeq });
  }

  public clearCaption(exit: CommandCaptionExit = 'fade'): void {
    this._captionExit.set(exit);
    this._caption.set(null);
  }

  private clampLevel(level: number): number {
    return Number.isFinite(level) ? Math.max(0, Math.min(1, level)) : 0;
  }
}
