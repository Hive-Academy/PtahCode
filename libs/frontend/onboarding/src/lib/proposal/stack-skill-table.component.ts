import { DecimalPipe, NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  DestroyRef,
  ElementRef,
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
  PtahIconButtonDirective,
  PtahTableMessageCellDirective,
  PtahNumericCellDirective,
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

/**
 * Space above a focused control beyond the sticky header itself, so the focus
 * ring (offset + width) is not clipped by the pinned header.
 */
const STICKY_HEADER_FOCUS_GAP_PX = 4;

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
    PtahIconButtonDirective,
    PtahTableMessageCellDirective,
    PtahNumericCellDirective,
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

    .ptah-stack-skill-table
      > ptah-table
      > .ptah-table-scrollport
      > .ptah-table-grid {
      table-layout: fixed;
      border-collapse: separate;
      border-spacing: 0;
      font-size: var(--ptah-text-hint-size);
    }

    /* Let the header use the page scroller when the table has no overflow
       wrapper. Keep it in flow while an inline draft is being edited. */
    .ptah-stack-skill-table
      > ptah-table
      > .ptah-table-scrollport:not(.overflow-x-auto)
      > .ptah-table-grid:not(:has(ptah-skill-draft-preview))
      > thead {
      position: sticky;
      inset-block-start: 0;
      z-index: 2;
    }

    .ptah-stack-skill-table
      > ptah-table
      > .ptah-table-scrollport
      > .ptah-table-grid
      > thead
      > tr
      > th {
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

    .ptah-stack-skill-table .stack-expand-cell {
      padding-inline: 0;
      text-align: center;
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
      .ptah-stack-skill-table .stack-coverage-heading {
        inline-size: 5.5rem;
      }
      .ptah-stack-skill-table .stack-item-name,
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
      .ptah-stack-skill-table .stack-expander svg {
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
  public readonly createdManualItemIds = input<ReadonlySet<string>>(new Set());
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
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly destroyRef = inject(DestroyRef);

  public constructor() {
    afterNextRender(() => this.reserveStickyHeaderClearance(), {
      injector: this.injector,
    });
  }

  /**
   * The header stays pinned while the page scroller moves, but the browser
   * only knows the scrollport: a reverse Tab or an Escape focus restore can
   * leave its target hidden under the header, because the target is already
   * inside the viewport. Reserve the measured header height (plus the focus
   * ring) as scroll padding on the nearest scrollport, and restore it on
   * destroy. This mirrors the selection rail's block-end padding.
   */
  private reserveStickyHeaderClearance(): void {
    const header = this.host.querySelector<HTMLElement>(
      'ptah-table > .ptah-table-scrollport > .ptah-table-grid > thead',
    );
    if (!header) return;
    let scroller = this.host.parentElement;
    while (
      scroller &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    ) {
      scroller = scroller.parentElement;
    }
    if (!scroller) return;
    const scrollport = scroller;
    const previous = scrollport.style.scrollPaddingBlockStart;
    const apply = (height: number): void => {
      scrollport.style.scrollPaddingBlockStart =
        height > 0 ? `${height + STICKY_HEADER_FOCUS_GAP_PX}px` : previous;
    };
    apply(header.getBoundingClientRect().height);
    const restore = (): void => {
      scrollport.style.scrollPaddingBlockStart = previous;
    };
    if (typeof ResizeObserver === 'undefined') {
      this.destroyRef.onDestroy(restore);
      return;
    }
    const observer = new ResizeObserver((entries) => {
      apply(entries[0]?.contentRect.height ?? header.offsetHeight);
    });
    observer.observe(header);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
      restore();
    });
  }

  protected detailId(itemId: string): string {
    return `${this.instanceId}-stack-detail-${encodeURIComponent(itemId)}`;
  }

  protected isOpen(itemId: string): boolean {
    return this.openRowIds().has(itemId) || this.pinnedItemId() === itemId;
  }

  protected escape(event: Event, itemId: string, host: HTMLElement): void {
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
