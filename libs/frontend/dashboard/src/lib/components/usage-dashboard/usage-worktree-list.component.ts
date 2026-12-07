/** Collapsed worktree count of a repository card that expands into a paged, cost-sorted list. */
import { ChangeDetectionStrategy, Component, computed, input, signal } from '@angular/core';
import { ChevronLeft, ChevronRight, LucideAngularModule } from 'lucide-angular';
import { PtahButtonDirective } from '@ptah-extension/ui';
import { type WorktreeRow } from './usage-summary.view-model';
import { formatCompactTokens, formatCostCell, formatCount, formatTokenCount } from './usage-formatting';

/** Rows per page of the expanded list. */
export const WORKTREE_PAGE_SIZE = 10;

/** Unique per instance, so each card's expand button controls its own list. */
let nextListId = 0;

@Component({
  selector: 'ptah-usage-worktree-list',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="flex min-w-0 flex-col gap-ptah-label" data-testid="usage-worktrees">
      <button
        type="button"
        class="flex w-fit items-center gap-1 rounded-md text-xs text-base-content-muted hover:text-base-content focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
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
      </button>

      @if (expanded()) {
        <div [id]="listId" class="flex min-w-0 flex-col gap-ptah-label" data-testid="usage-worktrees-panel">
          @if (unavailableReason(); as reason) {
            <p class="text-xs text-base-content-muted" data-testid="usage-worktrees-unavailable">
              Worktree totals unavailable: {{ reason }}
            </p>
          }
          @if (capped()) {
            <p class="text-xs text-base-content-muted" data-testid="usage-worktrees-capped">{{ cappedNote() }}</p>
          }
          @if (rows().length > 0) {
            <ul class="flex list-none flex-col gap-ptah-label" aria-label="Worktrees" data-testid="usage-worktrees-list">
              @for (row of pageRows(); track row.key) {
                <li
                  class="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-ptah-controls rounded-md bg-base-content/10 px-2 py-1 text-xs"
                  data-testid="usage-worktree-row"
                >
                  <span class="truncate font-mono" [attr.title]="row.path">{{ row.label }}</span>
                  @if (row.tokens !== null) {
                    <span class="tabular-nums text-base-content-muted" [attr.title]="formatTokenCount(row.tokens)">{{ formatCompactTokens(row.tokens) }}</span>
                    <span class="font-semibold tabular-nums" [attr.title]="costTitle(row)" data-testid="usage-worktree-cost">
                      {{ costLabel(row) }}
                      @if (row.hasUnknownTokens && row.knownCostUsd !== null) {
                        <span class="sr-only"> (partial: some usage unpriced)</span>
                      }
                    </span>
                  }
                </li>
              }
            </ul>
            @if (pageCount() > 1) {
              <div class="flex items-center justify-between gap-ptah-controls">
                <p class="text-xs text-base-content-muted tabular-nums" data-testid="usage-worktrees-range">{{ rangeLabel() }}</p>
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    aria-label="Previous worktrees page"
                    [disabled]="currentPage() === 0"
                    (click)="goToPage(currentPage() - 1)"
                    data-testid="usage-worktrees-prev"
                  >
                    <lucide-angular [img]="prevIcon" class="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    ptahButton
                    variant="ghost"
                    size="xs"
                    aria-label="Next worktrees page"
                    [disabled]="currentPage() >= pageCount() - 1"
                    (click)="goToPage(currentPage() + 1)"
                    data-testid="usage-worktrees-next"
                  >
                    <lucide-angular [img]="chevronIcon" class="h-3.5 w-3.5" aria-hidden="true" />
                  </button>
                </div>
              </div>
            } @else {
              <p class="text-xs text-base-content-muted tabular-nums" data-testid="usage-worktrees-range">{{ rangeLabel() }}</p>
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
  /** Why per-worktree totals are missing; the rows are then paths only. */
  readonly unavailableReason = input<string | undefined>();

  protected readonly chevronIcon = ChevronRight;
  protected readonly prevIcon = ChevronLeft;
  protected readonly listId = `ptah-usage-worktrees-${nextListId++}`;
  protected readonly formatCompactTokens = formatCompactTokens;
  protected readonly formatTokenCount = formatTokenCount;

  /** Collapsed by default; kept across collapse, re-expand and refreshes. */
  readonly expanded = signal(false);
  /** Page the user chose; `currentPage` falls back to the first page when it no longer exists. */
  private readonly pageIndex = signal(0);

  readonly pageCount = computed(() => Math.max(1, Math.ceil(this.rows().length / WORKTREE_PAGE_SIZE)));

  readonly currentPage = computed(() => {
    const page = this.pageIndex();
    return page < this.pageCount() ? page : 0;
  });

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

  readonly cappedNote = computed(() => {
    const listed = formatCount(this.rows().length);
    const total = formatCount(this.count());
    const hasTotals = this.rows().some((row) => row.tokens !== null);
    return hasTotals
      ? `Only the top ${listed} of ${total} worktrees by cost are listed.`
      : `Only ${listed} of ${total} worktree paths are listed.`;
  });

  toggle(): void {
    this.expanded.update((open) => !open);
  }

  goToPage(page: number): void {
    this.pageIndex.set(Math.min(Math.max(page, 0), this.pageCount() - 1));
  }

  protected costLabel(row: WorktreeRow): string {
    return formatCostCell(row.knownCostUsd, row.hasUnknownTokens, 'unpriced');
  }

  protected costTitle(row: WorktreeRow): string | null {
    if (row.knownCostUsd === null) return 'No price for this worktree';
    return row.hasUnknownTokens ? 'Partial cost (known priced rows only)' : null;
  }
}
