import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  computed,
  effect,
  input,
  linkedSignal,
  output,
  viewChild,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahIconButtonDirective,
  PtahInputDirective,
} from '@ptah-extension/ui';
import {
  List,
  LucideAngularModule,
  Maximize2,
  Minimize2,
  Search,
  SlidersHorizontal,
  X,
} from 'lucide-angular';
import { GRAPH_BUTTON_TEXT_SM_STYLE } from './memory-graph-view.helpers';

/** Search icon: inset from the input edge (Tailwind left-2.5), and size. */
export const SEARCH_ICON_INSET_REM = 0.625;
export const SEARCH_ICON_PX = 16;
/** Space between the search icon and the input text. */
export const SEARCH_TEXT_GAP_PX = 12;
const SEARCH_PADDING = `calc(${SEARCH_ICON_INSET_REM}rem + ${SEARCH_ICON_PX + SEARCH_TEXT_GAP_PX}px)`;
export const GRAPH_SEARCH_INPUT_STYLE = `
  input.input[data-ptah-control][data-testid='memory-graph-search'] {
    padding-left: ${SEARCH_PADDING} !important;
    padding-inline-start: ${SEARCH_PADDING} !important;
  }
`;

@Component({
  selector: 'ptah-memory-graph-toolbar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahIconButtonDirective,
    PtahInputDirective,
    LucideAngularModule,
  ],
  styles: [GRAPH_BUTTON_TEXT_SM_STYLE, GRAPH_SEARCH_INPUT_STYLE],
  template: `
    <div
      class="relative flex items-center border-b border-surface-border bg-surface-2 px-2 text-sm"
      [class]="
        phone()
          ? 'h-11 min-h-11 flex-nowrap gap-1.5 py-1'
          : 'min-h-11 flex-wrap gap-2 py-1.5'
      "
      role="toolbar"
      aria-label="Graph tools"
    >
      @if (phone() && phoneSearchOpen()) {
        <div
          id="memory-graph-search-overlay"
          data-testid="memory-graph-search-overlay"
          role="search"
          tabindex="-1"
          class="flex min-w-0 flex-1 items-center gap-1.5"
          (keydown.escape)="closePhoneSearch($event)"
        >
          <div class="relative flex min-w-0 flex-1 items-center">
            <label class="sr-only" for="memory-graph-search-input"
              >Search memories</label
            >
            <lucide-angular
              [img]="SearchIcon"
              [size]="16"
              class="pointer-events-none absolute left-2.5 flex size-4 items-center justify-center text-base-content-muted"
              aria-hidden="true"
            />
            <input
              #phoneSearchInput
              id="memory-graph-search-input"
              data-testid="memory-graph-search"
              type="search"
              ptahInput
              size="sm"
              aria-label="Search memories"
              placeholder="Search memories"
              class="w-full text-sm"
              [value]="searchQuery()"
              (input)="onSearch($event)"
            />
          </div>
          @if (hasQuery()) {
            <span
              data-testid="memory-graph-match-line"
              class="inline-flex shrink-0 items-center gap-1 text-sm text-base-content-muted"
              role="status"
            >
              <strong class="font-mono font-semibold text-base-content">{{
                matchCount().toLocaleString()
              }}</strong>
              @if (matchCount() > 0) {
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  variant="ghost"
                  class="text-sm"
                  (click)="matchPrev.emit()"
                >
                  Prev
                </button>
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  variant="ghost"
                  class="text-sm"
                  (click)="matchNext.emit()"
                >
                  Next
                </button>
              }
            </span>
          }
          <button
            type="button"
            ptahIconButton
            size="sm"
            variant="ghost"
            label="Close search"
            class="shrink-0"
            (click)="closePhoneSearch()"
          >
            <lucide-angular [img]="XIcon" class="size-4" aria-hidden="true" />
          </button>
        </div>
      } @else {
        <button
          #filtersBtn
          type="button"
          ptahButton
          size="sm"
          variant="outline"
          class="shrink-0 text-sm"
          data-testid="memory-graph-filters"
          [attr.aria-expanded]="filtersOpen()"
          [attr.aria-controls]="filterPanelId()"
          [attr.aria-label]="phone() ? 'Filters' : null"
          (click)="filtersToggle.emit()"
        >
          <lucide-angular
            [img]="FilterIcon"
            class="size-4"
            aria-hidden="true"
          />
          @if (!phone()) {
            <span>Filters</span>
          }
          @if (activeFilterCount() > 0) {
            <span ptahBadge count tone="accent" size="sm" class="text-sm">{{
              activeFilterCount().toLocaleString()
            }}</span>
          }
        </button>
        @if (phone()) {
          <button
            #searchToggleBtn
            type="button"
            ptahButton
            size="sm"
            variant="outline"
            class="shrink-0 text-sm"
            data-testid="memory-graph-search-toggle"
            [attr.aria-label]="searchToggleAriaLabel()"
            [selected]="hasQuery()"
            selectedAs="none"
            aria-controls="memory-graph-search-overlay"
            [attr.aria-expanded]="phoneSearchOpen()"
            (click)="openPhoneSearch()"
          >
            <lucide-angular
              [img]="SearchIcon"
              class="size-4"
              aria-hidden="true"
            />
            @if (hasQuery()) {
              <span
                ptahBadge
                count
                tone="accent"
                size="sm"
                class="text-sm"
                data-testid="memory-graph-search-badge"
                >{{ matchCount().toLocaleString() }}</span
              >
            }
          </button>
        } @else {
          <div class="relative flex w-64 min-w-0 items-center">
            <label class="sr-only" for="memory-graph-search-input"
              >Search memories</label
            >
            <lucide-angular
              [img]="SearchIcon"
              [size]="16"
              class="pointer-events-none absolute left-2.5 flex size-4 items-center justify-center text-base-content-muted"
              aria-hidden="true"
            />
            <input
              id="memory-graph-search-input"
              data-testid="memory-graph-search"
              type="search"
              ptahInput
              size="sm"
              aria-label="Search memories"
              placeholder="Search memories"
              class="w-full text-sm"
              [value]="searchQuery()"
              (input)="onSearch($event)"
            />
          </div>
          @if (hasQuery()) {
            <span
              data-testid="memory-graph-match-line"
              class="inline-flex items-center gap-1 text-sm text-base-content-muted"
              role="status"
            >
              <strong class="font-mono font-semibold text-base-content">{{
                matchCount().toLocaleString()
              }}</strong
              ><span> {{ matchCount() === 1 ? 'match' : 'matches' }}</span>
              @if (matchCount() > 0) {
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  variant="ghost"
                  class="text-sm"
                  (click)="matchPrev.emit()"
                >
                  Prev
                </button>
                <button
                  type="button"
                  ptahButton
                  size="xs"
                  variant="ghost"
                  class="text-sm"
                  (click)="matchNext.emit()"
                >
                  Next
                </button>
              }
            </span>
          }
          @if (rangeLabel() && !narrow()) {
            <span
              data-testid="memory-graph-range-chip"
              ptahBadge
              tone="neutral"
              appearance="outline"
              size="sm"
              class="inline-flex items-center gap-1 text-sm"
            >
              <span>{{ rangeLabel() }}</span>
              <button
                type="button"
                ptahIconButton
                size="xs"
                variant="ghost"
                density="compact"
                label="Clear time range"
                (click)="clearRange.emit()"
              >
                <lucide-angular
                  [img]="XIcon"
                  class="size-3.5"
                  aria-hidden="true"
                />
              </button>
            </span>
          }
        }
        <span class="min-w-0 flex-1"></span>
        <span
          data-testid="memory-graph-count"
          role="status"
          [attr.aria-label]="countAriaLabel()"
          class="whitespace-nowrap text-sm text-base-content-muted"
        >
          {{ countLineText() }}
        </span>
        @if (canShowMax() && !phone()) {
          <button
            type="button"
            ptahButton
            size="xs"
            variant="ghost"
            class="shrink-0 text-sm"
            data-testid="memory-graph-capped"
            (click)="showMax.emit()"
          >
            Show up to 1,500
          </button>
        }
        <button
          #summaryBtn
          type="button"
          ptahButton
          size="sm"
          variant="outline"
          class="shrink-0 text-sm"
          data-testid="memory-graph-summary-btn"
          [attr.aria-expanded]="summaryOpen()"
          aria-controls="memory-graph-summary"
          aria-label="Graph summary"
          (click)="summaryToggle.emit()"
        >
          <lucide-angular [img]="ListIcon" class="size-4" aria-hidden="true" />
          @if (!narrow()) {
            <span>Summary</span>
          }
        </button>
        <button
          #fullscreenBtn
          type="button"
          ptahButton
          size="sm"
          variant="outline"
          class="shrink-0 text-sm"
          data-testid="memory-graph-fullscreen"
          [attr.aria-pressed]="fullscreen()"
          [attr.aria-label]="fullscreen() ? 'Exit full screen' : 'Full screen'"
          (click)="fullscreenToggle.emit()"
        >
          <lucide-angular
            [img]="fullscreen() ? MinimizeIcon : MaximizeIcon"
            class="size-4"
            aria-hidden="true"
          />
          @if (!narrow()) {
            <span>{{ fullscreen() ? 'Exit full screen' : 'Full screen' }}</span>
          }
        </button>
      }
    </div>
  `,
})
export class GraphToolbarComponent {
  public readonly searchQuery = input('');
  public readonly matchCount = input(0);
  public readonly activeFilterCount = input(0);
  public readonly filtersOpen = input(false);
  public readonly filterPanelId = input('memory-graph-filter-panel');
  public readonly rangeLabel = input<string | null>(null);
  public readonly shownCount = input(0);
  public readonly totalMatching = input(0);
  public readonly linkCount = input(0);
  public readonly capped = input(false);
  public readonly canShowMax = input(false);
  public readonly summaryOpen = input(false);
  public readonly fullscreen = input(false);
  public readonly narrow = input(false);
  public readonly phone = input(false);

