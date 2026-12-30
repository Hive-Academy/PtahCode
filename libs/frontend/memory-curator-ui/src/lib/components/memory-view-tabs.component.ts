import {
  ChangeDetectionStrategy,
  Component,
  DOCUMENT,
  DestroyRef,
  ElementRef,
  afterRenderEffect,
  booleanAttribute,
  computed,
  inject,
  input,
  model,
  output,
  signal,
  viewChild,
  viewChildren,
} from '@angular/core';
import {
  ChevronLeft,
  ChevronRight,
  LucideAngularModule,
  type LucideIconData,
} from 'lucide-angular';

const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

export type MemoryViewTabMetaState = 'ok' | 'warn' | 'err' | 'run' | 'idle';

export interface MemoryViewTabMeta {
  /** Optional count/prefix shown on wider panes before the dot and status text. */
  readonly prefix?: string;
  /** Primary meta text (and full text included in aria-label). */
  readonly text: string;
  /** Shortened meta text used below 600 px container width. */
  readonly shortText?: string;
  readonly state?: MemoryViewTabMetaState;
  readonly dot?: boolean;
  readonly testId?: string;
}

export interface MemoryViewTab {
  readonly id: string;
  readonly label: string;
  readonly icon: LucideIconData;
  readonly meta?: MemoryViewTabMeta;
  readonly separatorBefore?: boolean;
  readonly disabled?: boolean;
  readonly ariaLabel?: string;
}

let instanceCounter = 0;

/**
 * Prominent view tab bar shared by the Memory and Knowledge pages.
 * Implements APG tabs with automatic activation, roving tabindex,
 * 48 px height (44 px on phones), surface-3 + 3 px primary bar active
 * state, horizontal overflow scrolling with an edge fade and a scroll button
 * in its own column (never over a tab), and optional
 * flex-fill tabpanel for the graph view.
 */
