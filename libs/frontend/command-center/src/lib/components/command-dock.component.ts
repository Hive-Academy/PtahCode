import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  signal,
  viewChild,
  ViewEncapsulation,
} from '@angular/core';
import {
  Activity,
  Keyboard,
  LucideAngularModule,
  MicOff,
  Paperclip,
} from 'lucide-angular';
import {
  AttachmentTrayComponent,
  ComposerAttachMenuComponent,
  ComposerAttachmentsService,
  type ChatFile,
  type ComposerImage,
} from '@ptah-extension/chat';
import { VSCodeService } from '@ptah-extension/core';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import type {
  CommandMicMode,
  CommandMicState,
  CommandProviderReadiness,
  CommandSessionStatus,
  CommandVoiceError,
  CommandVoiceOutputState,
  DraftSendError,
} from '../model/command-center.store';
import {
  type ClipSlotId,
  type DockAlertAction,
  dockAlertOf,
  type NarrationDraftSnapshot,
  type OrbAction,
  orbInkVar,
  orbStateOf,
  type OrbView,
  OUTPUT_ACTIVE_STATES,
  STATUS_SHORTCUT,
  TYPE_SHORTCUT,
  VoiceDraftComposerComponent,
  VoiceMicControlsComponent,
  VoiceOrbComponent,
  VoiceOutputControlsComponent,
} from '@ptah-extension/live-voice';
import type { CommandCenterAttachmentsSnapshot } from '../model/session-coordinator';
import { CommandCloseSessionControlComponent } from './command-close-session-control.component';
import { CommandSessionControlsComponent } from './command-session-controls.component';

/**
 * Dock layout (dock spec §2.1): the dock host is the query container, so the rows follow the
 * dock's own width, never the page's (the rail shares the row).
 */
export const commandDockStyles = `
    ptah-command-dock { display: block; min-width: 0; container: command-dock / inline-size; }
    .command-dock { position: relative; display: flex; flex-direction: column; gap: 8px; min-width: 0;
      border-radius: 14px; padding: 12px; }
    .command-dock .dock-corner { position: absolute; top: 12px; z-index: 3; display: flex; align-items: center; gap: 2px; }
    .command-dock .dock-corner-start { left: 12px; }
    .command-dock .dock-corner-end { right: 12px; }
    .command-dock .dock-type-dot { position: absolute; top: 4px; right: 4px; width: 8px; height: 8px; border-radius: 50%;
      background: var(--ptah-state-you); border: 2px solid oklch(var(--b2)); }
    .command-dock .dock-main { display: grid; grid-template-columns: minmax(0, 1fr) auto minmax(min-content, 1fr);
      gap: 16px; align-items: center; min-height: 128px; padding: 0 44px; }
    .command-dock .dock-caption { min-width: 0; text-align: right; }
    .command-dock .dock-center { display: flex; flex-direction: column; align-items: center; gap: 4px; }
    /* Symmetric block padding clears the 32px corner icon group above the column (VR-07) and
       keeps the column centred on the orb. min-content keeps Pause/Skip/Mute on one row (VR-06). */
    .command-dock .dock-side { display: flex; flex-direction: column; align-items: flex-start; gap: 8px;
      min-width: min-content; padding-block: 36px; }
    .command-dock .dock-status { margin: 0; text-align: center; font-size: 0.75rem; }
    .command-dock .dock-status-word { font-weight: 600; }
    .command-dock .dock-divider { width: 1px; height: 20px; margin: 0 4px; background: var(--surface-border, oklch(var(--bc) / 0.14)); }
    @container command-dock (max-width: 560px) {
      .command-dock .dock-main { grid-template-columns: minmax(0, 1fr); padding: 36px 0 0; gap: 8px; justify-items: center; }
      .command-dock .dock-center { order: 1; }
      .command-dock .dock-caption { order: 2; text-align: center; }
      .command-dock .dock-side { order: 3; align-items: center; min-width: 0; padding-block: 0; }
      .command-dock .output-label { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
    }
    @media (prefers-reduced-motion: reduce) {
      .command-dock button { transition: none; }
    }
  `;

