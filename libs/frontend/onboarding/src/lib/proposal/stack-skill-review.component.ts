import {
  afterRenderEffect,
  afterNextRender,
  ChangeDetectionStrategy,
  DestroyRef,
  Component,
  computed,
  inject,
  Injector,
  linkedSignal,
  input,
  output,
  signal,
  viewChild,
  ElementRef,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import { NgTemplateOutlet } from '@angular/common';
import type {
  ProjectGuidance,
  SkillRecommendation,
  SkillShEntry,
  StackSummaryItem,
  WizardGenerateSkillDraftParams,
} from '@ptah-extension/shared';
import {
  PtahAlertComponent,
  PtahBadgeDirective,
  PtahSelectDirective,
  PtahSkeletonComponent,
  PtahButtonDirective,
  PtahFieldComponent,
  PtahInputDirective,
  PtahStatePanelComponent,
} from '@ptah-extension/ui';

import {
  SkillBuildTableComponent,
  type SkillBuildPreviewRequest,
} from './skill-build-table.component';
import {
  SkillCandidateTableComponent,
  type SkillCandidateColumn,
} from './skill-candidate-table.component';
import { SkillDraftPreviewComponent } from './skill-draft-preview.component';
import { SkillReviewSummaryComponent } from './skill-review-summary.component';
import { SkillSelectionRailComponent } from './skill-selection-rail.component';
import {
  SkillVerdictFilterComponent,
  type SkillVerdictFilterValue,
} from './skill-verdict-filter.component';
import {
  buildStackCoverage,
  canonicalCandidateId,
  compareSkillsByInstallsDesc,
  splitStackEvidence,
} from './stack-coverage';
import {
  toJudgedRowViews,
  toRecommendationCandidateViews,
  toRegistryCandidateView,
  toUnjudgedRowViews,
  type SkillCandidateView,
} from './stack-skill-table.adapters';
import {
  StackSkillTableComponent,
  type StackSkillTableMessage,
} from './stack-skill-table.component';
import type {
  StackSkillBuildReason,
  StackSkillItemAction,
  StackSkillProposalLink,
  StackSkillScopedSearch,
  StackSkillSearchRequest,
} from './stack-skill-row-detail.component';
import type {
  DraftTransitionResult,
  OpenSkillDraft,
  SkillDraftSubmittedSnapshot,
  StackSkillStore,
} from './stack-skill.store';

export interface SkillDraftPreviewAction {
  readonly params: WizardGenerateSkillDraftParams;
  readonly revision: number;
  readonly previewRequestSeq: number;
}

export interface SkillDraftCreateAction {
  readonly revision: number;
  readonly submitted: SkillDraftSubmittedSnapshot;
}

const SEARCH_COLUMNS = [
  'select',
  'skill',
  'source',
  'installs',
  'link',
] as const satisfies readonly SkillCandidateColumn[];
const RECOMMENDATION_COLUMNS = [
  'select',
  'skill',
  'source',
  'installs',
  'covers',
  'link',
] as const satisfies readonly SkillCandidateColumn[];
const RESIDUAL_COLUMNS = [
  'select',
  'skill',
  'source',
  'installs',
  'outcome',
  'reason',
  'link',
] as const satisfies readonly SkillCandidateColumn[];

@Component({
  selector: 'ptah-stack-skill-review',
  standalone: true,
  imports: [
    FormsModule,
    NgTemplateOutlet,
    SkillBuildTableComponent,
    SkillCandidateTableComponent,
    SkillDraftPreviewComponent,
    SkillReviewSummaryComponent,
    SkillSelectionRailComponent,
    SkillVerdictFilterComponent,
    StackSkillTableComponent,
    PtahAlertComponent,
    PtahBadgeDirective,
    PtahSelectDirective,
    PtahSkeletonComponent,
    PtahButtonDirective,
    PtahFieldComponent,
    PtahInputDirective,
    PtahStatePanelComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './stack-skill-review.component.html',
  styleUrl: './stack-skill-review.component.css',
})
export class StackSkillReviewComponent {
  public readonly store = input<StackSkillStore | null>(null);
  public readonly runId = input('');
  public readonly draftPreviewRequested = output<SkillDraftPreviewAction>();
  public readonly draftCreateRequested = output<SkillDraftCreateAction>();
  public readonly itemSearchRequested = output<{
    itemId: string;
    query: string;
  }>();
  public readonly recommendations = input.required<SkillRecommendation[]>();
  public readonly searchResults = input.required<SkillShEntry[]>();
  public readonly retainedSearchResults = input<SkillShEntry[]>([]);
  public readonly guidanceFacts = input.required<ProjectGuidance[]>();
  public readonly ownerDecisionPrompt = input('');
  public readonly decisionRequired = input(false);
  public readonly ownerDecision = input<'match' | 'raise' | null>(null);
  public readonly ownerDecisionError = input(false);
  public readonly guidanceNote = input('');
  public readonly busy = input(false);
  public readonly showOwnerDecision = input(true);
  public readonly ownerDecisionChange = output<'match' | 'raise'>();
  public readonly selectedIds = input.required<ReadonlySet<string>>();
  public readonly loading = input(false);
  public readonly searching = input(false);
  public readonly error = input<string | null>(null);
  public readonly loadError = input(false);
  public readonly backOnLoadError = input(false);
  public readonly searchError = input<string | null>(null);
  public readonly selectionToggled = output<string>();
  public readonly searchRequested = output<string>();
  public readonly searchCleared = output<void>();
  public readonly query = input.required<string>();
  public readonly queryChange = output<string>();
  public readonly continueRequested = output<void>();
  public readonly skip = output<void>();
  public readonly back = output<void>();
  public readonly recommendationIds = computed(
    () => new Set(this.recommendations().map(({ skill }) => this.key(skill))),
  );
  public readonly stackLoading = input(false);
  public readonly detectedItems = input<StackSummaryItem[]>([]);
  public readonly unmatchedItems = input<StackSummaryItem[]>([]);
  public readonly searchFailures = input<{ item: string; reason: string }[]>(
    [],
  );
  public readonly summarySource = input<
    'structured' | 'legacy' | 'none' | null
  >(null);
  public readonly warning = input<string | null>(null);
  public readonly selectionReset = input(false);
  public readonly selectionResetDismissed = output<void>();
  public readonly previewing = input(false);
  public readonly previewScriptCount = input<number | null>(null);
  public readonly headingLevel = input<1 | 2>(2);
  public readonly retryRequested = output<void>();
  protected readonly judgedMode = computed(
    () => this.store()?.judgedMode() ?? false,
  );
  protected readonly judgeItemsById = computed(
    () =>
      new Map(
        this.store()
          ?.judge()
          ?.items.map((item) => [item.itemId, item]),
      ),
  );
  protected readonly draftDisabledReason = computed(
    () =>
      this.store()?.draftBlockedReason() ??
      (this.store()?.openDraft()?.busy
        ? 'Wait for skill creation to finish.'
        : null),
  );
  protected readonly lastBlankCreatedPath = computed(() => {
    let path: string | null = null;
    for (const [key, value] of this.store()?.createdPathsByKey() ?? []) {
      if (key.startsWith('manual-blank:')) path = value;
    }
    return path;
  });
  private readonly host =
    inject<ElementRef<HTMLElement>>(ElementRef).nativeElement;
  private readonly injector = inject(Injector);
  private readonly discardDialog =
    viewChild<ElementRef<HTMLDialogElement>>('discardDialog');
  private readonly title = viewChild<ElementRef<HTMLElement>>('reviewTitle');
  private draftOpener: HTMLButtonElement | null = null;
  private closingFromExpander = false;
  private previewParams: WizardGenerateSkillDraftParams | null = null;
  private discardAction: (() => void) | null = null;
  private focusedDraft: Pick<OpenSkillDraft, 'key' | 'mode'> | null = null;
  private readonly activeItemState = signal<string | null>(null);
  protected readonly activeItem = computed(() =>
    this.detectedItems().some(
      (item) => item.kind + ':' + item.name === this.activeItemState(),
    )
      ? this.activeItemState()
      : null,
  );
  protected readonly activeItemName = computed(
    () =>
      this.detectedItems().find(
        (item) => item.kind + ':' + item.name === this.activeItem(),
      )?.name ?? null,
  );
  private readonly submittedQueryState = signal('');
  protected readonly submittedQuery = this.submittedQueryState.asReadonly();
  private readonly searchInput =
    viewChild<ElementRef<HTMLInputElement>>('searchInput');
  protected readonly recommendationSkeletons = [1, 2, 3, 4, 5, 6];
  protected readonly searchColumns = SEARCH_COLUMNS;
  protected readonly recommendationColumns = RECOMMENDATION_COLUMNS;
  protected readonly residualColumns = RESIDUAL_COLUMNS;
  protected readonly stackOpenIds = signal<ReadonlySet<string>>(new Set());
  protected readonly buildOpenIds = signal<ReadonlySet<string>>(new Set());
  private readonly itemSelect =
    viewChild<ElementRef<HTMLSelectElement>>('itemSelect');
  private readonly resultsHeading =
    viewChild<ElementRef<HTMLElement>>('resultsHeading');
  private readonly buildTable = viewChild(SkillBuildTableComponent);
  private readonly selectionRail = viewChild('selectionRail', {
    read: ElementRef<HTMLElement>,
  });
  private readonly destroyRef = inject(DestroyRef);
  private readonly itemQueries = linkedSignal<ReadonlyMap<string, string>>(
    () => {
      this.store()?.judge();
      return new Map();
    },
  );
  private readonly submittedItem = linkedSignal<string | null>(() => {
    this.store()?.judge();
    return null;
  });
  protected readonly blocked = computed(
    () => this.busy() || this.previewing() || this.loading(),
  );
  protected readonly initialLoading = computed(
    () =>
      this.loading() && !this.judgedMode() && !this.recommendations().length,
  );
  protected readonly coverage = computed(() => {
    const store = this.store();
    if (store?.judgedMode()) return [...store.stackCoverage()];
    return buildStackCoverage(
      this.detectedItems(),
      this.unmatchedItems(),
      this.searchFailures(),
      this.recommendations(),
      this.selectedIds(),
    );
  });
  protected readonly coveredCount = computed(
    () => this.coverage().filter((item) => item.state === 'covered').length,
  );
  protected readonly filteredRecommendations = computed(() =>
    [...this.recommendations()]
      .sort((a, b) => compareSkillsByInstallsDesc(a.skill, b.skill))
      .filter(
        (row) =>
          !this.activeItem() ||
          this.evidence(row.evidence).coveredItems.includes(
            this.activeItemName() ?? '',
          ),
      ),
  );
  protected readonly recommendationEntries = computed(() =>
    toRecommendationCandidateViews(
      this.filteredRecommendations(),
      this.detectedItems(),
    ),
  );
  protected readonly selectedKeys = computed(() => {
    const store = this.store();
    return store?.judgedMode()
      ? new Set(store.selectedSelectionKeys())
      : this.selectedIds();
  });
  protected readonly otherResults = computed(() =>
    this.searchResults()
      .filter((skill) => !this.recommendationIds().has(this.key(skill)))
      .sort(compareSkillsByInstallsDesc),
  );
  protected readonly searchEntries = computed(() =>
    this.candidateViews(this.otherResults()),
  );
  protected readonly residualEntries = computed(() =>
    [...(this.store()?.residualCandidates() ?? [])]
      .sort((a, b) =>
        compareSkillsByInstallsDesc(a.candidate.skill, b.candidate.skill),
      )
      .map(({ candidate, itemNames, rejections }) => ({
        ...toRegistryCandidateView(
          candidate.skill,
          rejections.length ? 'rejected' : 'none',
          candidate.selectionKey,
        ),
        covers: itemNames,
        reason: rejections.length
          ? rejections
              .map(
                ({ itemName, reason }) => `Rejected for ${itemName}. ${reason}`,
              )
              .join(' · ')
          : 'No verdict',
      })),
  );
  protected readonly unjudgedRows = computed(() =>
    toUnjudgedRowViews(
      this.coverage(),
      this.recommendations(),
      this.searchFailures(),
    ),
  );
  protected readonly visibleRows = computed(() => {
    const store = this.store();
    if (store?.judgedMode()) {
      return toJudgedRowViews(
        store.itemRows(),
        store.visibleItemRows(),
        store.stackCoverage(),
        store.candidateById(),
        store.selectionKeyByCandidateId(),
      );
    }
    const active = this.activeItem();
    return this.unjudgedRows().filter(
      ({ itemId }) => !active || itemId === active,
    );
  });
  protected readonly showStackTable = computed(
    () =>
      this.judgedMode() ||
      !!this.store() ||
      !!this.detectedItems().length ||
      this.stackLoading() ||
      this.summarySource() !== null,
  );
  protected readonly stackMessage = computed<StackSkillTableMessage | null>(
    () => {
      const store = this.store();
      // Check the in-flight first load before `loadError`: the host sets
      // `loadError` optimistically (true) when a first load starts, before
      // the request has had a chance to succeed or fail.
      if (this.loading() && !store?.judge() && !this.detectedItems().length) {
        return {
          kind: 'loading',
          text: this.stackLoading()
            ? 'Loading your stack…'
            : 'Finding skills for your stack…',
        };
      }
      if (this.loadError()) {
        return {
          kind: 'error',
          text:
            this.error() ??
            'Could not load the skill review. Check your connection, then try again.',
        };
      }
      if (this.summarySource() === 'none' && !this.visibleRows().length) {
        return {
          kind: 'empty',
          text: 'No stack summary was found for this analysis.',
        };
      }
      if (store?.judgedMode() && !this.visibleRows().length) {
        return {
          kind: 'empty',
          text: store.itemRows().length
            ? 'No items match this filter.'
            : 'No skills found for this stack.',
        };
      }
      return null;
    },
  );
  protected readonly filterItems = computed(() => {
    const store = this.store();
    return store?.judgedMode()
      ? (store.judge()?.items ?? []).map(({ itemId, item }) => ({
          itemId,
          item,
        }))
      : this.detectedItems().map((item) => ({
          itemId: item.kind + ':' + item.name,
          item,
        }));
  });
  protected readonly uniqueChosenCount = computed(
    () =>
      new Set(
        this.visibleRows().flatMap(({ candidates }) =>
          candidates
            .filter(({ outcome }) => outcome === 'chosen')
            .map(({ candidateId }) => candidateId),
        ),
      ).size,
  );
  protected readonly summaryCounts = computed(() => ({
    items: this.coverage().length,
    covered: this.coveredCount(),
    build: this.coverage().filter(
      ({ verdict }) => verdict === 'build' || verdict === 'install-and-build',
    ).length,
    noSkill: this.coverage().filter(({ verdict }) => verdict === 'no-skill')
      .length,
    pool: this.totalSkills(),
  }));
  protected readonly buildReasons = computed(
    () =>
      new Map(
        [...this.judgeItemsById()].map(([id, { outcomes }]) => [
          id,
          outcomes.filter(
            (outcome): outcome is StackSkillBuildReason =>
              outcome.verdict === 'build',
          ),
        ]),
      ),
  );
  protected readonly proposalNames = computed(
    () =>
      new Map(
        this.store()
          ?.judge()
          ?.proposals.map(({ proposalId, name }) => [proposalId, name]),
      ),
  );
  protected readonly createdManualItemIds = computed(
    () =>
      new Set(
        this.visibleRows()
          .filter(({ itemId }) =>
            this.store()?.createdPathFor('manual:' + itemId),
          )
          .map(({ itemId }) => itemId),
      ),
  );
  protected readonly proposalPaths = computed(() => {
    const store = this.store();
    const paths = new Map<string, string>();
    for (const { proposalId } of store?.judge()?.proposals ?? []) {
      const path = store?.createdPathFor('proposal:' + proposalId);
      if (path) paths.set(proposalId, path);
    }
    return paths;
  });
  protected readonly scopedSearch = computed(() => {
    const store = this.store();
    const states = new Map<string, StackSkillScopedSearch>();
    if (!store) return states;
    const current = store.itemSearchResultsByItemId();
    const retained = store.retainedItemSearchResultsByItemId();
    const active = this.submittedItem();
    for (const item of store.itemRows()) {
      const { itemId, manualCandidates } = item;
      if (
        !current.has(itemId) &&
        !retained.has(itemId) &&
        !this.itemQueries().has(itemId)
      )
        continue;
      states.set(itemId, {
        query: this.itemQueries().get(itemId) ?? item.item.name,
        results: this.candidateViews(manualCandidates),
        searching: active === itemId && this.searching(),
        error: active === itemId ? this.searchError() : null,
      });
    }
    return states;
  });
  protected readonly globalSearching = computed(
    () => !this.submittedItem() && this.searching(),
  );
  protected readonly globalSearchError = computed(() =>
    this.submittedItem() ? null : this.searchError(),
  );
  private candidateViews(
    skills: readonly SkillShEntry[],
  ): SkillCandidateView[] {
    const keys = this.store()?.selectionKeyByCandidateId();
    return [
      ...new Map(
        skills.map((skill) => {
          const id = canonicalCandidateId(skill);
          return [id, toRegistryCandidateView(skill, 'manual', keys?.get(id))];
        }),
      ).values(),
    ];
  }
  private readonly availableSkills = computed(() => {
    const store = this.store();
    return new Map(
      [
        ...this.recommendations().map((row) => row.skill),
        ...this.retainedSearchResults(),
        ...this.searchResults(),
        ...(store?.judge()?.candidates.map(({ skill }) => skill) ?? []),
        ...[...(store?.itemSearchResultsByItemId().values() ?? [])].flat(),
        ...[
          ...(store?.retainedItemSearchResultsByItemId().values() ?? []),
        ].flat(),
      ].map((skill) => [this.key(skill), skill]),
    );
  });
  protected readonly selectedSkills = computed(() => {
    if (this.loadError()) return [];
    const skills = this.availableSkills();
    if (!skills.size && !this.loading()) return [];
    return [...this.selectedKeys()]
      .sort((a, b) => {
        const skillA = skills.get(a);
        const skillB = skills.get(b);
        if (skillA && skillB) {
          return compareSkillsByInstallsDesc(skillA, skillB);
        }
        if (skillA) return -1;
        if (skillB) return 1;
        return a.localeCompare(b);
      })
      .map((key) => {
        const skill = skills.get(key);
        return {
          key,
          name: skill?.name ?? key,
          source: skill?.source,
          installs: skill?.installs,
        };
      });
  });
  protected readonly totalSkills = computed(() => {
    const store = this.store();
    if (this.loadError() || (!this.availableSkills().size && !this.loading()))
      return 0;
    if (store?.judgedMode()) return store.selectionKeyByCandidateId().size;
    return new Set([
      ...this.recommendations().map((row) => this.key(row.skill)),
      ...this.searchResults().map((skill) => this.key(skill)),
      ...this.selectedIds(),
    ]).size;
  });

  /**
   * Selected keys the current pool can still show. Retained keys restored from
   * a saved selection but absent from the pool are stale: the rail cannot act
   * on them, so they must not drive the preview either.
   */
  protected readonly pooledSelectedKeys = computed<ReadonlySet<string>>(() => {
    const pool = this.availableSkills();
    return new Set([...this.selectedKeys()].filter((key) => pool.has(key)));
  });

  protected onContinue(): void {
    if (
      !this.loadError() &&
      !this.loading() &&
      this.selectedKeys().size &&
      !this.pooledSelectedKeys().size
    ) {
      this.skip.emit();
      return;
    }
    this.continueRequested.emit();
  }

  public constructor() {
    afterNextRender(() => this.observeRail());
    afterRenderEffect(() => {
      const draft = this.store()?.openDraft();
      const previous = this.focusedDraft;
      if (
        draft &&
        (draft.key !== previous?.key || draft.mode !== previous.mode)
      ) {
        this.focusOpenDraft(draft);
      } else if (!draft) {
        this.focusedDraft = null;
        const opener = this.draftOpener;
        const closingFromExpander = this.closingFromExpander;
        this.closingFromExpander = false;
        this.draftOpener = null;
        this.previewParams = null;
        if (!opener) return;
        if (opener.isConnected && !opener.disabled) opener.focus();
        else if (closingFromExpander && this.itemSelect())
          this.itemSelect()?.nativeElement.focus();
        else if (
          !previous?.key.startsWith('proposal:') ||
          !this.buildTable()?.focusProposal(
            previous.key.slice('proposal:'.length),
          )
        ) {
          this.title()?.nativeElement.focus();
        }
      }
    });
  }

  private observeRail(): void {
    const rail = this.selectionRail()?.nativeElement;
    if (!rail || typeof ResizeObserver === 'undefined') return;
    let scroller = this.host.parentElement;
    while (
      scroller &&
      !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)
    ) {
      scroller = scroller.parentElement;
    }
    const scrollport = scroller ?? this.host.ownerDocument.documentElement;
    const previous = scrollport.style.scrollPaddingBlockEnd;
    const observer = new ResizeObserver(() => {
      scrollport.style.scrollPaddingBlockEnd =
        getComputedStyle(rail).bottom === '0px'
          ? `${rail.offsetHeight}px`
          : previous;
    });
    observer.observe(rail);
    this.destroyRef.onDestroy(() => {
      observer.disconnect();
      scrollport.style.scrollPaddingBlockEnd = previous;
    });
  }

  private focusOpenDraft(draft: OpenSkillDraft): void {
    const selector = draft.mode === 'edit' ? 'input' : 'h4';
    const target = this.host.querySelector<HTMLElement>(
      `ptah-skill-draft-preview ${selector}`,
    );
    if (!target) return;
    this.focusedDraft = { key: draft.key, mode: draft.mode };
    if (draft.mode === 'preview') target.tabIndex = -1;
    target.focus();
  }

  private rememberDraftOpener(
    opener: HTMLButtonElement,
    draft: OpenSkillDraft,
  ): void {
    this.draftOpener = opener;
    afterNextRender(
      () => {
        if (
          this.store()?.openDraft()?.revision === draft.revision &&
          this.focusedDraft?.key !== draft.key
        )
          this.focusOpenDraft(draft);
      },
      { injector: this.injector },
    );
  }

  protected openProposalDraft(
    store: StackSkillStore,
    request: SkillBuildPreviewRequest,
  ): void {
    const proposalId = request.params.proposalId;
    if (
      this.draftDisabledReason() ||
      !request.params.runId ||
      store.openDraft()?.key === `proposal:${proposalId}`
    )
      return;
    this.transitionDraft(
      store,
      (forceDiscardDirty) =>
        store.openProposalDraft(proposalId, { forceDiscardDirty }),
      (result) => {
        if (result.status !== 'ok') return;
        this.buildOpenIds.update((ids) => new Set([...ids, proposalId]));
        this.rememberDraftOpener(request.opener, result.draft);
        this.previewParams = request.params;
        this.emitDraftPreview(result.draft, request.params);
      },
    );
  }

  protected openManualDraft(
    store: StackSkillStore,
    { itemId, opener }: StackSkillItemAction,
  ): void {
    const item = this.judgeItemsById().get(itemId)?.item;
    if (
      !item ||
      this.draftDisabledReason() ||
      store.openDraft()?.key === `manual:${itemId}` ||
      store.createdPathFor('manual:' + itemId)
    )
      return;
    this.transitionDraft(
      store,
      (forceDiscardDirty) =>
        store.openManualDraft(itemId, { item, forceDiscardDirty }),
      (result) => {
        if (result.status === 'ok')
          this.rememberDraftOpener(opener, result.draft);
      },
    );
  }

  protected toggleStackRow(
    itemId: string,
    expanded: boolean,
    opener: HTMLButtonElement,
  ): void {
    const store = this.store();
    this.toggleRow(
      this.stackOpenIds,
      itemId,
      expanded,
      opener,
      store?.pinnedDraftItemId() === itemId ? store : null,
    );
  }

  protected toggleBuildRow(
    proposalId: string,
    expanded: boolean,
    opener: HTMLButtonElement,
  ): void {
    const store = this.store();
    this.toggleRow(
      this.buildOpenIds,
      proposalId,
      expanded,
      opener,
      store?.pinnedDraftProposalId() === proposalId ? store : null,
    );
  }

  private toggleRow(
    ids: typeof this.stackOpenIds,
    id: string,
    expanded: boolean,
    opener: HTMLButtonElement,
    draftStore: StackSkillStore | null,
  ): void {
    if (expanded) {
      ids.update((current) => new Set([...current, id]));
    } else if (draftStore) {
      this.transitionDraft(
        draftStore,
        (forceDiscardDirty) => draftStore.closeDraft({ forceDiscardDirty }),
        (result) => {
          if (result.status !== 'closed') return;
          this.draftOpener = opener;
          this.closingFromExpander = true;
          ids.update(
            (current) => new Set([...current].filter((key) => key !== id)),
          );
        },
      );
    } else {
      ids.update(
        (current) => new Set([...current].filter((key) => key !== id)),
      );
    }
  }

  protected openBuildDetails({ proposalId }: StackSkillProposalLink): void {
    const store = this.store();
    if (!store) return;
    if (
      !store
        .visibleProposals()
        .some((proposal) => proposal.proposalId === proposalId)
    ) {
      store.resetFilters();
    }
    this.buildOpenIds.update((ids) => new Set([...ids, proposalId]));
    afterNextRender(() => this.buildTable()?.focusProposal(proposalId), {
      injector: this.injector,
    });
  }

  protected openBlankDraft(
    store: StackSkillStore,
    opener: HTMLButtonElement,
  ): void {
    const draft = store.openDraft();
    if (
      this.draftDisabledReason() ||
      (draft?.kind === 'manual' && draft.itemId === null)
    )
      return;
    this.transitionDraft(
      store,
      (forceDiscardDirty) => store.openBlankManualDraft({ forceDiscardDirty }),
      (result) => {
        if (result.status === 'ok')
          this.rememberDraftOpener(opener, result.draft);
      },
    );
  }

  protected closeDraft(store: StackSkillStore): void {
    this.transitionDraft(store, (forceDiscardDirty) =>
      store.closeDraft({ forceDiscardDirty }),
    );
  }

  protected retryDraft(store: StackSkillStore): void {
    const params = this.previewParams;
    if (!params || this.draftDisabledReason()) return;
    this.transitionDraft(
      store,
      (forceDiscardDirty) =>
        store.beginRetryDraftGeneration({ forceDiscardDirty }),
      (result) => {
        if (result.status === 'ok') this.emitDraftPreview(result.draft, params);
      },
    );
  }

  protected createDraft(store: StackSkillStore): void {
    if (this.draftDisabledReason()) return;
    const action = store.beginCreateDraft();
    if (action) this.draftCreateRequested.emit(action);
  }

  protected searchStackItem({ itemId, query }: StackSkillSearchRequest): void {
    if (this.searching()) return;
    const store = this.store();
    if (!store?.judgedMode()) {
      this.searchItem(query);
      afterNextRender(() => this.resultsHeading()?.nativeElement.focus(), {
        injector: this.injector,
      });
      return;
    }
    this.transitionDraft(
      store,
      (forceDiscardDirty) =>
        store.requestCloseDraftForItemSearch({ forceDiscardDirty }),
      (result) => {
        if (result.status !== 'closed') return;
        this.itemQueries.update((queries) =>
          new Map(queries).set(itemId, query),
        );
        this.submittedItem.set(itemId);
        this.itemSearchRequested.emit({ itemId, query });
      },
    );
  }

  protected settleDiscard(confirmed: boolean): void {
    const action = this.discardAction;
    this.discardAction = null;
    this.discardDialog()?.nativeElement.close();
    if (confirmed) action?.();
  }

  private emitDraftPreview(
    draft: OpenSkillDraft,
    params: WizardGenerateSkillDraftParams,
  ): void {
    this.draftPreviewRequested.emit({
      params,
      revision: draft.revision,
      previewRequestSeq: draft.previewRequestSeq,
    });
  }

  private transitionDraft(
    store: StackSkillStore,
    transition: (forceDiscardDirty: boolean) => DraftTransitionResult,
    complete?: (result: DraftTransitionResult) => void,
  ): void {
    const result = transition(false);
    if (result.status !== 'confirm-dirty') {
      complete?.(result);
      return;
    }
    const dialog = this.discardDialog()?.nativeElement;
    if (!dialog || dialog.open) return;
    const revision = store.openDraft()?.revision;
    this.discardAction = () => {
      if (this.store() === store && store.openDraft()?.revision === revision) {
        const confirmed = transition(true);
        complete?.(confirmed);
      }
    };
    dialog.showModal();
  }
  protected evidence(value: string): {
    coveredItems: string[];
    rawEvidence: string | null;
  } {
    return splitStackEvidence(value, this.detectedItems());
  }
  protected setFilter(itemId: string | null): void {
    const store = this.store();
    if (store?.judgedMode()) store.setActiveItemId(itemId);
    else this.activeItemState.set(itemId);
    this.pruneOpenRows();
  }
  protected setVerdict(filter: SkillVerdictFilterValue): void {
    this.store()?.setVerdictFilter(filter);
    this.pruneOpenRows();
  }
  protected resetFilters(): void {
    this.store()?.resetFilters();
    this.activeItemState.set(null);
    this.pruneOpenRows();
    this.itemSelect()?.nativeElement.focus();
  }
  private pruneOpenRows(): void {
    const rows = new Set(this.visibleRows().map(({ itemId }) => itemId));
    const proposals = new Set(
      this.store()
        ?.visibleProposals()
        .map(({ proposalId }) => proposalId),
    );
    this.stackOpenIds.update(
      (ids) => new Set([...ids].filter((id) => rows.has(id))),
    );
    this.buildOpenIds.update(
      (ids) => new Set([...ids].filter((id) => proposals.has(id))),
    );
  }
  protected focusSearch(): void {
    this.searchInput()?.nativeElement.focus();
  }
  protected searchItem(name: string): void {
    if (this.searching()) return;
    this.submittedItem.set(null);
    this.queryChange.emit(name);
    this.submittedQueryState.set(name);
    this.searchRequested.emit(name);
  }
  public key(skill: SkillShEntry): string {
    return `${skill.source}/${skill.skillId}`;
  }
  public selected(skill: SkillShEntry): boolean {
    const store = this.store();
    return store?.judgedMode()
      ? store.isCandidateSelected(skill)
      : this.selectedIds().has(this.key(skill));
  }
  public label(value: ProjectGuidance['label']): string {
    return value === 'do_not_copy'
      ? 'Do not copy'
      : value === 'tolerate'
        ? 'Tolerate'
        : 'Follow';
  }
  protected clearSearch(): void {
    this.submittedItem.set(null);
    this.submittedQueryState.set('');
    this.queryChange.emit('');
    this.searchCleared.emit();
    this.focusSearch();
  }
  public submitSearch(event: Event): void {
    event.preventDefault();
    this.submittedItem.set(null);
    this.submittedQueryState.set(this.query().trim());
    this.searchRequested.emit(this.query().trim());
  }
}
