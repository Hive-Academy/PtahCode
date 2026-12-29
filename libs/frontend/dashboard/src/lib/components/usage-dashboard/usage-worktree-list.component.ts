/** Collapsed worktree count of a repository card that expands into a paged, cost-sorted list. */
import {
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  Injector,
  afterNextRender,
  computed,
  inject,
  input,
  linkedSignal,
  signal,
  viewChild,
} from '@angular/core';
import { ChevronLeft, ChevronRight, LucideAngularModule } from 'lucide-angular';
import { PtahButtonDirective, PtahTooltipDirective } from '@ptah-extension/ui';
import { type WorktreeRow } from './usage-summary.view-model';
import {
  formatCompactTokens,
  formatCostCell,
  formatCount,
  formatTokenCount,
} from './usage-formatting';

/** Rows per page of the expanded list. */
export const WORKTREE_PAGE_SIZE = 10;

/** Unique per instance, so each card's expand button controls its own list. */
let nextListId = 0;

@Component({
  selector: 'ptah-usage-worktree-list',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective, PtahTooltipDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div
      class="flex min-w-0 flex-col gap-ptah-label"
      data-testid="usage-worktrees"
    >
      <!-- min-h-6 gives a 24 px target; -my-1 keeps the line's layout height. -->
      <button
        type="button"
        class="-my-1 flex min-h-6 compact:min-h-11 w-fit flex-wrap items-center gap-x-1 rounded-md py-1 pr-1 text-left text-xs text-base-content-muted hover:text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
        [attr.aria-expanded]="expanded()"
        [attr.aria-controls]="listId"
        (click)="toggle()"
        data-testid="usage-worktrees-toggle"
      >
        <lucide-angular
          [img]="chevronIcon"
          class="h-3.5 w-3.5 shrink-0 transition-transform motion-reduce:transition-none"
          [class.rotate-90]="expanded()"
          aria-hidden="true"
        />
        <span>{{ countLabel() }}</span>
        @if (countNote(); as note) {
          <!-- The leading space keeps the accessible name "28 worktrees (…)" readable. -->
          <span data-testid="usage-worktrees-count-note"
            >&#32;({{ note }})</span
          >
        }
      </button>

      @if (expanded()) {
        <div
          [id]="listId"
          class="flex min-w-0 flex-col gap-ptah-label"
          data-testid="usage-worktrees-panel"
        >
          @if (unavailableReason(); as reason) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="usage-worktrees-unavailable"
            >
              Worktree totals unavailable: {{ reason }}
            </p>
          }
          @if (capped()) {
            <p
              class="text-xs text-base-content-muted"
              data-testid="usage-worktrees-capped"
            >
              {{ cappedNote() }}
            </p>
          }
          @if (rows().length > 0) {
            <ul
              #list
              tabindex="-1"
              class="flex list-none flex-col gap-ptah-label rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
              aria-label="Worktrees"
              data-testid="usage-worktrees-list"
            >
              @for (row of pageRows(); track row.key) {
                <li
                  class="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-ptah-controls rounded-md bg-base-content/10 px-2 py-1 text-xs"
                  data-testid="usage-worktree-row"
                >
                  <!-- The full path: a tooltip on hover and keyboard focus, and screen-reader text. -->
                  <span class="flex min-w-0 items-baseline gap-1">
                    <span
                      class="truncate rounded font-mono focus-visible:outline focus-visible:outline-2 focus-visible:outline-primary"
                      tabindex="0"
                      [ptahTooltip]="row.path"
                      data-testid="usage-worktree-name"
                      >{{ row.label }}</span
                    >
                    @if (row.detail; as detail) {
                      <span
                        class="truncate text-[11px] text-base-content-muted"
                        data-testid="usage-worktree-detail"
                        >{{ detail }}</span
                      >
                    }
                    <span class="sr-only" data-testid="usage-worktree-path"
                      >, {{ row.path }}</span
                    >
                  </span>
                  @if (row.tokens !== null) {
                    <span
                      class="tabular-nums text-base-content-muted"
                      [attr.title]="formatTokenCount(row.tokens)"
                      >{{ formatCompactTokens(row.tokens) }}</span
                    >
                    <span
                      class="font-semibold tabular-nums"
                      [attr.title]="costTitle(row)"
                      data-testid="usage-worktree-cost"
                    >
                      {{ costLabel(row) }}
                      @if (row.hasUnknownTokens && row.knownCostUsd !== null) {
                        <span class="sr-only">
                          (partial: some usage unpriced)</span
                        >
                      }
                    </span>
                  }
                </li>
              }
            </ul>
            @if (pageCount() > 1) {
              <div class="flex items-center justify-between gap-ptah-controls">
                <p
                  class="text-xs text-base-content-muted tabular-nums"
                  aria-live="polite"
                  aria-atomic="true"
                  data-testid="usage-worktrees-range"
                >
                  {{ rangeLabel() }}
                </p>
                <div class="flex items-center gap-1">
                  <button
                    #prevButton
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    class="min-h-6 min-w-6"
                    aria-label="Previous worktrees page"
                    [disabled]="currentPage() === 0"
                    (click)="previousPage()"
                    data-testid="usage-worktrees-prev"
                  >
                    <lucide-angular
                      [img]="prevIcon"
                      class="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    #nextButton
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    class="min-h-6 min-w-6"
                    aria-label="Next worktrees page"
                    [disabled]="currentPage() >= pageCount() - 1"
                    (click)="nextPage()"
                    data-testid="usage-worktrees-next"
                  >
                    <lucide-angular
                      [img]="chevronIcon"
                      class="h-3.5 w-3.5"
                      aria-hidden="true"
                    />
                  </button>
                </div>
              </div>
            } @else {
              <p
                class="text-xs text-base-content-muted tabular-nums"
                data-testid="usage-worktrees-range"
              >
                {{ rangeLabel() }}
              </p>
            }
          }
        </div>
      }
    </div>
  `,
})
export class UsageWorktreeListComponent {
  /** Rows as the view model sorts them: by known cost, tokens, then path. */
  readonly rows = input.required<readonly WorktreeRow[]>();
  /** True number of distinct worktrees; may exceed `rows` when capped. */
  readonly count = input.required<number>();
  readonly capped = input<boolean>(false);
  /**
   * Why per-worktree totals are missing, as a clause without a leading
   * "worktree totals" (the template adds that prefix); the rows are then paths only.
   */
  readonly unavailableReason = input<string | undefined>();

  protected readonly chevronIcon = ChevronRight;
  protected readonly prevIcon = ChevronLeft;
  protected readonly listId = `ptah-usage-worktrees-${nextListId++}`;
  protected readonly formatCompactTokens = formatCompactTokens;
  protected readonly formatTokenCount = formatTokenCount;

  private readonly injector = inject(Injector);
  private readonly prevButton =
    viewChild<ElementRef<HTMLButtonElement>>('prevButton');
  private readonly nextButton =
    viewChild<ElementRef<HTMLButtonElement>>('nextButton');
  private readonly list = viewChild<ElementRef<HTMLElement>>('list');

  /** Collapsed by default; kept across collapse, re-expand and refreshes. */
  readonly expanded = signal(false);

  /**
   * The set of worktrees listed. A refresh with the same worktrees keeps it
   * (string equality), so the chosen page survives; a changed set does not.
   */
  private readonly rowSet = computed(() =>
    this.rows()
      .map((row) => row.key)
      .sort()
      .join('\n'),
  );

  /** Page the user chose; back to the first page whenever the listed worktrees change. */
  private readonly pageIndex = linkedSignal({
    source: this.rowSet,
    computation: () => 0,
  });

  readonly pageCount = computed(() =>
    Math.max(1, Math.ceil(this.rows().length / WORKTREE_PAGE_SIZE)),
  );

  readonly currentPage = computed(() =>
    Math.min(this.pageIndex(), this.pageCount() - 1),
  );

  readonly pageRows = computed(() => {
    const start = this.currentPage() * WORKTREE_PAGE_SIZE;
    return this.rows().slice(start, start + WORKTREE_PAGE_SIZE);
  });

  /** "Showing 11-20 of 91". */
  readonly rangeLabel = computed(() => {
    const total = this.rows().length;
    const start = this.currentPage() * WORKTREE_PAGE_SIZE;
    const end = Math.min(start + WORKTREE_PAGE_SIZE, total);
    return `Showing ${formatCount(start + 1)}-${formatCount(end)} of ${formatCount(total)}`;
  });

  readonly countLabel = computed(() => {
    const count = this.count();
    return `${formatCount(count)} ${count === 1 ? 'worktree' : 'worktrees'}`;
  });

  private readonly hasTotals = computed(() =>
    this.rows().some((row) => row.tokens !== null),
  );

  /** Collapsed summary of the capped and unavailable notes, e.g. "top 50 listed, totals unavailable". */
  readonly countNote = computed(() => {
    const parts: string[] = [];
    if (this.capped()) {
      const listed = formatCount(this.rows().length);
      parts.push(
        this.hasTotals() ? `top ${listed} listed` : `${listed} listed`,
      );
    }
    if (this.unavailableReason()) parts.push('totals unavailable');
    return parts.join(', ');
  });

  readonly cappedNote = computed(() => {
    const listed = formatCount(this.rows().length);
    const total = formatCount(this.count());
    return this.hasTotals()
      ? `Only the top ${listed} of ${total} worktrees by cost are listed.`
      : `Only ${listed} of ${total} worktree paths are listed.`;
  });

  toggle(): void {
    this.expanded.update((open) => !open);
  }

  goToPage(page: number): void {
    this.pageIndex.set(Math.min(Math.max(page, 0), this.pageCount() - 1));
  }

  /**
   * The paging buttons disable themselves at either end; focus then moves to
   * the opposite button (or the list), so keyboard focus is never stranded.
   */
  protected previousPage(): void {
    this.goToPage(this.currentPage() - 1);
    if (this.currentPage() === 0) this.focusAfterRender(this.nextButton);
  }

  protected nextPage(): void {
    this.goToPage(this.currentPage() + 1);
    if (this.currentPage() === this.pageCount() - 1)
      this.focusAfterRender(this.prevButton);
  }

  private focusAfterRender(
    target: () => ElementRef<HTMLElement> | undefined,
  ): void {
    afterNextRender(() => (target() ?? this.list())?.nativeElement.focus(), {
      injector: this.injector,
    });
  }

  protected costLabel(row: WorktreeRow): string {
    return formatCostCell(row.knownCostUsd, row.hasUnknownTokens, 'unpriced');
  }

  protected costTitle(row: WorktreeRow): string | null {
    if (row.knownCostUsd === null) return 'No price for this worktree';
    return row.hasUnknownTokens
      ? 'Partial cost (known priced rows only)'
      : null;
  }
}
