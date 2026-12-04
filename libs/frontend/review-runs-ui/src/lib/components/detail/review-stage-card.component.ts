import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { StageRecord } from '@ptah-extension/review-contracts';
import { PtahStatusComponent } from '@ptah-extension/ui';
import { CircleDollarSign, Coins, Cpu, LucideAngularModule, Repeat, Timer } from 'lucide-angular';
import { reviewStatusLabel } from '../review-runs-list.component';
import { laneLine } from '../review-stage-lane';
import { costDisplay } from '../review-usage-format';
import { compactTokensDisplay, formatStageDuration, STAGE_STATUS, stageLabel, stageStatusNode } from './review-stage-visuals';
import { ReviewStageNotesComponent } from './review-stage-notes.component';
import { ReviewUsageFigureComponent } from './review-usage-figure.component';
import { ReviewInkDirective } from '../../review-ink.directive';

/**
 * One step of the Stages pipeline stepper: a status node, the stage name and status word,
 * the duration as a large figure, a usage row, the lane chip and the notes stack. Steps draw
 * no connector: the grid wraps at any width, and CSS cannot tell which step ends a row.
 */
@Component({
  selector: 'ptah-review-stage-card',
  standalone: true,
  imports: [PtahStatusComponent, LucideAngularModule, ReviewStageNotesComponent, ReviewUsageFigureComponent, ReviewInkDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block h-full min-w-0 break-words' },
  template: `
    @let vm = view();
    <div class="flex items-center" aria-hidden="true">
      <span class="grid size-7 shrink-0 place-items-center rounded-full border border-current bg-[color-mix(in_srgb,currentColor_12%,transparent)]"
        [ptahReviewInk]="vm.node.toneClass" data-stage-node>
        <lucide-angular [img]="vm.node.icon" class="size-4 motion-reduce:animate-none" [class.animate-spin]="vm.node.spin" />
      </span>    </div>
    <div class="pr-4">
      <div class="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
        <h4 class="min-w-0 break-words text-sm font-semibold">{{ vm.label }}</h4>
        <ptah-status class="[&_.ptah-status-glyph]:!hidden" [status]="vm.status" [label]="vm.statusLabel" appearance="inline" size="sm" />
      </div>
      @if (vm.duration) {
        <p class="mt-1 flex items-center gap-1.5 text-lg font-semibold leading-tight tabular-nums">
          <lucide-angular [img]="timerIcon" class="size-4 shrink-0 text-base-content-muted" aria-hidden="true" />{{ vm.duration }}
        </p>
      }
      @if (vm.usage; as usage) {
        <p class="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm" data-testid="review-stage-usage">
          <span class="inline-flex items-center gap-1.5"><lucide-angular [img]="coinsIcon" class="size-3.5 shrink-0 text-base-content-muted" aria-hidden="true" /><ptah-review-usage-figure [figure]="usage.tokens" /></span>
          <span class="inline-flex items-center gap-1.5"><lucide-angular [img]="costIcon" class="size-3.5 shrink-0 text-base-content-muted" aria-hidden="true" /><ptah-review-usage-figure [figure]="usage.cost" /></span>
          @if (usage.runs > 1) {
            <span class="inline-flex items-center gap-1.5"><lucide-angular [img]="repeatIcon" class="size-3.5 shrink-0 text-base-content-muted" aria-hidden="true" /><span><span class="font-semibold tabular-nums">{{ usage.runs }}</span> runs</span></span>
          }
        </p>
      }
      @if (vm.lane; as line) {
        <p class="mt-3 flex min-w-0 flex-wrap items-center gap-1.5 text-xs" data-testid="review-stage-lane">
          <lucide-angular [img]="cpuIcon" class="size-3.5 shrink-0 text-base-content-muted" aria-hidden="true" />
          <span class="min-w-0 max-w-full break-all rounded-md bg-surface-3 px-1.5 py-0.5" [title]="line.title"><span class="font-mono">{{ line.lane }}</span> · @if (line.model) {<span class="font-mono">{{ line.model }}</span>} @else {lane default}</span>
          @if (line.family) { <span class="min-w-0 max-w-full break-all text-base-content-muted">family {{ line.family }}</span> }
        </p>
      } @else if (stage().family) {
        <p class="mt-3 flex flex-wrap items-baseline gap-x-1.5 text-xs" data-testid="review-stage-family">
          <span class="text-[11px] uppercase tracking-wider text-base-content-muted">Family</span><span class="min-w-0 max-w-full break-all font-mono">{{ stage().family }}</span>
        </p>
      }
      <ptah-review-stage-notes [stage]="stage()" />
    </div>
  `,
})
export class ReviewStageCardComponent {
  public readonly stage = input.required<StageRecord>();
  protected readonly timerIcon = Timer;
  protected readonly coinsIcon = Coins;
  protected readonly costIcon = CircleDollarSign;
  protected readonly repeatIcon = Repeat;
  protected readonly cpuIcon = Cpu;
  protected readonly view = computed(() => {
    const stage = this.stage();
    const lane = laneLine(stage, stage.name === 'triage' || stage.name === 'verification');
    return {
      label: stageLabel(stage),
      node: stageStatusNode(stage.status),
      status: STAGE_STATUS[stage.status],
      statusLabel: reviewStatusLabel(stage.status),
      duration: stage.durationMs === null ? '' : formatStageDuration(stage.durationMs),
      usage: stage.usage ? { tokens: compactTokensDisplay(stage.usage), cost: costDisplay(stage.usage), runs: stage.usage.runs } : null,
      lane: lane && { ...lane, title: lane.model ? `${lane.lane} · ${lane.model}` : `${lane.lane} · lane default` },
    };
  });
}
