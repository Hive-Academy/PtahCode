import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import { GitBranch, Link2, LucideAngularModule } from 'lucide-angular';
import type { TaskChildRollup } from '@ptah-extension/shared';
import {
  PtahButtonDirective,
  PtahRingComponent,
  formatAbsolute,
  formatRelative,
} from '@ptah-extension/ui';

/**
 * The card's "updated" age in compact form (`17m`, `3d`, `2mo`), with a
 * `<time datetime>` for machines. It has one place on every card: the header
 * row, right-aligned before the warning icon and status menu, so it never
 * takes a row of its own and never competes with the footer for width. Render
 * it only when {@link hasUpdatedAge} holds.
 *
 * The compact glyph alone does not say what it measures, so the host's
 * accessible name is the full sentence (`Updated 3d ago`) and its title adds
 * the absolute time. The visible glyph is hidden from assistive tech so the
 * age is not read twice.
 *
 * Raised above the card title's `::after` overlay (`relative z-10`) so the
 * title tooltip is reachable.
 *
 * The clock is read when `updated` changes, not on a timer: a board holds
 * hundreds of cards, and a per-card ticking clock is a cost that grows with
 * the board. `updated` is a carrier date, so an age that is a few minutes
 * stale while the board stays open says nothing wrong at this precision.
 */
@Component({
  selector: 'ptah-task-card-updated',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class:
      'relative z-10 inline-flex shrink-0 items-center whitespace-nowrap text-[11px] leading-none tabular-nums text-base-content-muted',
    'data-testid': 'task-card-stat-updated',
    role: 'note',
    '[attr.aria-label]': 'label()',
    '[title]': 'title()',
  },
  template: `
    <time aria-hidden="true" [attr.datetime]="updated()">{{ compact() }}</time>
  `,
})
export class TaskCardUpdatedComponent {
  public readonly updated = input<string | null>(null);

  /** `3d ago`, `just now`, `in 5m`: the full relative text. */
  private readonly relative = computed(() =>
    formatRelative(this.updated() ?? '', Date.now()),
  );

  protected readonly compact = computed(() => compactAge(this.relative()));
  protected readonly label = computed(() => `Updated ${this.relative()}`);
  protected readonly title = computed(() => {
    const absolute = formatAbsolute(this.updated() ?? '');
    return absolute ? `${this.label()} (${absolute})` : this.label();
  });
}

/**
 * The header's compact age: `3d ago` -> `3d`, `just now` -> `now`. A future
 * date (`in 5m`, a clock skew) keeps its `in`, so it never reads as the past.
 */
export function compactAge(relative: string): string {
  if (relative === 'just now') return 'now';
  return relative.endsWith(' ago')
    ? relative.slice(0, -' ago'.length)
    : relative;
}

/**
 * The card's stats strip: the numbers a card already holds, drawn as small
 * charts and counts. It renders only the cells that have data, and the card
 * renders the strip only when at least one count does (see
 * {@link hasTaskCardStats}), so a card with nothing to count gains no row of
 * zeros. The updated age is not part of the strip: it lives in the card header.
 *
 * The cells with a hover title (dependencies and related) are raised
 * above the card title's `::after` overlay (`relative z-10`, as the card body
 * raises its controls), so their tooltips are reachable. Everywhere else a
 * click still lands on the overlay and opens the card.
 *
 * Every cell states its value in words. The ring is decorative (`bare`,
 * `aria-hidden`): the rollup button's accessible name is the full sentence,
 * and the visible `1 / 3` is the same number. Colour is never the only cue.
 */
