import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterRenderEffect,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  input,
  output,
  TemplateRef,
  viewChild,
} from '@angular/core';
import type { SkillJudgeOutcome } from '@ptah-extension/shared';
import { PtahButtonDirective } from '@ptah-extension/ui';
import {
  SkillCandidateTableComponent,
  type SkillCandidateColumn,
} from './skill-candidate-table.component';
import type {
  SkillCandidateView,
  StackSkillRowView,
} from './stack-skill-table.adapters';

export interface StackSkillItemAction {
  readonly itemId: string;
  readonly opener: HTMLButtonElement;
}

export interface StackSkillSearchRequest extends StackSkillItemAction {
  readonly query: string;
}

export interface StackSkillProposalLink {
  readonly proposalId: string;
  readonly opener: HTMLButtonElement;
}

export interface StackSkillScopedSearch {
  readonly query: string;
  readonly results: readonly SkillCandidateView[];
  readonly searching: boolean;
  readonly error: string | null;
}

export type StackSkillBuildReason = Extract<
  SkillJudgeOutcome,
  { verdict: 'build' }
>;

export interface StackSkillHiddenFacts {
  readonly source: boolean;
  readonly installs: boolean;
  readonly coverage: boolean;
}

export const STACK_VERDICTS = {
  install: { label: 'Install', tone: 'ok' },
  build: { label: 'Build', tone: 'info' },
  'no-skill': { label: 'No skill needed', tone: 'neutral' },
  'not-judged': { label: 'Not judged', tone: 'warn' },
} as const satisfies Record<
  StackSkillRowView['verdicts'][number],
  { label: string; tone: string }
>;

export const STACK_COVERAGE = {
  covered: { label: 'Covered', tone: 'ok' },
  available: { label: 'Available', tone: 'warn' },
  unmatched: { label: 'Unmatched', tone: 'neutral' },
  'search-failed': { label: 'Search failed', tone: 'err' },
  build: { label: 'Build', tone: 'info' },
  'not-needed': { label: 'Not needed', tone: 'neutral' },
} as const satisfies Record<
  StackSkillRowView['coverage'],
  { label: string; tone: string }
>;

const CANDIDATE_COLUMNS: readonly SkillCandidateColumn[] = [
  'select',
  'skill',
  'source',
  'installs',
  'outcome',
  'reason',
  'link',
];

const SEARCH_COLUMNS: readonly SkillCandidateColumn[] = [
  'select',
  'skill',
  'source',
  'installs',
  'link',
];

@Component({
  selector: 'ptah-stack-skill-row-detail',
  standalone: true,
  imports: [
    DecimalPipe,
    NgTemplateOutlet,
    PtahButtonDirective,
    SkillCandidateTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './stack-skill-row-detail.component.html',
  styles: `
    .detail {
      display: grid;
      gap: var(--ptah-gap-heading);
      overflow-wrap: anywhere;
    }

    .detail-narrow {
      gap: var(--ptah-gap-controls);
    }

    .rationale {
      max-inline-size: 72ch;
    }

    .detail-actions {
      display: flex;
      flex-wrap: wrap;
      gap: var(--ptah-gap-controls);
    }
  `,
})
export class StackSkillRowDetailComponent {
  public readonly row = input.required<StackSkillRowView>();
  public readonly mode = input.required<'judged' | 'unjudged'>();
  public readonly narrow = input(false);
  public readonly hiddenFacts = input<StackSkillHiddenFacts>({
    source: false,
    installs: false,
    coverage: false,
  });
  public readonly selectedCandidateIds = input<ReadonlySet<string>>(new Set());
  public readonly busy = input(false);
  public readonly scopedSearch = input<StackSkillScopedSearch | null>(null);
  public readonly searchBusy = input(false);
  public readonly manualSkillCreated = input(false);
  public readonly manualDraftBlockedReason = input<string | null>(null);
  public readonly buildReasons = input<readonly StackSkillBuildReason[]>([]);
  public readonly proposalNames = input<ReadonlyMap<string, string>>(new Map());
  public readonly draftPreview = input<TemplateRef<{
    $implicit: StackSkillRowView;
  }> | null>(null);

  public readonly toggleSkill = output<string>();
  public readonly itemSearchRequested = output<StackSkillSearchRequest>();
  public readonly reSearchRequested = output<StackSkillSearchRequest>();
  public readonly manualDraftRequested = output<StackSkillItemAction>();
  public readonly proposalRequested = output<StackSkillProposalLink>();

  protected readonly candidateColumns = CANDIDATE_COLUMNS;
  protected readonly searchColumns = SEARCH_COLUMNS;
  protected readonly verdicts = STACK_VERDICTS;
  protected readonly coverage = STACK_COVERAGE;
  private readonly resultsHeading =
    viewChild<ElementRef<HTMLHeadingElement>>('resultsHeading');

  private readonly scopedSearching = computed(
    () => this.scopedSearch()?.searching ?? false,
  );

  public constructor() {
    afterRenderEffect(() => {
      if (this.scopedSearching()) {
        this.resultsHeading()?.nativeElement.focus();
      }
    });
  }

  protected search(opener: HTMLButtonElement): void {
    const { itemId, name } = this.row();
    const request = { itemId, query: name, opener };
    if (this.scopedSearch()) {
      this.reSearchRequested.emit(request);
    } else {
      this.itemSearchRequested.emit(request);
    }
  }
}
