import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  inject,
  input,
  output,
  viewChild,
} from '@angular/core';
import { NavigationDrawerService } from '@ptah-extension/core';
import { NotificationCenterComponent } from '@ptah-extension/notification-center';
import { PtahIconButtonDirective } from '@ptah-extension/ui';
import { ArrowLeft, LucideAngularModule, Menu } from 'lucide-angular';
import { CommandCenterVoiceIndicatorComponent } from '../command-center-voice-indicator.component';
import { ShellMoreMenuComponent } from './shell-more-menu.component';

@Component({
  selector: 'ptah-compact-top-bar',
  standalone: true,
  imports: [
    CommandCenterVoiceIndicatorComponent,
    LucideAngularModule,
    NotificationCenterComponent,
    PtahIconButtonDirective,
    ShellMoreMenuComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  styles: `
    :host {
      display: block;
    }

    :host
      ::ng-deep
      ptah-notification-center
      [data-testid='notification-center-bell'][data-ptah-button].btn-square:is(
        .btn,
        #ptah-button
      ),
    :host
      ::ng-deep
      ptah-command-center-voice-indicator
      button:is(.btn, #ptah-button),
    :host ::ng-deep ptah-command-center-voice-indicator button {
      min-width: 44px;
      min-height: 44px;
    }
  `,
  template: `
    <header
      class="flex min-h-[48px] shrink-0 items-center gap-1 border-b border-surface-border bg-surface-1 px-1.5"
      data-glass-surface="bar"
      data-testid="compact-top-bar"
    >
      @if (showBack()) {
        <button
          type="button"
          ptahIconButton
          size="lg"
          label="Back to welcome"
          class="min-w-[44px] min-h-[44px] shrink-0"
          data-test="config-back-to-welcome"
          (click)="backClicked.emit()"
        >
          <lucide-angular
            [img]="ArrowLeftIcon"
            class="h-4 w-4"
            aria-hidden="true"
          />
        </button>
      } @else {
        <button
          #menuOpener
          type="button"
          ptahIconButton
          size="lg"
          label="Open navigation"
          class="min-w-[44px] min-h-[44px] shrink-0"
          data-testid="compact-nav-menu-button"
          [attr.aria-expanded]="navDrawer.isOpen()"
          [attr.aria-controls]="navDrawer.isOpen() ? drawerPanelId : null"
          (click)="openNavigation()"
        >
          <lucide-angular [img]="MenuIcon" class="h-4 w-4" aria-hidden="true" />
        </button>
      }

      <div class="min-w-0 flex-1">
        @if (titleOpensDrawer() && !showBack()) {
          <h1 class="min-w-0">
            <button
              type="button"
              data-testid="compact-top-bar-title-button"
              class="flex min-h-[44px] w-full min-w-0 flex-col justify-center rounded-md px-1.5 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              [attr.aria-label]="accessibleTitle()"
              (click)="openNavigation()"
            >
              <span
                class="truncate text-sm font-semibold leading-tight text-base-content"
                >{{ title() }}</span
              >
              @if (subtitle(); as sub) {
                <span
                  class="truncate text-[11px] leading-tight text-base-content-muted"
                  >{{ sub }}</span
                >
              }
            </button>
          </h1>
        } @else {
          <h1 class="flex min-h-[44px] min-w-0 flex-col justify-center px-1.5">
            <span
              class="truncate text-sm font-semibold leading-tight text-base-content"
              >{{ title() }}</span
            >
            @if (subtitle(); as sub) {
              <span
                class="truncate text-[11px] leading-tight text-base-content-muted"
                >{{ sub }}</span
              >
            }
          </h1>
        }
      </div>

      <div class="flex shrink-0 items-center gap-0.5">
        <ptah-command-center-voice-indicator />
        <ptah-notification-center #notificationCenter [compact]="true" />
        <ptah-shell-more-menu
          [showGit]="showGit()"
          [setupAttentionCount]="setupAttentionCount()"
          [setupRunningCount]="setupRunningCount()"
          [setupLabel]="setupLabel()"
          (setupOpen)="setupOpen.emit()"
          (gitClicked)="gitClicked.emit()"
        />
      </div>
    </header>
  `,
})
export class CompactTopBarComponent {
  protected readonly navDrawer = inject(NavigationDrawerService);

  readonly title = input('Chat');
  readonly subtitle = input<string | null>(null);
  readonly showBack = input(false);
  readonly titleOpensDrawer = input(false);
  readonly showGit = input(false);
  readonly setupAttentionCount = input(0);
  readonly setupRunningCount = input(0);
  readonly setupLabel = input('Setup');

  readonly backClicked = output<void>();
  readonly setupOpen = output<void>();
  readonly gitClicked = output<void>();
  readonly notificationPanelOpenChange = output<boolean>();

  private readonly menuOpener =
    viewChild<ElementRef<HTMLElement>>('menuOpener');
  private readonly notificationCenter = viewChild(NotificationCenterComponent);

  protected readonly drawerPanelId = 'ptah-navigation-drawer';
  protected readonly MenuIcon = Menu;
  protected readonly ArrowLeftIcon = ArrowLeft;

  protected readonly accessibleTitle = computed(() => {
    const sub = this.subtitle();
    return sub ? `${this.title()}, ${sub}` : this.title();
  });

  constructor() {
    effect(() => {
      const bell = this.notificationCenter();
      if (!bell) return;
      this.notificationPanelOpenChange.emit(bell.panelOpen());
    });
  }

  openNotificationPanel(): boolean {
    const bell = this.notificationCenter();
    if (!bell) return false;
    bell.openPanel();
    return true;
  }

  protected openNavigation(): void {
    this.navDrawer.open(this.menuOpener()?.nativeElement ?? null);
  }
}
