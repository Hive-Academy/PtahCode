import { NgTemplateOutlet } from '@angular/common';
import {
  ChangeDetectionStrategy,
  Component,
  computed,
  input,
  output,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahCheckboxDirective,
  PtahIconButtonDirective,
  PtahNumericCellDirective,
  PtahTableColumnDirective,
  PtahTableComponent,
  type PtahTableColumn,
} from '@ptah-extension/ui';
import { ExternalLink, LucideAngularModule } from 'lucide-angular';
import { formatInstallCount } from './stack-coverage';
import {
  safeSkillUrl,
  type SkillCandidateView,
} from './stack-skill-table.adapters';

export type SkillCandidateColumn =
  | 'select'
  | 'skill'
  | 'source'
  | 'installs'
  | 'outcome'
  | 'reason'
  | 'covers'
  | 'link';

const COLUMNS = {
  select: { id: 'select', label: 'Select', minWidth: 40 },
  skill: { id: 'skill', label: 'Skill', minWidth: 136 },
  source: { id: 'source', label: 'Source', priority: 1, minWidth: 112 },
  installs: { id: 'installs', label: 'Installs', priority: 2, minWidth: 72 },
  outcome: { id: 'outcome', label: 'Outcome', minWidth: 88 },
  reason: { id: 'reason', label: 'Reason', priority: 4, minWidth: 136 },
  covers: { id: 'covers', label: 'Covers', priority: 3, minWidth: 112 },
  link: { id: 'link', label: 'Registry page', minWidth: 40 },
} as const satisfies Record<
  SkillCandidateColumn,
  PtahTableColumn & { label: string }
>;

const OUTCOME_LABELS: Record<SkillCandidateView['outcome'], string> = {
  chosen: 'Chosen',
  rejected: 'Rejected',
  manual: 'Manual search',
  recommended: 'Recommended',
  none: 'No verdict',
  'not-judged': 'Not judged',
};

const EXACT_INSTALLS = new Intl.NumberFormat('en-US');
let nextTableId = 0;

@Component({
  selector: 'ptah-skill-candidate-table',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PtahBadgeDirective,
    PtahCheckboxDirective,
    PtahIconButtonDirective,
    PtahNumericCellDirective,
    PtahTableColumnDirective,
    PtahTableComponent,
    LucideAngularModule,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './skill-candidate-table.component.html',
  styles: `
    thead th[data-column='select'],
    thead th[data-column='link'] {
      inline-size: 2.5rem;
    }

    thead th[data-column='source'] {
      inline-size: 16%;
    }

    thead th[data-column='installs'] {
      inline-size: 4.5rem;
    }

    thead th[data-column='outcome'] {
      inline-size: 5.5rem;
    }

    thead th[data-column='covers'] {
      inline-size: 20%;
    }

    thead tr:has(> th[data-column='reason']:not([hidden])) > th[data-column='skill'] {
      inline-size: 30%;
    }

    td[data-column='select'],
    td[data-column='link'] {
      padding-inline: 0;
      text-align: center;
    }

    .candidate-name {
      min-inline-size: 0;
      overflow-wrap: anywhere;
    }

    .candidate-source {
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .candidate-description,
    .candidate-meta,
    .candidate-detail {
      overflow-wrap: anywhere;
    }
  `,
})
export class SkillCandidateTableComponent {
  public readonly entries = input.required<readonly SkillCandidateView[]>();
  public readonly columns = input.required<readonly SkillCandidateColumn[]>();
  public readonly label = input.required<string>();
  public readonly selectedKeys = input<ReadonlySet<string>>(new Set());
  public readonly busy = input(false);
  public readonly highlightItem = input<string | null>(null);
  public readonly toggleSkill = output<string>();

  protected readonly tableId = `skill-candidate-table-${nextTableId++}`;
  protected readonly tableColumns = computed(() =>
    this.columns().map((id) => COLUMNS[id]),
  );
  protected readonly columnIds = computed(() => new Set(this.columns()));
  protected readonly externalLink = ExternalLink;
  protected readonly rows = computed(() =>
    this.entries().map((entry) => ({
      ...entry,
      url: safeSkillUrl(entry.url),
      id: `${this.tableId}-${encodeURIComponent(entry.candidateId)}`,
      sourceLabel: entry.repo || 'Unknown source',
      outcomeLabel: OUTCOME_LABELS[entry.outcome],
      shortInstalls:
        entry.installs === null ? '–' : formatInstallCount(entry.installs),
      exactInstalls:
        entry.installs === null
          ? 'Installs unknown'
          : `${EXACT_INSTALLS.format(entry.installs)} installs`,
    })),
  );
}
