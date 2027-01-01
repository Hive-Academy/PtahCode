import { randomUUID } from 'node:crypto';
import { inject, injectable } from 'tsyringe';
import type { z } from 'zod';
import {
  RpcUserError,
  TOKENS,
  type Logger,
  type RpcHandler,
} from '@ptah-extension/vscode-core';
import {
  MEMORY_TOKENS,
  type MemoryStore,
} from '@ptah-extension/memory-curator';
import { PERSISTENCE_TOKENS } from '@ptah-extension/persistence-sqlite';
import { PLATFORM_TOKENS } from '@ptah-extension/platform-core';
import type {
  IFileDialog,
  ISaveDialogProvider,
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
} from '@ptah-extension/knowledge-contracts';
import {
  FsKnowledgeSourceReader,
  isImportedSourceRoot,
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
  KnowledgeEmbedderUnavailableError,
  KnowledgePipeline,
  KnowledgeStore,
  KnowledgeStoreDecisionReader,
  KnowledgeVectorIndexUnavailableError,
  ScopeDecisionsAdapter,
  type KnowledgeBaseRow,
  type KnowledgeDbProvider,
  type KnowledgeSourceRow,
} from '@ptah-extension/knowledge-ingestion';
import {
  KNOWLEDGE_RPC_METHOD_NAMES,
  REDACTED,
  countHiddenCharacters,
  revealHiddenCharacters,
  type KnowledgeBaseEntry,
  type KnowledgeCoverageRow,
  type KnowledgeGetBindingParams,
  type KnowledgeListDecisionStatesParams,
  type KnowledgeListDecisionStatesResult,
  type KnowledgeSetDecisionStateParams,
  type KnowledgeGetReviewResult,
  type KnowledgeRpcMethodName,
  type KnowledgeRpcMethodRegistry,
  type KnowledgeSearchParams,
  type KnowledgeSearchResult,
  type KnowledgeSourceEntry,
  type RpcMethodName,
} from '@ptah-extension/shared';
import { KnowledgeExchangeRpc } from './knowledge-exchange.rpc';
import * as schemas from './knowledge-rpc.schema';
import {
  display,
  publicUrl,
  relativePath,
  toWireCard,
  toWireDecisionState,
} from './knowledge-rpc.wire';

export { toWireCitation, toWireInjectedPayload } from './knowledge-rpc.wire';

/** The tool name the resolver's gate recognises for an explicit search. */
const SEARCH_TOOL_NAME = 'ptah_knowledge_search';

function scopeKey({
  workspaceRoot,
  sessionId,
}: KnowledgeGetBindingParams): string {
  return workspaceRoot ?? (sessionId ? 'session:' + sessionId : 'global');
}

/**
 * The first 400 characters of a text. A surrogate pair that the cut would
 * split is left out whole; a lone surrogate stays, so the preview shows it.
 */
function previewOf(text: string): string {
  const head = text.slice(0, 400);
  const last = head.charCodeAt(head.length - 1);
  const next = text.charCodeAt(400);
  const splitsPair =
    last >= 0xd800 && last <= 0xdbff && next >= 0xdc00 && next <= 0xdfff;
  return splitsPair ? head.slice(0, -1) : head;
}

/** Why storing an imported source failed: redacted first, then cut. */
function storingFailed(error: string): string {
  return `Storing failed: ${display(error).slice(0, 200)}`;
}

@injectable()
export class KnowledgeRpcHandlers {
  static readonly METHODS =
    KNOWLEDGE_RPC_METHOD_NAMES satisfies readonly RpcMethodName[];

