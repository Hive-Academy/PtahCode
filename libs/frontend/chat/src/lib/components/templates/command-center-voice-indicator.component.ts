import { ChangeDetectionStrategy, Component, computed, inject } from '@angular/core';
import { CommandCenterVoiceSessionService } from '@ptah-extension/chat-state';
import { AppStateManager, SurfaceRouterService } from '@ptah-extension/core';
import { LucideAngularModule, Mic } from 'lucide-angular';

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
    @media (prefers-reduced-motion: no-preference) {
      .mic-open {
        animation: pulse-mic 1s ease-in-out infinite alternate;
      }
    }
    @keyframes pulse-mic {
      to { opacity: 0.55; }
    }
  `,
  template: `
    @if (presence(); as voice) {
      <div class="flex items-center bg-surface-1 whitespace-nowrap">
        <span role="status" aria-live="polite" aria-atomic="true">
          <button
            type="button"
            class="btn btn-ghost btn-xs gap-1.5 px-2"
            [attr.aria-label]="labels[voice.state] + (voice.micOpen ? ', microphone open' : ', microphone closed') + ', open Command Center'"
            title="Open Command Center"
            (click)="appState.setCurrentView('command-center')"
          >
            <lucide-angular [img]="MicIcon" class="w-3.5 h-3.5" aria-hidden="true" />
            @if (voice.micOpen) {
              <span class="mic-open h-1.5 w-1.5 rounded-full bg-current text-error" aria-hidden="true"></span>
            }
            {{ labels[voice.state] }}
          </button>
        </span>
        <button
          type="button"
          class="btn btn-ghost btn-xs px-2"
          aria-label="Mute Ptah's voice"
          [attr.aria-pressed]="voice.muted"
          (click)="voiceSessions.toggleMute()"
        >
          {{ voice.muted ? 'Unmute' : 'Mute' }}
        </button>
        <button
          type="button"
          class="btn btn-ghost btn-xs px-2 text-error"
          aria-label="Stop voice and release microphone"
          (click)="voiceSessions.stop()"
        >
          Stop
        </button>
      </div>
    }
  `,
})
export class CommandCenterVoiceIndicatorComponent {
  protected readonly voiceSessions = inject(CommandCenterVoiceSessionService);
  protected readonly appState = inject(AppStateManager);
  private readonly surfaceRouter = inject(SurfaceRouterService);
  protected readonly MicIcon = Mic;
  protected readonly labels = {
    listening: 'Listening',
    speaking: 'Speaking',
    thinking: 'Thinking',
    idle: 'Voice on',
  };

  protected readonly presence = computed(() => {
    const voice = this.voiceSessions.presence();
    return voice && this.surfaceRouter.currentSurface() !== 'command-center'
      ? voice
      : null;
  });
}
