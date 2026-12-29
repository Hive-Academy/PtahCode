import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
  inject,
  input,
  linkedSignal,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import { LucideAngularModule, type LucideIconData } from 'lucide-angular';
import { PtahBadgeDirective } from '../../badge/badge.directive';

let nextSettingsLayoutId = 0;

/** The `layout-split` break width (pattern-spec.md section 0.4). */
const LAYOUT_SPLIT_PX = 768;

/**
 * The split width of the navigation mode: below it the nav is a horizontal strip.
 * The approved nav column is 14.5rem. The token --ptah-settings-nav-w (13rem) is
 * the tabs-mode width, so it does not apply here.
 */
const NAVIGATION_SPLIT_PX = 640;

/**
 * Navigation-mode classes for the NAVIGATION_SPLIT_PX split and the 14.5rem column.
 * Tailwind reads only literal class names, so these classes repeat 640px literally.
 * Keep each navigation-mode width class in this object and nowhere else.
 */
const NAVIGATION_CLASSES = {
  frameGrid:
    '[@container(min-width:640px)]:grid-cols-[var(--ptah-settings-nav-column-w)_minmax(0,1fr)]',
  /** Below the split the nav strip owns its own inset: the frame has no padding in navigation mode (F37). */
  nav: '[@container(max-width:639px)]:px-[var(--ptah-page-gutter)] [@container(max-width:639px)]:pt-[var(--ptah-page-gutter)] [@container(min-width:640px)]:sticky [@container(min-width:640px)]:top-0 [@container(min-width:640px)]:self-start [@container(min-width:640px)]:h-[var(--ptah-settings-nav-height)] [@container(min-width:640px)]:gap-[var(--ptah-settings-nav-gap)] [@container(min-width:640px)]:px-[var(--ptah-settings-nav-px)] [@container(min-width:640px)]:py-[var(--ptah-settings-nav-py)] [@container(min-width:640px)]:bg-surface-1 [@container(min-width:640px)]:border-r [@container(min-width:640px)]:border-[var(--ptah-border-color)]',
  slot: 'hidden shrink-0 [@container(min-width:640px)]:[&:not(:empty)]:block',
  list: 'flex min-h-0 min-w-0 gap-[var(--ptah-settings-nav-list-gap)] overflow-x-auto [@container(min-width:640px)]:flex-col [@container(min-width:640px)]:overflow-x-hidden [@container(min-width:640px)]:overflow-y-auto [@container(max-width:639px)]:[&>*]:shrink-0',
} as const;

/** Splits a space-separated class string into one class-map entry per class. */
function singleClassToggles(
  classes: string,
  on: boolean,
): Record<string, boolean> {
  return Object.fromEntries(classes.split(' ').map((name) => [name, on]));
}

/** The connector of a child item in navigation mode. */
const NAVIGATION_CHILD_CLASS =
  'relative [@container(min-width:640px)]:ml-[calc(var(--ptah-settings-nav-item-pl)+var(--ptah-icon-md)/2)] before:pointer-events-none before:absolute before:left-0 before:top-0 before:bottom-1/2 before:w-[var(--ptah-settings-nav-item-pr)] before:rounded-bl-[var(--ptah-settings-nav-connector-radius)] before:border-b before:border-l before:border-[var(--ptah-border-color-strong)] [@container(max-width:639px)]:before:hidden [@container(min-width:640px)]:[&>button]:pl-[var(--ptah-settings-nav-child-indent)] [&>button]:h-[var(--ptah-control-h-sm)] [&>button]:font-normal';

/** One tab item of `ptah-settings-layout`. */
export interface PtahSettingsTab<TId extends string = string> {
  readonly id: TId;
  readonly label: string;
  readonly icon?: LucideIconData;
  readonly badge?: string | number | null;
  readonly disabled?: boolean;
  readonly disabledReason?: string | null;
  /** Parent navigation id. Used only in navigation mode. */
  readonly parent?: TId;
  /** Optional navigation status, shown as a dot and count. */
  readonly stateMark?: {
    readonly tone: 'neutral' | 'ok' | 'warn' | 'error';
    readonly label: string;
    readonly count?: string | number;
  };
}

