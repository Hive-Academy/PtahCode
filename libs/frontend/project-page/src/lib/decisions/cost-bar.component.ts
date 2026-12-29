import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
} from '@angular/core';

const SEGMENTS = [1, 2, 3, 4, 5] as const;

/**
 * One cost as a five-step bar with its words. The bar is a picture of the
 * score; the score ("2 of 5"), the word "estimate" and the plain text carry
 * the meaning, so the bar is hidden from screen readers. A "later" bar is
 * hatched, so now and later differ by pattern, not by colour.
 */
@Component({
  selector: 'ptah-cost-bar',
  standalone: true,
  changeDetection: ChangeDetectionStrategy.OnPush,
  styleUrl: './cost-bar.component.css',
  template: `
    <div
      class="np-meta flex items-baseline justify-between gap-2 text-base-content-muted"
    >
      <span>{{ heading() }} (estimate)</span>
      @if (steps(); as n) {
        <b class="whitespace-nowrap text-base-content">{{ n }} of 5</b>
      }
    </div>
    @if (steps(); as n) {
      <div class="mt-1 flex gap-0.5" aria-hidden="true">
        @for (seg of segments; track seg) {
          <i
            class="seg block h-2 flex-1 rounded-sm border border-base-content/40"
            [class.bg-primary]="seg <= n"
            [class.border-primary]="seg <= n"
            [class.hatched]="later() && seg <= n"
          ></i>
        }
      </div>
    }
    <p class="np-meta m-0 mt-1 text-base-content-muted">{{ text() }}</p>
  `,
})
export class CostBarComponent {
  /** "Cost now" or "Cost later". */
  public readonly heading = input.required<string>();
  /** Relative cost 1 (low) to 5 (high), an estimate. Without it only the text shows. */
  public readonly score = input<number | undefined>(undefined);
  /** The plain words for this cost. */
  public readonly text = input.required<string>();
  /** Hatch the filled steps. */
  public readonly later = input(false);

  protected readonly segments = SEGMENTS;
  protected readonly steps = computed(() => {
    const score = this.score();
    return score === undefined || !Number.isFinite(score)
      ? null
      : Math.min(5, Math.max(1, Math.round(score)));
  });
}
