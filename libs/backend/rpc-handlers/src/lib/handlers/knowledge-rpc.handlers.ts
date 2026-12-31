import { randomUUID } from 'node:crypto';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as nodePath from 'node:path';
import { inject, injectable } from 'tsyringe';
import type { z } from 'zod';
import {
  RpcUserError,
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  MEMORY_IMPORT_QUARANTINE_REASON,
  MEMORY_TOKENS,
  MemoryExchangeError,
  buildMemoryExportSection,
  importMemoryExportSection,
  parseMemoryExportSection,
  type MemoryStore,
} from '@ptah-extension/memory-curator';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  IFileDialog,
  ISaveDialogProvider,
  SaveFileOptions,
  SaveFileResult,
  IWorkspaceProvider,
} from '@ptah-extension/platform-core';
import {
  KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
  KNOWLEDGE_CONTRACT_TOKENS,
  KNOWLEDGE_SEARCH_TOKEN,
  KNOWLEDGE_DECISION_AREAS,
  isKnowledgeDecisionArea,
  type IKnowledgeDecisionResolver,
  type IKnowledgeSearch,
  type KnowledgeCitation,
  type KnowledgeConceptCard,
  type KnowledgeDecisionState,
  type KnowledgeInjectedPayload,
} from '@ptah-extension/knowledge-contracts';
import {
  FsKnowledgeSourceReader,
  KnowledgeExchangeError,
  MAX_EXCHANGE_FILE_BYTES,
  buildKnowledgeExport,
  importKnowledgeExport,
  isImportedSourceRoot,
  parseKnowledgeExport,
  redactLocalPaths,
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
  KnowledgeEmbedderUnavailableError,
  KnowledgePipeline,
  KnowledgeStore,
  KnowledgeStoreDecisionReader,
  KnowledgeVectorIndexUnavailableError,
  ScopeDecisionsAdapter,
  redactPath,
  redactUrl,
  type KnowledgeBaseRow,
  type KnowledgeDbProvider,
  type KnowledgeSourceRow,
} from '@ptah-extension/knowledge-ingestion';
import {
  KNOWLEDGE_RPC_METHOD_NAMES,
  REDACTED,
  type KnowledgeBaseEntry,
  type KnowledgeCitationWire,
  type KnowledgeConceptCardWire,
  type KnowledgeCoverageRow,
  type KnowledgeDecisionStateWire,
  type KnowledgeExportBaseParams,
  type KnowledgeExportBaseResult,
  type KnowledgeImportBaseResult,
  type KnowledgeGetBindingParams,
  type KnowledgeListDecisionStatesParams,
  type KnowledgeListDecisionStatesResult,
  type KnowledgeListImportedMemoriesResult,
  type KnowledgeSetDecisionStateParams,
  type KnowledgeGetReviewResult,
  type KnowledgeInjectedEventPayload,
  type KnowledgeRpcMethodName,
  type KnowledgeRpcMethodRegistry,
  type KnowledgeSearchParams,
  type KnowledgeSearchResult,
  type KnowledgeSourceEntry,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { isAuthorizedWorkspace } from '../utils/workspace-authorization';
import * as schemas from './knowledge-rpc.schema';

/** The tool name the resolver's gate recognises for an explicit search. */
const SEARCH_TOOL_NAME = 'ptah_knowledge_search';

function scopeKey({
  workspaceRoot,
  sessionId,
}: KnowledgeGetBindingParams): string {
  return workspaceRoot ?? (sessionId ? 'session:' + sessionId : 'global');
}

// Free text can include local paths even when the row's root field is omitted.
// The matcher lives in knowledge-ingestion so the export file uses the same rule.
const display = redactLocalPaths;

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

function relativePath(path: string): string {
  const normalized = path.trim().replaceAll('\\', '/');
  const relative =
    /^(?:\/|[a-z]+:)/i.test(normalized) || normalized.split('/').includes('..')
      ? (normalized
          .split('/')
          .filter((part) => part !== '..')
          .pop() ?? '')
      : normalized;
  // The store keeps the raw path as its key, so a credential in a file name is
  // removed here.
  return redactPath(relative);
}

function publicUrl(url: string | null): string | null {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  return /^https?:$/.test(parsed.protocol) &&
    !parsed.username &&
    !parsed.password
    ? // Source rows keep the URL the user typed, query string included.
      redactUrl(url)
    : null;
}

export function toWireCitation(c: KnowledgeCitation): KnowledgeCitationWire {
  return {
    kind: c.kind,
    chunkId: c.chunkId,
    relativePath: relativePath(c.relativePath),
    title: display(c.kind === 'document' ? c.title : c.repository),
    url: c.kind === 'document' ? publicUrl(c.url) : null,
    anchor: c.kind === 'document' ? display(c.anchor) : null,
    origin: c.kind === 'document' ? c.origin : 'unknown',
    startLine: c.kind === 'code' ? c.startLine : null,
    endLine: c.kind === 'code' ? c.endLine : null,
    commitSha: c.kind === 'code' ? c.commitSha : null,
    language: c.kind === 'code' ? display(c.language) : null,
    extractedAt: c.extractedAt,
  };
}

function toWireCard(card: KnowledgeConceptCard): KnowledgeConceptCardWire {
  return {
    conceptId: card.conceptId,
    slug: display(card.slug),
    concept: display(card.concept),
    summary: display(card.summary),
    coverage: card.coverage,
    binding: card.binding,
    passages: card.passages.map((p) => ({
      chunkId: p.chunkId,
      heading: display(p.heading),
      excerpt: display(p.excerpt),
      score: p.score,
      binding: p.binding,
      citation: toWireCitation(p.citation),
    })),
  };
}

/**
 * The `knowledge:injected` push, redacted like every other knowledge payload:
 * the citation goes through the same path and URL rules as a search result,
 * and the free text through the same path masking.
 */
export function toWireInjectedPayload(
  payload: KnowledgeInjectedPayload,
): KnowledgeInjectedEventPayload {
  return {
    sessionId: payload.sessionId,
    baseId: payload.baseId,
    decisionArea: payload.decisionArea,
    toolName: payload.toolName,
    tokenCount: payload.tokenCount,
    injectedAt: payload.injectedAt,
    passages: payload.passages.map((p) => ({
      chunkId: p.chunkId,
      conceptSlug: display(p.conceptSlug),
      heading: display(p.heading),
      excerpt: display(p.excerpt),
      score: p.score,
      vendors: p.vendors.map(display),
      classes: p.classes.map(display),
      citation: toWireCitation(p.citation),
    })),
  };
}

@injectable()
export class KnowledgeRpcHandlers {
  static readonly METHODS =
    KNOWLEDGE_RPC_METHOD_NAMES satisfies readonly RpcMethodName[];

  private readonly runs = new Map<string, { cancelled: boolean }>();
  private readonly decisionResolver: IKnowledgeDecisionResolver;

  constructor(
    @inject(TOKENS.LOGGER) private readonly logger: Logger,
    @inject(TOKENS.RPC_HANDLER) private readonly rpcHandler: RpcHandler,
    @inject(KnowledgeStore) private readonly store: KnowledgeStore,
    @inject(KnowledgePipeline) private readonly pipeline: KnowledgePipeline,
    @inject(KNOWLEDGE_SEARCH_TOKEN)
    private readonly searchService: IKnowledgeSearch,
    @inject(FsKnowledgeSourceReader)
    private readonly reader: FsKnowledgeSourceReader,
    @inject(ScopeDecisionsAdapter)
    private readonly decisions: ScopeDecisionsAdapter,
    @inject(PERSISTENCE_TOKENS.SQLITE_CONNECTION)
    private readonly connection: KnowledgeDbProvider,
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    private readonly workspaceProvider: IWorkspaceProvider,
    // The resolver that host injection and `ptah_knowledge_search` use. A host
    // that did not compose one gets the same classes over the same store and
    // adapter, so the rules are the same either way.
    @inject(KNOWLEDGE_CONTRACT_TOKENS.KNOWLEDGE_DECISION_RESOLVER, {
      isOptional: true,
    })
    decisionResolver?: IKnowledgeDecisionResolver | null,
    // The export and import dialogs. A host without them still serves every
    // other `knowledge:*` method and refuses these two with a clear message.
    @inject(TOKENS.SAVE_DIALOG_PROVIDER, { isOptional: true })
    private readonly saveDialog?: ISaveDialogProvider | null,
    @inject(PLATFORM_TOKENS.FILE_DIALOG, { isOptional: true })
    private readonly fileDialog?: IFileDialog | null,
    // The memory section of an export file. A host without it still exports
    // and imports the knowledge itself.
    @inject(MEMORY_TOKENS.MEMORY_STORE, { isOptional: true })
    private readonly memoryStore?: MemoryStore | null,
  ) {
    this.decisionResolver =
      decisionResolver ??
      new KnowledgeDecisionResolver(
        new KnowledgeDecisionGate(),
        this.decisions,
        new KnowledgeStoreDecisionReader(this.store),
      );
  }

  private method<M extends KnowledgeRpcMethodName>(
    name: M,
    schema: z.ZodType<KnowledgeRpcMethodRegistry[M]['params']>,
    handle: (
      params: KnowledgeRpcMethodRegistry[M]['params'],
    ) =>
      | KnowledgeRpcMethodRegistry[M]['result']
      | Promise<KnowledgeRpcMethodRegistry[M]['result']>,
  ): void {
    this.rpcHandler.registerMethod(name, async (raw) => {
      const parsed = schema.safeParse(raw === undefined ? {} : raw);
      if (!parsed.success) {
        throw new RpcUserError(
          'Invalid parameters for ' + name,
          'INVALID_PARAMS',
        );
      }
      try {
        return await handle(parsed.data);
      } catch (error) {
        if (error instanceof RpcUserError) throw error;
        // These two carry a fixed message that cannot hold a path or source
        // text, so the user can be told the local model or the vector index is
        // the problem instead of seeing a generic persistence failure.
        if (
          error instanceof KnowledgeEmbedderUnavailableError ||
          error instanceof KnowledgeVectorIndexUnavailableError
        ) {
          this.logger.error('[knowledge] Request failed', {
            method: name,
            reason: error.name,
          });
          throw new RpcUserError(
            error instanceof KnowledgeEmbedderUnavailableError
              ? 'The local embedding model is not available, so knowledge cannot be prepared or searched'
              : 'The local vector index is not available, so knowledge cannot be prepared',
            'PERSISTENCE_UNAVAILABLE',
          );
        }
        // Filesystem and database errors may include absolute paths.
        this.logger.error('[knowledge] Request failed', { method: name });
        throw new RpcUserError(
          'Knowledge request failed',
          'PERSISTENCE_UNAVAILABLE',
        );
      }
    });
  }

  register(): void {
    this.method(
      'knowledge:listBases',
      schemas.KnowledgeListBasesParamsSchema,
      () => ({
        bases: this.store.listBases().map((base) => this.toWireBase(base)),
      }),
    );
    this.method(
      'knowledge:createBase',
      schemas.KnowledgeCreateBaseParamsSchema,
      (p) => ({
        base: this.toWireBase(this.store.createBase(p)),
      }),
    );
    this.method(
      'knowledge:addSource',
      schemas.KnowledgeAddSourceParamsSchema,
      (p) => {
        this.requireBase(p.baseId);
        return { source: this.toWireSource(this.store.addSource(p)) };
      },
    );
    this.method(
      'knowledge:listSources',
      schemas.KnowledgeListSourcesParamsSchema,
      (p) => {
        this.requireBase(p.baseId);
        return {
          sources: this.store
            .listSources(p.baseId)
            .map((s) => this.toWireSource(s)),
        };
      },
    );
    this.method(
      'knowledge:prepareSource',
      schemas.KnowledgePrepareSourceParamsSchema,
      (p) => {
        // An imported source has no folder. A run would find no files and
        // remove every document, so it is refused. Storing it (commit) works.
        if (isImportedSourceRoot(this.requireSource(p.sourceId).rootPath)) {
          throw new RpcUserError(
            'An imported source has no folder to read. Import the file again to refresh it.',
            'INVALID_PARAMS',
          );
        }
        const { runId, startedAt, completion } = this.start(
          p.sourceId,
          p.restart,
          true,
        );
        void completion.catch(() =>
          this.logger.error('[knowledge] Preparation failed', { runId }),
        );
        return { runId, startedAt };
      },
    );
    this.method(
      'knowledge:cancelPrepare',
      schemas.KnowledgeCancelPrepareParamsSchema,
      ({ sourceId }) => {
        this.requireSource(sourceId);
        const run = this.runs.get(sourceId);
        if (!run || run.cancelled) return { cancelled: false, stage: null };
        run.cancelled = true;
        const cursor = [...this.store.listStageCursors(sourceId)].sort(
          (a, b) => b.updatedAt - a.updatedAt,
        )[0];
        return { cancelled: true, stage: cursor?.stage ?? null };
      },
    );
    this.method(
      'knowledge:getReview',
      schemas.KnowledgeGetReviewParamsSchema,
      (p) => this.review(this.requireSource(p.sourceId)),
    );
    this.method(
      'knowledge:setReviewDecision',
      schemas.KnowledgeSetReviewDecisionParamsSchema,
      (p) => {
        this.requireSource(p.sourceId);
        if (
          p.documentId &&
          this.store.getDocument(p.documentId)?.sourceId !== p.sourceId
        ) {
          throw new RpcUserError(
            'Unknown document for this source',
            'INVALID_PARAMS',
          );
        }
        this.store.setReviewDecision(p);
        return {
          affectedDocumentCount: p.documentId
            ? 1
            : this.store.listDocuments(p.sourceId).length,
        };
      },
    );
    this.method(
      'knowledge:commitSource',
      schemas.KnowledgeCommitSourceParamsSchema,
      async ({ sourceId }) => {
        // Stores only what the user could see in the review. A stopped
        // extraction leaves the source in review with files not yet read, and
        // a resume would read and embed them with no second review. Refuse
        // instead: a new preparation resumes the extraction and stops at the
        // review again.
        this.requireSource(sourceId);
        if (this.store.getStageCursor(sourceId, 'extract')?.state !== 'done') {
          throw new RpcUserError(
            'Extraction did not finish, so some files are not in the review. Prepare the source again, review all documents, and then store them.',
            'INVALID_PARAMS',
          );
        }
        // Resumes at the review stop instead of restarting: the local stages
        // are already committed, so storing only has to embed what was kept.
        const outcome = await this.start(sourceId, false, false).completion;
        if (outcome.cancelled)
          throw new RpcUserError('Commit cancelled', 'INVALID_PARAMS');
        return {
          storedDocumentCount: outcome.keptDocumentCount,
          storedChunkCount: outcome.chunkCount,
          conceptCount: this.store.countDerived(sourceId).conceptCount,
          excludedDocumentCount: outcome.excludedDocumentCount,
        };
      },
    );
    this.method(
      'knowledge:deleteSource',
      schemas.KnowledgeDeleteSourceParamsSchema,
      ({ sourceId }) => {
        const source = this.requireIdle(sourceId);
        const { documentCount, chunkCount, linkCount } =
          this.store.countDerived(sourceId);
        const vectorCount = this.vectorCount(sourceId);
        const before = this.conceptCount(source.baseId);
        this.store.deleteSource(sourceId);
        return {
          documentCount,
          chunkCount,
          linkCount,
          vectorCount,
          conceptCount: before - this.conceptCount(source.baseId),
        };
      },
    );
    this.method(
      'knowledge:getBinding',
      schemas.KnowledgeGetBindingParamsSchema,
      // `projectBinding`, not `enabledBinding`: the disclosure acknowledgement
      // and the decision state outlive a base being turned off, and the Setup
      // Hub must not read a stored branch back as "not set".
      (p) => this.store.projectBinding(scopeKey(p)),
    );
    this.method(
      'knowledge:setBinding',
      schemas.KnowledgeSetBindingParamsSchema,
      (p) => {
        this.requireBase(p.baseId);
        // The store accepts a prior acknowledgement. The RPC requires one on every enable.
        if (p.enabled && !p.disclosureAcknowledged) {
          throw new RpcUserError(
            KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
            'INVALID_PARAMS',
          );
        }
        return this.store.setBinding({
          baseId: p.baseId,
          scopeKey: scopeKey(p),
          enabled: p.enabled,
          disclosureAcknowledged: p.disclosureAcknowledged ?? false,
          ...(p.decisionBranch ? { decisionBranch: p.decisionBranch } : {}),
        });
      },
    );
    this.method(
      'knowledge:listDecisionStates',
      schemas.KnowledgeListDecisionStatesParamsSchema,
      (p) => this.listDecisionStates(p),
    );
    this.method(
      'knowledge:setDecisionState',
      schemas.KnowledgeSetDecisionStateParamsSchema,
      (p) => this.setDecisionState(p),
    );
    this.method('knowledge:search', schemas.KnowledgeSearchParamsSchema, (p) =>
      this.search(p),
    );
    this.method(
      'knowledge:coverage',
      schemas.KnowledgeCoverageParamsSchema,
      ({ baseId }) => {
        this.requireBase(baseId);
        return { rows: this.coverage(baseId) };
      },
    );
    this.method(
      'knowledge:exportBase',
      schemas.KnowledgeExportBaseParamsSchema,
      (p) => this.exportBase(p),
    );
    this.method(
      'knowledge:importBase',
      schemas.KnowledgeImportBaseParamsSchema,
      (p) => this.importBase(p.workspaceRoot ?? null),
    );
    this.method(
      'knowledge:listImportedMemories',
      schemas.KnowledgeListImportedMemoriesParamsSchema,
      (p) => this.listImportedMemories(p.workspaceRoot ?? null),
    );
  }

  /**
   * Turns the exchange libraries' fixed, user-readable errors into RPC errors.
   * Anything else falls through to the generic failure in `method`, because a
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

  private async exportBase({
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
      ? this.memorySection(workspaceRoot ?? null, extraLocalRoots)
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

  private importing = false;

  private async importBase(
    workspaceRoot: string | null,
  ): Promise<KnowledgeImportBaseResult> {
    if (!this.fileDialog) {
      throw new RpcUserError(
        'Importing a knowledge base is not available on this host',
        'INVALID_PARAMS',
      );
    }
    // `memory:restoreQuarantined` has the same rule, so a memory held in any
    // other root could not be accepted.
    if (
      workspaceRoot !== null &&
      !isAuthorizedWorkspace(workspaceRoot, this.workspaceProvider)
    ) {
      throw new RpcUserError(
        'Workspace not authorized',
        'UNAUTHORIZED_WORKSPACE',
      );
    }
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
          { store: this.store, pipeline: this.pipeline },
          parsed,
        ),
      );
      const memories = await storeMemories();
      const base = this.store.getBase(result.baseId);
      return {
        imported: true,
        base: base ? this.toWireBase(base) : null,
        sourceCount: result.sourceCount,
        documentCount: result.documentCount,
        droppedLinkCount: result.droppedLinkCount,
        renamed: result.renamed,
        memoriesImported: memories.importedCount,
        memoryDuplicateCount: memories.duplicateCount,
      };
    } finally {
      this.importing = false;
    }
  }

  /**
   * Validates the memory section now and returns the write for later. The write
   * stores every memory held back for review; nothing here can activate one.
   */
  private prepareMemoryImport(
    raw: unknown,
    workspaceRoot: string | null,
  ): () => ReturnType<typeof importMemoryExportSection> {
    if (raw === undefined) {
      return async () => ({ importedCount: 0, duplicateCount: 0 });
    }
    const { memoryStore } = this;
    if (!memoryStore) {
      throw new RpcUserError(
        'This file holds memories, and this host cannot import them',
        'INVALID_PARAMS',
      );
    }
    const section = this.exchange(() => parseMemoryExportSection(raw));
    return async () => {
      try {
        return await importMemoryExportSection(memoryStore, section, {
          workspaceRoot,
        });
      } catch {
        // The cause can carry a path or memory text, so it is not logged.
        this.logger.error('[knowledge] Storing imported memories failed');
        throw new RpcUserError(
          'The base was imported, but its memories could not be stored. Memories already stored stay held for review.',
          'PERSISTENCE_UNAVAILABLE',
        );
      }
    };
  }

  /** The full text of the memories an import holds in one scope, for review. */
  private listImportedMemories(
    workspaceRoot: string | null,
  ): KnowledgeListImportedMemoriesResult {
    const { memoryStore } = this;
    if (!memoryStore) return { items: [], total: 0 };
    const page = memoryStore.listQuarantined({
      workspaceRoot,
      reason: MEMORY_IMPORT_QUARANTINE_REASON,
      limit: IMPORTED_MEMORIES_LIMIT,
    });
    const items = page.rows.flatMap((row) => {
      // The raw lookup: `getActiveById` reads a quarantined row as missing.
      const memory = memoryStore.getById(row.id);
      if (!memory) return [];
      return [
        {
          id: memory.id,
          tier: memory.tier,
          kind: memory.kind,
          subject: memory.subject,
          content: memory.content,
          passages: memoryStore.getChunks(row.id).map((chunk) => chunk.text),
        },
      ];
    });
    return { items, total: page.total };
  }

  /** Reads the chosen file; the size limit is applied before any byte is read. */
  private async readExchangeFile(file: string): Promise<Uint8Array> {
    let size: number;
    try {
      size = (await fsp.stat(file)).size;
    } catch {
      throw new RpcUserError('The file could not be read', 'INVALID_PARAMS');
    }
    if (size > MAX_EXCHANGE_FILE_BYTES) {
      throw new RpcUserError(
        'This file is larger than the limit for a knowledge base file',
        'INVALID_PARAMS',
      );
    }
    try {
      return await fsp.readFile(file);
    } catch {
      throw new RpcUserError('The file could not be read', 'INVALID_PARAMS');
    }
  }

  private requireBase(id: string): void {
    if (!this.store.getBase(id))
      throw new RpcUserError('Unknown knowledge base', 'INVALID_PARAMS');
  }

  private requireSource(id: string): KnowledgeSourceRow {
    const source = this.store.getSource(id);
    if (!source)
      throw new RpcUserError('Unknown knowledge source', 'INVALID_PARAMS');
    return source;
  }

  private requireIdle(id: string): KnowledgeSourceRow {
    const source = this.requireSource(id);
    if (this.runs.has(id)) {
      throw new RpcUserError(
        'Preparation already running for this source',
        'INVALID_PARAMS',
      );
    }
    return source;
  }

  private start(sourceId: string, restart = false, stopAtReview = false) {
    this.requireIdle(sourceId);
    const runId = randomUUID();
    const startedAt = Date.now();
    const run = { cancelled: false };
    this.runs.set(sourceId, run);
    const prepare = async () => {
      try {
        const outcome = await this.pipeline.prepare(sourceId, {
          runId,
          restart,
          stopAtReview,
          cancelled: () => run.cancelled,
        });
        if (outcome.cancelled) this.store.setSourceState(sourceId, 'review');
        const report = this.reader.report(sourceId);
        if (report.oversized.length || report.skippedSymlinks.length) {
          this.logger.warn('[knowledge] Source files skipped', {
            runId,
            oversized: report.oversized.length,
            symlinks: report.skippedSymlinks.length,
          });
        }
        return outcome;
      } finally {
        this.runs.delete(sourceId);
      }
    };
    return { runId, startedAt, completion: prepare() };
  }

  private toWireBase(base: KnowledgeBaseRow): KnowledgeBaseEntry {
    const sources = this.store.listSources(base.id);
    let documentCount = 0;
    let excludedDocumentCount = 0;
    let chunkCount = 0;
    let lastPreparedAt: number | null = null;
    for (const source of sources) {
      const counts = this.store.countDerived(source.id);
      documentCount += counts.documentCount;
      excludedDocumentCount += this.store.countExcludedDocuments(source.id);
      chunkCount += counts.chunkCount;
      if (source.lastSyncedAt !== null) {
        lastPreparedAt = Math.max(lastPreparedAt ?? 0, source.lastSyncedAt);
      }
    }
    return {
      id: base.id,
      name: display(base.name),
      description: base.description === null ? null : display(base.description),
      sourceCount: sources.length,
      documentCount,
      excludedDocumentCount,
      chunkCount,
      conceptCount: this.conceptCount(base.id),
      lastPreparedAt,
      createdAt: base.createdAt,
    };
  }

  private toWireSource(source: KnowledgeSourceRow): KnowledgeSourceEntry {
    const { documentCount, chunkCount } = this.store.countDerived(source.id);
    const title = display(source.title);
    return {
      id: source.id,
      baseId: source.baseId,
      kind: source.kind,
      title,
      rootPath: title,
      sourceUrl: publicUrl(source.sourceUrl),
      capturedDate: source.capturedDate,
      revision: source.revision,
      enabled: source.enabled,
      syncState: source.syncState,
      lastError: source.lastError ? 'Source preparation failed' : null,
      lastSyncedAt: source.lastSyncedAt,
      documentCount,
      excludedDocumentCount: this.store.countExcludedDocuments(source.id),
      chunkCount,
    };
  }

  private review(source: KnowledgeSourceRow): KnowledgeGetReviewResult {
    const sourceId = source.id;
    const cursor = this.store.getStageCursor(sourceId, 'embed');
    const counts = this.connection.db
      .prepare(
        `SELECT document_id, COUNT(*) AS chunks,
              COUNT(*) FILTER (WHERE is_searchable = 1 AND rowid > ?) AS pending
         FROM knowledge_chunk WHERE source_id = ? GROUP BY document_id`,
      )
      .all(Number(cursor?.cursor ?? 0), sourceId) as {
      document_id: string;
      chunks: number;
      pending: number;
    }[];
    const chunks = new Map(counts.map((row) => [row.document_id, row.chunks]));
    const documents = this.store.listDocuments(sourceId).map((doc) => ({
      id: doc.id,
      relativePath: relativePath(doc.relativePath),
      title: display(doc.title),
      qualityStatus: doc.qualityStatus,
      qualityReason:
        doc.qualityReason === null ? null : display(doc.qualityReason),
      origin: doc.origin,
      language: display(doc.language),
      chunkCount: chunks.get(doc.id) ?? 0,
      duplicateOfDocumentId: doc.canonicalDocumentId,
      containmentRatio: doc.containmentRatio,
      redactedSecretCount: doc.extractedText.split(REDACTED).length - 1,
      decision: this.store.effectiveDecision(sourceId, doc.id),
      preview: display(doc.extractedText.slice(0, 400)),
    }));
    return {
      sourceId,
      syncState: source.syncState,
      documents,
      rejectedCount: documents.filter((doc) => doc.qualityStatus === 'rejected')
        .length,
      flaggedCount: documents.filter((doc) => doc.qualityStatus === 'flagged')
        .length,
      pendingChunkCount: counts.reduce((total, row) => total + row.pending, 0),
    };
  }

  private async search(
    p: KnowledgeSearchParams,
  ): Promise<KnowledgeSearchResult> {
    const baseId = p.baseId ?? this.store.enabledBinding(scopeKey(p))?.baseId;
    if (!baseId)
      return {
        outcome: 'no-enabled-base',
        cards: [],
        branch: 'open',
        decisionProvenance: 'fallback',
      };
    this.requireBase(baseId);
    // The same resolver, with the same rules, as host injection and
    // `ptah_knowledge_search`: the project's stored decision state applies to
    // free text too, and the agent tool would otherwise see passages that this
    // search withholds, or the reverse. The text only picks the AREA to look
    // up (one keyword match, else none). A release is never read from the
    // text: with no single area the answer is `open`. An exact area name is
    // the named capability, as it is for the agent tool.
    const decision = await this.decisionResolver.resolveForTool({
      toolName: SEARCH_TOOL_NAME,
      toolInput: isKnowledgeDecisionArea(p.query)
        ? { query: p.query, capability: p.query }
        : { query: p.query },
      workspaceRoot: p.workspaceRoot ?? null,
    });
    const result = await this.searchService.search({
      baseId,
      query: p.query,
      limit: p.limit ?? 10,
      decision,
    });
    return {
      outcome: result.outcome,
      branch: result.branch,
      decisionProvenance: result.decisionProvenance,
      cards: result.cards.map(toWireCard),
    };
  }

  /** Every area, plus the states the user has actually set. */
  private listDecisionStates(
    p: KnowledgeListDecisionStatesParams,
  ): KnowledgeListDecisionStatesResult {
    return {
      areas: [...KNOWLEDGE_DECISION_AREAS],
      states: this.store.decisionStates(scopeKey(p)).map(toWireDecisionState),
    };
  }

  /**
   * Sets or clears one area's state, then returns the whole list.
   *
   * The full list comes back rather than the single row so the caller cannot
   * drift out of step with the store after a write it did not make.
   */
  private setDecisionState(
    p: KnowledgeSetDecisionStateParams,
  ): KnowledgeListDecisionStatesResult {
    // The schema narrows `area` to the enum; the wire type keeps it a string
    // so the renderer needs no backend import. The guard re-establishes the
    // narrowing for the store rather than casting it away.
    if (!isKnowledgeDecisionArea(p.area)) {
      throw new RpcUserError('Unknown decision area', 'INVALID_PARAMS');
    }
    this.store.setDecisionState(
      scopeKey(p),
      p.area,
      p.branch === null
        ? null
        : {
            branch: p.branch,
            choice: p.choice ?? null,
            className: p.className ?? null,
          },
    );
    return this.listDecisionStates(p);
  }

  // These read-only aggregates are absent from the store's row API.
  private conceptCount(baseId: string): number {
    const row = this.connection.db
      .prepare('SELECT COUNT(*) AS n FROM knowledge_concept WHERE base_id = ?')
      .get(baseId) as { n: number };
    return row.n;
  }

  private vectorCount(sourceId: string): number {
    const db = this.connection.db;
    const tables = db
      .prepare(
        "SELECT name FROM sqlite_schema WHERE type = 'table' AND name GLOB 'knowledge_chunks_vec_*'",
      )
      .all() as { name: string }[];
    let count = 0;
    for (const { name } of tables) {
      // Only namespace tables, never their sqlite-vec shadow tables.
      if (!/^knowledge_chunks_vec_\d+$/.test(name)) continue;
      const row = db
        .prepare(
          `SELECT COUNT(*) AS n FROM ${name}
          WHERE rowid IN (SELECT rowid FROM knowledge_chunk WHERE source_id = ?)`,
        )
        .get(sourceId) as { n: number };
      count += row.n;
    }
    return count;
  }

  private coverage(baseId: string): KnowledgeCoverageRow[] {
    const rows = this.connection.db
      .prepare(
        `SELECT c.id AS conceptId, c.concept,
              COUNT(*) FILTER (WHERE l.role = 'explains' AND l.confirmation_status = 'confirmed') AS documentCitationCount,
              COUNT(*) FILTER (WHERE l.role = 'implements' AND l.confirmation_status = 'confirmed') AS codeCitationCount,
              COUNT(*) FILTER (WHERE l.confirmation_status = 'pending') AS pendingLinkCount
         FROM knowledge_concept c
         LEFT JOIN knowledge_concept_link l ON l.concept_id = c.id
        WHERE c.base_id = ? GROUP BY c.id ORDER BY c.concept, c.id`,
      )
      .all(baseId) as Omit<KnowledgeCoverageRow, 'coverage'>[];
    return rows.map((row) => ({
      ...row,
      concept: display(row.concept),
      coverage: row.documentCitationCount
        ? row.codeCitationCount
          ? 'both'
          : 'document-only'
        : row.codeCitationCount
          ? 'code-only'
          : 'neither',
    }));
  }
}

function toWireDecisionState(
  state: KnowledgeDecisionState,
): KnowledgeDecisionStateWire {
  return {
    area: state.area,
    branch: state.branch,
    choice: state.choice,
    className: state.className,
    updatedAt: state.updatedAt,
  };
}
