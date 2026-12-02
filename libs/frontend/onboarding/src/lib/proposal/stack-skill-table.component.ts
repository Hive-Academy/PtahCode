import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  inject,
  Injector,
  input,
  output,
  TemplateRef,
  ViewEncapsulation,
} from '@angular/core';
import {
  PtahBadgeDirective,
  PtahCheckboxDirective,
  PtahDetailCellDirective,
  PtahDetailRowDirective,
  PtahTableMessageCellDirective,
  PtahNumericCellDirective,
  PtahRowExpanderComponent,
  PtahTableColumnDirective,
  PtahTableComponent,
  type PtahTableColumn,
} from '@ptah-extension/ui';
import { formatInstallCount } from './stack-coverage';
import {
  STACK_COVERAGE,
  STACK_VERDICTS,
  StackSkillRowDetailComponent,
  type StackSkillBuildReason,
  type StackSkillItemAction,
  type StackSkillProposalLink,
  type StackSkillScopedSearch,
  type StackSkillSearchRequest,
} from './stack-skill-row-detail.component';
import type { StackSkillRowView } from './stack-skill-table.adapters';

export interface StackSkillRowToggle extends StackSkillItemAction {
  readonly expanded: boolean;
}

export interface StackSkillTableMessage {
  readonly kind: 'loading' | 'error' | 'empty';
  readonly text: string;
}

const JUDGED_COLUMNS: readonly PtahTableColumn[] = [
  { id: 'item' },
  { id: 'verdict' },
  { id: 'skill' },
  { id: 'source', priority: 1, minWidth: 120 },
  { id: 'installs', priority: 2, minWidth: 72 },
  { id: 'coverage', priority: 3, minWidth: 96 },
  { id: 'expand' },
];

const UNJUDGED_COLUMNS: readonly PtahTableColumn[] = [
  { id: 'item' },
  { id: 'coverage' },
  { id: 'skills' },
  { id: 'expand' },
];

let nextTableId = 0;

