import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PtahBadgeDirective, PtahButtonDirective, PtahIconButtonDirective } from '@ptah-extension/ui';
import { AudioLines, CircleGauge, LucideAngularModule, Moon, Settings, Sparkles, Sun } from 'lucide-angular';

@Component({
  selector: 'ptah-command-center-header',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective, PtahButtonDirective, PtahIconButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <header class="flex min-h-[60px] flex-wrap items-center justify-between gap-2 border-b border-base-300 bg-base-100 px-4 py-1 text-base-content" data-glass-surface="bar">
      <div class="flex min-w-0 items-center gap-2">
        <span class="flex size-8 shrink-0 items-center justify-center rounded-lg border border-secondary text-secondary-focus" aria-hidden="true"><lucide-angular [img]="sparklesIcon" class="size-4" /></span>
        <div class="min-w-0">
          <p class="font-mono text-[10px] uppercase tracking-widest text-secondary-focus">Ptah / Engineering</p>
          <h1 class="whitespace-nowrap font-serif text-lg font-semibold">Command Center</h1>
        </div>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-1">
        @if (micError()) {
          <span role="alert" class="text-xs text-error">Microphone access blocked</span>
          <button type="button" ptahButton variant="ghost" (click)="voiceSettings.emit()">Open Voice settings</button>
        }
        <button type="button" ptahButton class="max-w-full" [attr.aria-label]="voiceAriaStatus()" [title]="voiceAriaStatus()" (click)="voiceSettings.emit()">
          <lucide-angular [img]="audioIcon" class="size-4" aria-hidden="true" />
          <span class="size-2 rounded-full" [class.bg-success]="voiceReady()" [class.bg-warning]="!voiceReady()" aria-hidden="true"></span>
          <span class="truncate">{{ voiceProviderText() }}</span>
        </button>
        <span ptahBadge appearance="outline" class="font-mono text-xs" data-testid="header-session-id">Session {{ shortSessionId() }}</span>
        <span ptahBadge appearance="outline" class="font-mono text-xs" role="status" data-testid="header-session-status">{{ sessionStatus() }}</span>
        @if (showContext()) {
          <span ptahBadge appearance="outline" [tone]="contextWarning() ? 'warn' : 'neutral'" class="gap-1 font-mono text-xs">
            <lucide-angular [img]="gaugeIcon" class="size-3" aria-hidden="true" /> Context {{ contextLabel() }}
            @if (contextWarning()) { <span>· Warning</span> }
          </span>
        }
        <button type="button" ptahButton aria-label="Hands-on"
          title="Off means the Command Center only delegates. On lets it edit files, run commands and build itself."
          [attr.aria-pressed]="handsOn()" [disabled]="handsOnDisabled()"
          (click)="handsOnChange.emit(!handsOn())">
          Hands-on <span ptahBadge [tone]="handsOn() ? 'warn' : 'neutral'" aria-hidden="true">{{ handsOn() ? 'On' : 'Off' }}</span>
        </button>
        <button type="button" ptahButton (click)="voiceSettings.emit()"><lucide-angular [img]="settingsIcon" class="mr-1 size-4" aria-hidden="true" />Voice settings</button>
        <button type="button" ptahIconButton variant="secondary" [label]="darkMode() ? 'Switch to light theme' : 'Switch to dark theme'" (click)="themeToggle.emit()"><lucide-angular [img]="darkMode() ? sunIcon : moonIcon" class="size-4" aria-hidden="true" /></button>
      </div>
      @if (rolePending()) {
        <p role="status" class="w-full border-l-2 border-warning pl-2 text-sm">
          @if (handsOn()) {
            Hands-on applies to your next message after the current work finishes. This message still runs with orchestrator limits.
          } @else {
            Orchestrator limits apply to your next message after the current work finishes. This message still runs with Hands-on access.
          }
        </p>
      }
      @if (roleUnenforced() && !handsOn()) {
        <p role="status" class="w-full border-l-2 border-warning pl-2 text-sm">
          This provider cannot block tools. Only the prompt instructs the Command Center to delegate engineering work.
        </p>
      }
    </header>
  `,
})
export class CommandCenterHeaderComponent {
  public readonly handsOn = input(false);
  public readonly handsOnDisabled = input(false);
  public readonly rolePending = input(false);
  public readonly roleUnenforced = input(false);
  public readonly handsOnChange = output<boolean>();
  public readonly sessionId = input<string | null>(null);
  public readonly sessionStatus = input('idle');
  public readonly voiceProviderText = input('Voice unavailable');
  public readonly voiceAriaStatus = input('Voice unavailable. Open voice settings');
  public readonly voiceReady = input(false);
  public readonly contextLabel = input('unknown');
  public readonly contextPercent = input<number | null>(null);
  public readonly showContext = input(false);
  public readonly darkMode = input(true);
  public readonly micError = input(false);
  public readonly voiceSettings = output<void>();
  public readonly themeToggle = output<void>();
  /**
   * The selected session's id once the SDK reports it. A run in flight before
   * that reads "pending", so a running session never reads "new".
   */
  public readonly shortSessionId = computed(() => {
    const id = this.sessionId()?.slice(0, 8);
    if (id) return id;
    const status = this.sessionStatus();
    return status === 'running' || status === 'starting' ? 'pending' : 'new';
  });
  public readonly contextWarning = computed(() => {
    const percent = this.contextPercent();
    return percent !== null && percent >= 70;
  });
  protected readonly sparklesIcon = Sparkles;
  protected readonly audioIcon = AudioLines;
  protected readonly gaugeIcon = CircleGauge;
  protected readonly settingsIcon = Settings;
  protected readonly sunIcon = Sun;
  protected readonly moonIcon = Moon;
}
