import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  LucideAngularModule,
  Pause,
  Play,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-angular';
import { PtahButtonDirective, PtahTooltipDirective } from '@ptah-extension/ui';
import type { VoiceOutputState } from '../state/voice-state.types';
import { MOD_KEY } from '../state/orb-state';

/** Output states that have a current reply to pause or skip; the group shows only then. */
const ACTIVE_STATES: ReadonlySet<VoiceOutputState> = new Set([
  'speaking',
  'held',
  'paused',
]);

/**
 * "Ptah voice" group of the dock: Pause/Resume, Skip and Mute, rendered only while Ptah speaks
 * (D35: Mute exists only then). Muting moves the store to `muted`, which hides the group, so
 * Mute is always shown unpressed here; the idle status line reports the muted voice.
 * Labels hide in a narrow dock; the tooltip keeps the shortcut.
 * With `muteAlways` (a chat composer) the group stays: Mute is a toggle that reports its state,
 * and Pause and Skip wait, unavailable, for the next reply.
 * These act on Ptah's audio output only; none of them stops work or aborts a turn.
 */
@Component({
  selector: 'ptah-voice-output-controls',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (active() || muteAlways()) {
      <div
        class="voice-output flex flex-nowrap items-center gap-1 text-base-content"
        role="group"
        aria-label="Ptah voice"
        [attr.data-output-state]="state()"
      >
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="sm"
          data-output-pause
          [attr.aria-label]="paused() ? 'Resume' : 'Pause'"
          aria-keyshortcuts="Control+Shift+Period"
          [attr.aria-disabled]="active() ? null : 'true'"
          [ptahTooltip]="pauseTooltip()"
          (click)="active() && togglePause.emit()"
        >
          <lucide-angular
            [img]="paused() ? Play : Pause"
            class="h-4 w-4"
            aria-hidden="true"
          />
          <span class="output-label">{{ paused() ? 'Resume' : 'Pause' }}</span>
        </button>
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="sm"
          data-output-skip
          aria-label="Skip"
          aria-keyshortcuts="Control+Shift+S"
          [attr.aria-disabled]="active() ? null : 'true'"
          [ptahTooltip]="skipTooltip"
          (click)="active() && skip.emit()"
        >
          <lucide-angular
            [img]="SkipForward"
            class="h-4 w-4"
            aria-hidden="true"
          />
          <span class="output-label">Skip</span>
        </button>
        <button
          type="button"
          ptahButton
          variant="ghost"
          size="sm"
          data-output-mute
          aria-label="Mute"
          aria-keyshortcuts="Control+Shift+M"
          [selected]="muted()"
          [ptahTooltip]="muteTooltip()"
          (click)="toggleMute.emit()"
        >
          <lucide-angular
            [img]="muted() ? VolumeX : Volume2"
            class="h-4 w-4"
            aria-hidden="true"
          />
          <span class="output-label">Mute</span>
        </button>
      </div>
    }
  `,
})
export class VoiceOutputControlsComponent {
  protected readonly Pause = Pause;
  protected readonly Play = Play;
  protected readonly SkipForward = SkipForward;
  protected readonly Volume2 = Volume2;
  protected readonly VolumeX = VolumeX;
  protected readonly skipTooltip = `Skip the rest of this reply. The text stays in the chat (${MOD_KEY}+Shift+S)`;

  public readonly state = input.required<VoiceOutputState>();
  /** Keep the group on screen, with Mute as a lasting toggle. */
  public readonly muteAlways = input(false);

  public readonly togglePause = output<void>();
  public readonly skip = output<void>();
  public readonly toggleMute = output<void>();

  public readonly active = computed(() => ACTIVE_STATES.has(this.state()));
  protected readonly muted = computed(() => this.state() === 'muted');
  protected readonly muteTooltip = computed(() =>
    this.muted()
      ? `Unmute Ptah's voice (${MOD_KEY}+Shift+M)`
      : `Mute Ptah's voice. Replies still appear as text (${MOD_KEY}+Shift+M)`,
  );
  protected readonly paused = computed(() => this.state() === 'paused');
  protected readonly pauseTooltip = computed(() =>
    this.paused()
      ? `Resume from where it stopped (${MOD_KEY}+Shift+.)`
      : `Pause Ptah's voice (${MOD_KEY}+Shift+.)`,
  );
}
