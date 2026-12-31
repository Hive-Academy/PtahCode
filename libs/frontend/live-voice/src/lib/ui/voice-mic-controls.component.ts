import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  AudioLines,
  Hand,
  LucideAngularModule,
  type LucideIconData,
  Mic,
} from 'lucide-angular';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import type { VoiceMicMode, VoiceMicState } from '../state/voice-state.types';

interface MicModeOption {
  readonly mode: VoiceMicMode;
  readonly label: string;
  readonly description: string;
  readonly icon: LucideIconData;
}

/** Microphone modes, in group order (D2: tap-to-narrate is the default). */
export const VOICE_MIC_MODE_OPTIONS: readonly MicModeOption[] = [
  {
    mode: 'tap',
    label: 'Tap to narrate',
    description: 'Talk freely, tap the orb when you are done',
    icon: Mic,
  },
  {
    mode: 'ptt',
    label: 'Push to talk',
    description: 'Hold the orb or Space, release to send',
    icon: Hand,
  },
  {
    mode: 'hands-free',
    label: 'Hands-free',
    description: 'Always listening, a pause sends',
    icon: AudioLines,
  },
];

/** Mic states in which the loop refuses a mode change (it would cut a draft in half). */
const MODE_LOCKED_STATES: ReadonlySet<VoiceMicState> = new Set([
  'narrating',
  'narration-paused',
  'ptt-held',
  'sending',
]);

/**
 * Microphone mode toggle group of the dock corner (D37): three icon buttons, the current one
 * pressed. While a capture is in progress the group is locked and says why. Presentational only.
 */
@Component({
  selector: 'ptah-voice-mic-controls',
  standalone: true,
  imports: [LucideAngularModule, PtahIconButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="mic-mode flex items-center gap-0.5"
      role="group"
      aria-label="Microphone mode"
      [attr.data-mic-mode]="mode()"
      [attr.data-mic-state]="state()"
    >
      @for (option of modeOptions; track option.mode) {
        <button
          type="button"
          ptahIconButton
          variant="ghost"
          size="sm"
          [attr.data-mic-mode-option]="option.mode"
          [label]="optionLabel(option)"
          [selected]="option.mode === mode()"
          [attr.aria-disabled]="modeLocked() ? 'true' : null"
          (click)="choose(option.mode)"
        >
          <lucide-angular
            [img]="option.icon"
            class="h-4 w-4"
            aria-hidden="true"
          />
        </button>
      }
    </div>
  `,
})
export class VoiceMicControlsComponent {
  protected readonly modeOptions = VOICE_MIC_MODE_OPTIONS;

  public readonly mode = input.required<VoiceMicMode>();
  public readonly state = input.required<VoiceMicState>();
  public readonly hasDraft = input(false);
  /** The key named in the push-to-talk hint; a host where a bare Space is not free passes its own. */
  public readonly holdKey = input('Space');

  public readonly modeChange = output<VoiceMicMode>();

  public readonly modeLocked = computed(
    () =>
      MODE_LOCKED_STATES.has(this.state()) ||
      (this.hasDraft() &&
        (this.state() === 'hands-free-listening' ||
          this.state() === 'hands-free-paused')),
  );

  protected optionLabel(option: MicModeOption): string {
    const suffix = this.modeLocked()
      ? 'Finish or cancel to change the mode'
      : option.description.replace('or Space', `or ${this.holdKey()}`);
    return `${option.label}. ${suffix}`;
  }

  protected choose(mode: VoiceMicMode): void {
    if (!this.modeLocked() && mode !== this.mode()) this.modeChange.emit(mode);
  }
}
