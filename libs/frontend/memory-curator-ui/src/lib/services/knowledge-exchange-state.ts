import { signal, type Signal, type WritableSignal } from '@angular/core';
import type {
  KnowledgeBaseEntry,
  KnowledgeImportedMemoryWire,
} from '@ptah-extension/shared';
import { messageOf } from './knowledge-error-message';
import type { KnowledgeRpcService } from './knowledge-rpc.service';

/** The most ids the host takes in one discard call. */
const DISCARD_CHUNK_SIZE = 500;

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
  readonly memoryImportIncomplete: boolean;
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

/** What the exchange needs from the `KnowledgeStateService` that owns it. */
export interface KnowledgeExchangeDeps {
  readonly rpc: KnowledgeRpcService;
  readonly workspaceRoot: Signal<string | null>;
  readonly selectedBaseId: Signal<string | null>;
  /** Changes each time the user moves to another base. */
  readonly baseChoice: () => number;
  /** The one error message of the library, shared with every other action. */
  readonly error: WritableSignal<string | null>;
  /** Makes a signal that resets when the project changes. */
  readonly perProject: <T>(initial: T) => WritableSignal<T>;
  /** Clears every receipt of the library, not only the ones held here. */
  readonly dismissReceipts: () => void;
  readonly adoptBase: (base: KnowledgeBaseEntry) => Promise<void>;
  readonly reloadBaseTotals: () => Promise<void>;
}

/**
 * The exchange file of the Knowledge library: export, import, and the memories
 * an import left held for review.
 *
 * `KnowledgeStateService` builds the only instance and exposes its members, so
 * views read that service and never this class.
 */
export class KnowledgeExchangeState {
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
   * that was accepted or discarded since.
   */
  private memoryReadSeq = 0;
  /** True once a view has asked, so a project switch reloads only then. */
  private importedMemoriesRequested = false;

  /** Consent to share the memories of ONE project, so a switch withdraws it. */
  private readonly _includeMemories: WritableSignal<boolean>;
  /** Held in the project that was open at the import, and accepted into it. */
  private readonly _importedMemories: WritableSignal<
    readonly KnowledgeImportedMemoryWire[]
  >;
  private readonly _importedMemoriesTotal: WritableSignal<number>;

  public readonly exportReceipt = this._exportReceipt.asReadonly();
  public readonly importReceipt = this._importReceipt.asReadonly();
  /** True from the click until the save dialog closed and the file is written. */
  public readonly exportBusy = this._exportBusy.asReadonly();
  /** True from the click until the file dialog closed and the file is read. */
  public readonly importBusy = this._importBusy.asReadonly();
  /** The accept or discard that is running; one at a time. */
  public readonly memoryAction = this._memoryAction.asReadonly();
  public readonly memoryReviewReceipt = this._memoryReviewReceipt.asReadonly();
  /** Whether the next export also writes this project's memories. */
  public readonly includeMemories: Signal<boolean>;
  /** Imported memories held for review. Capped by the host; see the total. */
  public readonly importedMemories: Signal<
    readonly KnowledgeImportedMemoryWire[]
  >;
  /** All held memories, which can exceed `importedMemories().length`. */
  public readonly importedMemoriesTotal: Signal<number>;

  public constructor(private readonly deps: KnowledgeExchangeDeps) {
    this._includeMemories = deps.perProject(false);
    this._importedMemories = deps.perProject<
      readonly KnowledgeImportedMemoryWire[]
    >([]);
    this._importedMemoriesTotal = deps.perProject(0);
    this.includeMemories = this._includeMemories.asReadonly();
    this.importedMemories = this._importedMemories.asReadonly();
    this.importedMemoriesTotal = this._importedMemoriesTotal.asReadonly();
  }

  public clearReceipts(): void {
    this._exportReceipt.set(null);
    this._importReceipt.set(null);
    this._memoryReviewReceipt.set(null);
  }

  public clearImportReceipt(): void {
    this._importReceipt.set(null);
  }

