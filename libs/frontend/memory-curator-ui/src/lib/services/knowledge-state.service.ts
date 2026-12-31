import {
  Injectable,
  computed,
  effect,
  inject,
  linkedSignal,
  signal,
  untracked,
  type WritableSignal,
} from '@angular/core';
import { AppStateManager, type MessageHandler } from '@ptah-extension/core';
import {
  MESSAGE_TYPES,
  type KnowledgeBaseEntry,
  type KnowledgeProgressPayload,
  type KnowledgeDecisionStateWire,
  type KnowledgeReleaseBranchWire,
  type KnowledgeReviewDecisionWire,
  type KnowledgeReviewDocument,
  type KnowledgeSourceEntry,
  type KnowledgeSourceKindWire,
  type KnowledgeSyncStateWire,
} from '@ptah-extension/shared';
import {
  KnowledgeBindingState,
  type KnowledgeDecisionStateInput,
} from './knowledge-binding-state';
import { messageOf } from './knowledge-error-message';
import { KnowledgeExchangeState } from './knowledge-exchange-state';
import { KnowledgeRpcService } from './knowledge-rpc.service';

export type {
  KnowledgeExportReceipt,
  KnowledgeImportReceipt,
  KnowledgeMemoryAction,
  KnowledgeMemoryReviewReceipt,
} from './knowledge-exchange-state';

/** How often the pane re-reads the sources while one is still preparing. */
const SOURCE_WATCH_MS = 1500;

/** What the pane is doing, so the template never guesses from empty arrays. */
export type KnowledgeLoadState = 'idle' | 'loading' | 'ready' | 'error';

/** The last cascade a delete removed, shown after the fact as a receipt. */
export interface KnowledgeDeletionReceipt {
  readonly sourceTitle: string;
  readonly documentCount: number;
  readonly chunkCount: number;
  readonly conceptCount: number;
  readonly linkCount: number;
  readonly vectorCount: number;
}

/** What a commit stored, shown after the fact so the user sees the result. */
export interface KnowledgeCommitReceipt {
  readonly sourceTitle: string;
  readonly storedDocumentCount: number;
  readonly storedChunkCount: number;
  readonly conceptCount: number;
  readonly excludedDocumentCount: number;
}

/**
 * The nine pipeline stages in the order the host runs them, with the words the
 * user reads. `review` is the stage that stops and waits for them.
 */
const STAGE_LABELS: Readonly<Record<string, string>> = Object.freeze({
  discover: 'Finding files',
  extract: 'Reading text',
  quality: 'Checking quality',
  dedup: 'Removing duplicates',
  chunk: 'Splitting into passages',
  classify: 'Classifying passages',
  review: 'Waiting for your review',
  embed: 'Building the local index',
  link: 'Linking documents to code',
});

export function knowledgeStageLabel(stage: string): string {
  return STAGE_LABELS[stage] ?? stage;
}

/**
 * The Knowledge library's state for the Memory tab.
 *
 * Holds the bases, the selected base's sources, the open review, the live
 * `knowledge:progress` tick and the project binding. Every RPC failure becomes
 * an `error` signal with the host's own message; nothing here throws at the
 * template.
 *
 * It is a `MessageHandler` so progress pushes reach it through the same
 * `MESSAGE_HANDLERS` route the indexing panel uses. Registration lives in
 * `apps/ptah-extension-webview/src/app/app.config.ts`.
 *
 * Knowledge is NOT session memory; a base is the user's own documents and
 * repositories (D15). The one place they meet is the exchange file: it can
 * carry memories, and the ones an import brought are held here for review.
 * Only an explicit accept makes one active; nothing here accepts by itself.
 */
@Injectable({ providedIn: 'root' })
export class KnowledgeStateService implements MessageHandler {
  private readonly rpc = inject(KnowledgeRpcService);
  private readonly appState = inject(AppStateManager);

  private readonly _bases = signal<readonly KnowledgeBaseEntry[]>([]);
  private readonly _basesState = signal<KnowledgeLoadState>('idle');
  private readonly _selectedBaseId = signal<string | null>(null);