let nextDockId = 0;

/**
 * The voice-first Command dock (D36/D37): the orb is the control, one status line, the caption
 * and Pause/Skip/Mute around it, Stop work only while work runs, and a collapsed typing zone.
 * Every intent goes up as its own output; no Microphone or Ptah voice output can stop work.
 * The page projects its caption strip into the left column with the `dockCaption` attribute.
 */
@Component({
  selector: 'ptah-command-dock',
  standalone: true,
  imports: [
    LucideAngularModule,
    AttachmentTrayComponent,
    ComposerAttachMenuComponent,
    CommandCloseSessionControlComponent,
    VoiceDraftComposerComponent,
    VoiceMicControlsComponent,
    VoiceOrbComponent,
    VoiceOutputControlsComponent,
    CommandSessionControlsComponent,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
  ],
  providers: [ComposerAttachmentsService],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  template: `
    <div
      class="command-dock border border-base-300 bg-base-200 text-base-content"
      role="group"
      aria-label="Command dock"
      data-dock-layout="voice-first"
      [attr.data-orb-state]="orb().state"
      [attr.data-glass-surface]="isElectron ? null : 'chrome'"
    >
      <div class="dock-corner dock-corner-start">
        <button
          #typeButton
          type="button"
          ptahIconButton
          variant="ghost"
          size="md"
          class="relative"
          data-testid="dock-type"
          [label]="'Type a message (' + typeShortcut.label + ')'"
          [attr.aria-keyshortcuts]="typeShortcut.aria"
          [attr.aria-expanded]="typing()"
          [attr.aria-controls]="composerZoneId()"
          (click)="toggleTyping()"
        >
          <lucide-angular [img]="Keyboard" class="h-4 w-4" aria-hidden="true" />
          @if (!typing() && hasDraft()) {
            <span
              class="dock-type-dot"
              aria-hidden="true"
              data-testid="dock-type-dot"
            ></span>
          }
        </button>
      </div>
      <div
        class="dock-corner dock-corner-end"
        role="group"
        aria-label="Session and microphone"
      >
        <button
          type="button"
          ptahIconButton
          variant="ghost"
          size="sm"
          data-testid="dock-status-request"
          [label]="'Ask Ptah for status (' + statusShortcut.label + ')'"
          [attr.aria-keyshortcuts]="statusShortcut.aria"
          (click)="requestStatus.emit()"
        >
          <lucide-angular [img]="Activity" class="h-4 w-4" aria-hidden="true" />
        </button>
        <ptah-composer-attach-menu
          [triggerIcon]="Paperclip"
          triggerLabel="Add attachments"
          triggerTitle="Add attachments"
          (pickFiles)="attachments.pickFiles()"
          (pickImages)="attachments.pickImages()"
        />
        <span class="dock-divider" aria-hidden="true"></span>
        <ptah-voice-mic-controls
          [mode]="micMode()"
          [state]="micState()"
          [hasDraft]="hasDraft()"
          (modeChange)="modeChange.emit($event)"
        />
        <span class="dock-divider" aria-hidden="true"></span>
        @if (voiceActive()) {
          <button
            type="button"
            ptahIconButton
            variant="ghost"
            size="sm"
            data-testid="dock-end-voice"
            label="End voice"
            title="End voice"
            (click)="endVoice.emit(); focusOrb()"
          >
            <lucide-angular [img]="MicOff" class="h-4 w-4" aria-hidden="true" />
          </button>
          <span class="dock-divider" aria-hidden="true"></span>
        }
        <ptah-command-close-session-control
          [turnAbortable]="turnAbortable()"
          (closeSession)="closeSession.emit()"
        />
      </div>
      <div class="dock-main">
        <div class="dock-caption"><ng-content select="[dockCaption]" /></div>
        <div class="dock-center">
          <ptah-voice-orb
            [view]="orb()"
            [inputLevel]="inputLevel()"
            [agents]="agents()"
            (activate)="runOrbAction(orb().action)"
            (holdStart)="pttStart.emit()"
            (holdEnd)="pttEnd.emit()"
            (holdCancel)="pttCancel.emit()"
          />
          <p
            class="dock-status"
            role="status"
            aria-live="polite"
            [id]="statusId"
            data-testid="dock-status"
          >
            <span class="dock-status-word" [style.color]="statusInk()">{{
              orb().word
            }}</span>
            <span class="text-base-content-muted"> {{ orb().detail }}</span>
          </p>
        </div>
        <div class="dock-side">
          <ptah-voice-output-controls
            [state]="voiceOutputState()"
            (togglePause)="togglePause.emit()"
            (skip)="skip.emit()"
            (toggleMute)="toggleMute.emit()"
          />
          <ptah-command-session-controls
            [turnAbortable]="stopAvailable()"
            [runningAgents]="runningAgents()"
            [sessionKey]="sessionKey()"
            (stopWork)="stopWork.emit()"
            (stopped)="focusOrb()"
          />
        </div>
      </div>
      <ptah-attachment-tray [showPickButtons]="false" />
      <ptah-voice-draft-composer
        [draft]="draft()"
        [micState]="micState()"
        [open]="typing()"
        [followUp]="turnAbortable()"
        [answersQuestion]="answersQuestion()"
        [describedBy]="statusId"
        (draftEdit)="draftEdit.emit($event)"
        (submitDraft)="submitDraft.emit()"
        (retryClip)="retryClip.emit($event)"
        (removeClip)="removeClip.emit($event)"
        (openField)="openTyping()"
        (closeField)="closeTyping()"
        (discard)="cancelDraft.emit()"
      />
      @if (alert(); as row) {
        <ptah-alert
          [tone]="row.tone"
          [compact]="true"
          live="assertive"
          data-testid="dock-alert"
        >
          <span>{{ row.message }}</span>
          <button
            alertAction
            type="button"
            ptahButton
            variant="outline"
            size="sm"
            data-testid="dock-alert-action"
            (click)="runAlertAction(row.action)"
          >
            {{ row.actionLabel }}
          </button>
        </ptah-alert>
      }
    </div>
  `,
  styles: [commandDockStyles],
})
export class CommandDockComponent {
  /** Electron shell panes are already chrome cards; nested chrome would double the glass. */
  protected readonly isElectron = inject(VSCodeService).isElectron;
  protected readonly statusId = `command-dock-status-${++nextDockId}`;
  protected readonly Keyboard = Keyboard;
  protected readonly Activity = Activity;
  protected readonly Paperclip = Paperclip;
  protected readonly MicOff = MicOff;
  protected readonly attachments = inject(ComposerAttachmentsService);
  protected readonly typeShortcut = TYPE_SHORTCUT;
  protected readonly statusShortcut = STATUS_SHORTCUT;

