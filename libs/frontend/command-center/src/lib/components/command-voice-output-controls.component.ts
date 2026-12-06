import { ChangeDetectionStrategy, Component, computed, DestroyRef, inject, input, linkedSignal, output } from '@angular/core';
import { LucideAngularModule, Pause, Play, SkipForward, Volume2, VolumeX } from 'lucide-angular';
import { PtahButtonDirective } from '@ptah-extension/ui';
import type { CommandVoiceOutputState } from '../model/command-center.store';

/** Design-spec §2: "Skipped" stays readable this long after a Skip. */
export const SKIPPED_LABEL_MS = 2500;

const MOD_KEY = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? 'Cmd' : 'Ctrl';

const STATE_LABEL: Readonly<Record<CommandVoiceOutputState, string>> = {
  silent: 'Quiet',
  speaking: 'Speaking',
  held: 'Held while you talk',
  paused: 'Paused',
  muted: 'Muted',
};

/** Output states that have a current reply to pause or skip. */
const ACTIVE_STATES: ReadonlySet<CommandVoiceOutputState> = new Set(['speaking', 'held', 'paused']);

/**
 * "Ptah voice" group of the Command Center dock: speaker wave, voice state, Pause/Resume, Skip and
 * Mute. These controls act on Ptah's audio output only; none of them stops work or aborts a turn.
 */
@Component({
  selector: 'ptah-command-voice-output-controls',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="voice-output flex min-w-0 flex-wrap items-center gap-2 text-base-content" role="group" aria-label="Ptah voice"
      [attr.data-output-state]="state()">
      <span class="text-xs font-semibold">Ptah voice</span>
      <div class="speaker-wave flex h-6 items-center gap-1" data-dock-waveform role="meter" aria-label="Speaker"
        aria-valuemin="0" aria-valuemax="100" [attr.aria-valuenow]="outputPercent()"
        [attr.aria-valuetext]="'Speaker level ' + outputPercent() + '%'"
        [attr.aria-hidden]="speaking() ? null : 'true'">
        @for (bar of speakerBars; track bar) {
          <span class="speaker-bar w-1 rounded-full" aria-hidden="true"
            [class.bg-state-need]="speaking()" [class.bg-base-content-muted]="!speaking()" [class.opacity-35]="!speaking()"
            [class.h-2]="!speaking() || outputPercent() < bar" [class.h-5]="speaking() && outputPercent() >= bar"></span>
        }
      </div>
      <span class="voice-output-state min-w-[7rem] text-xs text-base-content-muted" data-output-label>{{ stateLabel() }}</span>
      <button type="button" ptahButton variant="ghost" size="sm" data-output-pause
        [disabled]="!active()" [title]="pauseTooltip()" (click)="onTogglePause()">
        <lucide-angular [img]="state() === 'paused' ? Play : Pause" class="h-4 w-4" aria-hidden="true" />
        {{ state() === 'paused' ? 'Resume' : 'Pause' }}
      </button>
      <button type="button" ptahButton variant="ghost" size="sm" data-output-skip
        [disabled]="!active()" [title]="skipTooltip" (click)="onSkip()">
        <lucide-angular [img]="SkipForward" class="h-4 w-4" aria-hidden="true" />
        Skip
      </button>
      <button type="button" ptahButton variant="ghost" size="sm" data-output-mute
        [selected]="muted()" [title]="muteTooltip" (click)="toggleMute.emit()">
        <lucide-angular [img]="muted() ? VolumeX : Volume2" class="h-4 w-4" aria-hidden="true" />
        {{ muted() ? 'Unmute' : 'Mute' }}
      </button>
    </div>
  `,
  styles: [`
    .speaker-bar { transition: height 120ms linear; }
    @media (prefers-reduced-motion: reduce) { .speaker-bar { transition: none; } }
  `],
})
export class CommandVoiceOutputControlsComponent {
  protected readonly Pause = Pause;
  protected readonly Play = Play;
  protected readonly SkipForward = SkipForward;
  protected readonly Volume2 = Volume2;
  protected readonly VolumeX = VolumeX;
  protected readonly speakerBars = [20, 40, 60, 80, 100] as const;
  protected readonly skipTooltip = `Skip the rest of this reply. The text stays in the conversation. (${MOD_KEY}+Shift+S)`;
  protected readonly muteTooltip = `Mute Ptah's voice. Replies still appear as text. (${MOD_KEY}+Shift+M)`;

  public readonly state = input.required<CommandVoiceOutputState>();
  public readonly outputLevel = input(0);

  public readonly togglePause = output<void>();
  public readonly skip = output<void>();
  public readonly toggleMute = output<void>();

  /**
   * "Skipped" survives the move to silent that the Skip itself causes, for
   * SKIPPED_LABEL_MS; newer speech or mute replaces it at once.
   */
  private readonly skipped = linkedSignal<CommandVoiceOutputState, boolean>({
    source: this.state,
    computation: (state, previous) => state === 'silent' && (previous?.value ?? false),
  });
  private skippedTimer: ReturnType<typeof setTimeout> | null = null;

  public constructor() {
    inject(DestroyRef).onDestroy(() => this.clearSkippedTimer());
  }

  protected readonly speaking = computed(() => this.state() === 'speaking');
  protected readonly muted = computed(() => this.state() === 'muted');
  protected readonly active = computed(() => ACTIVE_STATES.has(this.state()));
  protected readonly stateLabel = computed(() => this.skipped() ? 'Skipped' : STATE_LABEL[this.state()]);
  protected readonly pauseTooltip = computed(() => this.state() === 'paused'
    ? `Resume from where it stopped (${MOD_KEY}+Shift+.)`
    : `Pause Ptah's voice (${MOD_KEY}+Shift+.)`);
  protected readonly outputPercent = computed(() => {
    const level = this.outputLevel();
    return Math.round(Math.max(0, Math.min(1, Number.isFinite(level) ? level : 0)) * 100);
  });

  protected onTogglePause(): void {
    if (this.active()) this.togglePause.emit();
  }

  protected onSkip(): void {
    if (!this.active()) return;
    this.skipped.set(true);
    this.clearSkippedTimer();
    this.skippedTimer = setTimeout(() => {
      this.skippedTimer = null;
      this.skipped.set(false);
    }, SKIPPED_LABEL_MS);
    this.skip.emit();
  }

  private clearSkippedTimer(): void {
    if (this.skippedTimer === null) return;
    clearTimeout(this.skippedTimer);
    this.skippedTimer = null;
  }
}
