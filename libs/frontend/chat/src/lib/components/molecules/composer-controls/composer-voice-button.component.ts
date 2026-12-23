import {
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  effect,
  inject,
  output,
  untracked,
} from '@angular/core';
import { LucideAngularModule, Mic, Square } from 'lucide-angular';
import { VoiceOwnerService } from '@ptah-extension/chat-state';
import { VSCodeService } from '@ptah-extension/core';
import { COMPOSER_ICON_BUTTON_CLASS } from '@ptah-extension/chat-ui';
import { CloudSpeechConsentService } from '../../../services/chat-voice/cloud-speech-consent.service';
import {
  type UploadApproval,
  VoiceInputService,
} from '../../../services/voice-input.service';

const RECORDING_BUTTON_CLASS =
  'inline-flex items-center justify-center h-7 w-7 flex-shrink-0 rounded-md transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[oklch(var(--s))] disabled:opacity-50 text-error bg-error/10 animate-pulse';

/**
 * The composer's dictation button (Electron only), lifted from the main chat
 * toolbar. It drives the `VoiceInputService` its host composer provides (one
 * recorder per composer; this part provides none of its own) and hands the
 * owner the transcript to insert, or the error to show.
 */
@Component({
  selector: 'ptah-composer-voice-button',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'contents' },
  template: `
    @if (isElectron) {
      @if (isRecording()) {
        <span class="text-xs text-error tabular-nums px-0.5">{{
          elapsedLabel()
        }}</span>
      }
      <button
        [class]="buttonClass()"
        [disabled]="isTranscribing()"
        [attr.aria-disabled]="liveVoiceOn() ? 'true' : null"
        [class.opacity-50]="liveVoiceOn()"
        [class.cursor-not-allowed]="liveVoiceOn()"
        (click)="toggle()"
        [title]="label()"
        [attr.aria-label]="label()"
        type="button"
        data-testid="chat-voice-btn"
      >
        @if (isTranscribing()) {
          <span
            class="loading loading-spinner loading-xs"
            aria-hidden="true"
          ></span>
        } @else if (isRecording()) {
          <lucide-angular
            [img]="SquareIcon"
            class="w-3.5 h-3.5"
            aria-hidden="true"
          />
        } @else {
          <lucide-angular [img]="MicIcon" class="w-4 h-4" aria-hidden="true" />
        }
      </button>
    }
  `,
})
export class ComposerVoiceButtonComponent {
  private readonly voiceInput = inject(VoiceInputService);
  private readonly voiceOwner = inject(VoiceOwnerService);
  private readonly consent = inject(CloudSpeechConsentService);
  private starting = false;
  private destroyed = false;

  /** A transcript (trimmed, non-empty) for the owner to insert at the caret. */
  readonly transcript = output<string>();
  /** Recording or transcription failed; the owner shows the message. */
  readonly failed = output<string>();

  readonly isElectron = inject(VSCodeService).isElectron;
  readonly isRecording = this.voiceInput.isRecording;
  readonly isTranscribing = this.voiceInput.isTranscribing;

  /** Two open microphones would write Ptah's own speech into this draft. */
  protected readonly liveVoiceOn = computed(
    () => this.voiceOwner.owner() !== null && !this.isRecording(),
  );

  readonly elapsedLabel = computed(() => {
    const total = this.voiceInput.elapsedSeconds();
    const minutes = Math.floor(total / 60);
    const seconds = total % 60;
    return `${minutes}:${seconds.toString().padStart(2, '0')}`;
  });

  readonly label = computed(() =>
    this.isRecording()
      ? 'Stop recording'
      : this.isTranscribing()
        ? 'Transcribing...'
        : this.liveVoiceOn()
          ? 'Live voice is on. Turn it off to dictate here'
          : 'Dictate',
  );

  /** Idle: the toolbar icon button. Recording: error tint and pulse, no hover fill. */
  protected readonly buttonClass = computed(() =>
    this.isRecording() ? RECORDING_BUTTON_CLASS : COMPOSER_ICON_BUTTON_CLASS,
  );

  protected readonly MicIcon = Mic;
  protected readonly SquareIcon = Square;

  constructor() {
    inject(DestroyRef).onDestroy(() => (this.destroyed = true));
    // Live voice took the microphone: end this recording, and keep its words.
    effect(() => {
      if (this.voiceOwner.owner() === null || !this.isRecording()) return;
      untracked(() => void this.toggle());
    });
  }

  async toggle(): Promise<void> {
    if (this.isTranscribing()) return;

    if (this.isRecording()) {
      const result = await this.voiceInput.stopRecording(() =>
        this.approveUpload(),
      );
      if (!result || this.destroyed) return;
      const text = result.transcript?.trim() ?? '';
      if (result.ok && text) {
        this.transcript.emit(text);
      } else if (!result.ok && result.error) {
        this.failed.emit(result.error);
      }
      return;
    }

    if (this.liveVoiceOn() || this.starting) return;
    this.starting = true;
    try {
      const consent = await this.consent.check();
      if (consent === 'unknown')
        this.failed.emit('Could not read the voice settings. Try again.');
      // Live voice or another recording can start while the question is open.
      if (typeof consent === 'string' || this.destroyed) return;
      if (this.liveVoiceOn() || this.voiceInput.isBusy()) return;
      // The stop at the time limit asks for consent and keeps the words, like a click.
      await this.voiceInput.startRecording(() => void this.toggle());
      // No control is left to stop this recording.
      if (this.destroyed) return this.voiceInput.cancelRecording();
    } finally {
      this.starting = false;
    }
    const error = this.voiceInput.error();
    if (error) this.failed.emit(error);
  }

  /** The provider can change to a cloud one while the recording runs. */
  private async approveUpload(): Promise<UploadApproval> {
    const consent = await this.consent.check();
    if (consent === 'unknown')
      return {
        refused:
          'Could not read the voice settings. The recording was not sent.',
      };
    // A closed composer has no place for the words, so the audio stays here.
    if (consent === 'declined' || this.destroyed)
      return { refused: 'The recording was not sent for transcription.' };
    return consent;
  }
}