  public readonly micMode = input.required<CommandMicMode>();
  public readonly micState = input.required<CommandMicState>();
  public readonly voiceOutputState = input.required<CommandVoiceOutputState>();
  /** True while a voice session is active; shows End voice in the corner toolbar. */
  public readonly voiceActive = input.required<boolean>();
  public readonly draft = input.required<NarrationDraftSnapshot>();
  public readonly sendError = input<DraftSendError>(null);
  public readonly answersQuestion = input(false);
  /** A backend turn is running: a send goes out as a follow-up. */
  public readonly turnAbortable = input(false);
  /** Stop work has something to stop: a running turn, or pending speech alone. */
  public readonly stopAvailable = input(false);
  public readonly runningAgents = input(0);
  /** Running agents for the working orb's satellites (one each, max 4). */
  public readonly agents = input<number>(0);
  /** The shown Command Center session, so Stop work confirms for that session only. */
  public readonly sessionKey = input<string | null>(null);
  public readonly provider = input.required<CommandProviderReadiness>();
  public readonly voiceError = input<CommandVoiceError | null>(null);
  public readonly inputLevel = input(0);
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
  /** Emitted once per End-voice click; stops the voice session but keeps chat and agents running. */
  public readonly endVoice = output<void>();
  public readonly requestStatus = output<void>();
  /** Emitted once per confirmed Stop work; the only work-stopping output. */
  public readonly stopWork = output<void>();
  /** Emitted once per confirmed (or, while idle, immediate) Close session. */
  public readonly closeSession = output<void>();
  public readonly retrySend = output<void>();
  public readonly goToRequest = output<void>();

