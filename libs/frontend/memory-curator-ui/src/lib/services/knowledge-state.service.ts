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
  type KnowledgeImportedMemoryWire,
  type KnowledgeProgressPayload,
  type KnowledgeDecisionStateWire,
  type KnowledgeReleaseBranchWire,
  type KnowledgeReviewDecisionWire,
  type KnowledgeReviewDocument,
  type KnowledgeSourceEntry,
  type KnowledgeSourceKindWire,
  type KnowledgeSyncStateWire,
} from '@ptah-extension/shared';
import { KnowledgeRpcService } from './knowledge-rpc.service';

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

/** What an export wrote. The file name only: the folder never reaches the UI. */
export interface KnowledgeExportReceipt {
  readonly fileName: string;
  readonly sourceCount: number;
  readonly documentCount: number;
  readonly memoryCount: number;
}

/** What an import read. All of it still waits for the user's review. */
export interface KnowledgeImportReceipt {
  readonly baseName: string;
  readonly sourceCount: number;
  readonly documentCount: number;
  readonly droppedLinkCount: number;
  readonly renamed: boolean;
  readonly memoriesImported: number;
  readonly memoryDuplicateCount: number;
}

/** The review action that is running. `memoryId: null` is the whole list. */
export interface KnowledgeMemoryAction {
  readonly kind: 'accept' | 'discard';
  readonly memoryId: string | null;
}

/** How many imported memories the last review action accepted or discarded. */
export interface KnowledgeMemoryReviewReceipt {
  readonly kind: 'accept' | 'discard';
  readonly count: number;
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
  /** Numbers each binding read; only the newest one may write its result. */
  private bindingReadSeq = 0;
  /** Numbers each binding write when it starts; only the newest may apply. */
  private bindingWriteStarted = 0;
  /**
   * Counts the binding writes whose result was applied. A read that began
   * before one of them may hold the setting from before it, so it drops its
   * result when this count moved.
   */
  private bindingWriteApplied = 0;
  /** Counts the binding writes whose failure was shown. */
  private bindingWriteFailures = 0;
  /** Counts the binding writes that were sent and have not ended. */
  private bindingWritesInFlight = 0;
  /**
   * The project in which a write reached the host but lost its place to a newer
   * write. The screen may hold neither result, so it reads again when the last
   * write has ended and no applied write has cleared this mark.
   */
  private bindingResyncRoot: string | null | undefined = undefined;

  private readonly _progress = signal<KnowledgeProgressPayload | null>(null);
  private readonly _busySourceId = signal<string | null>(null);
  private readonly _error = signal<string | null>(null);
  private readonly _commitReceipt = signal<KnowledgeCommitReceipt | null>(null);
  private readonly _deletionReceipt = signal<KnowledgeDeletionReceipt | null>(
    null,
  );
  private readonly _exportReceipt = signal<KnowledgeExportReceipt | null>(null);
  private readonly _importReceipt = signal<KnowledgeImportReceipt | null>(null);
  private readonly _exportBusy = signal(false);
  private readonly _importBusy = signal(false);

  private readonly _memoryAction = signal<KnowledgeMemoryAction | null>(null);
  private readonly _memoryReviewReceipt =
    signal<KnowledgeMemoryReviewReceipt | null>(null);
  /**
   * Numbers each read of the held memories and each local removal from them.
   * Only the newest read may write, so an older one cannot bring back a memory
   * that was accepted since: Discard on that row would delete an active memory.
   */
  private memoryReadSeq = 0;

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

  // Everything below describes ONE project, so it resets with the root.
  private readonly _boundBaseId = this.perProject<string | null>(null);
  private readonly _bindingEnabled = this.perProject(false);
  private readonly _disclosureAckAt = this.perProject<number | null>(null);
  /** Consent to share the memories of ONE project, so a switch withdraws it. */
  private readonly _includeMemories = this.perProject(false);
  private readonly _decisionBranch =
    this.perProject<KnowledgeReleaseBranchWire | null>(null);
  private readonly _decisionAreas = this.perProject<readonly string[]>([]);
  private readonly _decisionStates = this.perProject<
    readonly KnowledgeDecisionStateWire[]
  >([]);