export type PtahSettingsTitleLevel = 1 | 2;
export type PtahSettingsNavMode = 'tabs' | 'navigation';

const TITLE_CLASS =
  'text-[length:var(--ptah-text-page-title-size)] leading-[var(--ptah-text-page-title-leading)] font-[number:var(--ptah-text-page-title-weight)]';

const TAB_CLASS = [
  'inline-flex shrink-0 items-center gap-[var(--ptah-gap-inline)] whitespace-nowrap text-start',
  'h-[var(--ptah-settings-nav-item-h)] px-[var(--ptah-control-px)] rounded-[var(--ptah-radius-control)]',
  'text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)] font-medium',
  'hover:bg-[var(--ptah-btn-ghost-bg-hover)]',
  'focus-visible:outline focus-visible:outline-[length:var(--ptah-focus-ring-width)] focus-visible:outline-offset-[length:var(--ptah-focus-ring-offset)] focus-visible:outline-[color:var(--ptah-focus-ring-color)]',
  'transition-colors duration-[var(--ptah-duration-fast)] ease-[var(--ptah-ease-standard)] motion-reduce:transition-none',
  '[@container(min-width:768px)]:w-full',
  'aria-selected:font-semibold aria-selected:bg-[var(--ptah-settings-nav-active-bg)]',
  'aria-selected:shadow-[inset_0_-2px_0_var(--ptah-settings-nav-active-edge)]',
  '[@container(min-width:768px)]:aria-selected:shadow-[inset_2px_0_0_var(--ptah-settings-nav-active-edge)]',
  'aria-disabled:cursor-not-allowed aria-disabled:text-base-content-muted aria-disabled:hover:bg-transparent',
].join(' ');

const NAV_CLASS = [
  'inline-flex w-full min-w-0 items-center gap-[var(--ptah-settings-nav-icon-gap)] text-start',
  'h-[var(--ptah-settings-nav-navigation-item-h)] pl-[var(--ptah-settings-nav-item-pl)] pr-[var(--ptah-settings-nav-item-pr)] rounded-[var(--ptah-radius-control)]',
  'text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)] font-medium',
  'text-base-content-muted hover:bg-surface-highlight hover:text-base-content',
  'focus-visible:outline focus-visible:outline-[length:var(--ptah-focus-ring-width)] focus-visible:outline-offset-[length:var(--ptah-focus-ring-offset)] focus-visible:outline-[color:var(--ptah-focus-ring-color)]',
  'aria-[current=page]:text-base-content aria-[current=page]:bg-[var(--ptah-settings-nav-navigation-active-bg)]',
  'aria-[current=page]:shadow-[inset_3px_0_0_var(--ptah-settings-nav-active-edge)]',
  'aria-disabled:cursor-not-allowed aria-disabled:text-base-content-muted aria-disabled:hover:bg-transparent',
  'transition-colors duration-[var(--ptah-duration-fast)] ease-[var(--ptah-ease-standard)] motion-reduce:transition-none',
].join(' ');

/**
 * Settings layout pattern (TASK_2026_1177_9109, `pattern-spec.md` section 5).
 * The settings page frame: a side nav of tabs, a page header and one tab
 * panel. The header and the panel share one fluid, centered main column,
 * capped at `--ptah-settings-content-max-w`. Table and card-grid sections use
 * the full column; field sections keep the form-section grid. Below the
 * `layout-split` width (768px of its own container) the nav becomes a
 * horizontal strip above the header.
 *
 * Tabs use manual activation (decision D5): arrow keys, Home and End move
 * focus, Enter, Space or a click emits `selectedChange`. The parent owns the
 * selected id.
 *
 * Slots: `[nav-header]` and `[nav-footer]` around the tabs (wide only),
 * `[actions]` in the page header, the default slot for the panel content.
 *
 * @example
 * ```html
 * <ptah-settings-layout title="Settings" [tabs]="tabs" [selected]="tab()" (selectedChange)="tab.set($event)">
 *   <button ptahButton actions>Reset</button>
 *   <ptah-form-section heading="Profile">...</ptah-form-section>
 * </ptah-settings-layout>
 * ```
 */