  private readonly injector = inject(Injector);
  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly composer = viewChild.required(VoiceDraftComposerComponent);
  private readonly typeButton =
    viewChild.required<ElementRef<HTMLButtonElement>>('typeButton');

  /** The typing zone starts collapsed (D36). */
  public readonly typing = signal(false);
  public readonly hasDraft = computed(
    () => this.draft().text.trim() !== '' || this.draft().pendingClips > 0,
  );
  public readonly outputActive = computed(() =>
    OUTPUT_ACTIVE_STATES.includes(this.voiceOutputState()),
  );
  protected readonly composerZoneId = computed(() => this.composer().zoneId);

  /** The one orb state, derived from the inputs the dock already receives (dock spec §3). */
  public readonly orb = computed<OrbView>(() =>
    orbStateOf({
      micMode: this.micMode(),
      micState: this.micState(),
      voiceOutputState: this.voiceOutputState(),
      sessionStatus: this.sessionStatus(),
      draftText: this.draft().text,
      pendingClips: this.draft().pendingClips,
      answersQuestion: this.answersQuestion(),
      sendError: this.sendError(),
      voiceError: this.voiceError(),
      provider: this.provider(),
      followUp: this.turnAbortable(),
      agents: this.runningAgents(),
    }),
  );
  protected readonly statusInk = computed(() => orbInkVar(this.orb().ink));
  public readonly alert = computed(() =>
    dockAlertOf(this.voiceError(), this.provider(), this.sendError()),
  );

  /** The page reads this once per send and hands it to the coordinator. */
  public attachmentsSnapshot(): CommandCenterAttachmentsSnapshot {
    const { options, attachments, removeSent } =
      this.attachments.snapshotForSend();
    return { options, attachments, removeSent };
  }

  /** Restores sent attachments into this dock's tray when a queued send fails or is withdrawn. */
  public restoreAttachments(
    files: readonly ChatFile[],
    images: readonly ComposerImage[],
  ): void {
    this.attachments.restoreSent(files, images);
  }

  /** Opens the typing field and focuses it (Ctrl+Shift+T, the keyboard button, Edit). */
  public openTyping(): void {
    this.typing.set(true);
    afterNextRender(
      { write: () => this.composer().focusDraft() },
      { injector: this.injector },
    );
  }

  /** Collapses the field; the draft is kept and focus returns to the keyboard button. */
  public closeTyping(): void {
    this.typing.set(false);
    this.typeButton().nativeElement.focus();
  }

  protected toggleTyping(): void {
    if (this.typing()) this.closeTyping();
    else this.openTyping();
  }

  /** Moves focus to the draft (after a failed or refused send). */
  public focusDraft(): void {
    this.openTyping();
  }

  protected focusOrb(): void {
    afterNextRender(
      {
        write: () =>
          this.host.nativeElement
            .querySelector<HTMLElement>('[data-testid="orb-button"]')
            ?.focus(),
      },
      { injector: this.injector },
    );
  }

  /** Emits what a tap on the orb does; Ctrl/Cmd+Shift+Space runs the same action (dock spec §5). */
  public runOrbAction(action: OrbAction): void {
    switch (action) {
      case 'start':
        return this.start.emit();
      case 'finish':
        return this.finish.emit();
      case 'pauseListening':
        return this.pauseListening.emit();
      case 'openVoiceSettings':
        return this.openVoiceSettings.emit();
      case 'goToRequest':
        return this.goToRequest.emit();
      case 'retrySend':
        return this.retrySend.emit();
      default:
        return;
    }
  }

  protected runAlertAction(action: DockAlertAction): void {
    switch (action) {
      case 'openVoiceSettings':
        return this.openVoiceSettings.emit();
      case 'retryMic':
        return this.start.emit();
      case 'retrySend':
        return this.retrySend.emit();
      case 'goToRequest':
        return this.goToRequest.emit();
    }
  }
}