  /** Held in the project that was open at the import, and accepted into it. */
  private readonly _importedMemories = this.perProject<
    readonly KnowledgeImportedMemoryWire[]
  >([]);
  private readonly _importedMemoriesTotal = this.perProject(0);

  /** What a view has asked for, so a project switch reloads only that. */
  private bindingRequested = false;
  private decisionStatesRequested = false;
  private importedMemoriesRequested = false;
  private lastWorkspaceRoot = this.workspaceRoot();

  public constructor() {
    // This service is built at startup on every host, because it handles
    // pushes. It must therefore call nothing until a view has.
    effect(() => {
      const root = this.workspaceRoot();
      if (root === this.lastWorkspaceRoot) return;
      this.lastWorkspaceRoot = root;
      untracked(() => {
        if (this.bindingRequested) void this.refreshBinding();
        if (this.decisionStatesRequested) void this.refreshDecisionStates();
        if (this.importedMemoriesRequested) void this.refreshImportedMemories();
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
  public readonly exportReceipt = this._exportReceipt.asReadonly();
  public readonly importReceipt = this._importReceipt.asReadonly();
  /** True from the click until the save dialog closed and the file is written. */
  public readonly exportBusy = this._exportBusy.asReadonly();
  /** True from the click until the file dialog closed and the file is read. */
  public readonly importBusy = this._importBusy.asReadonly();
  /** Whether the next export also writes this project's memories. */
  public readonly includeMemories = this._includeMemories.asReadonly();
  /** Imported memories held for review. Capped by the host; see the total. */
  public readonly importedMemories = this._importedMemories.asReadonly();
  /** All held memories, which can exceed `importedMemories().length`. */
  public readonly importedMemoriesTotal =
    this._importedMemoriesTotal.asReadonly();
  /** The accept or discard that is running; one at a time. */
  public readonly memoryAction = this._memoryAction.asReadonly();
  public readonly memoryReviewReceipt = this._memoryReviewReceipt.asReadonly();
  public readonly boundBaseId = this._boundBaseId.asReadonly();
  public readonly bindingEnabled = this._bindingEnabled.asReadonly();
  public readonly disclosureAckAt = this._disclosureAckAt.asReadonly();
  /**
   * The decision state the user set for this project, or `null` for "not set".
   *
   * `null` is not `'open'`: it means the gate falls back to the workspace
   * decision record, which version 1 never writes, so the effective branch is
   * `open` either way — but only one of the two is a choice the user made.
   */
  public readonly decisionBranch = this._decisionBranch.asReadonly();

  /** Every area the gate knows, whether or not the user has set one. */
  public readonly decisionAreas = this._decisionAreas.asReadonly();

  /**
   * Only the areas the user HAS set. An absent area means "not set", which is
   * not the same as `open`: cleared falls back to the workspace decision
   * record, and `open` is the user saying the question is still open.
   */
  public readonly decisionStates = this._decisionStates.asReadonly();

  /** The state for one area, or `null` when the user has not set it. */
  public decisionStateFor(area: string): KnowledgeDecisionStateWire | null {
    return this._decisionStates().find((state) => state.area === area) ?? null;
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
      void this.onPrepareReachedReview(payload.sourceId);
    }
  }

  private async onPrepareReachedReview(sourceId: string): Promise<void> {
    this._progress.set(null);
    await this.refreshSources();
    await this.openReview(sourceId);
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
    this._exportReceipt.set(null);
    this._importReceipt.set(null);
    this._memoryReviewReceipt.set(null);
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
        await this.selectBase(shown[0].id);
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
    // Rows of the base that was shown must not stay actionable under the new
    // header while the new rows load, or after that read fails.
    if (this._selectedBaseId() !== baseId) this._sources.set([]);
    this._selectedBaseId.set(baseId);
    this.closeReview();
    this._progress.set(null);
    await this.refreshSources();
  }

  // -------------------------------------------------------------------------
  // Export and import
  // -------------------------------------------------------------------------

  public setIncludeMemories(include: boolean): void {
    this._includeMemories.set(include);
  }

  /**
   * Writes the selected base to a file the user picks in the host's dialog.
   * A closed dialog is a choice, not a failure: it leaves no message. A file
   * the host could not write is a failure and says so.
   */
  public async exportBase(): Promise<void> {
    if (this._exportBusy() || this._importBusy()) return;
    const baseId = this._selectedBaseId();
    if (baseId === null) {
      this._error.set('Choose a knowledge base first.');
      return;
    }
    this._exportBusy.set(true);
    this._error.set(null);
    this.dismissReceipts();
    try {
      const result = this._includeMemories()
        ? await this.rpc.exportBase(baseId, {
            includeMemories: true,
            workspaceRoot: this.workspaceRoot(),
          })
        : await this.rpc.exportBase(baseId);
      if (result.failed) {
        this._error.set(
          'The file could not be saved. Check the folder and the free space, then try again.',
        );
        return;
      }
      if (!result.saved) return;
      // Sharing memories is a choice for one file, not a standing setting.
      this._includeMemories.set(false);
      this._exportReceipt.set({
        fileName: result.fileName ?? 'the file',
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        memoryCount: result.memoryCount,
      });
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The knowledge base was not exported.'));
    } finally {
      this._exportBusy.set(false);
    }
  }

  /**
   * Reads a file the user picks in the host's dialog into a NEW base, and
   * selects it so its sources are on screen for review.
   */
  public async importBase(): Promise<void> {
    if (this._exportBusy() || this._importBusy()) return;
    this._importBusy.set(true);
    this._error.set(null);
    this.dismissReceipts();
    try {
      const result = await this.rpc.importBase(this.workspaceRoot());
      if (!result.imported) return;
      if (result.base === null) {
        throw new Error('The host did not return the imported base.');
      }
      this._importReceipt.set({
        baseName: result.base.name,
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        droppedLinkCount: result.droppedLinkCount,
        renamed: result.renamed,
        memoriesImported: result.memoriesImported,
        memoryDuplicateCount: result.memoryDuplicateCount,
      });
      if (result.memoriesImported > 0) void this.refreshImportedMemories();
      await this.adoptBase(result.base);
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The knowledge base was not imported.'));
      // The host stores the base first and then the memories, so a failure can
      // leave a new base and some held memories behind. Show what is there.
      void this.reloadBaseTotals();
      void this.refreshImportedMemories();
    } finally {
      this._importBusy.set(false);
    }
  }

  // -------------------------------------------------------------------------
  // Imported memories
  // -------------------------------------------------------------------------

  /** Reads the memories that wait for review. It never accepts one. */
  public async refreshImportedMemories(): Promise<void> {
    this.importedMemoriesRequested = true;
    const root = this.workspaceRoot();
    const seq = ++this.memoryReadSeq;
    const stale = () =>
      seq !== this.memoryReadSeq || this.workspaceRoot() !== root;
    try {
      const { items, total } = await this.rpc.listImportedMemories(root);
      if (stale()) return;
      this._importedMemories.set(items);
      this._importedMemoriesTotal.set(total);
    } catch (error: unknown) {
      // Never replace the message of the action that asked for this read.
      if (!stale() && this._error() === null) {
        this._error.set(
          messageOf(error, 'The imported memories could not be read.'),
        );
      }
    }
  }

  public async acceptImportedMemories(ids: readonly string[]): Promise<void> {
    await this.acceptMemories(ids, ids.length === 1 ? ids[0] : null);
  }

  /** Accepts the memories that are listed now, not the ones beyond the cap. */
  public async acceptAllImportedMemories(): Promise<void> {
    await this.acceptMemories(this.listedMemoryIds(), null);
  }

  public async discardImportedMemory(id: string): Promise<void> {
    await this.discardMemories([id], id);
  }

  /** Discards the memories that are listed now, not the ones beyond the cap. */
  public async discardAllImportedMemories(): Promise<void> {
    await this.discardMemories(this.listedMemoryIds(), null);
  }

  private async acceptMemories(
    requested: readonly string[],
    memoryId: string | null,
  ): Promise<void> {
    const ids = this.onlyListed(requested);
    if (ids.length === 0 || this._memoryAction() !== null) return;
    this.startMemoryAction({ kind: 'accept', memoryId });
    try {
      const { restored } = await this.rpc.acceptImportedMemories(
        ids,
        this.workspaceRoot(),
      );
      this.dropImportedMemories(ids);
      if (restored > 0) {
        this._memoryReviewReceipt.set({ kind: 'accept', count: restored });
      }
      if (restored < ids.length) {
        this._error.set(
          `Accepted ${restored} of ${ids.length}. The rest are no longer held for review.`,
        );
      }
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The memories were not accepted.'));
    }
    await this.endMemoryAction();
  }

  /** One call per memory. It stops at the first failure and keeps the rest. */
  private async discardMemories(
    requested: readonly string[],
    memoryId: string | null,
  ): Promise<void> {
    const ids = this.onlyListed(requested);
    if (ids.length === 0 || this._memoryAction() !== null) return;
    this.startMemoryAction({ kind: 'discard', memoryId });
    let count = 0;
    try {
      for (const id of ids) {
        await this.rpc.discardImportedMemory(id);
        this.dropImportedMemories([id]);
        count += 1;
      }
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The memories were not discarded.'));
    }
    if (count > 0) this._memoryReviewReceipt.set({ kind: 'discard', count });
    await this.endMemoryAction();
  }

  private startMemoryAction(action: KnowledgeMemoryAction): void {
    this._memoryAction.set(action);
    this._error.set(null);
    this.dismissReceipts();
  }

  private async endMemoryAction(): Promise<void> {
    await this.refreshImportedMemories();
    this._memoryAction.set(null);
  }

  private listedMemoryIds(): readonly string[] {
    return this._importedMemories().map((memory) => memory.id);
  }

  /** Discard deletes ANY memory by id, so only listed ids may reach the host. */
  private onlyListed(ids: readonly string[]): readonly string[] {
    const listed = new Set(this.listedMemoryIds());
    return ids.filter((id) => listed.has(id));
  }

  /** Takes settled rows off the screen even when the next read fails. */
  private dropImportedMemories(ids: readonly string[]): void {
    this.memoryReadSeq += 1;
    const settled = new Set(ids);
    const before = this._importedMemories();
    const after = before.filter((memory) => !settled.has(memory.id));
    this._importedMemories.set(after);
    this._importedMemoriesTotal.update((total) =>
      Math.max(after.length, total - (before.length - after.length)),
    );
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

  public async openReview(sourceId: string): Promise<void> {
    this._reviewSourceId.set(sourceId);
    this._reviewState.set('loading');
    try {
      const review = await this.rpc.getReview(sourceId);
      this._reviewDocuments.set(review.documents);
      this._reviewSyncState.set(review.syncState);
      this._reviewRejectedCount.set(review.rejectedCount);
      this._reviewFlaggedCount.set(review.flaggedCount);
      this._reviewPendingChunkCount.set(review.pendingChunkCount);
      this._reviewState.set('ready');
    } catch (error: unknown) {
      this._reviewState.set('error');
      this._error.set(messageOf(error, 'The review could not be read.'));
    }
  }

  public closeReview(): void {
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
      this._reviewDocuments.set(previous);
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
      this._importReceipt.set(null);
      // Storing runs the embed stage, which publishes progress ticks. Leaving
      // the last one on screen would say "Building the local index" under a
      // receipt that says the work is done.
      this._progress.set(null);
      this.closeReview();
      await this.refreshSources();
      await this.refreshBases();
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The source was not stored.'));
    } finally {
      this._busySourceId.set(null);
    }
  }

  // -------------------------------------------------------------------------
  // Project binding (U8)
  // -------------------------------------------------------------------------

  public refreshBinding(): Promise<void> {
    return this.readBinding(false);
  }

  /**
   * `keepWriteError` is for the read that follows a write: a failure of that
   * read must not replace the message of a write that failed.
   */
  private async readBinding(keepWriteError: boolean): Promise<void> {
    this.bindingRequested = true;
    const root = this.workspaceRoot();
    const seq = ++this.bindingReadSeq;
    const applied = this.bindingWriteApplied;
    const failures = this.bindingWriteFailures;
    // A response is old when the project changed or when a newer read began.
    const isOld = (): boolean =>
      this.workspaceRoot() !== root || seq !== this.bindingReadSeq;
    // A write that was applied after this read began leaves the response
    // without its effect. A write result only describes one base, so the
    // screen needs a read that began after the write.
    const isBeforeWrite = (): boolean => applied !== this.bindingWriteApplied;
    try {
      const binding = await this.rpc.getBinding({ workspaceRoot: root });
      if (isOld()) return;
      if (isBeforeWrite()) return this.readBinding(keepWriteError);
      this._boundBaseId.set(binding.baseId);
      this._bindingEnabled.set(binding.enabled);
      this._disclosureAckAt.set(binding.disclosureAckAt);
      this._decisionBranch.set(binding.decisionBranch);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` above only drops a response that a newer
      // read or a project switch has replaced.
      if (isOld()) return;
      if (isBeforeWrite()) return this.readBinding(keepWriteError);
      // A write failed after this read began. Its message tells the user what
      // to do, so a read failure does not replace it.
      if (failures !== this.bindingWriteFailures) return;
      // The read that follows a failed write keeps that write's message.
      if (keepWriteError && this._error() !== null) return;
      this._error.set(
        messageOf(error, 'The project setting could not be read.'),
      );
    }
  }

  /**
   * Turn a base on or off for this project.
   *
   * `disclosureAcknowledged` is passed only when enabling: the host refuses to
   * turn a base on until the user has seen that retrieved passages are sent to
   * the chat model (U8). Turning one off needs no acknowledgement.
   */
  public async setBinding(
    baseId: string,
    enabled: boolean,
    disclosureAcknowledged = false,
  ): Promise<void> {
    const root = this.workspaceRoot();
    await this.writeBinding(
      baseId,
      root,
      () =>
        this.rpc.setBinding({
          baseId,
          workspaceRoot: root,
          enabled,
          ...(enabled ? { disclosureAcknowledged } : {}),
        }),
      'The project setting was not changed.',
    );
  }

  /**
   * Records the decision state for this project.
   *
   * It rides on `setBinding` rather than a method of its own, because the state
   * belongs to the same binding row: there is one answer per project, not one
   * per base. Turning a base off never clears it.
   */
  public async setDecisionBranch(
    baseId: string,
    decisionBranch: KnowledgeReleaseBranchWire,
  ): Promise<void> {
    // The decision rides on the binding row of the base that is ON, not on the
    // one the picker happens to show: the gate reads the enabled row, so a
    // decision written anywhere else would be inert, and writing it against
    // another base would report that base as off for the project.
    const target = this._boundBaseId() ?? baseId;
    const enabled = this._bindingEnabled() && this._boundBaseId() === target;
    const root = this.workspaceRoot();
    await this.writeBinding(
      target,
      root,
      () =>
        this.rpc.setBinding({
          baseId: target,
          workspaceRoot: root,
          enabled,
          // Re-stating an enable needs the acknowledgement again; the host keeps
          // the earlier one, so this only matters for a base enabled before.
          ...(enabled ? { disclosureAcknowledged: true } : {}),
          decisionBranch,
        }),
      'The decision state was not saved.',
    );
  }

  /**
   * Sends one binding write and shows its result, unless the project changed
   * or a newer write began. A newer write decides what the screen shows, so an
   * older result, or an older failure, must not replace it.
   */
  private async writeBinding(
    baseId: string,
    root: string | null,
    send: () => Promise<BindingResult>,
    failure: string,
  ): Promise<void> {
    const write = ++this.bindingWriteStarted;
    this.bindingWritesInFlight += 1;
    try {
      const result = await send();
      if (this.workspaceRoot() !== root) return;
      if (write !== this.bindingWriteStarted) {
        // It reached the host. If the newer write fails, the screen needs a read.
        this.bindingResyncRoot = root;
        return;
      }
      // The mark stays: another write may still be in flight, and the host may
      // have handled the writes in another order than their answers came back.
      this.bindingWriteApplied += 1;
      this.applyBinding(baseId, result);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` only drops a failure of a write that a
      // newer write or a project switch has replaced.
      if (this.workspaceRoot() !== root || write !== this.bindingWriteStarted) {
        return;
      }
      this._error.set(messageOf(error, failure));
      this.bindingWriteFailures += 1;
    } finally {
      this.bindingWritesInFlight -= 1;
      if (
        this.bindingWritesInFlight === 0 &&
        this.bindingResyncRoot !== undefined
      ) {
        const resync = this.bindingResyncRoot === this.workspaceRoot();
        this.bindingResyncRoot = undefined;
        if (resync) void this.readBinding(true);
      }
    }
  }

  /** Loads every per-area decision state for the open project. */
  public async refreshDecisionStates(): Promise<void> {
    this.decisionStatesRequested = true;
    const root = this.workspaceRoot();
    // U11: version 1 keys the states on the workspace root, so there is
    // nothing to read without one. Silent, not an error: no project open is an
    // ordinary state, not a failure.
    if (!root) {
      this._decisionAreas.set([]);
      this._decisionStates.set([]);
      return;
    }
    try {
      const result = await this.rpc.listDecisionStates({ workspaceRoot: root });
      // A slower earlier response must not land under a newer project.
      if (this.workspaceRoot() !== root) return;
      this._decisionAreas.set(result.areas);
      this._decisionStates.set(result.states);
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through
      // `_error`; the bare `return` above only drops a response for a project
      // they have already navigated away from.
      if (this.workspaceRoot() !== root) return;
      this._error.set(
        messageOf(error, 'The decision states could not be read.'),
      );
    }
  }

  /**
   * Sets or clears one area's state.
   *
   * `branch: null` CLEARS it. The class or product travels with the branch
   * because the retrieval gate licenses vendors from those fields: a branch on
   * its own moves `product-accepted` no further than `open`.
   *
   * This never writes to `.ptah/scope-decisions.md`. That file is the user's
   * document and Ptah does not edit it.
   */
  public async setDecisionState(input: {
    readonly area: string;
    readonly branch: KnowledgeReleaseBranchWire | null;
    readonly choice?: string | null;
    readonly className?: string | null;
  }): Promise<void> {
    const root = this.workspaceRoot();
    if (!root) return;
    try {
      const result = await this.rpc.setDecisionState({
        workspaceRoot: root,
        area: input.area,
        branch: input.branch,
        choice: input.choice ?? null,
        className: input.className ?? null,
      });
      if (this.workspaceRoot() !== root) return;
      this._decisionAreas.set(result.areas);
      this._decisionStates.set(result.states);
    } catch (error: unknown) {
      this._error.set(messageOf(error, 'The decision state was not saved.'));
    }
  }

  private applyBinding(
    baseId: string,
    result: {
      readonly enabled: boolean;
      readonly disclosureAckAt: number | null;
      readonly decisionBranch: KnowledgeReleaseBranchWire | null;
    },
  ): void {
    this._disclosureAckAt.set(result.disclosureAckAt);
    this._decisionBranch.set(result.decisionBranch);
    if (result.enabled) {
      this._bindingEnabled.set(true);
      this._boundBaseId.set(baseId);
      return;
    }
    // A write that turned nothing on only speaks for the project when it
    // concerned the base that was on. Otherwise another base is still on and
    // saying "none" here would hide it.
    if (this._boundBaseId() === null || this._boundBaseId() === baseId) {
      this._bindingEnabled.set(false);
      this._boundBaseId.set(null);
    }
  }

  /** A signal that falls back to `initial` the moment the project changes. */
  private perProject<T>(initial: T): WritableSignal<T> {
    return linkedSignal<string | null, T>({
      source: this.workspaceRoot,
      computation: () => initial,
    });
  }
}

interface BindingResult {
  readonly enabled: boolean;
  readonly disclosureAckAt: number | null;
  readonly decisionBranch: KnowledgeReleaseBranchWire | null;
}

function messageOf(error: unknown, fallback: string): string {
  if (error instanceof Error && error.message.trim() !== '') {
    return error.message;
  }
  return fallback;
}