  /**
   * Counts each time the user moved to another base. An export or import that
   * ends after such a move must not act on the screen the user left.
   */
  private baseChoiceSeq = 0;

  private readonly _sources = signal<readonly KnowledgeSourceEntry[]>([]);
  private readonly _sourcesState = signal<KnowledgeLoadState>('idle');

  private readonly _reviewSourceId = signal<string | null>(null);
  private readonly _reviewDocuments = signal<
    readonly KnowledgeReviewDocument[]
  >([]);
  private readonly _reviewSyncState = signal<KnowledgeSyncStateWire | null>(
    null,
  );
  private readonly _reviewRejectedCount = signal(0);
  private readonly _reviewFlaggedCount = signal(0);
  private readonly _reviewPendingChunkCount = signal(0);
  private readonly _reviewState = signal<KnowledgeLoadState>('idle');
  /**
   * Numbers each review that was opened or closed. A late result belongs to
   * the review on screen only while this has not changed: the source id cannot
   * tell two reads of the same source apart.
   */
  private reviewSeq = 0;
  /**
   * The message that a failed review read put in `_error`. A later good read
   * removes it, and only it: any other message belongs to another action.
   */
  private reviewReadError: string | null = null;

  private sourceWatch: ReturnType<typeof setTimeout> | null = null;
  /**
   * How many library panes are open. The watch arms only while this is above
   * zero, so a read that ends after the pane closed, a base list read made by
   * another component, and a push cannot start polling with no pane to show it.
   */
  private watchers = 0;
  /** Numbers each source read; only the newest one may write its result. */
  private readSeq = 0;
  /**
   * Numbers every base list read and every local change to the list. Only the
   * newest read may write `_bases`, so an older read that ends late cannot hide
   * a base that was created since, or bring back older totals.
   */
  private baseReadSeq = 0;
  /**
   * Numbers only the explicit reads (`refreshBases`) and `createBase`. Only the
   * newest of them may settle the `loading` state, so an older explicit read
   * cannot end the loading state of a newer one.
   */
  private baseLoadSeq = 0;
  /** True once a failed poll has shown its error, until a read succeeds. */
  private pollErrorShown = false;

  private readonly _progress = signal<KnowledgeProgressPayload | null>(null);
  private readonly _busySourceId = signal<string | null>(null);
  private readonly _error = signal<string | null>(null);
  private readonly _commitReceipt = signal<KnowledgeCommitReceipt | null>(null);
  private readonly _deletionReceipt = signal<KnowledgeDeletionReceipt | null>(
    null,
  );

  /**
   * The open workspace, or `null`.
   *
   * Version 1 binds knowledge per project and therefore needs an open
   * workspace; a `null` root simply means no base can be turned on yet (U11,
   * Option A). The host answers `baseId: null` for it, which is a state, not an
   * error.
   */
  public readonly workspaceRoot = computed(
    () => this.appState.workspaceInfo()?.path ?? null,
  );

  /** Which base is on for the open project, and its decision states. */
  private readonly binding = new KnowledgeBindingState({
    rpc: this.rpc,
    workspaceRoot: this.workspaceRoot,
    error: this._error,
    perProject: (initial) => this.perProject(initial),
  });

  /** The export file and the memories an import left held for review. */
  private readonly exchange = new KnowledgeExchangeState({
    rpc: this.rpc,
    workspaceRoot: this.workspaceRoot,
    selectedBaseId: this._selectedBaseId.asReadonly(),
    baseChoice: () => this.baseChoiceSeq,
    error: this._error,
    perProject: (initial) => this.perProject(initial),
    dismissReceipts: () => this.dismissReceipts(),
    adoptBase: (base) => this.adoptBase(base),
    reloadBaseTotals: () => this.reloadBaseTotals(),
  });

  private lastWorkspaceRoot = this.workspaceRoot();

  public constructor() {
    // This service is built at startup on every host, because it handles
    // pushes. It must therefore call nothing until a view has.
    effect(() => {
      const root = this.workspaceRoot();
      if (root === this.lastWorkspaceRoot) return;
      this.lastWorkspaceRoot = root;
      untracked(() => {
        this.binding.reloadRequested();
        this.exchange.reloadImportedMemories();
      });
    });
  }