@Component({
  selector: 'ptah-settings-layout',
  standalone: true,
  imports: [LucideAngularModule, PtahBadgeDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    'data-ptah-pattern': 'settings-layout',
    class: 'block [container-type:inline-size]',
    '[attr.data-compact-detail]':
      'compact() && compactDetail() && navMode() === "navigation" ? "true" : null',
  },
  styles: `
    @media (max-width: 639.98px),
      (max-height: 499.98px) and (max-width: 1023.98px) {
      :host([data-compact-detail='true']) .settings-layout-compact-nav,
      :host(:not([data-compact-detail='true'])) .settings-layout-compact-main {
        display: none;
      }
      :host .settings-layout-navigation-frame {
        grid-template-columns: minmax(0, 1fr);
      }
      :host .settings-layout-compact-nav {
        width: 100%;
        height: auto;
        position: static;
        align-self: auto;
        padding: 8px;
      }
      :host .settings-layout-compact-nav-header {
        display: block;
      }
      :host .settings-layout-compact-list {
        flex-direction: column;
        overflow: visible;
      }
      :host .settings-layout-compact-main {
        padding: 8px;
      }
      :host .settings-layout-compact-list > * {
        width: 100%;
      }
      :host .settings-layout-compact-list button {
        width: 100%;
        min-height: 48px;
        height: auto;
        white-space: normal;
      }
      :host .settings-layout-compact-list button span.flex-1 {
        overflow-wrap: anywhere;
        white-space: normal;
      }
      :host
        .settings-layout-compact-list
        [data-testid='settings-layout-item']::before {
        display: none;
      }
    }
  `,
  template: `
    <div
      class="grid grid-cols-1"
      [class]="frameToggles()"
      [class.settings-layout-navigation-frame]="navigationFrame()"
      data-testid="settings-layout"
    >
      @if (hasTabs()) {
        <nav
          class="flex min-w-0 flex-col gap-[var(--ptah-gap-label)]"
          [class]="navToggles()"
          [class.settings-layout-compact-nav]="navMode() === 'navigation'"
          [attr.aria-label]="navLabel()"
          [attr.data-testid]="navTestId()"
        >
          <div
            [class]="navSlotClass()"
            [class.settings-layout-compact-nav-header]="
              navMode() === 'navigation'
            "
          >
            <ng-content select="[nav-header]" />
          </div>
          <div
            [attr.role]="navMode() === 'tabs' ? 'tablist' : 'list'"
            [class]="navListClass()"
            [class.settings-layout-compact-list]="navMode() === 'navigation'"
            [attr.aria-orientation]="
              navMode() === 'tabs' ? orientation() : null
            "
            data-testid="settings-layout-tablist"
          >
            @for (tab of tabs(); track tab.id; let i = $index) {
              <!-- Tabs mode: a presentation wrapper with display: contents, so each tab stays a direct flex item of the tablist. -->
              <div
                [class]="itemWrapperClass(tab)"
                [attr.role]="navMode() === 'tabs' ? 'presentation' : 'listitem'"
                data-testid="settings-layout-item"
              >
                <button
                  #tabButton
                  type="button"
                  [attr.role]="navMode() === 'tabs' ? 'tab' : null"
                  [id]="tabId(tab.id)"
                  [class]="navMode() === 'tabs' ? tabClass : navClass"
                  [class.tab-active]="
                    navMode() === 'navigation' && tab.id === selected()
                  "
                  [class.text-base-content]="
                    navMode() === 'navigation' && inSection(tab.id)
                  "
                  [attr.data-active]="
                    navMode() === 'navigation' && tab.id === selected()
                      ? 'true'
                      : null
                  "
                  [attr.data-in-section]="
                    navMode() === 'navigation' && inSection(tab.id)
                      ? 'true'
                      : null
                  "
                  [attr.aria-current]="
                    navMode() === 'navigation' && tab.id === selected()
                      ? 'page'
                      : null
                  "
                  [attr.aria-selected]="
                    navMode() === 'tabs' ? tab.id === selected() : null
                  "
                  [attr.aria-controls]="navMode() === 'tabs' ? panelId : null"
                  [attr.aria-disabled]="tab.disabled ? 'true' : null"
                  [attr.aria-describedby]="describedBy(tab)"
                  [attr.title]="
                    tab.disabled && tab.disabledReason
                      ? tab.disabledReason
                      : navMode() === 'navigation'
                        ? tab.stateMark?.label
                        : null
                  "
                  [tabIndex]="
                    navMode() === 'tabs' ? (i === focusIndex() ? 0 : -1) : 0
                  "
                  (click)="activate(tab)"
                  (keydown)="onKeydown($event)"
                  (focus)="onTabFocus(i)"
                >
                  @if (tab.icon; as icon) {
                    <lucide-angular
                      [img]="icon"
                      class="size-[var(--ptah-icon-md)] shrink-0"
                      aria-hidden="true"
                    />
                  }
                  <span class="min-w-0 flex-1 truncate">{{ tab.label }}</span>
                  @if (hasBadge(tab.badge)) {
                    <span
                      ptahBadge
                      size="xs"
                      data-testid="settings-layout-badge"
                      >{{ tab.badge }}</span
                    >
                  }
                  @if (navMode() === 'navigation') {
                    <!-- The button description supplies the mark's accessible text. -->
                    <span
                      aria-hidden="true"
                      class="inline-flex shrink-0 items-center text-[length:var(--ptah-text-caption-size)]"
                      [class]="
                        tab.stateMark ? markToneClass(tab.stateMark.tone) : ''
                      "
                      [attr.data-testid]="
                        tab.stateMark ? 'settings-layout-state-mark' : null
                      "
                    >
                      @if (tab.stateMark?.count !== undefined) {
                        <span>{{ tab.stateMark?.count }}</span>
                      }
                      <span
                        class="inline-flex w-4 shrink-0 items-center justify-center"
                        data-testid="settings-layout-state-slot"
                      >
                        @if (tab.stateMark) {
                          <span
                            class="size-2 rounded-full bg-current ring-2 ring-[color-mix(in_oklch,currentColor_28%,transparent)]"
                          ></span>
                        }
                      </span>
                    </span>
                  }
                </button>
              </div>
            }
          </div>
          @for (tab of tabs(); track tab.id) {
            @if (tab.disabled && tab.disabledReason) {
              <span class="sr-only" [id]="reasonId(tab.id)">{{
                tab.disabledReason
              }}</span>
            }
            @if (navMode() === 'navigation' && tab.stateMark; as mark) {
              <span
                class="sr-only"
                [id]="markId(tab.id)"
                data-testid="settings-layout-state-mark-text"
                >{{ mark.label }}</span
              >
            }
          }
          <div [class]="navFooterClass()">
            <ng-content select="[nav-footer]" />
          </div>
        </nav>
      }
      <div
        class="mx-auto flex w-full min-w-0 max-w-[var(--ptah-settings-content-max-w)] flex-col"
        [class.settings-layout-compact-main]="navMode() === 'navigation'"
        [class.p-[var(--ptah-page-gutter)]]="navigationFrame()"
        data-testid="settings-layout-main"
      >
        @if (navMode() === 'navigation' && compact() && compactDetail()) {
          <button
            #compactBackButton
            type="button"
            class="mb-[var(--ptah-gap-controls)] inline-flex min-h-11 min-w-11 items-center self-start rounded-[var(--ptah-radius-control)] px-[var(--ptah-control-px)] text-start focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--ptah-focus-ring-color)]"
            data-testid="settings-layout-compact-back"
            (click)="compactBack.emit()"
          >
            Back to settings
          </button>
        }
        <header
          class="mb-[var(--ptah-gap-group)] flex flex-wrap items-start justify-between gap-[var(--ptah-gap-controls)]"
          data-testid="settings-layout-header"
        >
          <div class="flex min-w-0 flex-col gap-[var(--ptah-gap-label)]">
            <div class="flex min-w-0 items-center gap-[var(--ptah-gap-inline)]">
              @if (icon(); as pageIcon) {
                <lucide-angular
                  [img]="pageIcon"
                  class="size-[var(--ptah-icon-lg)] shrink-0 text-base-content-muted"
                  aria-hidden="true"
                  data-testid="settings-layout-icon"
                />
              }
              @if (titleLevel() === 1) {
                <h1 [id]="titleId" [class]="titleClass">{{ title() }}</h1>
              } @else {
                <h2 [id]="titleId" [class]="titleClass">{{ title() }}</h2>
              }
            </div>
            @if (description(); as descriptionText) {
              <p
                class="text-base-content-muted text-[length:var(--ptah-text-body-size)] leading-[var(--ptah-text-body-leading)]"
                data-testid="settings-layout-description"
              >
                {{ descriptionText }}
              </p>
            }
          </div>
          <div
            class="flex flex-wrap items-center justify-end gap-[var(--ptah-gap-controls)] empty:hidden"
          >
            <ng-content select="[actions]" />
          </div>
        </header>
        <div class="empty:hidden" data-testid="settings-layout-header-band">
          <ng-content select="[header-band]" />
        </div>
        <div
          class="flex w-full min-w-0 flex-col gap-[var(--ptah-gap-section)] scroll-pb-[calc(var(--ptah-control-h-md)+2*var(--ptah-surface-pad))]"
          [id]="panelId"
          [attr.role]="hasTabs() && navMode() === 'tabs' ? 'tabpanel' : null"
          [attr.aria-labelledby]="
            hasTabs() && navMode() === 'tabs' ? panelLabelledBy() : null
          "
          [attr.tabindex]="hasTabs() && navMode() === 'tabs' ? 0 : null"
          data-testid="settings-layout-panel"
        >
          <ng-content />
        </div>
      </div>
    </div>
  `,
})
export class PtahSettingsLayoutComponent<TId extends string = string> {
  /** The tab items. With no items the nav is not rendered. */
  readonly tabs = input.required<readonly PtahSettingsTab<TId>[]>();
  /** The id of the active tab. The parent owns it. */
  readonly selected = input.required<TId>();
  /** The page title. */
  readonly title = input.required<string>();
  /** Muted text below the title. */
  readonly description = input<string | null>(null);
  /** Optional lucide icon before the page title (decorative, `aria-hidden`). */
  readonly icon = input<LucideIconData | null>(null);
  /** The title tag (h1 or h2). Default 2: the app shell already has an h1. */
  readonly titleLevel = input<PtahSettingsTitleLevel>(2);
  /** Accessible name of the nav and the tab list. */
  readonly navLabel = input('Settings sections');
  /** Navigation uses native buttons and aria-current. Tabs remain the default. */
  readonly navMode = input<PtahSettingsNavMode>('tabs');
  /** Test hook for the nav; defaults to the existing layout hook. */
  readonly navTestId = input('settings-layout-nav');
  /** Parent-owned compact navigation level; ignored by tabs mode and wider layouts. */
  readonly compactDetail = input(false);
  /** Behavior-only breakpoint flag; the CSS media query owns visibility. */
  readonly compact = input(false);
  readonly compactBack = output<void>();

