import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  signal,
} from '@angular/core';
import type {
  SkillJudgeResult,
  SkillJudgeStageCategory,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahNumericCellDirective,
  PtahTableColumnDirective,
  PtahTableComponent,
  type PtahTableColumn,
} from '@ptah-extension/ui';

export interface SkillReviewSummaryCounts {
  readonly items: number;
  readonly covered: number;
  readonly build: number;
  readonly noSkill: number;
  readonly pool: number;
}

const STAGE_CATEGORY_LABELS: Record<SkillJudgeStageCategory, string> = {
  'not-configured': 'not configured',
  unavailable: 'unavailable',
  unreachable: 'unreachable',
  auth: 'auth',
  'queue-timed-out': 'queue timed out',
  'pre-dispatch-error': 'pre-dispatch error',
  'timed-out': 'timed out',
  'invalid-output': 'invalid output',
  'provider-error': 'provider error',
  'no-work': 'no work',
};

const STAGE_COLUMNS: readonly PtahTableColumn[] = [
  { id: 'stage', minWidth: 84 },
  { id: 'status', minWidth: 68 },
  { id: 'model', priority: 1, minWidth: 160 },
  { id: 'items', minWidth: 52 },
  { id: 'detail', minWidth: 124 },
];

let nextSummaryDetailsId = 0;

@Component({
  selector: 'ptah-skill-review-summary',
  standalone: true,
  imports: [
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahNumericCellDirective,
    PtahTableColumnDirective,
    PtahTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { 'data-testid': 'skill-review-summary' },
  templateUrl: './skill-review-summary.component.html',
  styles: `
    :host {
      display: block;
      min-inline-size: 0;
      container-type: inline-size;
    }

    .summary-stats {
      display: grid;
      grid-template-columns: repeat(5, minmax(0, 1fr));
      gap: var(--ptah-gap-label) var(--ptah-gap-controls);
    }

    .stage-detail {
      overflow-wrap: anywhere;
    }

    @container (width < 520px) {
      .summary-stats {
        grid-template-columns: repeat(3, minmax(0, 1fr));
      }
    }
  `,
})
export class SkillReviewSummaryComponent {
  public readonly counts = input.required<SkillReviewSummaryCounts>();
  public readonly judge = input<Pick<
    SkillJudgeResult,
    'method' | 'counts' | 'stages'
  > | null>(null);

  protected readonly detailsExpanded = signal(false);
  protected readonly detailsId = `skill-review-summary-details-${nextSummaryDetailsId++}`;
  protected readonly stageColumns = STAGE_COLUMNS;

  protected readonly stats = computed(() => {
    const { items, covered, build, noSkill, pool } = this.counts();
    return [
      { label: 'Stack items', value: items },
      { label: 'Covered', value: covered },
      ...(this.judge()
        ? [
            { label: 'To build', value: build },
            { label: 'No skill needed', value: noSkill },
          ]
        : []),
      { label: 'Skills found', value: pool },
    ];
  });

  protected readonly summary = computed(() => {
    const judge = this.judge();
    if (!judge) return 'Showing registry order.';
    if (judge.method === 'none') {
      return `AI review is unavailable. Showing registry order (${judge.counts.notJudged} not judged).`;
    }

    const { decision, normal, notJudged } = judge.counts;
    const items = (count: number) =>
      `${count} ${count === 1 ? 'item' : 'items'}.`;
    return [
      'Picked by AI.',
      `Decision model: ${items(decision)}`,
      `Normal model: ${items(normal)}`,
      ...(notJudged ? [`Not judged: ${items(notJudged)}`] : []),
    ].join(' ');
  });

  protected readonly stageDetails = computed(() =>
    (this.judge()?.stages ?? []).map((stage) => {
      const { pairUsed, pairAttempted, pairConfigured } = stage;
      const pair =
        stage.status === 'used' ? pairUsed : (pairAttempted ?? pairConfigured);
      const pairState =
        stage.status === 'used'
          ? 'used'
          : pairAttempted
            ? 'attempted'
            : 'configured';
      return {
        id: stage.stage,
        label: stage.stage === 'decision' ? 'Decision stage' : 'Normal stage',
        status: stage.status,
        statusTone:
          stage.status === 'used'
            ? ('ok' as const)
            : stage.status === 'failed'
              ? ('err' as const)
              : ('neutral' as const),
        category:
          stage.status !== 'used' && stage.category
            ? STAGE_CATEGORY_LABELS[stage.category]
            : null,
        pairText: pair
          ? `${pair.provider}, ${pair.model} (${pairState})`
          : null,
        items: stage.itemsJudged,
        detail: stage.status !== 'used' ? stage.detail : null,
      };
    }),
  );

  protected toggleDetails(): void {
    this.detailsExpanded.update((expanded) => !expanded);
  }
}
