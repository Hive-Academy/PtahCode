import { Injectable, signal } from '@angular/core';
import { VoiceSurfaceStore } from '@ptah-extension/live-voice';

export type {
  DraftSendError,
  VoiceMicMode as CommandMicMode,
  VoiceSessionStatus as CommandSessionStatus,
  VoiceMicState as CommandMicState,
  VoiceOutputState as CommandVoiceOutputState,
  VoiceState as CommandVoiceState,
  VoiceProviderReadiness as CommandProviderReadiness,
  VoiceProviderDirection as CommandProviderDirection,
  VoiceToast as CommandToast,
  VoiceErrorKind as CommandVoiceErrorKind,
  VoiceError as CommandVoiceError,
  VoiceCaptionExit as CommandCaptionExit,
  VoiceCaption as CommandCaption,
} from '@ptah-extension/live-voice';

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
  /** Real tool inputs must be reviewed on the full chat card before approval. */
  readonly requiresChatReview?: boolean;
}

export type CommandTheme = 'light' | 'dark';

/** Session and voice state shared across Command Center visits. */
@Injectable({ providedIn: 'root' })
export class CommandCenterStore extends VoiceSurfaceStore {
  private readonly _markedTabId = signal<string | null>(null);
  public readonly markedTabId = this._markedTabId.asReadonly();

  private readonly _sessionId = signal<string | null>(null);
  public readonly sessionId = this._sessionId.asReadonly();

  private readonly _workspace = signal<string | null>(null);
  public readonly workspace = this._workspace.asReadonly();

  private readonly _nodes = signal<readonly CommandWorkNode[]>([]);
  public readonly nodes = this._nodes.asReadonly();

  private readonly _edges = signal<readonly CommandWorkEdge[]>([]);
  public readonly edges = this._edges.asReadonly();

  private readonly _selectedId = signal<string | null>(null);
  public readonly selectedId = this._selectedId.asReadonly();

  private readonly _pendingInput = signal<CommandPendingInput | null>(null);
  public readonly pendingInput = this._pendingInput.asReadonly();

  private readonly _theme = signal<CommandTheme>('dark');
  public readonly theme = this._theme.asReadonly();

  private readonly _reducedMotion = signal(false);
  public readonly reducedMotion = this._reducedMotion.asReadonly();

  public setSession(
    markedTabId: string | null,
    sessionId: string | null,
    workspace: string | null,
  ): void {
    if (markedTabId !== this._markedTabId()) {
      this.setVoiceError(null);
      this.setToast(null);
      this.setSendError(null);
    }
    this._markedTabId.set(markedTabId);
    this._sessionId.set(sessionId);
    this._workspace.set(workspace);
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

  public setTheme(theme: CommandTheme): void {
    this._theme.set(theme);
  }

  public setReducedMotion(reduced: boolean): void {
    this._reducedMotion.set(reduced);
  }
}
