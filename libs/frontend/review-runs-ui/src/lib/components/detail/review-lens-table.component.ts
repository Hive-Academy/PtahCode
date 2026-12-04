import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { NgTemplateOutlet } from '@angular/common';
import type { ReviewFinding, ReviewRun } from '@ptah-extension/review-contracts';
import { PtahMeterComponent, PtahStatusComponent } from '@ptah-extension/ui';
import { Cpu, LucideAngularModule, Repeat, ShieldAlert, ShieldCheck, ShieldQuestionMark } from 'lucide-angular';
import { reviewStatusLabel } from '../review-runs-list.component';
import { laneLine } from '../review-stage-lane';
import { costDisplay, tokensDisplay } from '../review-usage-format';
import { lensDurationRows, lensStages } from './review-run-metrics';
import {
  compactTokensDisplay, familyPair, formatStageDuration, STAGE_STATUS, stageMeterTone, stageStatusNode,
} from './review-stage-visuals';
import { ReviewStageNotesComponent } from './review-stage-notes.component';
import { ReviewUsageFigureComponent } from './review-usage-figure.component';
import { ReviewInkDirective } from '../../review-ink.directive';

const FAMILY_LOOK = {
  cross: { icon: ShieldCheck, toneClass: 'text-state-done' },
  same: { icon: ShieldAlert, toneClass: 'text-state-need' },
  missing: { icon: ShieldQuestionMark, toneClass: 'text-base-content-muted' },
} as const;

/**
 * The Lenses dashboard. A wide container (56rem and up) shows a native table with column
 * and row headers; a narrow one shows one card per lens with repeated stat labels. Only one
 * presentation is displayed at a time (`display: none` also removes the other from the
 * accessibility tree). The host is the size container.
 */
let nextLensTableId = 0;

