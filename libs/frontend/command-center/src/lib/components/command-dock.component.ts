import { ChangeDetectionStrategy, Component, computed, inject, input, output, ViewEncapsulation, viewChild } from '@angular/core';
import { VSCodeService } from '@ptah-extension/core';
import { PtahButtonDirective } from '@ptah-extension/ui';
import type {
  CommandMicMode,
  CommandMicState,
  CommandProviderReadiness,
  CommandSessionStatus,
  CommandVoiceError,
  CommandVoiceOutputState,
  DraftSendError,
} from '../model/command-center.store';
import type { ClipSlotId, NarrationDraftSnapshot } from '../model/narration-draft';
import { CommandDraftComposerComponent } from './command-draft-composer.component';
import { CommandMicControlsComponent } from './command-mic-controls.component';
import { CommandSessionControlsComponent } from './command-session-controls.component';
import { CommandVoiceOutputControlsComponent } from './command-voice-output-controls.component';

/** Mic states in which the device is open and words are being captured. */
const MIC_OPEN_STATES: readonly CommandMicState[] = ['narrating', 'narration-paused', 'ptt-held', 'hands-free-listening'];
/** Ptah voice states in which Pause/Resume and Skip apply. */
const OUTPUT_ACTIVE_STATES: readonly CommandVoiceOutputState[] = ['speaking', 'held', 'paused'];

/** Hands-free keeps the device open while a send is admitted (its clips park for the next draft). */
export function isMicOpen(state: CommandMicState, mode?: CommandMicMode): boolean {
  return MIC_OPEN_STATES.includes(state) || (state === 'sending' && mode === 'hands-free');
}

/**
 * Dock layout (design-spec §2): the dock host is the query container, so the
 * rows follow the dock's own width, never the page's (the rail shares the row).
 */
export const commandDockStyles = `
    ptah-command-dock { display: block; min-width: 0; container: command-dock / inline-size; }
    .command-dock {
      display: grid;
      grid-template-areas: 'draft' 'mic' 'voice' 'work' 'status';
      grid-template-columns: minmax(0, 1fr);
      gap: 8px 16px;
      align-items: center;
      min-width: 0;
    }
    .command-dock > ptah-command-draft-composer { grid-area: draft; display: block; min-width: 0; }
    .command-dock > ptah-command-mic-controls { grid-area: mic; display: block; min-width: 0; }
    .command-dock > ptah-command-voice-output-controls { grid-area: voice; display: block; min-width: 0; }
    .command-dock > ptah-command-session-controls { grid-area: work; display: block; min-width: 0; }
    .command-dock > .dock-status { grid-area: status; min-width: 0; }
    .command-dock > ptah-command-voice-output-controls,
    .command-dock > ptah-command-session-controls {
      border-color: var(--glass-divider, var(--ptah-border-color));
      border-style: solid;
      border-width: 0;
    }
    .command-dock > ptah-command-session-controls { border-top-width: 1px; padding-top: 8px; justify-self: end; }
    @container command-dock (min-width: 721px) {
      .command-dock {
        grid-template-areas: 'draft draft' 'mic mic' 'voice work' 'status status';
        grid-template-columns: minmax(0, max-content) minmax(min-content, 1fr);
      }
      .command-dock > ptah-command-session-controls {
        border-top-width: 0; padding-top: 0; border-left-width: 1px; padding-left: 16px; justify-self: stretch;
      }
    }
    @container command-dock (min-width: 1121px) {
      .command-dock {
        grid-template-areas: 'draft draft draft draft' 'mic voice . work' 'status status status status';
        grid-template-columns: auto auto minmax(0, 1fr) auto;
      }
      .command-dock > ptah-command-voice-output-controls { border-left-width: 1px; padding-left: 16px; }
    }
    @media (prefers-reduced-motion: reduce) {
      .command-dock button { transition: none; }
    }
  `;

/**
 * Presentation of the Command Center dock: draft, Microphone, Ptah voice and
 * Work groups plus the status line. Every intent goes up as its own output;
 * no Microphone or Ptah voice output can stop work.
 */
