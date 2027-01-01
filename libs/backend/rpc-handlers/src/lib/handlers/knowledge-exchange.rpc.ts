import { constants as fsConstants } from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { RpcUserError, type Logger } from '@ptah-extension/vscode-core';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  MemoryExchangeError,
  assertMemoriesHaveWorkspace,
  buildMemoryExportSection,
  importMemoryExportSection,
  parseMemoryExportSection,
  type MemoryStore,
} from '@ptah-extension/memory-curator';
import type {
  IFileDialog,
  ISaveDialogProvider,
  SaveFileOptions,
  SaveFileResult,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  KnowledgeExchangeError,
  MAX_EXCHANGE_FILE_BYTES,
  buildKnowledgeExport,
  importKnowledgeExport,
  parseKnowledgeExport,
  type KnowledgeBaseRow,
  type KnowledgePipeline,
  type KnowledgeStore,
} from '@ptah-extension/knowledge-ingestion';
import type {
  KnowledgeBaseEntry,
  KnowledgeDiscardImportedMemoriesParams,
  KnowledgeDiscardImportedMemoriesResult,
  KnowledgeExportBaseParams,
  KnowledgeExportBaseResult,
  KnowledgeImportBaseResult,
  KnowledgeImportedMemoryWire,
  KnowledgeListImportedMemoriesResult,
} from '@ptah-extension/shared';
import { findOpenWorkspaceRoot } from '../utils/workspace-authorization';

/** A file name for the save dialog: lower case, letters, digits and dashes. */
function exportFileName(baseName: string): string {
  const slug = baseName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
  return `${slug || 'knowledge-base'}.ptahkb.json`;
}

const EXCHANGE_FILE_FILTERS: Record<string, string[]> = {
  'Ptah knowledge base': ['json'],
};

/** How many held-back memories one `knowledge:listImportedMemories` returns. */
const IMPORTED_MEMORIES_LIMIT = 100;

/**
 * The most text, in characters, that one answer of the held memories carries.
 * One memory can hold about 6 MiB of text, so the count of items alone does
 * not bound the answer.
 */
const IMPORTED_MEMORIES_TEXT_BUDGET = 2 * 1024 * 1024;

/** The characters of every text field of one held memory. */
function textLength(item: {
  subject: string | null;
  content: string;
  request: string | null;
  investigated: string | null;
  learned: string | null;
  completed: string | null;
  nextSteps: string | null;
  concepts: readonly string[];
  files: readonly string[];
  passages: readonly string[];
}): number {
  const fields = [
    item.subject,
    item.content,
    item.request,
    item.investigated,
    item.learned,
    item.completed,
    item.nextSteps,
    ...item.concepts,
    ...item.files,
    ...item.passages,
  ];
  return fields.reduce((sum, text) => sum + (text?.length ?? 0), 0);
}

/** The size of one read from the chosen file. */
const READ_CHUNK_BYTES = 1024 * 1024;

/**
 * The export and import of a knowledge base file, with its optional memory
 * section. `KnowledgeRpcHandlers` builds it from its own collaborators.
 */
export class KnowledgeExchangeRpc {
  private importing = false;
  /** The sources that the running import created. Empty when none runs. */
  private readonly importingSources = new Set<string>();

  constructor(
    private readonly logger: Logger,
    private readonly store: KnowledgeStore,
    private readonly pipeline: KnowledgePipeline,
    private readonly workspaceProvider: IWorkspaceProvider,
    private readonly toWireBase: (base: KnowledgeBaseRow) => KnowledgeBaseEntry,
    private readonly saveDialog?: ISaveDialogProvider | null,
    private readonly fileDialog?: IFileDialog | null,
    private readonly memoryStore?: MemoryStore | null,
  ) {}

  /** `true` while the import that created this source still runs. */
  isImporting(sourceId: string): boolean {
    return this.importingSources.has(sourceId);
  }

