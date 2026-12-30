import {
  ChangeDetectionStrategy,
  Component,
  input,
  output,
} from '@angular/core';
import { CommonModule } from '@angular/common';
import {
  PtahButtonDirective,
  PtahBadgeDirective,
  PtahIconButtonDirective,
} from '@ptah-extension/ui';
import type { CorpusSuggestion } from '@ptah-extension/shared';

/**
 * CorpusSuggestionsComponent
 *
 * Presentational "Suggested boards" strip for the Memory tab's corpus panel.
 * Renders deterministic corpus proposals (from `corpus:suggest`) as one-click
 * cards. Purely dumb: inputs in, `create` / `dismiss` events out. The smart
 * host ({@link CorpusListComponent}) feeds each suggestion's `filter` straight
 * into `corpus:build` on create.
 *
 * Renders NOTHING when there are no suggestions and we are not loading — the
 * strip must never leave an empty shell behind the corpus header.
 *
 * No `[innerHTML]`: all suggestion fields (names, concepts, rationale) are
 * AI-adjacent and rendered via plain interpolation only.
 */
@Component({
  selector: 'ptah-corpus-suggestions',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [
    PtahIconButtonDirective,
    PtahButtonDirective,
    PtahBadgeDirective,
    CommonModule,
  ],
  template: `
    @if (loading()) {
      <section
        class="flex flex-col gap-2"
        aria-label="Loading suggested boards"
      >
        <h2 class="text-base font-semibold">Suggested boards</h2>
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          @for (n of skeletonCards; track n) {
            <div
              class="flex w-64 flex-col gap-2 surface-2 rounded-xl px-4 py-3"
            >
              <div class="skeleton h-3 w-32"></div>
              <div class="skeleton h-2 w-20"></div>
              <div class="skeleton h-6 w-full"></div>
            </div>
          }
        </div>
      </section>
    } @else if (suggestions().length > 0) {
      <section class="flex flex-col gap-2" aria-label="Suggested boards">
        <div class="flex flex-col gap-0.5">
          <h2 class="text-base font-semibold">Suggested boards</h2>
          <span class="text-xs text-base-content-muted">
            One-click boards clustered from your memories. Built from graph
            clusters.
          </span>
        </div>
        <div class="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          @for (suggestion of suggestions(); track suggestion.suggestedName) {
            <article
              class="group flex min-w-0 flex-col gap-2 rounded-xl border border-surface-border bg-surface-2 px-4 py-3 transition-colors duration-150 hover:bg-surface-3"
            >
              <div class="flex items-start justify-between gap-2">
                <div class="min-w-0 flex-1">
                  <p class="truncate text-sm font-medium">
                    {{ suggestion.suggestedName }}
                  </p>
                  <p class="text-xs text-base-content-muted">
                    {{ suggestion.memberCount }}
                    {{ suggestion.memberCount === 1 ? 'memory' : 'memories' }}
                  </p>
                </div>
                <button
                  type="button"
                  ptahIconButton
                  size="xs"
                  (click)="dismiss.emit(suggestion)"
                  [label]="'Dismiss suggestion ' + suggestion.suggestedName"
                >
                  ×
                </button>
              </div>

              @if (suggestion.topConcepts.length > 0) {
                <div class="flex flex-wrap gap-1">
                  @for (concept of suggestion.topConcepts; track concept) {
                    <span ptahBadge size="sm">
                      <span class="ptah-badge-text">{{ concept }}</span>
                    </span>
                  }
                </div>
              }

              <p class="text-xs text-base-content-muted">
                {{ suggestion.rationale }}
              </p>

              <button
                type="button"
                ptahButton
                variant="outline"
                size="xs"
                class="mt-1 self-start"
                [disabled]="busyNames().has(suggestion.suggestedName)"
                (click)="create.emit(suggestion)"
                [attr.aria-label]="'Create board ' + suggestion.suggestedName"
              >
                @if (busyNames().has(suggestion.suggestedName)) {
                  <span class="loading loading-spinner loading-xs"></span>
                }
                Create
              </button>
            </article>
          }
        </div>
      </section>
    }
  `,
})
export class CorpusSuggestionsComponent {
  public readonly suggestions = input<readonly CorpusSuggestion[]>([]);
  public readonly loading = input<boolean>(false);
  /** Boards with an action in flight; actions on different boards overlap. */
  public readonly busyNames = input<ReadonlySet<string>>(new Set());

  public readonly create = output<CorpusSuggestion>();
  public readonly dismiss = output<CorpusSuggestion>();

  protected readonly skeletonCards = [0, 1, 2] as const;
}