@Component({
  selector: 'ptah-command-dock',
  standalone: true,
  imports: [
    CommandDraftComposerComponent,
    CommandMicControlsComponent,
    CommandVoiceOutputControlsComponent,
    CommandSessionControlsComponent,
    PtahButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div class="command-dock relative rounded-xl border border-base-300 bg-base-200 p-2 text-base-content" role="group" aria-label="Command dock" data-dock-layout="responsive" [attr.data-glass-surface]="isElectron ? null : 'chrome'">
      <ptah-command-draft-composer
        [draft]="draft()" [micState]="micState()" [followUp]="turnAbortable()"
        [answersQuestion]="answersQuestion()" [describedBy]="statusId"
        (draftEdit)="draftEdit.emit($event)" (submitDraft)="submitDraft.emit()"
        (retryClip)="retryClip.emit($event)" (removeClip)="removeClip.emit($event)" />
      <ptah-command-mic-controls
        [mode]="micMode()" [state]="micState()" [hasDraft]="hasDraft()" [provider]="provider()"
        [voiceError]="voiceError()" [inputLevel]="inputLevel()"
        (start)="start.emit()" (finish)="finish.emit()" (cancelDraft)="cancelDraft.emit()"
        (pttStart)="pttStart.emit()" (pttEnd)="pttEnd.emit()" (pttCancel)="pttCancel.emit()"
        (pauseListening)="pauseListening.emit()" (modeChange)="modeChange.emit($event)"
        (openVoiceSettings)="openVoiceSettings.emit()" />
      <ptah-command-voice-output-controls
        [state]="voiceOutputState()" [outputLevel]="outputLevel()"
        (togglePause)="togglePause.emit()" (skip)="skip.emit()" (toggleMute)="toggleMute.emit()" />
      <ptah-command-session-controls
        [turnAbortable]="turnAbortable()" [runningAgents]="runningAgents()" [sessionKey]="sessionKey()"
        (requestStatus)="requestStatus.emit()" (newSession)="newSession.emit()" (stopWork)="stopWork.emit()" />
      <div class="dock-status flex flex-wrap items-center justify-between gap-x-4 gap-y-1 text-[11px] text-base-content-muted">
        @if (sendErrorCopy(); as copy) {
          <p class="send-error flex min-w-0 flex-wrap items-center gap-2 text-state-err" role="alert" [id]="statusId" data-send-error>
            <span>{{ copy }}</span>
            @if (sendError() === 'failed') {
              <button type="button" ptahButton variant="ghost" size="sm" (click)="retrySend.emit()">Retry send</button>
            } @else {
              <button type="button" ptahButton variant="ghost" size="sm" (click)="goToRequest.emit()">Go to the request</button>
            }
          </p>
        } @else {
          <p class="mic-status min-w-0" [id]="statusId" data-mic-status>{{ micStatus() }}</p>
        }
        <p class="session-status min-w-0" data-session-status>{{ sessionLine() }}</p>
      </div>
    </div>
  `,
  styles: [commandDockStyles],
})
export class CommandDockComponent {
  /** Electron shell panes are already chrome cards; nested chrome would double the glass. */
  protected readonly isElectron = inject(VSCodeService).isElectron;
  protected readonly statusId = `command-dock-status-${++nextDockId}`;

  public readonly micMode = input.required<CommandMicMode>();
  public readonly micState = input.required<CommandMicState>();
  public readonly voiceOutputState = input.required<CommandVoiceOutputState>();
  public readonly draft = input.required<NarrationDraftSnapshot>();
  public readonly sendError = input<DraftSendError>(null);
  public readonly answersQuestion = input(false);
  /** Work is running: a send goes out as a follow-up and Stop work is enabled. */
  public readonly turnAbortable = input(false);
  public readonly runningAgents = input(0);
  /** The shown Command Center session, so Stop work confirms for that session only. */
  public readonly sessionKey = input<string | null>(null);
  public readonly provider = input.required<CommandProviderReadiness>();
  public readonly voiceError = input<CommandVoiceError | null>(null);
  public readonly inputLevel = input(0);
  public readonly outputLevel = input(0);
  public readonly sessionStatus = input.required<CommandSessionStatus>();

  public readonly draftEdit = output<string>();
  public readonly submitDraft = output<void>();
  public readonly retryClip = output<ClipSlotId>();
  public readonly removeClip = output<ClipSlotId>();
  public readonly start = output<void>();
  public readonly finish = output<void>();
  public readonly cancelDraft = output<void>();
  public readonly pttStart = output<void>();
  public readonly pttEnd = output<void>();
  public readonly pttCancel = output<void>();
  public readonly pauseListening = output<void>();
  public readonly modeChange = output<CommandMicMode>();
  public readonly openVoiceSettings = output<void>();
  public readonly togglePause = output<void>();
  public readonly skip = output<void>();
  public readonly toggleMute = output<void>();
  public readonly requestStatus = output<void>();
  public readonly newSession = output<void>();
  /** Emitted once per confirmed Stop work; the only work-stopping output. */
  public readonly stopWork = output<void>();
  public readonly retrySend = output<void>();
  public readonly goToRequest = output<void>();

  private readonly composer = viewChild.required(CommandDraftComposerComponent);

  public readonly hasDraft = computed(() => this.draft().text.trim() !== '' || this.draft().pendingClips > 0);
  public readonly outputActive = computed(() => OUTPUT_ACTIVE_STATES.includes(this.voiceOutputState()));

  public readonly sendErrorCopy = computed(() => {
    switch (this.sendError()) {
      case 'failed': return "Couldn't send your draft. It's still here.";
      case 'question': return 'Answer the pending question on the page. Your draft is kept.';
      case 'approval': return 'Approve or deny the request on the page. Your draft is kept.';
      default: return null;
    }
  });

  public readonly micStatus = computed(() => {
    switch (this.micState()) {
      case 'narrating': return "Listening. Pauses won't send.";
      case 'narration-paused': return 'Paused. Keep talking, or press Done.';
      case 'ptt-held': return 'Talking. Release to send, Esc to cancel.';
      case 'hands-free-listening': return 'Listening. A pause sends.';
      case 'hands-free-paused': return 'Listening paused.';
      case 'sending': return this.turnAbortable() ? 'Sending as a follow-up. Running work continues.' : 'Sending…';
      default: break;
    }
    switch (this.micMode()) {
      case 'ptt': return 'Hold Space or the mic button to talk.';
      case 'hands-free': return 'Press Start listening to begin.';
      default: return 'Press Narrate or Ctrl+Shift+Space to talk.';
    }
  });

  public readonly sessionLine = computed(() => {
    const status = this.sessionStatus();
    if (status !== 'running') return `Session ${status}.`;
    const agents = this.runningAgents();
    if (agents <= 0) return 'Session running.';
    return `Session running. ${agents} ${agents === 1 ? 'agent' : 'agents'} working.`;
  });

  /** Moves focus to the draft (after a failed or refused send, design §4). */
  public focusDraft(): void {
    this.composer().focusDraft();
  }
}

let nextDockId = 0;

/** A dock intent the page keyboard map can trigger (design-spec §3). */
export type DockKeyAction =
  | 'start' | 'finish' | 'cancelDraft' | 'pttStart' | 'pttEnd' | 'pauseListening'
  | 'togglePause' | 'skip' | 'toggleMute';

export interface DockKeyContext {
  readonly micMode: CommandMicMode;
  readonly micState: CommandMicState;
  readonly voiceOutputState: CommandVoiceOutputState;
  readonly hasDraft: boolean;
  /** The page host; the background rules accept only it and the dock element. */
  readonly host: Element;
}

/** Elements that count as the page, stage or dock background for Space and Enter. */
const BACKGROUND_SELECTOR = '.command-dock, .stage, .stage-column, .deck';

function isBackground(target: EventTarget | null, host: Element): boolean {
  if (!(target instanceof Element)) return false;
  if (target === host) return true;
  if (!host.contains(target) || !target.matches(BACKGROUND_SELECTOR)) return false;
  // The dock element is a labelled group; any other role or tabindex has its own key meaning.
  return target.matches('.command-dock') || (!target.hasAttribute('role') && !target.hasAttribute('tabindex'));
}

function isComposing(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}

/**
 * Resolves a page-host keydown to a dock intent. Stop work has no shortcut by
 * design; Escape from an open mode menu or Stop confirm is consumed there
 * first, so it never reaches this map.
 */
export function resolveDockKeydown(event: KeyboardEvent, ctx: DockKeyContext): DockKeyAction | null {
  if (isComposing(event)) return null;
  const mod = (event.ctrlKey || event.metaKey) && event.shiftKey && !event.altKey;
  const state = ctx.micState;
  if (mod && event.code === 'Space') {
    if (event.repeat) return null;
    if (ctx.micMode === 'ptt') return state === 'idle' || state === 'error' ? 'pttStart' : null;
    if (ctx.micMode === 'hands-free')
      return state === 'hands-free-listening' || state === 'sending' ? 'pauseListening' : 'start';
    if (state === 'narrating' || state === 'narration-paused') return 'finish';
    return state === 'idle' || state === 'error' ? 'start' : null;
  }
  if (mod && (event.code === 'Period' || event.code === 'KeyS')) {
    if (event.repeat || !OUTPUT_ACTIVE_STATES.includes(ctx.voiceOutputState)) return null;
    return event.code === 'Period' ? 'togglePause' : 'skip';
  }
  if (mod && event.code === 'KeyM') return event.repeat ? null : 'toggleMute';
  if (event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === ' ' && !event.shiftKey) {
    if (ctx.micMode !== 'ptt' || !isBackground(event.target, ctx.host)) return null;
    return !event.repeat && (state === 'idle' || state === 'error') ? 'pttStart' : null;
  }
  if (event.key === 'Enter' && !event.shiftKey) {
    if (event.repeat || !isMicOpen(state) || !isBackground(event.target, ctx.host)) return null;
    return state === 'ptt-held' ? null : 'finish';
  }
  if (event.key === 'Escape') {
    const capturing = state === 'narrating' || state === 'narration-paused' || state === 'ptt-held'
      || (state === 'hands-free-listening' && ctx.hasDraft);
    return capturing ? 'cancelDraft' : null;
  }
  return null;
}

/** True when a Space keydown on the background should not scroll the page (PTT mode). */
export function isBackgroundSpace(event: KeyboardEvent, ctx: DockKeyContext): boolean {
  return event.key === ' ' && ctx.micMode === 'ptt' && isBackground(event.target, ctx.host);
}