  public readonly bases = this._bases.asReadonly();
  public readonly basesState = this._basesState.asReadonly();
  public readonly selectedBaseId = this._selectedBaseId.asReadonly();
  public readonly sources = this._sources.asReadonly();
  public readonly sourcesState = this._sourcesState.asReadonly();
  public readonly reviewSourceId = this._reviewSourceId.asReadonly();
  public readonly reviewDocuments = this._reviewDocuments.asReadonly();
  public readonly reviewSyncState = this._reviewSyncState.asReadonly();
  public readonly reviewRejectedCount = this._reviewRejectedCount.asReadonly();
  public readonly reviewFlaggedCount = this._reviewFlaggedCount.asReadonly();
  public readonly reviewPendingChunkCount =
    this._reviewPendingChunkCount.asReadonly();
  public readonly reviewState = this._reviewState.asReadonly();
  public readonly progress = this._progress.asReadonly();
  public readonly busySourceId = this._busySourceId.asReadonly();
  public readonly error = this._error.asReadonly();
  public readonly commitReceipt = this._commitReceipt.asReadonly();
  public readonly deletionReceipt = this._deletionReceipt.asReadonly();
  public readonly exportReceipt = this.exchange.exportReceipt;
  public readonly importReceipt = this.exchange.importReceipt;
  public readonly exportBusy = this.exchange.exportBusy;
  public readonly importBusy = this.exchange.importBusy;
  public readonly includeMemories = this.exchange.includeMemories;
  public readonly importedMemories = this.exchange.importedMemories;
  public readonly importedMemoriesTotal = this.exchange.importedMemoriesTotal;
  public readonly memoryAction = this.exchange.memoryAction;
  public readonly memoryReviewReceipt = this.exchange.memoryReviewReceipt;
  public readonly boundBaseId = this.binding.boundBaseId;
  public readonly bindingEnabled = this.binding.bindingEnabled;
  public readonly disclosureAckAt = this.binding.disclosureAckAt;
  public readonly decisionBranch = this.binding.decisionBranch;
  public readonly decisionAreas = this.binding.decisionAreas;
  public readonly decisionStates = this.binding.decisionStates;

  /** The state for one area, or `null` when the user has not set it. */
  public decisionStateFor(area: string): KnowledgeDecisionStateWire | null {
    return this.binding.decisionStateFor(area);
  }

  /**
   * Whether a project is open at all.
   *
   * Version 1 binds knowledge per project and U11 defers pre-workspace
   * binding, so a surface that offers the on/off control needs to know this
   * before it offers one that cannot work.
   */
  public readonly hasWorkspace = computed(() =>
    Boolean(this.appState.workspaceInfo()?.path),
  );

  public readonly selectedBase = computed(() => {
    const id = this._selectedBaseId();
    if (id === null) return null;
    return this._bases().find((base) => base.id === id) ?? null;
  });

  /** The source the live progress tick belongs to, when it is in this base. */
  public readonly progressSource = computed(() => {
    const tick = this._progress();
    if (tick === null) return null;
    return (
      this._sources().find((source) => source.id === tick.sourceId) ?? null
    );
  });

  /** Plain words for the live tick, or `null` when nothing is running. */
  public readonly progressLabel = computed(() => {
    const tick = this._progress();
    if (tick === null) return null;
    const stage = knowledgeStageLabel(tick.stage);
    if (tick.total === null) return `${stage}…`;
    return `${stage} — ${tick.done} of ${tick.total}`;
  });

  /** Documents the user has excluded, counted for the commit confirmation. */
  public readonly excludedCount = computed(
    () =>
      this._reviewDocuments().filter((doc) => doc.decision === 'exclude')
        .length,
  );

  /**
   * Documents the commit will actually store.
   *
   * The same rule the host applies (`KnowledgePipeline.keptDocuments`): an
   * explicit `keep` wins, and without a verdict a rejected document stays out.
   * Counting every non-excluded document would promise more than the commit
   * stores.
   */
  public readonly keptCount = computed(
    () =>
      this._reviewDocuments().filter((doc) => {
        if (doc.decision === 'exclude') return false;
        if (doc.decision === 'keep') return true;
        return doc.qualityStatus !== 'rejected';
      }).length,
  );

