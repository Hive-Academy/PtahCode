import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import type { StageRecord } from '@ptah-extension/review-contracts';
import { NgTemplateOutlet } from '@angular/common';
import { PtahBadgeDirective, PtahCountdownComponent, PtahStatusComponent, type PtahStatus } from '@ptah-extension/ui';
import { Ban, CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, LucideAngularModule, Replace, ShieldAlert, ShieldOff, TimerOff } from 'lucide-angular';
import { reviewStatusLabel } from '../review-runs-list.component';
import { fallbackNotes, laneLine, stageModelNote } from '../review-stage-lane';
import { costDisplay, tokensDisplay } from '../review-usage-format';
import { causePresentation, truncateReviewDetail, usageResetDetail } from './review-cause-presentation';

const STATUS: Record<StageRecord['status'], PtahStatus> = {
  queued: 'queued', running: 'running', succeeded: 'completed', partial: 'needs-review',
  failed: 'failed', superseded: 'warning', skipped: 'pending', interrupted: 'warning',
};
const ICONS: Record<string, typeof Gauge> = {
  Ban, CircleQuestionMark: CircleHelp, CircleX, FileWarning, FileX, Gauge, Hourglass, KeyRound, ShieldAlert, TimerOff,
};

function stageLabel(stage: StageRecord): string {
  if (stage.name === 'lenses' && stage.scope) return stage.scope;
  if (stage.name === 'lens-attempt' && stage.scope) return `Earlier lens try (${stage.scope})`;
  return {
    discovery: 'Discovery', context: 'Context', checks: 'Checks', triage: 'Triage', lenses: 'Lenses',
    'lens-attempt': 'Earlier lens try', verification: 'Verification', identity: 'Identity', publication: 'Publication',
  }[stage.name];
}

@Component({
  selector: 'ptah-review-stage-card',
  standalone: true,
  imports: [NgTemplateOutlet, PtahBadgeDirective, PtahCountdownComponent, PtahStatusComponent, LucideAngularModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'surface-2 block h-full min-w-0 break-words rounded-box px-3 py-2' },
  template: `
    <ng-template #usageFigure let-figure>
      <span [attr.title]="figure.partial ? figure.srText : null"><span [attr.aria-hidden]="figure.text === figure.srText ? null : 'true'">{{ figure.text }}</span>@if (figure.text !== figure.srText) {<span class="sr-only">{{ figure.srText }}</span>}</span>
    </ng-template>
    @let vm = view();
    <h4 class="text-sm font-semibold">{{ vm.label }}</h4>
    <p class="text-xs text-base-content-muted"><ptah-status [status]="vm.status" [label]="vm.statusLabel" appearance="inline" size="sm" />{{ vm.duration }}</p>
    @if (vm.usage; as usage) {
      <p class="text-xs text-base-content-muted" data-testid="review-stage-usage">
        <ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: usage.tokens }" />&ngsp;<span class="whitespace-nowrap">·&nbsp;<ng-container *ngTemplateOutlet="usageFigure; context: { $implicit: usage.cost }" /></span>@if (usage.runs > 1) {&ngsp;<span class="whitespace-nowrap">·&nbsp;{{ usage.runs }} runs</span>}
      </p>
    }
    @if (vm.lane; as line) {
      <p class="text-xs text-base-content-muted" data-testid="review-stage-lane"><span class="break-all font-mono">{{ line.lane }}</span> · @if (line.model) {<span class="break-all font-mono">{{ line.model }}</span>} @else {lane default}@if (line.family) { · family {{ line.family }}}</p>
    }
    @if (verifierFamily() !== undefined) {
      <p class="text-xs text-base-content-muted">Family: {{ stage().family ?? 'Unavailable' }} · Verifier family: {{ verifierFamily() ?? 'Unavailable' }}</p>
    } @else if (!vm.lane && stage().family) {
      <p class="text-xs text-base-content-muted" data-testid="review-stage-family">Family: {{ stage().family }}</p>
    }
    <ng-content />
    @for (note of vm.fallbacks; track $index) {
      <p class="mt-1 border-l-2 border-state-need pl-2 text-xs" data-testid="review-stage-fallback">{{ note }}</p>
    }
    @if (vm.model; as model) {
      <p class="mt-1 text-xs"><span ptahBadge appearance="soft" size="xs" [tone]="model.tone"><lucide-angular [img]="replaceIcon" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">{{ model.label }}</span></span> {{ model.detail }}</p>
    }
    @if (vm.cause; as cause) {
      <p class="mt-1 text-xs"><span ptahBadge appearance="soft" size="xs" [tone]="cause.tone"><lucide-angular [img]="cause.iconImage" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">{{ cause.label }}</span></span> {{ cause.detail }}@if (cause.futureReset; as resetAt) {&ngsp;(in <ptah-countdown [deadline]="resetAt" format="compact" label="Time until limit reset" />)}</p>
    }
    @if (stage().stop?.limitCheckSkipped) {
      <p class="mt-1 text-xs"><span ptahBadge appearance="soft" size="xs" tone="warn"><lucide-angular [img]="shieldOffIcon" class="size-3" aria-hidden="true" /><span class="ptah-badge-text">Ran without a limit check</span></span></p>
    }
    @if (vm.reason; as reason) { <p class="text-xs" [title]="reason.title">{{ reason.text }}</p> }
  `,
})
export class ReviewStageCardComponent {
  public readonly stage = input.required<StageRecord>();
  public readonly verifierFamily = input<string | null>();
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
    return {
      label: stageLabel(stage),
      status: STATUS[stage.status],
      statusLabel: reviewStatusLabel(stage.status),
      duration: stage.durationMs === null ? '' : ` · ${formatStageDuration(stage.durationMs)}`,
      usage: stage.usage ? { tokens: tokensDisplay(stage.usage), cost: costDisplay(stage.usage), runs: stage.usage.runs } : null,
      lane: laneLine(stage, stage.name === 'triage' || stage.name === 'verification'),
      fallbacks: fallbackNotes(stage),
      model: stageModelNote(stage),
      cause: presentation && {
        ...presentation,
        iconImage: ICONS[presentation.icon],
        detail: stop === 'usage-limit' ? usageResetDetail(resetAt, now) : presentation.detail,
        futureReset: resetAt && Date.parse(resetAt) > now ? resetAt : null,
      },
      reason: reason ? truncateReviewDetail(reason) : null,
    };
  });
}

/** Seconds below one minute, then minutes and seconds (900000 ms -> "15m", 182000 ms -> "3m 2s"). */
export function formatStageDuration(ms: number): string {
  const total = Math.round(ms / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60); const seconds = total % 60;
  return seconds ? `${minutes}m ${seconds}s` : `${minutes}m`;
}