  public readonly filtersToggle = output<void>();
  public readonly searchQueryChange = output<string>();
  public readonly matchPrev = output<void>();
  public readonly matchNext = output<void>();
  public readonly clearRange = output<void>();
  public readonly showMax = output<void>();
  public readonly summaryToggle = output<void>();
  public readonly fullscreenToggle = output<void>();

  protected readonly FilterIcon = SlidersHorizontal;
  protected readonly SearchIcon = Search;
  protected readonly ListIcon = List;
  protected readonly MaximizeIcon = Maximize2;
  protected readonly MinimizeIcon = Minimize2;
  protected readonly XIcon = X;

  private readonly filtersBtn =
    viewChild<ElementRef<HTMLButtonElement>>('filtersBtn');
  private readonly searchToggleBtn =
    viewChild<ElementRef<HTMLButtonElement>>('searchToggleBtn');
  private readonly phoneSearchInput =
    viewChild<ElementRef<HTMLInputElement>>('phoneSearchInput');
  private readonly summaryBtn =
    viewChild<ElementRef<HTMLButtonElement>>('summaryBtn');
  private readonly fullscreenBtn =
    viewChild<ElementRef<HTMLButtonElement>>('fullscreenBtn');

  protected readonly phoneSearchOpen = linkedSignal({
    source: () => this.phone(),
    computation: () => false,
  });
  private pendingFocus: 'input' | 'toggle' | null = null;