  /** Reads the held memories again, but only when a view has asked before. */
  public reloadImportedMemories(): void {
    if (this.importedMemoriesRequested) void this.refreshImportedMemories();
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
   * the host could not write is a failure and says so. Neither a receipt nor
   * an error is shown once the user has moved on.
   */
  public async exportBase(): Promise<void> {
    if (this._exportBusy() || this._importBusy()) return;
    const baseId = this.deps.selectedBaseId();
    if (baseId === null) {
      this.deps.error.set('Choose a knowledge base first.');
      return;
    }
    const movedOn = this.trackNavigation();
    this._exportBusy.set(true);
    this.deps.error.set(null);
    this.deps.dismissReceipts();
    try {
      const result = this._includeMemories()
        ? await this.deps.rpc.exportBase(baseId, {
            includeMemories: true,
            workspaceRoot: this.deps.workspaceRoot(),
          })
        : await this.deps.rpc.exportBase(baseId);
      if (result.failed) {
        if (movedOn()) return;
        this.deps.error.set(
          'The file could not be saved. Check the folder and the free space, then try again.',
        );
        return;
      }
      if (!result.saved) return;
      // Sharing memories is a choice for one file, not a standing setting.
      this._includeMemories.set(false);
      if (movedOn()) return;
      this._exportReceipt.set({
        fileName: result.fileName ?? 'the file',
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        memoryCount: result.memoryCount,
      });
    } catch (error: unknown) {
      // degradation-audit: reported - the error reaches the user through the
      // `error` state below; the bare `return` only drops the failure of an
      // export the user has already moved on from.
      if (movedOn()) return;
      this.deps.error.set(
        messageOf(error, 'The knowledge base was not exported.'),
      );
    } finally {
      this._exportBusy.set(false);
    }
  }

  /**
   * Reads a file the user picks in the host's dialog into a NEW base, and
   * selects it so its sources are on screen for review. When the user has
   * moved on by then, the base is only listed: their choice stays.
   */
  public async importBase(): Promise<void> {
    if (this._exportBusy() || this._importBusy()) return;
    const movedOn = this.trackNavigation();
    this._importBusy.set(true);
    this.deps.error.set(null);
    this.deps.dismissReceipts();
    try {
      const result = await this.deps.rpc.importBase(this.deps.workspaceRoot());
      if (!result.imported) return;
      if (result.base === null) {
        throw new Error('The host did not return the imported base.');
      }
      const memoryImportIncomplete = result.memoryImportIncomplete === true;
      if (result.memoriesImported > 0 || memoryImportIncomplete) {
        void this.refreshImportedMemories();
      }
      if (movedOn()) {
        void this.deps.reloadBaseTotals();
        return;
      }
      this._importReceipt.set({
        baseName: result.base.name,
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        droppedLinkCount: result.droppedLinkCount,
        renamed: result.renamed,
        memoriesImported: result.memoriesImported,
        memoryDuplicateCount: result.memoryDuplicateCount,
        memoryImportIncomplete,
      });
      await this.deps.adoptBase(result.base);
    } catch (error: unknown) {
      if (!movedOn()) {
        this.deps.error.set(
          messageOf(error, 'The knowledge base was not imported.'),
        );
      }
      // A lost response can hide a committed base or held memories.
      void this.deps.reloadBaseTotals();
      void this.refreshImportedMemories();
    } finally {
      this._importBusy.set(false);
    }
  }

  /** Answers whether the user has chosen another base or project since. */
  private trackNavigation(): () => boolean {
    const root = this.deps.workspaceRoot();
    const choice = this.deps.baseChoice();
    return () =>
      this.deps.workspaceRoot() !== root || this.deps.baseChoice() !== choice;
  }

  // -------------------------------------------------------------------------
  // Imported memories
  // -------------------------------------------------------------------------

  /** Reads the memories that wait for review. It never accepts one. */
  public async refreshImportedMemories(): Promise<void> {
    this.importedMemoriesRequested = true;
    const root = this.deps.workspaceRoot();
    const seq = ++this.memoryReadSeq;
    const stale = () =>
      seq !== this.memoryReadSeq || this.deps.workspaceRoot() !== root;
    try {
      const { items, total } = await this.deps.rpc.listImportedMemories(root);
      if (stale()) return;
      this._importedMemories.set(items);
      this._importedMemoriesTotal.set(total);
    } catch (error: unknown) {
      // Never replace the message of the action that asked for this read.
      if (!stale() && this.deps.error() === null) {
        this.deps.error.set(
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
      const { restored } = await this.deps.rpc.acceptImportedMemories(
        ids,
        this.deps.workspaceRoot(),
      );
      this.dropImportedMemories(ids);
      if (restored > 0) {
        this._memoryReviewReceipt.set({ kind: 'accept', count: restored });
      }
      if (restored < ids.length) {
        this.deps.error.set(
          `Accepted ${restored} of ${ids.length}. The rest are no longer held for review.`,
        );
      }
    } catch (error: unknown) {
      this.deps.error.set(messageOf(error, 'The memories were not accepted.'));
    }
    await this.endMemoryAction();
  }

  /**
   * Sends the ids in parts the host accepts. It stops at the first failure and
   * keeps the rows it did not settle. The host skips a memory that is no longer
   * held, so the receipt counts what it deleted, not what was asked.
   */
  private async discardMemories(
    requested: readonly string[],
    memoryId: string | null,
  ): Promise<void> {
    const ids = this.onlyListed(requested);
    if (ids.length === 0 || this._memoryAction() !== null) return;
    this.startMemoryAction({ kind: 'discard', memoryId });
    const root = this.deps.workspaceRoot();
    let count = 0;
    try {
      for (let start = 0; start < ids.length; start += DISCARD_CHUNK_SIZE) {
        const chunk = ids.slice(start, start + DISCARD_CHUNK_SIZE);
        const { discarded } = await this.deps.rpc.discardImportedMemories(
          chunk,
          root,
        );
        this.dropImportedMemories(chunk);
        count += discarded;
      }
      if (count < ids.length) {
        this.deps.error.set(
          `Discarded ${count} of ${ids.length}. The rest are no longer held for review.`,
        );
      }
    } catch (error: unknown) {
      this.deps.error.set(messageOf(error, 'The memories were not discarded.'));
    }
    if (count > 0) this._memoryReviewReceipt.set({ kind: 'discard', count });
    await this.endMemoryAction();
  }

  private startMemoryAction(action: KnowledgeMemoryAction): void {
    this._memoryAction.set(action);
    this.deps.error.set(null);
    this.deps.dismissReceipts();
  }

  private async endMemoryAction(): Promise<void> {
    await this.refreshImportedMemories();
    this._memoryAction.set(null);
  }

  private listedMemoryIds(): readonly string[] {
    return this._importedMemories().map((memory) => memory.id);
  }

  /** Only memories the user can see may be accepted or discarded. */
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
}