  // -------------------------------------------------------------------------
  // Push intake
  // -------------------------------------------------------------------------

  public readonly handledMessageTypes = [
    MESSAGE_TYPES.KNOWLEDGE_PROGRESS,
  ] as const;

  public handleMessage(message: { type: string; payload?: unknown }): void {
    if (message.type !== MESSAGE_TYPES.KNOWLEDGE_PROGRESS) return;
    const payload = message.payload as KnowledgeProgressPayload | undefined;
    if (!payload) return;
    // A tick for another base is still dropped on the floor rather than shown
    // against the open one.
    const selected = this._selectedBaseId();
    if (selected !== null && payload.baseId !== selected) return;
    this._progress.set(payload);
    // `review` is where the run stops and waits for the user, so the pane
    // refreshes itself instead of leaving a stalled bar on screen.
    if (payload.stage === 'review') {
      void this.onPrepareReachedReview(payload.sourceId, payload.baseId);
    }
  }

  private async onPrepareReachedReview(
    sourceId: string,
    baseId: string,
  ): Promise<void> {
    this._progress.set(null);
    await this.refreshSources();
    // An import reports `review` for each source it finishes, while it still
    // writes the rest. Storing is refused until it ends, so opening the review
    // now would only lead to that refusal. The refreshed list shows the source
    // as running, and the pane polls until the import is over.
    if (await this.isImporting(sourceId, baseId)) return;
    // The read above can finish after the user chose another base. A review
    // for the first base must not open under the second.
    const selected = this._selectedBaseId();
    if (selected !== null && selected !== baseId) return;
    await this.openReview(sourceId, baseId);
  }

  /**
   * Whether the import that created the source still runs. The list of the
   * selected base answers when it holds the source; with no base selected, one
   * read of the source's own base does. A failed read counts as not importing,
   * because the review itself reports the failure.
   */
  private async isImporting(
    sourceId: string,
    baseId: string,
  ): Promise<boolean> {
    let sources = this._sources();
    if (!sources.some((source) => source.id === sourceId)) {
      try {
        sources = (await this.rpc.listSources(baseId)).sources;
      } catch {
        // degradation-audit: reported - a source that cannot be looked up is
        // treated as not importing, and the review read that follows reports
        // its own failure to the user.
        return false;
      }
    }
    return sources.some((source) => source.id === sourceId && source.importing);
  }

  public clearProgress(): void {
    this._progress.set(null);
  }

  public dismissError(): void {
    this._error.set(null);
  }

  public dismissReceipts(): void {
    this._commitReceipt.set(null);
    this._deletionReceipt.set(null);
    this.exchange.clearReceipts();
  }

  // -------------------------------------------------------------------------
  // Bases
  // -------------------------------------------------------------------------

  public async refreshBases(): Promise<void> {
    this._basesState.set('loading');
    const seq = ++this.baseReadSeq;
    const load = ++this.baseLoadSeq;
    try {
      const { bases } = await this.rpc.listBases();
      // An older answer must not replace newer rows, and must not drop the
      // selection because it predates a base that was created since.
      const newest = seq === this.baseReadSeq;
      if (newest) this.installBases(bases);
      // An older explicit read must not end the loading state of a newer one.
      if (load === this.baseLoadSeq) this._basesState.set('ready');
      // Choose from the rows on screen, not from an answer that was not used.
      const shown = newest ? bases : this._bases();
      if (this._selectedBaseId() === null && shown.length > 0) {
        await this.showBase(shown[0].id);
      } else if (this._selectedBaseId() !== null) {
        // A pane that reopens keeps its selection, and a run may have ended
        // while it was closed. Reading again also restarts the watch.
        await this.refreshSources();
      }
    } catch (error: unknown) {
      // A newer read owns the state. An old failure must not mark fresh rows.
      if (seq === this.baseReadSeq) {
        this._basesState.set('error');
        this._error.set(
          messageOf(error, 'The knowledge bases could not be read.'),
        );
      } else if (
        load === this.baseLoadSeq &&
        this._basesState() === 'loading'
      ) {
        this._basesState.set('ready');
      }
    }
  }