  /**
   * The open folder that `requested` names, in its original spelling. `null`
   * means no workspace. A child of an open folder is refused as well: memories
   * belong to a workspace root, so nothing would be found under a child.
   */
  private openRoot(requested: string | null): string | null {
    if (requested === null) return null;
    const root = findOpenWorkspaceRoot(requested, this.workspaceProvider);
    if (root === undefined) {
      throw new RpcUserError(
        'Workspace not authorized',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
    return root;
  }

  /**
   * Turns the exchange libraries' fixed, user-readable errors into RPC errors.
   * Anything else falls through to the generic failure in the handler, because a
   * filesystem or database error can carry an absolute path.
   */
  private exchange<T>(run: () => T): T {
    try {
      return run();
    } catch (error) {
      if (
        error instanceof KnowledgeExchangeError ||
        error instanceof MemoryExchangeError
      ) {
        throw new RpcUserError(error.message, 'INVALID_PARAMS');
      }
      throw error;
    }
  }

  private async exchangeAsync<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof KnowledgeExchangeError) {
        throw new RpcUserError(error.message, 'INVALID_PARAMS');
      }
      throw error;
    }
  }

  async exportBase({
    baseId,
    includeMemories,
    workspaceRoot,
  }: KnowledgeExportBaseParams): Promise<KnowledgeExportBaseResult> {
    const base = this.store.getBase(baseId);
    if (!base)
      throw new RpcUserError('Unknown knowledge base', 'INVALID_PARAMS');
    if (!this.saveDialog) {
      throw new RpcUserError(
        'Exporting a knowledge base is not available on this host',
        'INVALID_PARAMS',
      );
    }
    // The home folder is removed from document and memory text as well.
    const extraLocalRoots = [os.homedir()];
    const memories = includeMemories
      ? this.memorySection(
          this.openRoot(workspaceRoot ?? null),
          extraLocalRoots,
        )
      : null;
    const built = this.exchange(() =>
      buildKnowledgeExport(this.store, baseId, {
        extraLocalRoots,
        // A file without memories has no `memories` key at all.
        ...(memories && memories.count > 0
          ? { memoriesSection: memories.section }
          : {}),
      }),
    );
    const outcome = await this.saveToFile(this.saveDialog, {
      defaultFilename: exportFileName(base.name),
      filters: EXCHANGE_FILE_FILTERS,
      title: 'Export knowledge base',
      content: Buffer.from(built.json, 'utf8'),
      // The file holds documents and memories of the user.
      private: true,
    });
    if (outcome.status === 'failed') {
      this.logger.error('[knowledge] The export file could not be written');
    }
    return {
      saved: outcome.status === 'saved',
      failed: outcome.status === 'failed',
      // The folder the user chose stays on the host.
      fileName:
        outcome.status === 'saved' ? nodePath.basename(outcome.path) : null,
      sourceCount: built.sourceCount,
      documentCount: built.documentCount,
      memoryCount: memories?.count ?? 0,
      byteSize: built.byteSize,
    };
  }

  /** A host without `saveFile` reports every unsaved file as cancelled. */
  private async saveToFile(
    saveDialog: ISaveDialogProvider,
    options: SaveFileOptions,
  ): Promise<SaveFileResult> {
    if (saveDialog.saveFile) return saveDialog.saveFile(options);
    const path = await saveDialog.showSaveAndWrite(options);
    return path === null ? { status: 'cancelled' } : { status: 'saved', path };
  }

  private memorySection(
    workspaceRoot: string | null,
    extraLocalRoots: readonly string[],
  ): ReturnType<typeof buildMemoryExportSection> {
    const { memoryStore } = this;
    if (!memoryStore) {
      throw new RpcUserError(
        'Exporting memories is not available on this host',
        'INVALID_PARAMS',
      );
    }
    return this.exchange(() =>
      buildMemoryExportSection(memoryStore, { workspaceRoot, extraLocalRoots }),
    );
  }

  async importBase(
    requestedRoot: string | null,
  ): Promise<KnowledgeImportBaseResult> {
    if (!this.fileDialog) {
      throw new RpcUserError(
        'Importing a knowledge base is not available on this host',
        'INVALID_PARAMS',
      );
    }
    // `memory:restoreQuarantined` refuses a root that is not open, so a memory
    // held there could not be accepted.
    const workspaceRoot = this.openRoot(requestedRoot);
    if (this.importing) {
      throw new RpcUserError('An import is already running', 'INVALID_PARAMS');
    }
    this.importing = true;
    try {
      const [file] = await this.fileDialog.openFiles({
        multiple: false,
        title: 'Import knowledge base',
        filters: EXCHANGE_FILE_FILTERS,
      });
      if (file === undefined) {
        return {
          imported: false,
          base: null,
          sourceCount: 0,
          documentCount: 0,
          droppedLinkCount: 0,
          renamed: false,
          memoriesImported: 0,
          memoryDuplicateCount: 0,
        };
      }
      const raw = await this.readExchangeFile(file);
      const parsed = this.exchange(() => parseKnowledgeExport(raw));
      // The whole file is validated before the first write.
      const storeMemories = this.prepareMemoryImport(
        parsed.memories,
        workspaceRoot,
      );
      const result = await this.exchangeAsync(() =>
        importKnowledgeExport(
          {
            store: this.store,
            pipeline: this.pipeline,
            onSourceAdded: (id) => this.importingSources.add(id),
          },
          parsed,
        ),
      );
      // A failed memory write may also make the shared database unreadable.
      // Capture the committed base while it is still available.
      const base = this.store.getBase(result.baseId);
      return {
        imported: true,
        base: base ? this.toWireBase(base) : null,
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        droppedLinkCount: result.droppedLinkCount,
        renamed: result.renamed,
        ...(await storeMemories()),
      };
    } finally {
      this.importing = false;
      this.importingSources.clear();
    }
  }

  /**
   * Validates the memory section now and returns the write for later. The write
   * stores every memory held back for review; nothing here can activate one.
   */
  private prepareMemoryImport(
    raw: unknown,
    workspaceRoot: string | null,
  ): () => Promise<
    Pick<
      KnowledgeImportBaseResult,
      'memoriesImported' | 'memoryDuplicateCount' | 'memoryImportIncomplete'
    >
  > {
    if (raw === undefined) {
      return async () => ({ memoriesImported: 0, memoryDuplicateCount: 0 });
    }
    const { memoryStore } = this;
    if (!memoryStore) {
      throw new RpcUserError(
        'This file holds memories, and this host cannot import them',
        'INVALID_PARAMS',
      );
    }
    const section = this.exchange(() => {
      const parsed = parseMemoryExportSection(raw);
      assertMemoriesHaveWorkspace(parsed, workspaceRoot);
      return parsed;
    });
    return async () => {
      const counts = { memoriesImported: 0, memoryDuplicateCount: 0 };
      try {
        await importMemoryExportSection(memoryStore, section, {
          workspaceRoot,
          onProgress: (imported, duplicates) => {
            counts.memoriesImported = imported;
            counts.memoryDuplicateCount = duplicates;
          },
        });
        return counts;
      } catch {
        // The base is already committed. Preserve its receipt and keep private
        // paths and memory text out of both the response and the log.
        this.logger.error('[knowledge] Storing imported memories failed');
        return { ...counts, memoryImportIncomplete: true };
      }
    };
  }

  /** The full text of the memories an import holds in one scope, for review. */
  listImportedMemories(
    requestedRoot: string | null,
  ): KnowledgeListImportedMemoriesResult {
    const workspaceRoot = this.openRoot(requestedRoot);
    const { memoryStore } = this;
    if (!memoryStore) return { items: [], total: 0 };
    const page = memoryStore.listQuarantined({
      workspaceRoot,
      reason: MEMORY_IMPORT_QUARANTINE_REASON,
      limit: IMPORTED_MEMORIES_LIMIT,
    });
    const items: KnowledgeImportedMemoryWire[] = [];
    // The answer carries full text, so it is bounded by the text it holds.
    // `total` stays the real count: the panel shows that more are held.
    let budget = 0;
    for (const row of page.rows) {
      // The raw lookup: `getActiveById` reads a quarantined row as missing.
      const memory = memoryStore.getById(row.id);
      if (!memory) continue;
      const item = {
        id: memory.id,
        tier: memory.tier,
        kind: memory.kind,
        subject: memory.subject,
        content: memory.content,
        request: memory.request,
        investigated: memory.investigated,
        learned: memory.learned,
        completed: memory.completed,
        nextSteps: memory.nextSteps,
        concepts: memory.concepts,
        files: memory.files,
        passages: memoryStore.getChunks(row.id).map((chunk) => chunk.text),
      };
      budget += textLength(item);
      // The first memory is always returned, so the user can act on one.
      if (items.length > 0 && budget > IMPORTED_MEMORIES_TEXT_BUDGET) break;
      items.push(item);
    }
    return { items, total: page.total };
  }

  /** Deletes only memories that an import still holds in this one scope. */
  discardImportedMemories({
    ids,
    workspaceRoot,
  }: KnowledgeDiscardImportedMemoriesParams): KnowledgeDiscardImportedMemoriesResult {
    const root = this.openRoot(workspaceRoot ?? null);
    return (
      this.memoryStore?.discardQuarantinedImports(ids, root) ?? { discarded: 0 }
    );
  }

  /**
   * Reads the chosen file. Only a regular file is read, its size is checked on
   * the open handle, and no more than the limit plus one byte is ever read, so
   * a pipe, a device or a file that grows cannot make the read unbounded.
   */
  private async readExchangeFile(file: string): Promise<Uint8Array> {
    const unreadable = () =>
      new RpcUserError('The file could not be read', 'INVALID_PARAMS');
    let handle: fsp.FileHandle | undefined;
    try {
      // A path that is not a regular file is refused before it is opened,
      // because opening a pipe can wait for a writer.
      if (!(await fsp.stat(file)).isFile()) throw unreadable();
      // Non-blocking, in case the path was swapped for a pipe after the check.
      handle = await fsp.open(
        file,
        fsConstants.O_RDONLY | fsConstants.O_NONBLOCK,
      );
      const stats = await handle.stat();
      if (!stats.isFile()) throw unreadable();
      if (stats.size > MAX_EXCHANGE_FILE_BYTES) {
        throw new RpcUserError(
          'This file is larger than the limit for a knowledge base file',
          'INVALID_PARAMS',
        );
      }
      const chunks: Buffer[] = [];
      let total = 0;
      while (total <= MAX_EXCHANGE_FILE_BYTES) {
        const chunk = Buffer.allocUnsafe(
          Math.min(READ_CHUNK_BYTES, MAX_EXCHANGE_FILE_BYTES + 1 - total),
        );
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null);
        if (bytesRead === 0) break;
        chunks.push(chunk.subarray(0, bytesRead));
        total += bytesRead;
      }
      if (total > MAX_EXCHANGE_FILE_BYTES) {
        throw new RpcUserError(
          'This file is larger than the limit for a knowledge base file',
          'INVALID_PARAMS',
        );
      }
      return Buffer.concat(chunks, total);
    } catch (error) {
      if (error instanceof RpcUserError) throw error;
      throw unreadable();
    } finally {
      // degradation-audit: reported - the file was already read or refused; a failed close changes nothing for the caller
      await handle?.close().catch(() => undefined);
    }
  }
}
