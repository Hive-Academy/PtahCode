import {
  ChangeDetectionStrategy,
  Component,
  inject,
  input,
  output,
} from '@angular/core';
import {
  AppStateManager,
  type ConfigurationSurfaceId,
} from '@ptah-extension/core';
import {
  LucideAngularModule,
  type LucideIconData,
  RadioTower,
  Settings,
  Store,
  Wrench,
} from 'lucide-angular';

import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
/**
 * Global configuration actions for the Electron navbar: Thoth, Marketplace,
 * Setup and Settings as icon buttons, next to the theme toggle. They show
 * with and without a workspace folder; the navbar tabs hold the work views.
 *
 * The `config-menu-item-<id>` hooks are kept from the former dropdown menu:
 * the Electron e2e specs and the showcase harness address surfaces by them.
 *
 * Setup run hints (TASK_2026_2330): the shell passes the Setup attention and
 * running counts and the label that names them. With `delegateSetup`, a
 * Setup click emits `setupOpen` so the shell opens the active run through
 * the Setup entry port instead of a bare view switch.
 */
@Component({
  selector: 'ptah-global-config-actions',
  standalone: true,
  imports: [
    LucideAngularModule,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (presentation() === 'menu') {
      @for (item of items; track item.id) {
        <button
          type="button"
          role="menuitem"
          ptahButton
          variant="ghost"
          align="row"
          class="w-full min-h-[48px] justify-start gap-3 px-3"
          [attr.aria-label]="item.id === 'onboarding' ? setupLabel() : null"
          [attr.data-test]="'config-menu-item-' + (item.testId ?? item.id)"
          [selected]="openConfigurationSurface() === item.id"
          selectedAs="current"
          (click)="selectItem(item.id)"
        >
          <lucide-angular
            [img]="item.icon"
            class="w-4 h-4 shrink-0"
            aria-hidden="true"
          />
          <span class="flex-1 truncate text-left text-sm">{{ item.label }}</span>
          @if (item.id === 'onboarding') {
            @if (setupRunningCount() > 0) {
              <span
                class="setup-running-dot-inline"
                data-testid="setup-tab-running"
                aria-hidden="true"
              ></span>
            }
            @if (setupAttentionCount() > 0) {
              <span
                ptahBadge
                tone="warn"
                size="xs"
                count
                data-testid="setup-tab-attention"
                aria-hidden="true"
                >{{ setupAttentionCount() }}</span
              >
            }
          }
        </button>
      }
    } @else {
      @for (item of items; track item.id) {
        <button
          type="button"
          [class.setup-hub-button]="item.id === 'onboarding'"
          ptahIconButton
          [label]="item.id === 'onboarding' ? setupLabel() : item.label"
          [attr.data-test]="'config-menu-item-' + (item.testId ?? item.id)"
          [selected]="openConfigurationSurface() === item.id"
          selectedAs="current"
          (click)="selectItem(item.id)"
        >
          <lucide-angular
            [img]="item.icon"
            class="w-4 h-4"
            aria-hidden="true"
          />
          @if (item.id === 'onboarding') {
            <!-- A hint, not a button: the button label names the count. -->
            @if (setupAttentionCount() > 0) {
              <span
                ptahBadge
                tone="warn"
                size="xs"
                count
                class="setup-attention-badge"
                data-testid="setup-tab-attention"
                aria-hidden="true"
                >{{ setupAttentionCount() }}</span
              >
            }
            @if (setupRunningCount() > 0) {
              <span
                class="setup-running-dot"
                data-testid="setup-tab-running"
                aria-hidden="true"
              ></span>
            }
          }
        </button>
      }
    }
  `,
  styles: `
    :host {
      display: contents;
    }
    /* The ptahIconButton base rule clips its content (overflow: hidden at
       id-level specificity, ptah-button.css). The Setup hints sit on the
       button edge, so this rule must outrank it to let them show. */
    button.btn.setup-hub-button[data-ptah-button]:is(.btn, #ptah-button) {
      overflow: visible;
    }
    .setup-attention-badge {
      position: absolute;
      top: -0.25rem;
      right: -0.25rem;
      pointer-events: none;
      /* The soft badge tint is translucent: layer it over the navbar surface
         so the wrench strokes do not show through the count. */
      background-image: linear-gradient(
        color-mix(
          in oklch,
          var(--_ink) var(--ptah-badge-fill-mix),
          transparent
        ),
        color-mix(in oklch, var(--_ink) var(--ptah-badge-fill-mix), transparent)
      );
      background-color: var(--surface-1);
      border-color: color-mix(
        in oklch,
        var(--_ink) var(--ptah-badge-edge-mix),
        transparent
      );
    }
    /* Setup running hint (TASK_2026_2330). Same pulse as the ptah-status run
       glyph: compositor properties only, off under reduced motion. */
    .setup-running-dot,
    .setup-running-dot-inline {
      width: 0.375rem;
      height: 0.375rem;
      border-radius: 9999px;
      background-color: var(--ptah-state-info);
      pointer-events: none;
      animation: setup-run-pulse var(--ptah-status-pulse-duration)
        var(--ptah-ease-standard) infinite;
    }
    .setup-running-dot {
      position: absolute;
      bottom: 0.25rem;
      right: 0.25rem;
    }
    @keyframes setup-run-pulse {
      50% {
        opacity: 0.45;
        transform: scale(0.75);
      }
    }
    @media (prefers-reduced-motion: reduce) {
      .setup-running-dot,
      .setup-running-dot-inline {
        animation: none;
      }
    }
  `,
})
export class GlobalConfigActionsComponent {
  private readonly appState = inject(AppStateManager);

  /** Visual presentation: 'icons' for the desktop navbar, 'menu' for the compact More menu. */
  readonly presentation = input<'icons' | 'menu'>('icons');
  /** When true, a Setup click emits `setupOpen` instead of a view switch. */
  readonly delegateSetup = input(false);
  /** Setup runs that need attention; drives the badge. */
  readonly setupAttentionCount = input(0);
  /** Setup runs still running; drives the pulsing dot. */
  readonly setupRunningCount = input(0);
  /** Accessible name of the Setup button; names the attention count. */
  readonly setupLabel = input('Setup');
  /** Emitted for a Setup click while `delegateSetup` is true. */
  readonly setupOpen = output<void>();
  /** Emitted whenever any configuration item is activated. */
  readonly itemSelected = output<ConfigurationSurfaceId>();

  protected readonly openConfigurationSurface =
    this.appState.openConfigurationSurface;
  protected readonly items: readonly {
    id: ConfigurationSurfaceId;
    testId?: string;
    label: string;
    title?: string;
    icon: LucideIconData;
  }[] = [
    {
      id: 'thoth',
      label: 'Thoth',
      title: 'Thoth — agentic platform',
      icon: RadioTower,
    },
    { id: 'marketplace', label: 'Marketplace', icon: Store },
    { id: 'onboarding', testId: 'setup-hub', label: 'Setup', icon: Wrench },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  protected selectItem(id: ConfigurationSurfaceId): void {
    if (id === 'onboarding' && this.delegateSetup()) {
      this.setupOpen.emit();
      this.itemSelected.emit(id);
      return;
    }
    if (id === 'thoth' && !this.appState.thothFirstRunDismissed()) {
      this.appState.dismissThothFirstRun();
    }
    this.appState.setCurrentView(id);
    this.itemSelected.emit(id);
  }
}