  /**
   * Writes an accepted base list. A list that no longer holds the selected
   * base drops the selection and its sources, whichever read brought it.
   */
  private installBases(bases: readonly KnowledgeBaseEntry[]): void {
    this._bases.set(bases);
    const selected = this._selectedBaseId();
    if (selected !== null && !bases.some((base) => base.id === selected)) {
      this._selectedBaseId.set(null);
      this._sources.set([]);
      this._sourcesState.set('idle');
      this.closeReview();
      this._progress.set(null);
    }
  }

  public async createBase(name: string, description?: string): Promise<void> {
    const trimmed = name.trim();
    if (trimmed === '') {
      this._error.set('A knowledge base needs a name.');
      return;
    }
    try {
      const { base } = await this.rpc.createBase(
        trimmed,
        description?.trim() || undefined,
      );
      await this.adoptBase(base);
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The knowledge base was not created.'));
    }
  }

  /** Lists a base the host has just made, and selects it. */
  private async adoptBase(base: KnowledgeBaseEntry): Promise<void> {
    // A read that began before this change would hide the new base.
    this.baseReadSeq += 1;
    this.baseLoadSeq += 1;
    // A read that answered after the host made the base may hold it already.
    this._bases.update((bases) =>
      bases.some((entry) => entry.id === base.id) ? bases : [...bases, base],
    );
    this._basesState.set('ready');
    // The read that was dropped above may have held other bases: read the
    // list again so the new base does not stand alone.
    void this.reloadBaseTotals();
    await this.selectBase(base.id);
  }

  public async selectBase(baseId: string): Promise<void> {
    if (this._selectedBaseId() !== baseId) this.baseChoiceSeq += 1;
    await this.showBase(baseId);
  }

  /** Shows a base without counting it as a choice of the user. */
  private async showBase(baseId: string): Promise<void> {
    // Rows of the base that was shown must not stay actionable under the new
    // header while the new rows load, or after that read fails.
    if (this._selectedBaseId() !== baseId) this._sources.set([]);
    this._selectedBaseId.set(baseId);
    this.closeReview();
    this._progress.set(null);
    await this.refreshSources();
  }

  // -------------------------------------------------------------------------
  // Export, import and imported memories (see `KnowledgeExchangeState`)
  // -------------------------------------------------------------------------

  public setIncludeMemories(include: boolean): void {
    this.exchange.setIncludeMemories(include);
  }

  public exportBase(): Promise<void> {
    return this.exchange.exportBase();
  }

  public importBase(): Promise<void> {
    return this.exchange.importBase();
  }

  public refreshImportedMemories(): Promise<void> {
    return this.exchange.refreshImportedMemories();
  }

  public acceptImportedMemories(ids: readonly string[]): Promise<void> {
    return this.exchange.acceptImportedMemories(ids);
  }

  public acceptAllImportedMemories(): Promise<void> {
    return this.exchange.acceptAllImportedMemories();
  }

  public discardImportedMemory(id: string): Promise<void> {
    return this.exchange.discardImportedMemory(id);
  }

  public discardAllImportedMemories(): Promise<void> {
    return this.exchange.discardAllImportedMemories();
  }

  // -------------------------------------------------------------------------
  // Sources
  // -------------------------------------------------------------------------

