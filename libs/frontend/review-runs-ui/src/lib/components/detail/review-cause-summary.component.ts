import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { ReviewLaneLimitState, ReviewRun } from '@ptah-extension/review-contracts';
import { PtahAlertComponent, PtahBadgeDirective, PtahCountdownComponent } from '@ptah-extension/ui';
import { Ban, CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, LucideAngularModule, Replace, ShieldAlert, ShieldOff, TimerOff } from 'lucide-angular';
import { causeLensCount, causePresentation, groupCauses, usageResetDetail } from './review-cause-presentation';

const ICONS: Record<string, typeof Gauge> = { Ban, CircleQuestionMark: CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, Replace, ShieldAlert, ShieldOff, TimerOff };

@Component({
  selector: 'ptah-review-cause-summary', standalone: true, imports: [PtahAlertComponent, PtahBadgeDirective, PtahCountdownComponent, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    @if (view(); as vm) {
      <section class="mt-4" data-testid="review-cause-summary">
        <div class="mb-2 flex items-center gap-2">
          <h3 class="text-ptah-section-title">Why lanes stopped</h3>
          @if (vm.count; as count) {
            @if (count.total > 0) { <span ptahBadge>{{ count.affected }} of {{ count.total }} lenses</span> }
          }
        </div>
        <ptah-alert [tone]="vm.tone">
          <!-- Neutral surface: soft tone badges stay readable on solid (non-glass) alert fills. -->
          <ul class="w-full space-y-2 rounded-[var(--ptah-card-radius)] bg-base-100 p-2 text-base-content">
            @for (row of vm.rows; track $index) {
              <li [attr.data-testid]="'review-cause-row-' + row.cause">
                <span ptahBadge [tone]="row.presentation.tone"><lucide-angular [img]="row.icon" class="size-4" aria-hidden="true" /><span class="ptah-badge-text">{{ row.presentation.label }}</span></span>
                <span class="ml-2 break-words font-mono">{{ row.lanes.join(', ') }}</span>
                @if (row.nowAtLimit.length) {
                  <span ptahBadge tone="warn" class="ml-2" data-testid="review-cause-now-at-limit" title="Current lane state, read now. It is not part of this run's record."><span class="ptah-badge-text">Now at limit{{ row.nowAtLimit.length < row.lanes.length ? ': ' + row.nowAtLimit.join(', ') : '' }}</span><span class="sr-only" data-testid="review-cause-now-at-limit-context">(current lane state, not part of this run's record)</span></span>
                }
                <p class="text-base-content">{{ row.detail }}@if (row.futureReset) { (in <ptah-countdown [deadline]="row.futureReset" format="compact" label="Time until limit reset" />) } @for (detail of row.details; track $index) { <span [title]="detail.title">{{ ' ' + detail.text }}</span> }</p>
              </li>
            }
            @for (note of vm.notes; track $index) {
              <li><span ptahBadge [tone]="note.tone"><lucide-angular [img]="note.iconImage" class="size-4" aria-hidden="true" /><span class="ptah-badge-text">{{ note.label }}</span></span> <span class="break-words font-mono">{{ note.lanes.join(', ') }}</span><p class="text-base-content">{{ note.detail }}</p></li>
            }
          </ul>
        </ptah-alert>
      </section>
    }
  `,
})
export class ReviewCauseSummaryComponent {
  readonly run = input.required<ReviewRun>();
  /** Current limit state per lane id (DS6 / F3); null while unknown, so no chip shows. */
  readonly liveLimits = input<ReadonlyMap<string, ReviewLaneLimitState> | null>(null);
  readonly view = computed(() => {
    const run = this.run(); const summary = groupCauses(run); const now = Date.now(); const limits = this.liveLimits();
    if (!summary.rows.length && !summary.notes.length) return null;
    return { count: causeLensCount(run), tone: run.status === 'failed' ? 'error' as const : 'warning' as const,
      rows: summary.rows.map(row => { const presentation = causePresentation(row.cause); return { ...row, presentation, icon: ICONS[presentation.icon], detail: row.cause === 'usage-limit' ? usageResetDetail(row.resetAt, now) : presentation.detail, futureReset: row.cause === 'usage-limit' && row.resetAt && Date.parse(row.resetAt) > now ? row.resetAt : null,
        nowAtLimit: row.cause === 'usage-limit' ? row.lanes.filter(lane => limits?.get(lane) === 'at-limit') : [] }; }),
      notes: summary.notes.map(note => ({ ...note, iconImage: ICONS[note.icon] })) };
  });
}