@Component({
  selector: 'ptah-review-lens-table',
  standalone: true,
  imports: [NgTemplateOutlet, PtahMeterComponent, PtahStatusComponent, LucideAngularModule, ReviewStageNotesComponent, ReviewUsageFigureComponent, ReviewInkDirective],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'surface-2 block min-w-0 overflow-hidden rounded-box' },
  styles: [`
    :host { container-type: inline-size; }
    .lens-table { display: none; }
    @container (min-width: 56rem) {
      .lens-table { display: table; }
      .lens-list { display: none; }
    }
  `],
  template: `
    <ng-template #node let-row>
      <span class="grid size-6 shrink-0 place-items-center rounded-full border border-current bg-[color-mix(in_srgb,currentColor_12%,transparent)]"
        [ptahReviewInk]="row.node.toneClass" aria-hidden="true">
        <lucide-angular [img]="row.node.icon" class="size-3.5 motion-reduce:animate-none" [class.animate-spin]="row.node.spin" />
      </span>
    </ng-template>
    <ng-template #status let-row>
      <ptah-status class="shrink-0 [&_.ptah-status-glyph]:!hidden" [status]="row.status" [label]="row.statusLabel" appearance="inline" size="sm" />
    </ng-template>
    <ng-template #findingsFigure let-row>
      @if (row.findings === null) {
        <span class="text-xl font-bold leading-none tabular-nums text-base-content-muted" data-testid="review-lens-findings-unknown"><span aria-hidden="true">—</span><span class="sr-only">Findings not loaded</span></span>
      } @else {
        <span class="text-xl font-bold leading-none tabular-nums" [class.text-base-content-muted]="!row.findings">{{ row.findings }}</span>
      }
    </ng-template>
    <ng-template #duration let-row>
      <span class="block font-semibold tabular-nums">
        @if (row.duration) { {{ row.duration }} } @else { <span aria-hidden="true">—</span><span class="sr-only">{{ row.running ? 'Still running' : 'Duration unknown' }}</span> }
      </span>
      @if (row.durationMs !== null && row.max) {
        <ptah-meter class="mt-1.5 block" aria-hidden="true" size="xs" [value]="row.durationMs" [max]="row.max" [label]="row.label + ' duration'"
          [tone]="row.tone" [hideLabel]="true" [showValue]="false" />
      } @else {
        <span class="mt-1.5 block h-1 rounded-full bg-base-300" aria-hidden="true"></span>
      }
    </ng-template>
    <ng-template #tokens let-row>
      <!-- review-stage-usage marks a lens that reported usage, as the stage cards do. -->
      <div [attr.data-testid]="row.hasUsage ? 'review-stage-usage' : null">
        <span class="block" data-testid="review-lens-tokens"><ptah-review-usage-figure [figure]="row.tokens" /></span>
        @if (row.runs > 1) {
          <span class="mt-0.5 inline-flex items-center gap-1 text-xs text-base-content-muted" data-testid="review-lens-runs"><lucide-angular [img]="repeatIcon" class="size-3" aria-hidden="true" />{{ row.runs }} runs</span>
        }
      </div>
    </ng-template>
    <ng-template #cost let-row>
      <span class="block" data-testid="review-lens-cost"><ptah-review-usage-figure [figure]="row.cost" /></span>
    </ng-template>
    <ng-template #identity let-row>
      <div class="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-xs">
        @if (row.lane; as line) {
          <p class="flex min-w-0 max-w-full items-center gap-1.5" data-testid="review-stage-lane">
            <lucide-angular [img]="cpuIcon" class="size-3.5 shrink-0 text-base-content-muted" aria-hidden="true" />
            <span class="min-w-0 break-all rounded-md bg-surface-3 px-1.5 py-0.5" [title]="line.title"><span class="font-mono">{{ line.lane }}</span> · @if (line.model) {<span class="font-mono">{{ line.model }}</span>} @else {lane default}</span>
          </p>
        }
        <p class="flex min-w-0 items-center gap-1.5 break-words" [ptahReviewInk]="row.familyLook.toneClass" data-testid="review-lens-family" [attr.data-family]="row.family.variant">
          <lucide-angular [img]="row.familyLook.icon" class="size-3.5 shrink-0" aria-hidden="true" />
          <span class="min-w-0 break-all" aria-hidden="true">{{ row.family.text }}@if (row.family.variant === 'same') { <span class="text-base-content-muted">· same family</span>}</span>
          <span class="sr-only">{{ row.family.srText }}</span>
        </p>
      </div>
      <ptah-review-stage-notes [stage]="row.lens" />
    </ng-template>

    <table class="lens-table w-full table-fixed border-collapse text-sm">
      <caption class="sr-only">Lens results</caption>
      <colgroup><col /><col class="w-24" /><col class="w-44" /><col class="w-28" /><col class="w-24" /></colgroup>
      <thead>
        <tr class="border-b border-base-300">
          <th scope="col" class="px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-base-content-muted">Lens</th>
          <th scope="col" class="px-4 py-2 text-right text-[11px] font-semibold uppercase tracking-wider text-base-content-muted">Findings</th>
          <th scope="col" class="px-4 py-2 text-left text-[11px] font-semibold uppercase tracking-wider text-base-content-muted">Duration</th>
          <th scope="col" class="px-4 py-2 text-right text-[11px] font-semibold uppercase tracking-wider text-base-content-muted">Tokens</th>
          <th scope="col" class="px-4 py-2 text-right text-[11px] font-semibold uppercase tracking-wider text-base-content-muted">Cost</th>
        </tr>
      </thead>
      @for (row of rows(); track $index) {
        <tbody class="border-b border-base-300 transition-colors last:border-b-0 hover:bg-surface-3">
          <tr class="align-top">
            <th scope="row" [id]="idPrefix + '-' + $index" class="px-4 pb-2 pt-3 text-left font-normal">
              <span class="flex min-w-0 items-center gap-2">
                <ng-container *ngTemplateOutlet="node; context: { $implicit: row }" />
                <span class="min-w-0 break-words font-semibold">{{ row.label }}</span>
                <ng-container *ngTemplateOutlet="status; context: { $implicit: row }" />
              </span>
            </th>
            <td class="px-4 pb-2 pt-3 text-right"><ng-container *ngTemplateOutlet="findingsFigure; context: { $implicit: row }" /></td>
            <td class="px-4 pb-2 pt-3"><ng-container *ngTemplateOutlet="duration; context: { $implicit: row }" /></td>
            <td class="px-4 pb-2 pt-3 text-right"><ng-container *ngTemplateOutlet="tokens; context: { $implicit: row }" /></td>
            <td class="px-4 pb-2 pt-3 text-right"><ng-container *ngTemplateOutlet="cost; context: { $implicit: row }" /></td>
          </tr>
          <tr>
            <td colspan="5" [attr.headers]="idPrefix + '-' + $index" class="pb-3 pl-12 pr-4"><ng-container *ngTemplateOutlet="identity; context: { $implicit: row }" /></td>
          </tr>
        </tbody>
      }
    </table>

    <ul class="lens-list divide-y divide-base-300">
      @for (row of rows(); track $index) {
        <li class="min-w-0 p-4">
          <div class="flex min-w-0 items-center gap-2">
            <ng-container *ngTemplateOutlet="node; context: { $implicit: row }" />
            <h4 class="min-w-0 flex-1 break-words text-sm font-semibold">{{ row.label }}</h4>
            <ng-container *ngTemplateOutlet="status; context: { $implicit: row }" />
          </div>
          <dl class="mt-3 grid grid-cols-2 gap-x-4 gap-y-3">
            <div class="min-w-0"><dt class="text-[11px] uppercase tracking-wider text-base-content-muted">Findings</dt><dd class="mt-1"><ng-container *ngTemplateOutlet="findingsFigure; context: { $implicit: row }" /></dd></div>
            <div class="min-w-0"><dt class="text-[11px] uppercase tracking-wider text-base-content-muted">Duration</dt><dd class="mt-1"><ng-container *ngTemplateOutlet="duration; context: { $implicit: row }" /></dd></div>
            <div class="min-w-0"><dt class="text-[11px] uppercase tracking-wider text-base-content-muted">Tokens</dt><dd class="mt-1"><ng-container *ngTemplateOutlet="tokens; context: { $implicit: row }" /></dd></div>
            <div class="min-w-0"><dt class="text-[11px] uppercase tracking-wider text-base-content-muted">Cost</dt><dd class="mt-1"><ng-container *ngTemplateOutlet="cost; context: { $implicit: row }" /></dd></div>
          </dl>
          <div class="mt-3"><ng-container *ngTemplateOutlet="identity; context: { $implicit: row }" /></div>
        </li>
      }
    </ul>
  `,
})
export class ReviewLensTableComponent {
  /** Unique per instance, so each notes cell can name its lens row header in `headers`. */
  protected readonly idPrefix = `ptah-review-lens-${nextLensTableId++}`;
  public readonly run = input.required<ReviewRun>();
  /** Findings of the run; null while they load or after a load error, so no lens shows a false 0. */
  public readonly findings = input<readonly ReviewFinding[] | null>([]);
  protected readonly cpuIcon = Cpu;
  protected readonly repeatIcon = Repeat;
  protected readonly rows = computed(() => {
    const run = this.run();
    const findings = this.findings();
    const verifier = run.stages.find(stage => stage.name === 'verification')?.family ?? null;
    const durations = lensDurationRows(run);
    return lensStages(run).map((lens, index) => {
      const { durationMs, max, running, label } = durations[index];
      const lane = laneLine(lens, false);
      const family = familyPair(lens.family, verifier);
      return {
        lens, label, running, durationMs, max,
        node: stageStatusNode(lens.status),
        status: STAGE_STATUS[lens.status],
        statusLabel: reviewStatusLabel(lens.status),
        tone: stageMeterTone(lens.status),
        findings: findings === null ? null : findings.filter(finding => finding.lens === lens.scope).length,
        duration: durationMs === null ? '' : formatStageDuration(durationMs),
        tokens: lens.usage ? compactTokensDisplay(lens.usage) : tokensDisplay(null),
        cost: costDisplay(lens.usage),
        hasUsage: !!lens.usage,
        runs: lens.usage?.runs ?? 0,
        lane: lane && { ...lane, title: lane.model ? `${lane.lane} · ${lane.model}` : `${lane.lane} · lane default` },
        family, familyLook: FAMILY_LOOK[family.variant],
      };
    });
  });
}