@Component({
  selector: 'ptah-memory-view-tabs',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [LucideAngularModule],
  host: {
    class: 'flex min-h-0 min-w-0 flex-1 flex-col',
  },
  template: `
    <div class="relative flex shrink-0 [container-type:inline-size]">
      <div
        #tablistEl
        role="tablist"
        class="flex h-12 min-w-0 flex-1 items-stretch gap-1 overflow-x-auto overflow-y-hidden border-b border-surface-border-strong [scrollbar-width:none] [&::-webkit-scrollbar]:hidden max-sm:h-11"
        [attr.aria-label]="ariaLabel()"
        data-testid="memory-view-tablist"
        (scroll)="updateOverflow()"
      >
        @for (tab of tabs(); track tab.id) {
          @let isActive = tab.id === activeTabId();
          @let density = tabDensity();
          <button
            #tabButton
            type="button"
            role="tab"
            class="relative -mb-px inline-flex h-12 max-sm:h-11 shrink-0 items-center gap-2 rounded-t-lg border-b-[3px] text-[15px] leading-none whitespace-nowrap transition-colors duration-150 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ptah-focus disabled:cursor-not-allowed disabled:opacity-40"
            [class]="
              isActive
                ? 'surface-3 border-b-primary font-semibold text-base-content'
                : 'border-b-transparent font-medium text-base-content-muted hover:bg-surface-2 hover:text-base-content'
            "
            [class.px-4]="tabDensity() === 'full'"
            [class.px-3]="tabDensity() !== 'full'"
            [class.ml-3]="tab.separatorBefore === true"
            [id]="tabDomId(tab.id)"
            [attr.aria-controls]="panelDomId()"
            [attr.aria-selected]="isActive"
            [attr.aria-label]="computedAriaLabel(tab)"
            [attr.tabindex]="isActive ? 0 : -1"
            [attr.data-tab-id]="tab.id"
            [disabled]="tab.disabled === true"
            data-testid="memory-view-tab"
            (click)="select(tab)"
            (keydown)="onKeydown($event)"
          >
            @if (tab.separatorBefore) {
              <!-- Out of the flex flow (absolute), so the gap does not change. -->
              <span
                aria-hidden="true"
                data-testid="memory-view-tab-separator"
                class="pointer-events-none absolute -left-2 top-3 bottom-3 border-l border-surface-border-strong"
              ></span>
            }
            <lucide-angular
              [img]="tab.icon"
              class="size-[18px] shrink-0"
              [class.text-primary]="isActive"
              [class.text-base-content-muted]="!isActive"
              aria-hidden="true"
            />
            <span data-testid="memory-view-tab-label">{{ tab.label }}</span>
            @if (tab.meta; as meta) {
              <span
                class="inline-flex items-center gap-1.5 text-sm font-normal text-base-content-muted"
                [class.hidden]="density === 'compact'"
                [attr.data-testid]="meta.testId ?? null"
                aria-hidden="true"
              >
                @if (meta.prefix && density === 'full') {
                  <span class="font-mono tabular-nums">{{ meta.prefix }}</span>
                }
                @if (meta.dot) {
                  <span
                    class="inline-block size-2 shrink-0 rounded-full"
                    [class]="
                      meta.state === 'ok'
                        ? 'bg-state-done'
                        : meta.state === 'warn'
                          ? 'bg-state-need'
                          : meta.state === 'err'
                            ? 'bg-state-err'
                            : meta.state === 'run'
                              ? 'bg-state-run'
                              : 'bg-base-content-muted'
                    "
                  ></span>
                }
                <span class="font-mono tabular-nums">{{
                  density === 'short'
                    ? (meta.shortText ?? meta.text)
                    : meta.text
                }}</span>
              </span>
            }
          </button>
        }
      </div>

      @if (canScrollLeft()) {
        <div
          class="pointer-events-none absolute inset-y-0 left-0 w-12 bg-gradient-to-r from-[var(--surface-1)] to-transparent"
          aria-hidden="true"
          data-testid="memory-view-tabs-fade-left"
        ></div>
      }
      @if (hasOverflow()) {
        <!-- The scroll button has its own column, so it never covers a tab.
             At the end of the list it scrolls back to the left. -->
        <div
          class="relative flex shrink-0 items-stretch border-b border-surface-border-strong"
          data-testid="memory-view-tabs-scroll-slot"
        >
          @if (canScrollRight()) {
            <div
              class="pointer-events-none absolute inset-y-0 right-full w-6 bg-gradient-to-l from-[var(--surface-1)] to-transparent"
              aria-hidden="true"
              data-testid="memory-view-tabs-fade-right"
            ></div>
          }
          <button
            type="button"
            tabindex="-1"
            [attr.aria-label]="
              canScrollRight() ? 'Scroll views right' : 'Scroll views left'
            "
            class="inline-flex h-12 w-11 items-center justify-center rounded-md text-base-content-muted hover:bg-surface-2 hover:text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ptah-focus max-sm:h-11"
            data-testid="memory-view-tabs-chevron"
            (click)="onScrollButton()"
          >
            <lucide-angular
              [img]="canScrollRight() ? ChevronRightIcon : ChevronLeftIcon"
              class="size-4"
              aria-hidden="true"
            />
          </button>
        </div>
      }
    </div>

    @if (progressIndeterminate() || progressPercent() !== null) {
      <div
        class="h-[2px] w-full shrink-0 overflow-hidden bg-base-300"
        role="progressbar"
        aria-label="Code indexing progress"
        [attr.aria-valuenow]="
          progressIndeterminate() ? null : progressPercent()
        "
        aria-valuemin="0"
        aria-valuemax="100"
        data-testid="memory-tab-progress-line"
      >
        @if (progressIndeterminate()) {
          <div class="h-full w-1/3 animate-pulse bg-state-run"></div>
        } @else {
          <div
            class="h-full bg-state-run transition-[width] duration-150"
            [style.width.%]="progressPercent()"
          ></div>
        }
      </div>
    }

    <div
      #tabPanel
      role="tabpanel"
      class="min-h-0 flex-1 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ptah-focus"
      [class.flex]="fill()"
      [class.flex-col]="fill()"
      [class.overflow-y-auto]="!fill()"
      [id]="panelDomId()"
      [attr.aria-labelledby]="activeTabDomId()"
      [attr.tabindex]="panelTabindex()"
      data-testid="memory-view-tabpanel"
    >
      <ng-content />
    </div>
  `,
})
export class MemoryViewTabsComponent {
  private readonly instanceId = `mvt-${(instanceCounter++).toString(36)}`;
  protected readonly ChevronRightIcon = ChevronRight;
  protected readonly ChevronLeftIcon = ChevronLeft;

  public readonly tabs = input.required<readonly MemoryViewTab[]>();
  public readonly activeId = model<string | null>(null);
  public readonly ariaLabel = input<string>('Views');
  public readonly fill = input(false, { transform: booleanAttribute });
  public readonly progressPercent = input<number | null>(null);
  public readonly progressIndeterminate = input(false, {
    transform: booleanAttribute,
  });
  /**
   * When true, tab selection emits `tabSelected` without mutating `activeId`
   * locally so a routed parent settles the active view and rolls back focus
   * if navigation is canceled.
   */
  public readonly routed = input(false, { transform: booleanAttribute });
  /** Incremented by a routed parent when a view navigation is canceled. */
  public readonly syncRevision = input(0);
  public readonly tabSelected = output<string>();

