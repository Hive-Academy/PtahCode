import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { StageRecord } from '@ptah-extension/review-contracts';
import { PtahBadgeDirective, PtahCountdownComponent } from '@ptah-extension/ui';
import { Ban, CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, LucideAngularModule, Replace, ShieldAlert, ShieldOff, TimerOff } from 'lucide-angular';
import { fallbackNotes, stageModelNote } from '../review-stage-lane';
import { causePresentation, truncateReviewDetail, usageResetDetail } from './review-cause-presentation';

const ICONS: Record<string, typeof Gauge> = {
  Ban, CircleQuestionMark: CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, ShieldAlert, TimerOff,
};

/**
 * The notes under a stage step or lens row: fallback notes, model substitution, stop cause
 * with its reset countdown, the skipped limit check, and the stage reason (cut, full text in `title`).
 */
@Component({
  selector: 'ptah-review-stage-notes',
  standalone: true,
  imports: [PtahBadgeDirective, PtahCountdownComponent, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  template: `
    @let vm = view();
    @if (vm.any) {
      <div class="mt-3 flex min-w-0 flex-col items-start gap-1.5 break-words text-xs">
        @for (note of vm.fallbacks; track $index) {
          <p class="border-l-2 border-state-need pl-2" data-testid="review-stage-fallback">{{ note }}</p>
        }
        @if (vm.model; as model) {
          <p><span ptahBadge appearance="soft" size="xs" [tone]="model.tone"><lucide-angular [img]="replaceIcon" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">{{ model.label }}</span></span> {{ model.detail }}</p>
        }
        @if (vm.cause; as cause) {
          <p><span ptahBadge appearance="soft" size="xs" [tone]="cause.tone"><lucide-angular [img]="cause.iconImage" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">{{ cause.label }}</span></span> {{ cause.detail }}@if (cause.futureReset; as resetAt) {&ngsp;(in <ptah-countdown [deadline]="resetAt" format="compact" label="Time until limit reset" />)}</p>
        }
        @if (vm.limitCheckSkipped) {
          <p><span ptahBadge appearance="soft" size="xs" tone="warn"><lucide-angular [img]="shieldOffIcon" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">Ran without a limit check</span></span></p>
        }
        @if (vm.reason; as reason) { <p class="text-base-content-muted" [title]="reason.title">{{ reason.text }}</p> }
      </div>
    }
  `,
})
export class ReviewStageNotesComponent {
  public readonly stage = input.required<StageRecord>();
  protected readonly replaceIcon = Replace;
  protected readonly shieldOffIcon = ShieldOff;
  protected readonly view = computed(() => {
    const stage = this.stage();
    const stop = stage.stop?.cause;
    const presentation = stop ? causePresentation(stop) : null;
    const exposeReason = stage.name === 'lenses' || stage.name === 'lens-attempt';
    const showReason = !stage.stop || stop === 'other' || stop === 'lane-failed' || stop === 'output-invalid';
    const reason = exposeReason && showReason ? stage.error : stage.error && !stage.stop && !exposeReason ? 'Review stage failed' : null;
    const resetAt = stop === 'usage-limit' ? stage.stop?.resetAt : null;
    const now = Date.now();
    const fallbacks = fallbackNotes(stage);
    const model = stageModelNote(stage);
    const cause = presentation && {
      ...presentation,
      iconImage: ICONS[presentation.icon],
      detail: stop === 'usage-limit' ? usageResetDetail(resetAt, now) : presentation.detail,
      futureReset: resetAt && Date.parse(resetAt) > now ? resetAt : null,
    };
    const limitCheckSkipped = !!stage.stop?.limitCheckSkipped;
    const truncated = reason ? truncateReviewDetail(reason) : null;
    return {
      fallbacks, model, cause, limitCheckSkipped, reason: truncated,
      any: fallbacks.length > 0 || !!model || !!cause || limitCheckSkipped || !!truncated,
    };
  });
}
