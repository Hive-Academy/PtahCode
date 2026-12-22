import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { Keyboard, LucideAngularModule } from 'lucide-angular';
import {
  type ClipSlotId,
  type DockAlertAction,
  dockAlertOf,
  failedClipsOf,
  isMicOpen,
  type OrbAction,
  orbInkVar,
  orbStateOf,
  type OrbView,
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
  | 'undoCancel'
  | 'focusDraft';

interface StageAlert {
  readonly tone: 'info' | 'success' | 'warning' | 'error';
  readonly message: string;
  readonly action: ChatVoiceStageAction | null;
  readonly actionLabel: string;
}

/** The orb of a chat session: the stage and the folded bar show the same state. */
export function chatVoiceOrb(
  store: VoiceSurfaceStore,
  answersQuestion: boolean,
): OrbView {
  const draft = store.draft();
  return orbStateOf({
    micMode: store.micMode(),
    micState: store.micState(),
    voiceOutputState: store.voiceOutputState(),
    sessionStatus: store.sessionStatus(),
    draftText: draft.text,
    pendingClips: draft.pendingClips,
    answersQuestion,
    sendError: store.sendError(),
    voiceError: store.voiceError(),
    provider: store.provider(),
    followUp: false,
    agents: 0,
  });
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
        [attr.role]="announce() ? 'status' : null"
        [attr.aria-live]="announce() ? 'polite' : null"
        data-testid="chat-voice-status"
      >
        <span class="font-semibold" [style.color]="ink()">{{
          orb().word
        }}</span>
        <span class="ptah-voice-stage-detail text-base-content-muted">
          {{ orb().detail }}</span
        >
      </p>
      @if (readsWrittenReply()) {
        <p
          class="ptah-voice-stage-detail m-0 text-xs text-base-content-muted"
          data-testid="chat-voice-reads-reply"
        >
          This model isn't writing spoken summaries. Ptah reads the reply
          instead.
        </p>
      }
      <div
        class="ptah-voice-stage-controls flex w-full items-center justify-between gap-2"
      >
        <ptah-voice-output-controls
          [state]="store().voiceOutputState()"
          [muteAlways]="true"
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
      @for (
        clip of failedClips();
        track clip.id.generation + ':' + clip.id.seq
      ) {
        <ptah-alert
          class="w-full"
          tone="error"
          [compact]="true"
          live="assertive"
          data-testid="chat-voice-failed-clip"
        >
          <span>Couldn't transcribe the last part.</span>
          <span alertAction class="flex gap-1">
            <button
              type="button"
              ptahButton
              variant="outline"
              size="sm"
              aria-label="Retry the transcription"
              (click)="retryClip.emit(clip.id)"
            >
              Retry
            </button>
            <button
              type="button"
              ptahButton
              variant="ghost"
              size="sm"
              aria-label="Remove the part without text"
              (click)="removeClip.emit(clip.id)"
            >
              Remove
            </button>
          </span>
        </ptah-alert>
      }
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
  /** The model writes no spoken block, so Ptah reads the reply itself. */
  public readonly readsWrittenReply = input(false);
  /** The id of the text field that holds the draft. */
  public readonly draftId = input.required<string>();

  /** False while the composer is folded: its bar then announces the state. */
  public readonly announce = input(true);

  public readonly action = output<ChatVoiceStageAction>();
  public readonly retryClip = output<ClipSlotId>();
  public readonly removeClip = output<ClipSlotId>();

  protected readonly failedClips = computed(() =>
    failedClipsOf(this.store().draft()),
  );

  protected readonly orb = computed(() =>
    chatVoiceOrb(this.store(), this.answersQuestion()),
  );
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
    // The row of the failed clip already says it and offers Retry.
    if (
      !toast ||
      (store.voiceError()?.kind === 'stt' && this.failedClips().length)
    )
      return null;
    const [action, actionLabel]: [ChatVoiceStageAction | null, string] =
      toast.action === 'retry-speech'
        ? ['retrySpeech', 'Retry voice']
        : toast.action === 'undo'
          ? ['undoCancel', 'Undo']
          : [null, ''];
    return { tone: toast.tone, message: toast.message, action, actionLabel };
  });

  protected onOrb(): void {
    const next = this.orb().action;
    if (next) this.action.emit(next);
  }
}