  public constructor() {
    effect(() => {
      const isPhone = this.phone();
      const open = this.phoneSearchOpen();
      const inputEl = this.phoneSearchInput()?.nativeElement;
      const toggleEl = this.searchToggleBtn()?.nativeElement;
      if (!isPhone) {
        this.pendingFocus = null;
        return;
      }
      if (open && this.pendingFocus === 'input' && inputEl) {
        this.pendingFocus = null;
        inputEl.focus({ preventScroll: true });
      } else if (!open && this.pendingFocus === 'toggle' && toggleEl) {
        this.pendingFocus = null;
        toggleEl.focus({ preventScroll: true });
      }
    });
  }

  protected readonly hasQuery = computed(
    () => this.searchQuery().trim().length > 0,
  );

  protected readonly searchToggleAriaLabel = computed(() => {
    if (!this.hasQuery()) return 'Search memories';
    const query = this.searchQuery().trim();
    const count = this.matchCount();
    const unit = count === 1 ? 'match' : 'matches';
    return `Search memories, query ${query}, ${count.toLocaleString()} ${unit}`;
  });

  protected readonly countAriaLabel = computed(() => {
    const shown = this.shownCount().toLocaleString();
    const total = this.totalMatching().toLocaleString();
    const links = this.linkCount().toLocaleString();
    return this.capped()
      ? `${shown} of ${total} memories, ${links} links shown`
      : `${shown} memories, ${links} links shown`;
  });

  protected readonly countLineText = computed(() => {
    const shown = this.shownCount().toLocaleString();
    const total = this.totalMatching().toLocaleString();
    const links = this.linkCount().toLocaleString();
    if (this.phone()) {
      return `${shown} · ${links} links`;
    }
    if (this.capped()) {
      return this.narrow()
        ? `${shown} of ${total} · ${links} links`
        : `${shown} of ${total} memories · ${links} links shown`;
    }
    return this.narrow()
      ? `${shown} · ${links} links`
      : `${shown} memories · ${links} links shown`;
  });

  protected openPhoneSearch(): void {
    this.pendingFocus = 'input';
    this.phoneSearchOpen.set(true);
  }

  protected closePhoneSearch(event?: Event): void {
    if (event) {
      event.preventDefault();
      event.stopPropagation();
    }
    this.pendingFocus = 'toggle';
    this.phoneSearchOpen.set(false);
  }

  public focusFiltersButton(): void {
    this.filtersBtn()?.nativeElement.focus({ preventScroll: true });
  }

  public focusSummaryButton(): void {
    this.summaryBtn()?.nativeElement.focus({ preventScroll: true });
  }

  public focusFullscreenButton(): void {
    this.fullscreenBtn()?.nativeElement.focus({ preventScroll: true });
  }

  protected onSearch(event: Event): void {
    this.searchQueryChange.emit((event.target as HTMLInputElement).value);
  }
}