  /** Emits the id of a tab the user activates. Not for a disabled tab. */
  readonly selectedChange = output<TId>();

  private readonly host = inject<ElementRef<HTMLElement>>(ElementRef);
  private readonly tabButtons =
    viewChildren<ElementRef<HTMLButtonElement>>('tabButton');
  private readonly compactBackButton =
    viewChild<ElementRef<HTMLButtonElement>>('compactBackButton');
  private previousCompactDetail: boolean | undefined;

  private readonly baseId = `ptah-settings-layout-${nextSettingsLayoutId++}`;
  protected readonly titleId = `${this.baseId}-title`;
  protected readonly panelId = `${this.baseId}-panel`;
  protected readonly titleClass = TITLE_CLASS;
  protected readonly tabClass = TAB_CLASS;
  protected readonly navClass = NAV_CLASS;

  /** True below `layout-split`. Set from a ResizeObserver on the host. */
  protected readonly narrow = signal(false);
  protected readonly orientation = computed(() =>
    this.narrow() ? 'horizontal' : 'vertical',
  );
  protected readonly hasTabs = computed(() => this.tabs().length > 0);

  private readonly selectedIndex = computed(() =>
    this.tabs().findIndex((tab) => tab.id === this.selected()),
  );
  /** The roving tabindex target. It follows the selected tab. */
  protected readonly focusIndex = linkedSignal(() =>
    Math.max(0, this.selectedIndex()),
  );