  private readonly runs = new Map<string, { cancelled: boolean }>();
  private readonly decisionResolver: IKnowledgeDecisionResolver;
  private readonly exchange: KnowledgeExchangeRpc;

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
    // Required on every host: the export and import checks use it. A host that
    // does not register it fails at start, not at the first call.
    @inject(PLATFORM_TOKENS.WORKSPACE_PROVIDER)
    workspaceProvider: IWorkspaceProvider,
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
    saveDialog?: ISaveDialogProvider | null,
    @inject(PLATFORM_TOKENS.FILE_DIALOG, { isOptional: true })
    fileDialog?: IFileDialog | null,
    // The memory section of an export file. A host without it still exports
    // and imports the knowledge itself.
    @inject(MEMORY_TOKENS.MEMORY_STORE, { isOptional: true })
    memoryStore?: MemoryStore | null,
  ) {
    this.decisionResolver =
      decisionResolver ??
      new KnowledgeDecisionResolver(
        new KnowledgeDecisionGate(),
        this.decisions,
        new KnowledgeStoreDecisionReader(this.store),
      );
    this.exchange = new KnowledgeExchangeRpc(
      this.logger,
      this.store,
      this.pipeline,
      workspaceProvider,
      (base) => this.toWireBase(base),
      saveDialog,
      fileDialog,
      memoryStore,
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
        // `requireIdle` comes first, so a run or an import that is still going
        // is named as the reason, and it keeps its state.
        const source = this.requireIdle(sourceId);
        if (this.store.getStageCursor(sourceId, 'extract')?.state !== 'done') {
          throw new RpcUserError(
            'Extraction did not finish, so some files are not in the review. Prepare the source again, review all documents, and then store them.',
            'INVALID_PARAMS',
          );
        }
        // Resumes at the review stop instead of restarting: the local stages
        // are already committed, so storing only has to embed what was kept.
        const { completion } = this.start(sourceId, false, false);
        const outcome = await completion.catch((error: unknown) => {
          // An imported source has no folder to prepare again, so `error` would
          // be a dead end. Its data is still in review; the reason is kept.
          if (isImportedSourceRoot(source.rootPath)) {
            this.store.setSourceState(
              sourceId,
              'review',
              error instanceof Error ? error.message : String(error),
            );
          }
          throw error;
        });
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
      (p) => this.exchange.exportBase(p),
    );
    this.method(
      'knowledge:importBase',
      schemas.KnowledgeImportBaseParamsSchema,
      (p) => this.exchange.importBase(p.workspaceRoot ?? null),
    );
    this.method(
      'knowledge:listImportedMemories',
      schemas.KnowledgeListImportedMemoriesParamsSchema,
      (p) => this.exchange.listImportedMemories(p.workspaceRoot ?? null),
    );
    this.method(
      'knowledge:discardImportedMemories',
      schemas.KnowledgeDiscardImportedMemoriesParamsSchema,
      (p) => this.exchange.discardImportedMemories(p),
    );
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
    // An import prepares its sources itself, so they are not in `runs`.
    if (this.exchange.isImporting(id)) {
      throw new RpcUserError(
        'This source is still being imported. Wait until the import is finished.',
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

  /**
   * The state the renderer acts on. A source of an import that still runs is
   * `running` whatever its stored state, because nothing can be done with it
   * until the import ends. An imported source cannot be prepared again, so a
   * failed run, or a `running` left over from a closed app, is shown as
   * `review`: the step that still works.
   */
  private wireSyncState(
    source: KnowledgeSourceRow,
  ): KnowledgeSourceRow['syncState'] {
    if (this.exchange.isImporting(source.id)) return 'running';
    if (!isImportedSourceRoot(source.rootPath)) return source.syncState;
    const stuck =
      source.syncState === 'error' ||
      (source.syncState === 'running' && !this.runs.has(source.id));
    return stuck ? 'review' : source.syncState;
  }

  private toWireSource(source: KnowledgeSourceRow): KnowledgeSourceEntry {
    const { documentCount, chunkCount } = this.store.countDerived(source.id);
    const title = display(source.title);
    const imported = isImportedSourceRoot(source.rootPath);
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
      syncState: this.wireSyncState(source),
      imported,
      importing: this.exchange.isImporting(source.id),
      lastError: source.lastError
        ? imported
          ? storingFailed(source.lastError)
          : 'Source preparation failed'
        : null,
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
      // The count covers the whole text; the preview shows its hidden
      // characters as codes, so the user sees what they accept.
      hiddenCharacterCount: countHiddenCharacters(doc.extractedText),
      preview: revealHiddenCharacters(display(previewOf(doc.extractedText)))
        .text,
    }));
    return {
      sourceId,
      syncState: this.wireSyncState(source),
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