  public async refreshSources(
    options: { readonly poll?: boolean } = {},
  ): Promise<void> {
    this.stopWatchingSources();
    const seq = ++this.readSeq;
    if (!options.poll) this.pollErrorShown = false;
    const baseId = this._selectedBaseId();
    if (baseId === null) {
      this._sources.set([]);
      this._sourcesState.set('idle');
      return;
    }
    this._sourcesState.set('loading');
    try {
      const { sources } = await this.rpc.listSources(baseId);
      // A slower earlier response must not land under a newer selection: the
      // rows carry the ids that Prepare, Review and Delete then act on.
      // Only the newest read writes: an older one that ends late (after a
      // pane reopen, or behind a slower start-up read) must neither replace
      // newer rows nor clear the timer a newer read armed. The newer read
      // sets the load state, so a dropped one leaves nothing stuck.
      if (this._selectedBaseId() !== baseId) return;
      if (seq !== this.readSeq) return;
      const before = this._sources();
      this._sources.set(sources);
      this._sourcesState.set('ready');
      this.pollErrorShown = false;
      if (this.reportFinishedRuns(before, sources)) {
        // A finished run changes the base totals the header shows.
        void this.reloadBaseTotals();
      }
      this.watchRunningSources(sources);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error` and the `error` state; the bare `return` above only drops a
      // response the user has already navigated away from.
      if (this._selectedBaseId() !== baseId) return;
      if (seq !== this.readSeq) return;
      this._sourcesState.set('error');
      // A background poll shows its failure once, and only when no message is
      // on screen: it must not replace a message, and a dismissed one must not
      // come back every 1.5 s while the host keeps failing.
      if (!options.poll) {
        this._error.set(messageOf(error, 'The sources could not be read.'));
      } else if (!this.pollErrorShown && this._error() === null) {
        this.pollErrorShown = true;
        this._error.set(messageOf(error, 'The sources could not be read.'));
      }
      // One failed read must not freeze a run that is still going.
      this.watchRunningSources(this._sources());
    }
  }

  /**
   * Preparation runs in the background, and a run that fails, is stopped or is
   * cancelled sends no `review` tick. Without a re-read the row would say
   * "Preparing" until the user refreshed by hand, so the pane asks again while
   * any source is still running.
   */
  private watchRunningSources(sources: readonly KnowledgeSourceEntry[]): void {
    if (this.watchers === 0) return;
    this.stopWatchingSources();
    if (!sources.some((source) => source.syncState === 'running')) return;
    this.sourceWatch = setTimeout(() => {
      this.sourceWatch = null;
      void this.refreshSources({ poll: true });
    }, SOURCE_WATCH_MS);
  }

  /** A library pane calls this when it opens: sources are on screen. */
  public startWatching(): void {
    this.watchers += 1;
  }

  /** The pane calls this when it closes: nothing is left to watch for. */
  public stopWatching(): void {
    this.watchers = Math.max(0, this.watchers - 1);
    if (this.watchers === 0) this.stopWatchingSources();
  }

  private stopWatchingSources(): void {
    if (this.sourceWatch === null) return;
    clearTimeout(this.sourceWatch);
    this.sourceWatch = null;
  }

  /**
   * A source that stopped running since the last read: drop its stale progress
   * bar, and say why a failed run failed instead of leaving only a badge.
   */
  private reportFinishedRuns(
    before: readonly KnowledgeSourceEntry[],
    after: readonly KnowledgeSourceEntry[],
  ): boolean {
    let finished = false;
    for (const source of after) {
      if (source.syncState === 'running') continue;
      const previous = before.find((entry) => entry.id === source.id);
      if (previous?.syncState !== 'running') continue;
      finished = true;
      if (this._progress()?.sourceId === source.id) this._progress.set(null);
      if (source.syncState === 'error') {
        this._error.set(
          `Preparing "${source.title}" failed: ${source.lastError ?? 'the cause is not known'}.`,
        );
      }
    }
    return finished;
  }

  /**
   * Re-reads only the base totals (documents, excluded, passages). It does not
   * read the sources, so it cannot start a read loop with `refreshSources`.
   */
  private async reloadBaseTotals(): Promise<void> {
    const seq = ++this.baseReadSeq;
    try {
      const { bases } = await this.rpc.listBases();
      if (seq === this.baseReadSeq) {
        this.installBases(bases);
        // This read replaced an explicit read that has not answered yet: its
        // list is the one on screen, so the loading state ends here.
        if (this._basesState() === 'loading') this._basesState.set('ready');
      }
    } catch (error: unknown) {
      // The header would keep old totals with nothing to say so: show it, but
      // never replace a message that is already on screen. An older read that
      // fails after a newer one stays silent.
      if (seq === this.baseReadSeq && this._error() === null) {
        this._error.set(
          messageOf(error, 'The knowledge base totals could not be refreshed.'),
        );
      }
    }
  }

  public async addSource(input: {
    kind: KnowledgeSourceKindWire;
    title: string;
    rootPath: string;
    capturedDate: string;
    sourceUrl?: string;
  }): Promise<void> {
    const baseId = this._selectedBaseId();
    if (baseId === null) {
      this._error.set('Choose a knowledge base first.');
      return;
    }
    const title = input.title.trim();
    const rootPath = input.rootPath.trim();
    if (title === '' || rootPath === '') {
      this._error.set('A source needs a name and a folder.');
      return;
    }
    try {
      const { source } = await this.rpc.addSource({
        baseId,
        kind: input.kind,
        title,
        rootPath,
        capturedDate: input.capturedDate,
        ...(input.sourceUrl?.trim()
          ? { sourceUrl: input.sourceUrl.trim() }
          : {}),
      });
      this._sources.update((sources) => [...sources, source]);
      this._sourcesState.set('ready');
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The source was not added.'));
    }
  }

  public async prepareSource(sourceId: string, restart = false): Promise<void> {
    this._busySourceId.set(sourceId);
    this._error.set(null);
    this.dismissReceipts();
    try {
      await this.rpc.prepareSource(sourceId, restart);
      await this.refreshSources();
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'Preparation did not start.'));
    } finally {
      this._busySourceId.set(null);
    }
  }

  public async cancelPrepare(sourceId: string): Promise<void> {
    try {
      const { cancelled, stage } = await this.rpc.cancelPrepare(sourceId);
      this._progress.set(null);
      // Nothing in flight is a normal answer, not a failure.
      if (cancelled && stage !== null) {
        this._error.set(
          `Preparation stopped after ${knowledgeStageLabel(stage).toLowerCase()}.`,
        );
      }
      await this.refreshSources();
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'Preparation could not be stopped.'));
    }
  }

  public async deleteSource(sourceId: string): Promise<void> {
    const title =
      this._sources().find((source) => source.id === sourceId)?.title ??
      'the source';
    this._busySourceId.set(sourceId);
    try {
      const counts = await this.rpc.deleteSource(sourceId);
      this._deletionReceipt.set({ sourceTitle: title, ...counts });
      if (this._reviewSourceId() === sourceId) this.closeReview();
      await this.refreshSources();
      await this.refreshBases();
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The source was not deleted.'));
    } finally {
      this._busySourceId.set(null);
    }
  }

  // -------------------------------------------------------------------------
  // Review and commit
  // -------------------------------------------------------------------------

  /**
   * `baseId` is the base the caller started for. When it is given, a result
   * that arrives after another base was selected is dropped.
   */
  public async openReview(sourceId: string, baseId?: string): Promise<void> {
    // Store acts on the new source at once, so the documents of the review
    // that was open must not stay under it.
    this.closeReview();
    const seq = this.reviewSeq;
    this._reviewSourceId.set(sourceId);
    this._reviewState.set('loading');
    try {
      const review = await this.rpc.getReview(sourceId);
      // The review was closed or opened again while it was read.
      if (seq !== this.reviewSeq) return;
      // A review of one base must not show under another.
      const selected = this._selectedBaseId();
      if (baseId !== undefined && selected !== null && selected !== baseId) {
        this.closeReview();
        return;
      }
      this._reviewDocuments.set(review.documents);
      this._reviewSyncState.set(review.syncState);
      this._reviewRejectedCount.set(review.rejectedCount);
      this._reviewFlaggedCount.set(review.flaggedCount);
      this._reviewPendingChunkCount.set(review.pendingChunkCount);
      this._reviewState.set('ready');
      // An old read error must not stay above a good review. A message of
      // another action (a refused verdict, a failed store or export) stays.
      if (
        this.reviewReadError !== null &&
        this._error() === this.reviewReadError
      ) {
        this._error.set(null);
      }
      this.reviewReadError = null;
    } catch (error: unknown) {
      // degradation-audit: reported - a failure of the current review is shown
      // through `_error` below; the bare `return`s only drop a failure the user
      // has left behind (the review was closed or opened again, or it is for
      // a base that is not selected).
      if (seq !== this.reviewSeq) return;
      const selected = this._selectedBaseId();
      if (baseId !== undefined && selected !== null && selected !== baseId) {
        this.closeReview();
        return;
      }
      this._reviewState.set('error');
      const message = messageOf(error, 'The review could not be read.');
      this.reviewReadError = message;
      this._error.set(message);
    }
  }

  public closeReview(): void {
    this.reviewSeq += 1;
    this._reviewSourceId.set(null);
    this._reviewDocuments.set([]);
    this._reviewSyncState.set(null);
    this._reviewRejectedCount.set(0);
    this._reviewFlaggedCount.set(0);
    this._reviewPendingChunkCount.set(0);
    this._reviewState.set('idle');
  }

  public async setDecision(
    documentId: string,
    decision: KnowledgeReviewDecisionWire,
    reason?: string,
  ): Promise<void> {
    const sourceId = this._reviewSourceId();
    if (sourceId === null) return;
    const seq = this.reviewSeq;
    const previous = this._reviewDocuments();
    // Optimistic, so the list answers the click at once; the catch puts the
    // previous verdicts back if the host refused.
    this._reviewDocuments.update((docs) =>
      docs.map((doc) => (doc.id === documentId ? { ...doc, decision } : doc)),
    );
    try {
      await this.rpc.setReviewDecision({
        sourceId,
        documentId,
        decision,
        ...(reason?.trim() ? { reason: reason.trim() } : {}),
      });
      // The source row and the base header count the excluded documents.
      void this.refreshSources();
      void this.reloadBaseTotals();
    } catch (error: unknown) {
      // Another review may be open by now; its rows are not these.
      if (seq === this.reviewSeq) this._reviewDocuments.set(previous);
      this._error.set(messageOf(error, 'The decision was not saved.'));
    }
  }

  public async commitSource(): Promise<void> {
    const sourceId = this._reviewSourceId();
    if (sourceId === null) return;
    const title =
      this._sources().find((source) => source.id === sourceId)?.title ??
      'the source';
    this._busySourceId.set(sourceId);
    this._error.set(null);
    try {
      const stored = await this.rpc.commitSource(sourceId);
      this._commitReceipt.set({ sourceTitle: title, ...stored });
      // It says nothing is searchable yet, which this commit made untrue.
      this.exchange.clearImportReceipt();
      // Storing runs the embed stage, which publishes progress ticks. Leaving
      // the last one on screen would say "Building the local index" under a
      // receipt that says the work is done.
      this._progress.set(null);
      // Another source can be under review by the time this one is stored.
      if (this._reviewSourceId() === sourceId) this.closeReview();
      await this.refreshSources();
      await this.refreshBases();
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The source was not stored.'));
    } finally {
      this._busySourceId.set(null);
    }
  }

  // -------------------------------------------------------------------------
  // Project binding and decision states (see `KnowledgeBindingState`)
  // -------------------------------------------------------------------------

  public refreshBinding(): Promise<void> {
    return this.binding.refreshBinding();
  }

  public setBinding(
    baseId: string,
    enabled: boolean,
    disclosureAcknowledged = false,
  ): Promise<void> {
    return this.binding.setBinding(baseId, enabled, disclosureAcknowledged);
  }

  public setDecisionBranch(
    baseId: string,
    decisionBranch: KnowledgeReleaseBranchWire,
  ): Promise<void> {
    return this.binding.setDecisionBranch(baseId, decisionBranch);
  }

  public refreshDecisionStates(): Promise<void> {
    return this.binding.refreshDecisionStates();
  }

  public setDecisionState(input: KnowledgeDecisionStateInput): Promise<void> {
    return this.binding.setDecisionState(input);
  }

  /** A signal that falls back to `initial` the moment the project changes. */
  private perProject<T>(initial: T): WritableSignal<T> {
    return linkedSignal<string | null, T>({
      source: this.workspaceRoot,
      computation: () => initial,
    });
  }
}