  private readonly doc = inject(DOCUMENT);
  private readonly tablistEl = viewChild<ElementRef<HTMLElement>>('tablistEl');
  private readonly tabButtons =
    viewChildren<ElementRef<HTMLButtonElement>>('tabButton');
  private readonly tabPanel = viewChild<ElementRef<HTMLElement>>('tabPanel');

  private readonly panelHasNoFocusable = signal(false);
  protected readonly canScrollLeft = signal(false);
  protected readonly canScrollRight = signal(false);
  protected readonly tabDensity = signal<'full' | 'short' | 'compact'>('full');
  /** Reserve the scroll button column while the tabs overflow in either direction. */
  protected readonly hasOverflow = computed(
    () => this.canScrollLeft() || this.canScrollRight(),
  );
  private pendingFocusTabId: string | null = null;
  private lastSyncRevision = 0;
  private fullMinWidth = 0;
  private shortMinWidth = 0;
  private lastTabsSignature = '';

  protected readonly panelTabindex = computed(() =>
    this.panelHasNoFocusable() ? 0 : -1,
  );

  public readonly activeTabId = computed<string | null>(() => {
    const list = this.tabs();
    const requested = this.activeId();
    const match = list.find((t) => t.id === requested && t.disabled !== true);
    if (match) return match.id;
    return list.find((t) => t.disabled !== true)?.id ?? null;
  });

  protected readonly activeTabDomId = computed(() => {
    const id = this.activeTabId();
    return id === null ? null : this.tabDomId(id);
  });

  public constructor() {
    const destroyRef = inject(DestroyRef);
    let observer: ResizeObserver | null = null;
    let panelObserver: MutationObserver | null = null;
    let observedPanel: HTMLElement | null = null;

    afterRenderEffect(() => {
      const currentActive = this.activeTabId();
      const panel = this.tabPanel()?.nativeElement ?? null;
      this.recomputePanelFocusable(panel);
      if (
        panel &&
        panel !== observedPanel &&
        typeof MutationObserver !== 'undefined'
      ) {
        panelObserver?.disconnect();
        observedPanel = panel;
        panelObserver = new MutationObserver(() => {
          this.recomputePanelFocusable(panel);
        });
        panelObserver.observe(panel, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: [
            'disabled',
            'tabindex',
            'hidden',
            'style',
            'class',
            'href',
          ],
        });
      }
      if (
        this.pendingFocusTabId !== null &&
        currentActive === this.pendingFocusTabId
      ) {
        this.pendingFocusTabId = null;
        this.focusTab(currentActive);
      }
    });

    afterRenderEffect(() => {
      const rev = this.syncRevision();
      if (rev === this.lastSyncRevision) return;
      this.lastSyncRevision = rev;
      this.pendingFocusTabId = null;
      const currentActive = this.activeTabId();
      if (!currentActive) return;
      const tablist = this.tablistEl()?.nativeElement;
      const activeEl = this.doc.activeElement;
      if (
        tablist &&
        activeEl instanceof HTMLElement &&
        tablist.contains(activeEl) &&
        activeEl.dataset['tabId'] !== currentActive
      ) {
        this.focusTab(currentActive);
      }
    });

    afterRenderEffect(() => {
      const list = this.tabs();
      this.tabDensity();
      const signature = list
        .map(
          (t) =>
            `${t.id}:${t.label}:${t.meta?.prefix ?? ''}:${t.meta?.text ?? ''}:${t.meta?.shortText ?? ''}`,
        )
        .join('|');
      if (signature !== this.lastTabsSignature) {
        this.lastTabsSignature = signature;
        this.fullMinWidth = 0;
        this.shortMinWidth = 0;
      }
      const el = this.tablistEl()?.nativeElement;
      this.updateOverflow();
      if (el && !observer && typeof ResizeObserver !== 'undefined') {
        observer = new ResizeObserver(() => this.updateOverflow());
        observer.observe(el);
      }
    });