  /** A class-map key must hold one class: Angular ignores keys that contain a space. */
  /** Navigation mode with a nav: the main column is the only padding owner at every width (F37). */
  protected readonly navigationFrame = computed(
    () => this.hasTabs() && this.navMode() === 'navigation',
  );

  protected readonly frameToggles = computed(() => {
    const navigation = this.navigationFrame();
    return {
      'gap-[var(--ptah-gap-group)]': !navigation,
      'p-[var(--ptah-page-gutter)]': !navigation,
      '[@container(min-width:768px)]:grid-cols-[var(--ptah-settings-nav-w)_minmax(0,1fr)]':
        this.hasTabs() && this.navMode() === 'tabs',
      '[@container(min-width:768px)]:gap-x-[var(--ptah-gap-section)]':
        this.hasTabs() && this.navMode() === 'tabs',
      ...singleClassToggles(NAVIGATION_CLASSES.frameGrid, navigation),
    };
  });

  protected readonly navToggles = computed(() =>
    this.navMode() === 'navigation'
      ? NAVIGATION_CLASSES.nav
      : '[@container(min-width:768px)]:sticky [@container(min-width:768px)]:top-0 [@container(min-width:768px)]:self-start',
  );
  protected readonly navSlotClass = computed(() =>
    this.navMode() === 'navigation'
      ? NAVIGATION_CLASSES.slot
      : 'hidden [@container(min-width:768px)]:[&:not(:empty)]:block',
  );
  protected readonly navFooterClass = computed(() =>
    this.navMode() === 'navigation'
      ? `${NAVIGATION_CLASSES.slot} mt-auto shrink-0`
      : this.navSlotClass(),
  );
  protected readonly navListClass = computed(() =>
    this.navMode() === 'navigation'
      ? NAVIGATION_CLASSES.list
      : 'flex min-w-0 gap-[var(--ptah-gap-controls)] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden [border-bottom:var(--ptah-border-width)_solid_var(--ptah-border-color)] [@container(min-width:768px)]:flex-col [@container(min-width:768px)]:gap-[var(--ptah-gap-label)] [@container(min-width:768px)]:overflow-visible [@container(min-width:768px)]:[border-bottom:none]',
  );

