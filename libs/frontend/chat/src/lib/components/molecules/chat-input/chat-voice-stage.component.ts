import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { Keyboard, LucideAngularModule } from 'lucide-angular';
import {
  type DockAlertAction,
  dockAlertOf,
  isMicOpen,
  type OrbAction,
  orbInkVar,
  orbStateOf,
  VoiceCaptionStripComponent,
  VoiceOrbComponent,
  VoiceOutputControlsComponent,
  type VoiceSurfaceStore,
} from '@ptah-extension/live-voice';
import {
  PtahAlertComponent,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';

/** What the user asked for on the stage; the composer performs it. */
export type ChatVoiceStageAction =
  | Exclude<OrbAction, null>
  | DockAlertAction
  | 'togglePause'
  | 'skip'
  | 'toggleMute'
  | 'retrySpeech'
  | 'focusDraft';

interface StageAlert {
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly message: string;
  readonly action: ChatVoiceStageAction | null;
  readonly actionLabel: string;
}

/**
 * The voice part of the chat composer: the orb is the one microphone control,
 * with the state line below it and the controls of Ptah's voice. The draft
 * stays in the composer's own text field, which this stage sits above.
 */
@Component({
  selector: 'ptah-chat-voice-stage',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahAlertComponent,
    PtahButtonDirective,
    PtahIconButtonDirective,
    VoiceCaptionStripComponent,
    VoiceOrbComponent,
    VoiceOutputControlsComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div
      class="ptah-voice-stage flex flex-col items-center gap-1 px-3 pt-2 pb-1 text-center"
      role="group"
      aria-label="Live voice"
      data-testid="chat-voice-stage"
    >
      <ptah-voice-caption-strip
        class="ptah-voice-stage-caption w-full"
        [caption]="spokenCaption()"
        [exit]="store().captionExit()"
        [micOpen]="micOpen()"
      />
      <ptah-voice-orb
        size="md"
        [view]="orb()"
        [inputLevel]="store().inputLevel()"
        (activate)="onOrb()"
      />
      <p
        class="m-0 text-xs"
        role="status"
        aria-live="polite"
        data-testid="chat-voice-status"
      >
        <span class="font-semibold" [style.color]="ink()">{{
          orb().word
        }}</span>
        <span class="ptah-voice-stage-detail text-base-content-muted">
          {{ orb().detail }}</span
        >
      </p>
      <div
        class="ptah-voice-stage-controls flex w-full items-center justify-between gap-2"
      >
        <ptah-voice-output-controls
          [state]="store().voiceOutputState()"
          (togglePause)="action.emit('togglePause')"
          (skip)="action.emit('skip')"
          (toggleMute)="action.emit('toggleMute')"
        />
        <button
          type="button"
          ptahIconButton
          class="ml-auto"
          label="Type a message"
          [attr.aria-controls]="draftId()"
          data-testid="chat-voice-type"
          (click)="action.emit('focusDraft')"
        >
          <lucide-angular
            [img]="KeyboardIcon"
            class="h-4 w-4"
            aria-hidden="true"
          />
        </button>
      </div>
      @if (alert(); as row) {
        <ptah-alert
          class="w-full"
          [tone]="row.tone"
          [compact]="true"
          [live]="row.tone === 'error' ? 'assertive' : 'polite'"
          data-testid="chat-voice-alert"
        >
          <span>{{ row.message }}</span>
          @if (row.action; as next) {
            <button
              alertAction
              type="button"
              ptahButton
              variant="outline"
              size="sm"
              data-testid="chat-voice-alert-action"
              (click)="action.emit(next)"
            >
              {{ row.actionLabel }}
            </button>
          }
        </ptah-alert>
      }
    </div>
  `,
})
export class ChatVoiceStageComponent {
  protected readonly KeyboardIcon = Keyboard;

  public readonly store = input.required<VoiceSurfaceStore>();
  /** A question waits in this session, so the next words answer it. */
  public readonly answersQuestion = input(false);
  /** The id of the text field that holds the draft. */
  public readonly draftId = input.required<string>();

  public readonly action = output<ChatVoiceStageAction>();

  protected readonly orb = computed(() => {
    const store = this.store();
    const draft = store.draft();
    return orbStateOf({
      micMode: store.micMode(),
      micState: store.micState(),
      voiceOutputState: store.voiceOutputState(),
      sessionStatus: store.sessionStatus(),
      draftText: draft.text,
      pendingClips: draft.pendingClips,
      answersQuestion: this.answersQuestion(),
      sendError: store.sendError(),
      voiceError: store.voiceError(),
      provider: store.provider(),
      followUp: false,
      agents: 0,
    });
  });
  protected readonly ink = computed(() => orbInkVar(this.orb().ink));
  protected readonly micOpen = computed(() =>
    isMicOpen(this.store().micState(), this.store().micMode()),
  );
  /** The user's own words are already in the draft, so only Ptah's line shows. */
  protected readonly spokenCaption = computed(() => {
    const caption = this.store().caption();
    return caption?.role === 'user' ? null : caption;
  });

  protected readonly alert = computed<StageAlert | null>(() => {
    const store = this.store();
    const alert = dockAlertOf(
      store.voiceError(),
      store.provider(),
      store.sendError(),
    );
    if (alert) return alert;
    const toast = store.toast();
    if (!toast) return null;
    const retry = toast.action === 'retry-speech';
    return {
      tone: toast.tone,
      message: toast.message,
      action: retry ? 'retrySpeech' : null,
      actionLabel: retry ? 'Retry voice' : '',
    };
  });

  protected onOrb(): void {
    const next = this.orb().action;
    if (next) this.action.emit(next);
  }
}