@Component({
  selector: 'ptah-stack-skill-table',
  standalone: true,
  imports: [
    DecimalPipe,
    NgTemplateOutlet,
    PtahBadgeDirective,
    PtahCheckboxDirective,
    PtahDetailCellDirective,
    PtahDetailRowDirective,
    PtahTableMessageCellDirective,
    PtahNumericCellDirective,
    PtahRowExpanderComponent,
    PtahTableColumnDirective,
    PtahTableComponent,
    StackSkillRowDetailComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  encapsulation: ViewEncapsulation.None,
  host: { class: 'ptah-stack-skill-table' },
  templateUrl: './stack-skill-table.component.html',
  styles: `
    .ptah-stack-skill-table {
      display: block;
      min-inline-size: 0;
      container-type: inline-size;
      --ptah-focus-ring-color: var(--ptah-link);
    }

    /* ptah-table-reflow is the columns-mode wrapper in the current primitive. */
    .ptah-stack-skill-table > ptah-table > .ptah-table-reflow {
      max-block-size: min(60vh, 40rem);
      overflow: auto;
      scrollbar-gutter: stable;
      scroll-padding-block-start: 2.25rem;
    }

    .ptah-stack-skill-table
      > ptah-table
      > .ptah-table-reflow
      > .ptah-table-grid {
      table-layout: fixed;
      border-collapse: separate;
      border-spacing: 0;
      font-size: var(--ptah-text-hint-size);
    }

    .ptah-stack-skill-table
      > ptah-table
      > .ptah-table-reflow
      > .ptah-table-grid
      > thead
      > tr
      > th {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
      background: var(--surface-1);
      color: var(--ptah-section-description-color);
      font-size: var(--ptah-text-caption-size);
      font-weight: 500;
    }

    .ptah-stack-skill-table .stack-item-heading {
      inline-size: 22%;
    }
    .ptah-stack-skill-table .stack-verdict-cell {
      inline-size: 7.5rem;
    }
    .ptah-stack-skill-table .stack-source-heading {
      inline-size: 17%;
    }
    .ptah-stack-skill-table .stack-installs-heading {
      inline-size: 5rem;
    }
    .ptah-stack-skill-table .stack-coverage-heading {
      inline-size: 6.5rem;
    }
    .ptah-stack-skill-table .stack-expand-heading {
      inline-size: 2.5rem;
    }

    .ptah-stack-skill-table .stack-verdicts,
    .ptah-stack-skill-table .stack-skill-line {
      display: flex;
      align-items: center;
      gap: var(--ptah-gap-inline);
    }

    .ptah-stack-skill-table .stack-verdicts {
      flex-wrap: wrap;
    }

    .ptah-stack-skill-table .stack-skill-line {
      align-items: flex-start;
      min-inline-size: 0;
    }

    .ptah-stack-skill-table .stack-skill-line > input {
      flex: none;
    }

    .ptah-stack-skill-table .stack-skill-name {
      min-inline-size: 0;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }

    .ptah-stack-skill-table .stack-kind,
    .ptah-stack-skill-table .stack-wide-skill-meta {
      font-size: var(--ptah-text-caption-size);
    }

    .ptah-stack-skill-table .stack-inline-verdict {
      display: none;
    }

    .ptah-stack-skill-table td.stack-detail-cell {
      padding: var(--ptah-space-3) var(--ptah-space-4);
      background: var(--surface-2);
    }

    .ptah-stack-skill-table .stack-skeleton {
      display: block;
      inline-size: 70%;
      block-size: var(--ptah-space-3);
      border-radius: var(--ptah-radius-chip);
      background: var(--surface-2);
    }

    @container (width <= 640px) {
      .ptah-stack-skill-table .stack-item-heading {
        inline-size: 34%;
      }
      .ptah-stack-skill-table .stack-expand-heading {
        inline-size: 2rem;
      }
      .ptah-stack-skill-table .stack-skill-name {
        white-space: normal;
        overflow-wrap: anywhere;
        overflow: visible;
      }

      /* Keep the declared column and detail colspan aligned. Its content and
         inline space move into the stack item cell at this breakpoint. */
      .ptah-stack-skill-table .stack-verdict-cell {
        inline-size: 0;
        padding-inline: 0;
      }

      .ptah-stack-skill-table .stack-verdict-cell > *,
      .ptah-stack-skill-table .stack-wide-skill-meta {
        display: none;
      }

      .ptah-stack-skill-table .stack-inline-verdict {
        display: block;
      }
    }

    @media (prefers-reduced-motion: reduce) {
      .ptah-stack-skill-table ptah-table-row-expander svg {
        transition: none;
      }
    }
  `,
})
export class StackSkillTableComponent {
  public readonly mode = input.required<'judged' | 'unjudged'>();
  public readonly rows = input.required<readonly StackSkillRowView[]>();
  public readonly selectedCandidateIds = input<ReadonlySet<string>>(new Set());
  public readonly busy = input(false);
  public readonly openRowIds = input<ReadonlySet<string>>(new Set());
  public readonly pinnedItemId = input<string | null>(null);
  public readonly scopedSearchByItemId = input<
    ReadonlyMap<string, StackSkillScopedSearch>
  >(new Map());
  public readonly searchBusy = input(false);
  public readonly manualDraftBlockedReason = input<string | null>(null);
  public readonly buildReasonsByItemId = input<
    ReadonlyMap<string, readonly StackSkillBuildReason[]>
  >(new Map());
  public readonly proposalNames = input<ReadonlyMap<string, string>>(new Map());
  public readonly draftPreview = input<TemplateRef<{
    $implicit: StackSkillRowView;
  }> | null>(null);
  public readonly message = input<StackSkillTableMessage | null>(null);
  public readonly messageActions = input<TemplateRef<unknown> | null>(null);

  public readonly toggleSkill = output<string>();
  public readonly rowToggled = output<StackSkillRowToggle>();
  public readonly escapeRequested = output<StackSkillItemAction>();
  public readonly itemSearchRequested = output<StackSkillSearchRequest>();
  public readonly manualDraftRequested = output<StackSkillItemAction>();
  public readonly reSearchRequested = output<StackSkillSearchRequest>();
  public readonly proposalRequested = output<StackSkillProposalLink>();

  protected readonly stackColumns = computed(() =>
    this.mode() === 'judged' ? JUDGED_COLUMNS : UNJUDGED_COLUMNS,
  );
  protected readonly coverage = STACK_COVERAGE;
  protected readonly verdicts = STACK_VERDICTS;
  protected readonly shortInstalls = formatInstallCount;
  protected readonly skeletonRows = [0, 1, 2, 3, 4, 5];
  protected readonly instanceId = `skill-stack-${nextTableId++}`;
  private readonly injector = inject(Injector);

  protected detailId(itemId: string): string {
    return `${this.instanceId}-stack-detail-${encodeURIComponent(itemId)}`;
  }

  protected isOpen(itemId: string): boolean {
    return this.openRowIds().has(itemId) || this.pinnedItemId() === itemId;
  }

  protected toggleRow(
    itemId: string,
    expanded: boolean,
    expander: PtahRowExpanderComponent,
    host: HTMLElement,
  ): void {
    const open = this.isOpen(itemId);
    if (expanded === open) return;
    // The shared expander changes its model immediately. Restore the controlled
    // value until the host accepts the request, including dirty or busy drafts.
    expander.expanded.set(open);
    const opener = host.querySelector('button');
    if (opener) this.rowToggled.emit({ itemId, expanded, opener });
  }

  protected escape(
    event: Event,
    itemId: string,
    host: HTMLElement,
  ): void {
    if (event.target instanceof HTMLTextAreaElement) {
      event.stopPropagation();
      return;
    }
    if (event.defaultPrevented) return;
    const opener = host.querySelector('button');
    if (!opener) return;
    event.stopPropagation();
    this.escapeRequested.emit({ itemId, opener });
    afterNextRender(
      () => {
        if (!this.isOpen(itemId) && opener.isConnected) opener.focus();
      },
      { injector: this.injector },
    );
  }

  protected additionalSkills(row: StackSkillRowView): string {
    return row.candidates
      .filter(
        (candidate) =>
          candidate.outcome === 'chosen' &&
          candidate.candidateId !== row.primary?.candidateId,
      )
      .map((candidate) => candidate.name)
      .join(', ');
  }
}