@Component({
  selector: 'ptah-task-card-stats',
  standalone: true,
  imports: [LucideAngularModule, PtahButtonDirective, PtahRingComponent],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div
      class="flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] leading-tight text-base-content"
      data-testid="task-card-stats"
    >
      <!-- Child rollup (FR-B3.3): completed over total, and a CONTROL —
           clicking it narrows the board to this task's sub-tasks through the
           shared childrenOf facet. It is a btn, not a badge: btn-xs is 24px
           (SC 2.5.8), .btn gives it a pointer cursor and a resting border,
           and its colours are the audited base-content/base-100 pair. -->
      @if (rollup(); as r) {
        <button
          type="button"
          ptahButton
          size="xs"
          class="gap-1 pl-0.5 tabular-nums"
          [attr.tabindex]="tabIndex()"
          [title]="rollupActionTitle()"
          data-testid="task-card-rollup"
          (click)="$event.stopPropagation(); filterChildren.emit()"
        >
          <!-- The track is base-content at 50%: the ring's default track
               (surface-border-strong) is about 1.4:1 on the card, and 28%
               measured 2.36:1 dark and 1.79:1 light. 50% is the light-theme
               figure for 3:1 non-text contrast (SC 1.4.11); dark needs 36%,
               so one value clears both. -->
          <ptah-ring
            class="[--ptah-ring-track:color-mix(in_oklch,currentColor_50%,transparent)]"
            size="inline"
            tone="ok"
            [bare]="true"
            [value]="r.done"
            [max]="r.total"
            label="Sub-tasks done"
            data-testid="task-card-rollup-ring"
          />
          <!-- "1 / 3" is not an accessible name. The visible glyph stays
               compact; the full sentence is what assistive tech reads, and it
               states what activating the control DOES. -->
          <span class="sr-only">{{ rollupActionTitle() }}</span>
          <span aria-hidden="true" data-testid="task-card-rollup-glyph"
            >{{ r.done }} / {{ r.total }}</span
          >
          <span class="font-normal" aria-hidden="true">sub-tasks</span>
        </button>
      }
      @if (dependsOn().length > 0) {
        <span
          class="relative z-10 inline-flex items-center gap-1"
          data-testid="task-card-stat-deps"
          [title]="'Depends on: ' + dependsOn().join(', ')"
        >
          <lucide-angular
            [img]="GitBranchIcon"
            class="h-3 w-3 shrink-0 text-base-content-muted"
            aria-hidden="true"
          />
          <span class="text-base-content-muted"
            ><span
              class="text-[12px] font-semibold tabular-nums text-base-content"
              >{{ dependsOn().length }}</span
            >
            {{ dependsOn().length === 1 ? 'dependency' : 'dependencies' }}</span
          >
        </span>
      }
      @if (relatesTo().length > 0) {
        <span
          class="relative z-10 inline-flex items-center gap-1"
          data-testid="task-card-stat-related"
          [title]="'Related: ' + relatesTo().join(', ')"
        >
          <lucide-angular
            [img]="Link2Icon"
            class="h-3 w-3 shrink-0 text-base-content-muted"
            aria-hidden="true"
          />
          <span class="text-base-content-muted"
            ><span
              class="text-[12px] font-semibold tabular-nums text-base-content"
              >{{ relatesTo().length }}</span
            >
            related</span
          >
        </span>
      }
    </div>
  `,
})
export class TaskCardStatsComponent {
  public readonly rollup = input<TaskChildRollup | null>(null);
  /** The rollup's full sentence: counts and what activating it does. */
  public readonly rollupActionTitle = input('');
  public readonly dependsOn = input<readonly string[]>([]);
  public readonly relatesTo = input<readonly string[]>([]);
  /** The card's roving tab index, applied to the rollup control. */
  public readonly tabIndex = input(-1);

  /** The rollup control was activated. The card adds its own task id. */
  public readonly filterChildren = output<void>();

  protected readonly GitBranchIcon = GitBranch;
  protected readonly Link2Icon = Link2;
}

/** Whether a task has a count for {@link TaskCardStatsComponent} to show. */
export function hasTaskCardStats(stats: {
  readonly rollup: TaskChildRollup | null;
  readonly dependsOn: readonly string[];
  readonly relatesTo: readonly string[];
}): boolean {
  return (
    stats.rollup !== null ||
    stats.dependsOn.length > 0 ||
    stats.relatesTo.length > 0
  );
}

/** Whether `updated` parses to an age {@link TaskCardUpdatedComponent} can show. */
export function hasUpdatedAge(updated: string | null | undefined): boolean {
  return !!updated && formatRelative(updated, Date.now()) !== '';
}