    destroyRef.onDestroy(() => {
      observer?.disconnect();
      observer = null;
      panelObserver?.disconnect();
      panelObserver = null;
    });
  }

  protected tabDomId(tabId: string): string {
    return `${this.instanceId}-tab-${tabId}`;
  }

  protected panelDomId(): string {
    return `${this.instanceId}-panel`;
  }

  protected computedAriaLabel(tab: MemoryViewTab): string {
    if (tab.ariaLabel) return tab.ariaLabel;
    if (!tab.meta) return tab.label;
    const metaText = `${tab.meta.prefix ?? ''}${tab.meta.text}`.trim();
    return metaText ? `${tab.label}, ${metaText}` : tab.label;
  }

  protected select(tab: MemoryViewTab): void {
    if (tab.disabled === true) return;
    if (tab.id === this.activeTabId()) return;
    this.pendingFocusTabId = null;
    if (!this.routed()) {
      this.activeId.set(tab.id);
    }
    this.tabSelected.emit(tab.id);
  }

  protected onKeydown(event: KeyboardEvent): void {
    const enabled = this.tabs().filter((t) => t.disabled !== true);
    if (enabled.length === 0) return;

    const current = enabled.findIndex((t) => t.id === this.activeTabId());
    let next: number;

    switch (event.key) {
      case 'ArrowRight':
        next = (Math.max(current, 0) + 1) % enabled.length;
        break;
      case 'ArrowLeft':
        next = (Math.max(current, 0) - 1 + enabled.length) % enabled.length;
        break;
      case 'Home':
        next = 0;
        break;
      case 'End':
        next = enabled.length - 1;
        break;
      default:
        return;
    }

    event.preventDefault();
    const target = enabled[next];
    if (!this.routed()) {
      this.select(target);
      this.focusTab(target.id);
      return;
    }
    this.select(target);
    if (target.id !== this.activeTabId()) {
      this.pendingFocusTabId = target.id;
    }
  }

  protected onScrollButton(): void {
    const el = this.tablistEl()?.nativeElement;
    if (!el) return;
    const left = this.canScrollRight() ? 160 : -160;
    const reduced =
      this.doc.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)')
        ?.matches === true;
    if (typeof el.scrollBy === 'function') {
      el.scrollBy({ left, behavior: reduced ? 'instant' : 'smooth' });
    } else {
      el.scrollLeft += left;
    }
    this.updateOverflow();
  }

  protected updateOverflow(): void {
    const el = this.tablistEl()?.nativeElement;
    if (!el) {
      this.canScrollLeft.set(false);
      this.canScrollRight.set(false);
      return;
    }

    const available = el.clientWidth;
    const needed = el.scrollWidth;
    const density = this.tabDensity();

    if (available > 0) {
      if (density === 'full') {
        this.fullMinWidth = needed;
        if (needed > available) {
          this.canScrollLeft.set(false);
          this.canScrollRight.set(false);
          this.tabDensity.set('short');
          return;
        }
      } else if (density === 'short') {
        this.shortMinWidth = needed;
        if (needed > available) {
          this.canScrollLeft.set(false);
          this.canScrollRight.set(false);
          this.tabDensity.set('compact');
          return;
        }
        if (
          (this.fullMinWidth > 0 && available >= this.fullMinWidth) ||
          (this.fullMinWidth === 0 && needed <= available)
        ) {
          this.canScrollLeft.set(false);
          this.canScrollRight.set(false);
          this.tabDensity.set('full');
          return;
        }
      } else {
        if (
          (this.shortMinWidth > 0 && available >= this.shortMinWidth) ||
          (this.shortMinWidth === 0 && needed <= available)
        ) {
          this.canScrollLeft.set(false);
          this.canScrollRight.set(false);
          this.tabDensity.set('short');
          return;
        }
      }
    }

    const maxScroll = el.scrollWidth - el.clientWidth;
    this.canScrollLeft.set(el.scrollLeft > 2);
    this.canScrollRight.set(maxScroll - el.scrollLeft > 2);
  }

  private focusTab(tabId: string): void {
    const button = this.tabButtons().find(
      (ref) => ref.nativeElement.dataset['tabId'] === tabId,
    )?.nativeElement;
    if (!button) return;
    button.focus();
    button.scrollIntoView?.({ inline: 'nearest', block: 'nearest' });
  }

  private recomputePanelFocusable(panel: HTMLElement | null | undefined): void {
    const isVisible = (el: Element) =>
      el.closest('[hidden]') === null &&
      (typeof (el as Partial<HTMLElement>).checkVisibility === 'function'
        ? (el as HTMLElement).checkVisibility()
        : true);
    this.panelHasNoFocusable.set(
      panel != null &&
        !Array.from(panel.querySelectorAll(FOCUSABLE_SELECTOR)).some(isVisible),
    );
  }
}
