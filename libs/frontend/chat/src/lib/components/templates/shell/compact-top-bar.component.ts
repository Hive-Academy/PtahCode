import { NgTemplateOutlet } from '@angular/common';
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
    NgTemplateOutlet,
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

    /* Phone width (below 480 px): 40 px targets in a row of 40 px minimum
       height (the bar is 41 px with its bottom border), so the title bar costs
       one row of height and not more. The size class of each button sets its
       height and width too, so width and height are set here, not only the
       minimums. The button stylesheet sets the touch-target width and height
       below 640 px with more weight than these selectors, so they use
       !important. */
    @media (max-width: 479.98px) {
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
        width: 40px !important;
        height: 40px !important;
        min-width: 40px !important;
        min-height: 40px !important;
      }
    }
  `,
  template: `
    <header
      class="flex min-h-[48px] shrink-0 items-center gap-1 border-b border-surface-border bg-surface-1 px-1.5 max-[479.98px]:min-h-10 max-[479.98px]:gap-0.5 max-[479.98px]:px-1"
      data-glass-surface="bar"
      data-testid="compact-top-bar"
    >
      @if (showBack()) {
        <button
          type="button"
          ptahIconButton
          size="lg"
          label="Back to welcome"
          class="min-w-[44px] min-h-[44px] shrink-0 max-[479.98px]:!h-10 max-[479.98px]:!min-h-10 max-[479.98px]:!w-10 max-[479.98px]:!min-w-10"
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
          class="min-w-[44px] min-h-[44px] shrink-0 max-[479.98px]:!h-10 max-[479.98px]:!min-h-10 max-[479.98px]:!w-10 max-[479.98px]:!min-w-10"
          data-testid="compact-nav-menu-button"
          [attr.aria-expanded]="navDrawer.isOpen()"
          [attr.aria-controls]="navDrawer.isOpen() ? drawerPanelId : null"
          (click)="openNavigation()"
        >
          <lucide-angular [img]="MenuIcon" class="h-4 w-4" aria-hidden="true" />
        </button>
      }

      <!-- Title and subtitle, shared by both headings below. The sighted
           subtitle is aria-hidden (full or short text by width); a visually
           hidden copy of the full subtitle is what a screen reader reads, so
           the short text never replaces it. -->
      <ng-template #titleLines>
        <span
          class="truncate text-sm font-semibold leading-tight text-base-content max-[479.98px]:text-[13px]"
          >{{ title() }}</span
        >
        @if (subtitle(); as sub) {
          <span
            class="truncate text-[11px] leading-tight text-base-content-muted max-[479.98px]:text-[10px]"
            aria-hidden="true"
            ><span class="max-[479.98px]:hidden">{{ sub }}</span
            ><span class="hidden max-[479.98px]:inline">{{
              shortSubtitle()
            }}</span></span
          >
          <span class="sr-only" data-testid="compact-top-bar-subtitle">{{
            sub
          }}</span>
        }
      </ng-template>

      <div class="min-w-0 flex-1">
        @if (titleOpensDrawer() && !showBack()) {
          <h1 class="min-w-0">
            <button
              type="button"
              data-testid="compact-top-bar-title-button"
              class="flex min-h-[44px] w-full min-w-0 flex-col justify-center rounded-md px-1.5 text-left max-[479.98px]:min-h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
              [attr.aria-label]="accessibleTitle()"
              (click)="openNavigation()"
            >
              <ng-container [ngTemplateOutlet]="titleLines" />
            </button>
          </h1>
        } @else {
          <h1
            class="flex min-h-[44px] min-w-0 flex-col justify-center px-1.5 max-[479.98px]:min-h-10"
          >
            <ng-container [ngTemplateOutlet]="titleLines" />
          </h1>
        }
      </div>

      <div class="flex shrink-0 items-center gap-0.5 max-[479.98px]:gap-0">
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
  /**
   * The subtitle for a phone width. The caller shortens the parts it knows
   * (the provider qualifier) before it joins them; without it a phone shows the
   * full subtitle.
   */
  readonly subtitleShort = input<string | null>(null);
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

  /** The visible subtitle on a phone: the short form when the caller gave one. */
  protected readonly shortSubtitle = computed(
    () => this.subtitleShort() ?? this.subtitle() ?? '',
  );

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
