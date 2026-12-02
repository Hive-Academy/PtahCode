import { NgTemplateOutlet } from '@angular/common';
import {
  afterNextRender,
  ChangeDetectionStrategy,
  Component,
  computed,
  ElementRef,
  inject,
  Injector,
  input,
  output,
  TemplateRef,
} from '@angular/core';
import type {
  SkillBuildProposal,
  SkillJudgeItem,
  WizardGenerateSkillDraftParams,
} from '@ptah-extension/shared';
import {
  PtahBadgeDirective,
  PtahButtonDirective,
  PtahDetailCellDirective,
  PtahDetailRowDirective,
  PtahRowExpanderComponent,
  PtahTableColumnDirective,
  PtahTableComponent,
  type PtahTableColumn,
} from '@ptah-extension/ui';
export interface SkillBuildPreviewRequest {
  readonly params: WizardGenerateSkillDraftParams;
  readonly opener: HTMLButtonElement;
}

export interface SkillBuildRowToggle {
  readonly proposalId: string;
  readonly expanded: boolean;
  readonly opener: HTMLButtonElement;
}

export interface SkillBuildEscapeRequest {
  readonly proposalId: string;
  readonly opener: HTMLButtonElement;
}

const BUILD_COLUMNS: readonly PtahTableColumn[] = [
  { id: 'skill' },
  { id: 'items' },
  { id: 'status', priority: 1 },
  { id: 'actions' },
];

let nextTableId = 0;

@Component({
  selector: 'ptah-skill-build-table',
  standalone: true,
  imports: [
    NgTemplateOutlet,
    PtahBadgeDirective,
    PtahButtonDirective,
    PtahDetailCellDirective,
    PtahDetailRowDirective,
    PtahRowExpanderComponent,
    PtahTableColumnDirective,
    PtahTableComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block min-w-0' },
  templateUrl: './skill-build-table.component.html',
  styles: `
    :host {
      --ptah-focus-ring-color: var(--ptah-link);
    }

    th,
    td {
      overflow-wrap: anywhere;
    }

    .build-caption {
      font-size: var(--ptah-text-caption-size);
    }

    .build-actions {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: flex-end;
      gap: var(--ptah-gap-inline);
    }

    .build-detail {
      padding: var(--ptah-space-3) var(--ptah-space-4);
      background: var(--surface-2);
    }

    .build-detail-body {
      display: grid;
      gap: var(--ptah-gap-heading);
    }
  `,
})
export class SkillBuildTableComponent {
  public readonly proposals = input.required<readonly SkillBuildProposal[]>();
  public readonly items = input.required<readonly SkillJudgeItem[]>();
  public readonly runId = input.required<string>();
  public readonly createdPaths = input<ReadonlyMap<string, string>>(new Map());
  public readonly disabledReason = input<string | null>(null);
  public readonly openRowIds = input<ReadonlySet<string>>(new Set());
  public readonly openDraftProposalId = input<string | null>(null);
  public readonly draftPreview = input<TemplateRef<{
    $implicit: SkillBuildProposal;
  }> | null>(null);

  public readonly previewRequested = output<SkillBuildPreviewRequest>();
  public readonly rowToggled = output<SkillBuildRowToggle>();
  public readonly escapeRequested = output<SkillBuildEscapeRequest>();

  protected readonly buildColumns = BUILD_COLUMNS;
  protected readonly buildRows = computed(() =>
    this.proposals().map((proposal) => {
      const ids = new Set(proposal.itemIds);
      const items = this.items().filter(({ itemId }) => ids.has(itemId));
      return {
        proposal,
        items: items.map(({ itemId, item, outcomes }) => ({
          itemId,
          item,
          reasons: outcomes.filter(
            (outcome) =>
              outcome.verdict === 'build' &&
              outcome.proposalId === proposal.proposalId,
          ),
        })),
        hasLinkedInstall: items.some(({ outcomes }) =>
          outcomes.some(({ verdict }) => verdict === 'install'),
        ),
        searchFailed: items.some(
          ({ registry }) => registry === 'search-failed',
        ),
        registrySearchCompleted:
          items.length > 0 &&
          items.every(
            ({ registry }) => registry === 'matched' || registry === 'no-match',
          ),
      };
    }),
  );
  private readonly instanceId = `skill-build-${nextTableId++}`;
  private readonly injector = inject(Injector);
  private readonly host = inject(ElementRef<HTMLElement>).nativeElement;

  /** Focus the expander of a proposal shown by the current filter. */
  public focusProposal(proposalId: string): boolean {
    const opener = this.host.ownerDocument
      .getElementById(this.detailId(proposalId) + '-expander')
      ?.querySelector('button');
    if (!opener) return false;
    opener.focus();
    return true;
  }

  protected detailId(proposalId: string): string {
    return `${this.instanceId}-detail-${encodeURIComponent(proposalId)}`;
  }

  protected isOpen(proposalId: string): boolean {
    return (
      this.openRowIds().has(proposalId) ||
      this.openDraftProposalId() === proposalId
    );
  }

  protected requestPreview(
    row: ReturnType<typeof this.buildRows>[number],
    opener: HTMLButtonElement,
  ): void {
    const { proposalId, name: proposalName } = row.proposal;
    if (
      !this.runId() ||
      this.disabledReason() ||
      this.createdPaths().has(proposalId)
    )
      return;
    this.previewRequested.emit({
      params: {
        runId: this.runId(),
        proposalId,
        proposalName,
        items: row.items.map(({ itemId, item, reasons }) => ({
          itemId,
          name: item.name,
          kind: item.kind,
          evidence: item.evidence,
          buildReasons: reasons.map(({ reason }) => reason),
        })),
      },
      opener,
    });
  }

  protected toggleRow(
    proposalId: string,
    expanded: boolean,
    expander: PtahRowExpanderComponent,
    host: HTMLElement,
  ): void {
    const open = this.isOpen(proposalId);
    if (expanded === open) return;
    expander.expanded.set(open);
    const opener = host.querySelector('button');
    if (opener) this.rowToggled.emit({ proposalId, expanded, opener });
  }

  protected escape(event: Event, proposalId: string, host: HTMLElement): void {
    if (event.target instanceof HTMLTextAreaElement) {
      event.stopPropagation();
      return;
    }
    if (event.defaultPrevented) return;
    const opener = host.querySelector('button');
    if (!opener) return;
    event.stopPropagation();
    this.escapeRequested.emit({ proposalId, opener });
    afterNextRender(
      () => {
        if (!this.isOpen(proposalId) && opener.isConnected) opener.focus();
      },
      { injector: this.injector },
    );
  }
}
