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
import {
  SESSION_CONTEXT,
  SESSION_VISIBLE,
} from '../../../tokens/session-context.token';
import {
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import { VSCodeService } from '@ptah-extension/core';
import { COMPOSER_ICON_BUTTON_CLASS } from '@ptah-extension/chat-ui';
import { CloudSpeechConsentService } from '../../../services/chat-voice/cloud-speech-consent.service';
import { VoiceInputService } from '../../../services/voice-input.service';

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
  private readonly context = inject(SESSION_CONTEXT, { optional: true });
  private readonly tabs = this.context ? inject(TabManagerService) : null;
  private readonly visible = inject(SESSION_VISIBLE, { optional: true });
  private operation = 0;
  private readonly activeComposer = computed(() => {
    const tab = this.context?.();
    return (
      (this.visible?.() ?? true) &&
      (!this.context || (!!tab && this.tabs?.activeTabId() === tab))
    );
  });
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
    effect(() => {
      if (this.activeComposer()) return;
      untracked(() => {
        ++this.operation;
        // A hidden composer shows no recording sign: the microphone must not stay open.
        if (!this.isRecording()) return;
        this.voiceInput.cancelRecording();
        this.failed.emit(
          'The recording was dropped because this composer is no longer in use.',
        );
      });
    });
    // Live voice took the microphone: end this recording, and keep its words.
    effect(() => {
      if (this.voiceOwner.owner() === null || !this.isRecording()) return;
      untracked(() => void this.toggle());
    });
  }

  async toggle(): Promise<void> {
    if (this.isTranscribing()) return;

    if (this.isRecording()) {
      const scope = this.composerScope();
      const result = await this.voiceInput.stopRecording(() =>
        this.consent.check(scope),
      );
      if (!result || this.destroyed) return;
      const text = result.transcript?.trim() ?? '';
      if (result.ok && text && scope.valid()) {
        this.transcript.emit(text);
      } else if (result.ok && text) {
        // The words were transcribed, but this composer is not in use any more.
        this.failed.emit(
          'The recording was dropped because this composer is no longer in use.',
        );
      } else if (!result.ok && result.error) {
        this.failed.emit(result.error);
      }
      return;
    }

    if (this.liveVoiceOn() || this.starting) return;
    this.starting = true;
    try {
      const scope = this.composerScope(true);
      if (!scope.valid()) return;
      const consent = await this.consent.check(scope);
      if (!scope.valid()) return;
      if (consent === 'unknown')
        this.failed.emit('Could not read the voice settings. Try again.');
      // Live voice or another recording can start while the question is open.
      if (typeof consent === 'string' || !consent.valid()) return;
      if (this.liveVoiceOn() || this.voiceInput.isBusy()) return;
      // The stop at the time limit asks for consent and keeps the words, like a click.
      await this.voiceInput.startRecording(() => void this.toggle());
      // No control is left to stop this recording.
      if (!scope.valid() && this.isRecording()) {
        this.voiceInput.cancelRecording();
        if (!this.destroyed)
          this.failed.emit(
            'The recording was dropped because this composer is no longer in use.',
          );
        return;
      }
    } finally {
      this.starting = false;
    }
    const error = this.voiceInput.error();
    if (error) this.failed.emit(error);
  }

  private composerScope(starting = false) {
    const operation = ++this.operation;
    const tab = this.context?.();
    return {
      valid: () =>
        !this.destroyed &&
        this.operation === operation &&
        this.activeComposer() &&
        this.context?.() === tab &&
        (!starting || this.voiceOwner.owner() === null),
    };
  }
}
