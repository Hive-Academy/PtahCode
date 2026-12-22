import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
} from '@angular/core';
import { VoiceOwnerService } from '@ptah-extension/chat-state';
import { AppStateManager, SurfaceRouterService } from '@ptah-extension/core';
import {
  LucideAngularModule,
  Mic,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-angular';

@Component({
  selector: 'ptah-command-center-voice-indicator',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: flex;
      flex: none;
      -webkit-app-region: no-drag;
    }
    button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 32px;
      height: 32px;
      cursor: pointer;
    }
    .state-label {
      display: none;
    }
    @media (min-width: 1440px) {
      .state-label {
        display: inline;
      }
    }
    @media (prefers-reduced-motion: no-preference) {
      .mic-open {
        animation: pulse-mic 1s ease-in-out infinite alternate;
      }
    }
    @keyframes pulse-mic {
      to {
        opacity: 0.55;
      }
    }
  `,
  template: `
    @if (presence(); as voice) {
      @let label = labels[voice.state];
      @let micState = voice.micOpen ? 'microphone open' : 'microphone closed';
      <div
        class="inline-flex items-center gap-1 rounded-full border border-surface-border bg-surface-1 px-1 whitespace-nowrap"
      >
        <span
          class="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {{ label }}, {{ micState }}
        </span>
        <button
          type="button"
          class="gap-1 rounded-full px-1 text-xs font-medium hover:bg-base-content/10 focus-visible:ring-2 focus-visible:ring-primary"
          [attr.aria-label]="label + ', ' + micState + ', open Command Center'"
          [title]="label + ' · Open Command Center'"
          (click)="appState.setCurrentView('command-center')"
        >
          <lucide-angular [img]="MicIcon" [size]="14" aria-hidden="true" />
          @if (voice.micOpen) {
            <span
              class="mic-open h-1.5 w-1.5 rounded-full bg-current text-error"
              aria-hidden="true"
            ></span>
          }
          <span class="state-label" aria-hidden="true">{{ label }}</span>
        </button>
        <button
          type="button"
          class="rounded-full border border-surface-border bg-base-content/5 hover:bg-base-content/15 focus-visible:ring-2 focus-visible:ring-primary"
          aria-label="Mute Ptah's voice"
          [attr.aria-pressed]="voice.muted"
          [title]="muteTitle(voice.muted)"
          (click)="voiceOwner.toggleMute()"
        >
          <lucide-angular
            [img]="voice.muted ? VolumeXIcon : Volume2Icon"
            [size]="16"
            aria-hidden="true"
          />
        </button>
        <button
          type="button"
          class="rounded-full border border-error/30 bg-error/10 text-error hover:bg-error/20 focus-visible:ring-2 focus-visible:ring-error"
          aria-label="Stop voice and release microphone"
          title="Stop voice and release microphone"
          (click)="voiceOwner.stop()"
        >
          <lucide-angular [img]="SquareIcon" [size]="14" aria-hidden="true" />
        </button>
      </div>
    }
  `,
})
export class CommandCenterVoiceIndicatorComponent {
  protected readonly voiceOwner = inject(VoiceOwnerService);
  protected readonly appState = inject(AppStateManager);
  private readonly surfaceRouter = inject(SurfaceRouterService);
  protected readonly MicIcon = Mic;
  protected readonly Volume2Icon = Volume2;
  protected readonly VolumeXIcon = VolumeX;
  protected readonly SquareIcon = Square;
  protected readonly labels = {
    listening: 'Listening',
    speaking: 'Speaking',
    thinking: 'Thinking',
    idle: 'Voice on',
  };

  protected readonly presence = computed(() => {
    const voice = this.voiceOwner.presence();
    return voice && this.surfaceRouter.currentSurface() !== 'command-center'
      ? voice
      : null;
  });

  protected muteTitle(muted: boolean): string {
    return muted ? "Unmute Ptah's voice" : "Mute Ptah's voice";
  }
}
