import {
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
} from '@angular/core';
import {
  TabManagerService,
  VoiceOwnerService,
} from '@ptah-extension/chat-state';
import {
  AppStateManager,
  NOTIFICATION_FOCUS_ROUTER,
  SurfaceRouterService,
} from '@ptah-extension/core';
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
      max-width: 14rem;
      overflow: hidden;
      text-overflow: ellipsis;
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
        class="inline-flex items-center gap-1 rounded-full border border-surface-border bg-surface-1 px-1 whitespace-nowrap max-[479.98px]:border-0"
      >
        <span
          class="sr-only"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {{ label }}, {{ micState }}{{ chatName() ? ', ' + chatName() : '' }}
        </span>
        <button
          type="button"
          class="gap-1 rounded-full px-1 text-xs font-medium hover:bg-base-content/10 focus-visible:ring-2 focus-visible:ring-primary"
          [attr.aria-label]="label + ', ' + micState + ', open ' + ownerName()"
          [title]="label + ' · Open ' + ownerName()"
          (click)="openOwner()"
        >
          <lucide-angular [img]="MicIcon" [size]="14" aria-hidden="true" />
          @if (voice.micOpen) {
            <span
              class="mic-open h-1.5 w-1.5 rounded-full bg-current text-error"
              aria-hidden="true"
            ></span>
          }
          <span class="state-label" aria-hidden="true"
            >{{ label }}{{ chatName() ? ' · ' + chatName() : '' }}</span
          >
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
  private readonly appState = inject(AppStateManager);
  private readonly tabs = inject(TabManagerService);
  private readonly injector = inject(Injector);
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
    if (!voice) return null;
    const surface = this.surfaceRouter.currentSurface();
    // The owner in view shows its own controls. A chat in a hidden tab does not.
    const ownerInView =
      surface === voice.surface &&
      (surface === 'command-center' ||
        this.tabs.visibleTabIds().has(voice.ownerTabId));
    return ownerInView ? null : voice;
  });

  private readonly chatOwner = computed(() => {
    const owner = this.voiceOwner.owner();
    return owner?.surface === 'chat'
      ? this.tabs.findTabByIdAcrossWorkspaces(owner.tabId)
      : null;
  });

  /** The owning chat session; null while the Command Center owns the voice. */
  protected readonly chatName = computed(() =>
    this.voiceOwner.owner()?.surface === 'chat'
      ? this.chatOwner()?.tab.title || 'chat session'
      : null,
  );
  protected readonly ownerName = computed(
    () => this.chatName() ?? 'Command Center',
  );

  protected openOwner(): void {
    if (this.voiceOwner.owner()?.surface !== 'chat') {
      this.appState.setCurrentView('command-center');
      return;
    }
    const owner = this.chatOwner();
    const router = this.injector.get(NOTIFICATION_FOCUS_ROUTER, null);
    if (!owner || !router) {
      this.appState.setCurrentView('chat');
      return;
    }
    router
      .focus({
        workspacePath: owner.workspacePath ?? '',
        tabId: owner.tab.id,
        sessionId: owner.tab.claudeSessionId ?? '',
      })
      .then(({ success }) => {
        if (!success)
          this.appState.setStatusMessage('Could not open the voice session');
      })
      .catch((error: unknown) => {
        // degradation-audit: reported — the voice goes on and its controls stay in the chip
        console.warn('[VoiceIndicator] Could not open the owner:', error);
        this.appState.setStatusMessage('Could not open the voice session');
      });
  }

  protected muteTitle(muted: boolean): string {
    return muted ? "Unmute Ptah's voice" : "Mute Ptah's voice";
  }
}