  protected itemWrapperClass(tab: PtahSettingsTab<TId>): string {
    if (this.navMode() === 'tabs') return 'contents';
    return tab.parent ? NAVIGATION_CHILD_CLASS : '';
  }

  protected inSection(id: TId): boolean {
    return this.tabs().some(
      (tab) => tab.id === this.selected() && tab.parent === id,
    );
  }

  protected markToneClass(
    tone: NonNullable<PtahSettingsTab<TId>['stateMark']>['tone'],
  ): string {
    switch (tone) {
      case 'ok':
        return 'text-state-done';
      case 'warn':
        return 'text-state-need';
      case 'error':
        return 'text-state-err';
      default:
        return 'text-state-idle';
    }
  }

  protected readonly panelLabelledBy = computed(() => {
    const index = this.selectedIndex();
    return index >= 0 ? this.tabId(this.tabs()[index].id) : this.titleId;
  });

  constructor() {
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(([entry]) => {
        if (entry)
          this.narrow.set(
            entry.contentRect.width <
              (this.navMode() === 'navigation'
                ? NAVIGATION_SPLIT_PX
                : LAYOUT_SPLIT_PX),
          );
      });
      observer.observe(this.host.nativeElement);
      inject(DestroyRef).onDestroy(() => observer.disconnect());
    }
    // In the narrow strip, keep the active tab in view.
    afterRenderEffect(() => {
      const index = this.selectedIndex();
      if (!this.narrow() || index < 0) return;
      this.tabButtons()[index]?.nativeElement.scrollIntoView?.({
        inline: 'nearest',
        block: 'nearest',
      });
    });
    afterRenderEffect(() => {
      const compact = this.compact() && this.navMode() === 'navigation';
      const detail = this.compactDetail();
      const selected = this.selectedIndex();
      const previous = this.previousCompactDetail;
      this.previousCompactDetail = compact ? detail : undefined;
      if (
        !compact ||
        (previous === undefined && !detail) ||
        previous === detail
      )
        return;
      if (detail) this.compactBackButton()?.nativeElement.focus();
      else this.tabButtons()[selected]?.nativeElement.focus();
    });
  }

  protected tabId(id: TId): string {
    return `${this.baseId}-tab-${id}`;
  }

  protected markId(id: TId): string {
    return `${this.tabId(id)}-state`;
  }

  /** Ids that describe a tab button: the disabled reason, then the state mark label (navigation mode). */
  protected describedBy(tab: PtahSettingsTab<TId>): string | null {
    const ids: string[] = [];
    if (tab.disabled && tab.disabledReason) ids.push(this.reasonId(tab.id));
    if (this.navMode() === 'navigation' && tab.stateMark)
      ids.push(this.markId(tab.id));
    return ids.length > 0 ? ids.join(' ') : null;
  }

  protected reasonId(id: TId): string {
    return `${this.baseId}-reason-${id}`;
  }

  protected hasBadge(badge: string | number | null | undefined): boolean {
    return badge !== null && badge !== undefined && String(badge).trim() !== '';
  }

  protected activate(tab: PtahSettingsTab<TId>): void {
    if (tab.disabled) return;
    if (
      tab.id === this.selected() &&
      !(
        this.navMode() === 'navigation' &&
        this.compact() &&
        !this.compactDetail()
      )
    )
      return;
    this.selectedChange.emit(tab.id);
  }

  protected onTabFocus(index: number): void {
    if (this.navMode() === 'tabs') this.focusIndex.set(index);
  }

  /**
   * Roving keys apply to tabs mode only. The check is here, not in the template: a template
   * expression that returns false makes Angular call preventDefault, which blocks Tab, Enter
   * and Space on navigation links.
   */
  protected onKeydown(event: KeyboardEvent): void {
    if (this.navMode() !== 'tabs') return;
    const tabs = this.tabs();
    const count = tabs.length;
    if (count === 0) return;
    const current = this.focusIndex();
    const [prevKey, nextKey] = this.narrow()
      ? ['ArrowLeft', 'ArrowRight']
      : ['ArrowUp', 'ArrowDown'];
    let target: number;
    switch (event.key) {
      case prevKey:
        target = (current - 1 + count) % count;
        break;
      case nextKey:
        target = (current + 1) % count;
        break;
      case 'Home':
        target = 0;
        break;
      case 'End':
        target = count - 1;
        break;
      case 'Enter':
      case ' ':
        // Handled here, so the native click does not emit a second time.
        event.preventDefault();
        this.activate(tabs[current]);
        return;
      default:
        return;
    }
    event.preventDefault();
    this.focusIndex.set(target);
    this.tabButtons()[target]?.nativeElement.focus();
  }
}
