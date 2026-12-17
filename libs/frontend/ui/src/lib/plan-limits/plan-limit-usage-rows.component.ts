import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { LimitsDensity } from '@ptah-extension/shared';
import { Info, LucideAngularModule } from 'lucide-angular';
import type {
  PlanLimitSpendRow,
  PlanLimitUsageOnlyVm,
} from './plan-limit-card.types';

/** One spend period with its token meta line already composed (§1.3). */
interface SpendRowView {
  readonly row: PlanLimitSpendRow;
  /** "In 5.9k", "Out 8.3k", … — each part stays on one line. */
  readonly metaParts: readonly string[];
  /** The same parts joined; the dense row's tooltip. */
  readonly meta: string;
}

/**
 * The body of a usage-only card (design-spec §1.2, §1.3): the reason sentence,
 * then each remaining usage figure and each API-key spend period as a row in
 * the same two-column geometry as a limit row, so a usage-only card and a
 * limit card put their content at the same offsets.
 *
 * The 6-column spend table it replaces needed about 300 px and clipped in both
 * the 238 px rail and the 288 px Analytics card (§1.3); the column headers
 * become the words of each row's meta line, so no figure is added or dropped.
 * Dense renders line 1 of every row and moves the meta line into its tooltip
 * (§8).
 */
@Component({
  selector: 'ptah-plan-limit-usage-rows',
  standalone: true,
  imports: [LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  styles: `
    .plan-limit-usage {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: var(--ptah-space-3, 0.75rem);
    }
    .plan-limit-usage--dense {
      gap: var(--ptah-space-2, 0.5rem);
    }
    .plan-limit-usage-list {
      display: flex;
      min-width: 0;
      flex-direction: column;
      gap: var(--ptah-space-3, 0.75rem);
      margin: 0;
    }
    .plan-limit-usage--dense .plan-limit-usage-list {
      gap: var(--ptah-space-2, 0.5rem);
    }
    .plan-limit-usage-row {
      display: grid;
      min-width: 0;
      grid-template-columns: 6rem minmax(0, 1fr);
      column-gap: var(--ptah-gap-inline, 0.5rem);
      row-gap: var(--ptah-space-1, 0.25rem);
      align-items: baseline;
    }
    .plan-limit-usage--dense .plan-limit-usage-row {
      grid-template-columns: 4.75rem minmax(0, 1fr);
      column-gap: var(--ptah-gap-label, 0.25rem);
    }
    .plan-limit-usage-row dd {
      min-width: 0;
      margin: 0;
    }
    .plan-limit-usage-caption {
      grid-column: 2;
      overflow-wrap: anywhere;
    }
    .plan-limit-part {
      white-space: nowrap;
    }
  `,
  template: `
    @let u = usage();
    <div
      class="plan-limit-usage"
      [class.plan-limit-usage--dense]="dense()"
      [attr.data-density]="density()"
      data-testid="plan-limit-usage-only"
    >
      <p class="flex min-w-0 items-start gap-1 text-xs font-normal text-base-content-muted">
        <lucide-angular [img]="InfoIcon" class="mt-0.5 size-3 shrink-0" aria-hidden="true" />
        <span
          class="min-w-0 break-words"
          [class.line-clamp-2]="!dense() && reasonClamped()"
          [class.line-clamp-3]="dense() && reasonClamped()"
          [attr.title]="u.reason"
          data-testid="plan-limit-usage-reason"
          >{{ u.reason }}</span
        >
      </p>

      @if (u.cells.length > 0) {
        <dl class="plan-limit-usage-list">
          @for (cell of u.cells; track cell.key) {
            <div class="plan-limit-usage-row" [attr.data-cell]="cell.key">
              <dt
                class="break-words text-xs font-normal text-base-content-muted"
                [attr.title]="cell.label"
                >{{ cell.label }}</dt
              >
              <dd
                class="text-xs font-semibold tabular-nums"
                [class.text-base-content-muted]="cell.muted"
                data-testid="plan-limit-usage-value"
                >{{ cell.value }}</dd
              >
              @if (cell.caption && !dense()) {
                <dd
                  class="plan-limit-usage-caption text-xs font-normal text-base-content-muted"
                  >{{ cell.caption }}</dd
                >
              }
            </div>
          }
        </dl>
      }

      @if (spendRows().length > 0) {
        <div
          role="group"
          [attr.aria-label]="spendLabel()"
          data-testid="plan-limit-spend"
        >
          <dl class="plan-limit-usage-list">
            @for (entry of spendRows(); track entry.row.key) {
              <div
                role="group"
                class="plan-limit-usage-row"
                [attr.data-period]="entry.row.key"
                [attr.title]="dense() ? entry.meta : null"
              >
                <dt class="break-words text-xs font-normal text-base-content-muted">{{
                  entry.row.label
                }}</dt>
                <dd
                  class="text-xs font-semibold tabular-nums"
                  [class.text-base-content-muted]="entry.row.costMuted"
                  [attr.title]="entry.row.costTitle"
                  data-testid="plan-limit-spend-cost"
                  >@if (entry.row.lowerBound) {<span aria-hidden="true">≥ </span
                  ><span class="sr-only">at least </span>}{{ entry.row.cost }}</dd
                >
                @if (!dense()) {
                  <dd
                    class="plan-limit-usage-caption text-xs font-normal tabular-nums text-base-content-muted"
                    data-testid="plan-limit-spend-meta"
                    >@for (part of entry.metaParts; track $index) {@if (!$first) {<span> · </span>}<span class="plan-limit-part">{{ part }}</span>}</dd
                  >
                }
              </div>
            }
          </dl>
        </div>
      }

      @if (u.spendNote && !dense()) {
        <p
          class="text-xs font-normal text-base-content-muted"
          data-testid="plan-limit-spend-note"
          >{{ u.spendNote }}</p
        >
      }
    </div>
  `,
})
export class PlanLimitUsageRowsComponent {
  readonly usage = input.required<PlanLimitUsageOnlyVm>();
  /** The card's provider or owner name; names the spend group (§1.3). */
  readonly cardTitle = input.required<string>();
  readonly density = input<LimitsDensity>('comfortable');
  /**
   * `false` when the card's own notice paragraph is suppressed because it
   * repeats this reason (finding 2, code-logic-review.md): the reason line is
   * then the only copy left, so it must show in full, not clamped.
   */
  readonly reasonClamped = input(true);

  protected readonly InfoIcon = Info;
  protected readonly dense = computed(() => this.density() === 'dense');

  /** Replaces the removed `<caption class="sr-only">` of the spend table. */
  protected readonly spendLabel = computed(
    () => `${this.cardTitle()} API-key spend by period`,
  );

  protected readonly spendRows = computed<readonly SpendRowView[]>(() =>
    (this.usage().spendRows ?? []).map((row) => {
      const metaParts = [
        `In ${row.inputTokens}`,
        `Out ${row.outputTokens}`,
        `Cache read ${row.cacheReadTokens}`,
        `Cache write ${row.cacheWriteTokens}`,
      ];
      return { row, metaParts, meta: metaParts.join(' · ') };
    }),
  );
}
