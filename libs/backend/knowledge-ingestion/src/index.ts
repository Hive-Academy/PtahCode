/**
 * Public surface of `@ptah-extension/knowledge-ingestion`.
 *
 * This library holds the IMPLEMENTATION of the knowledge feature: the SQLite
 * store, the local preparation pipeline and the retrieval service. The host
 * composes it — `rpc-handlers` constructs these classes and binds them to the
 * ports — but no feature library should import it. Consumers depend on
 * `@ptah-extension/knowledge-contracts` and receive an `IKnowledgeSearch`,
 * exactly as they depend on `memory-contracts` rather than `memory-curator`
 * (decision D20).
 *
 * Two deliberate omissions:
 *
 *  - **The synthetic fixtures under `src/lib/__fixtures__/` are not exported.**
 *    They are test data, and nothing in production may reach them. The eval
 *    runner below is exported without its question set for the same reason: a
 *    host that wants to score a base supplies its own questions.
 *  - **The pipeline's inner stages** (extractors, quality gate, dedup, chunker)
 *    are not exported. They are the pipeline's internals, tested through their
 *    own specs, and a host calling one of them directly would bypass the review
 *    boundary that criterion 3 depends on.
 */

// -- storage ----------------------------------------------------------------
export { KnowledgeStore } from './lib/store/knowledge.store';
export type { KnowledgeDbProvider } from './lib/store/knowledge.store';
export type {
  KnowledgeBaseRow,
  KnowledgeChunkInsert,
  KnowledgeChunkRow,
  KnowledgeConceptInsert,
  KnowledgeConceptRow,
  KnowledgeDeletionCounts,
  KnowledgeDocumentRow,
  KnowledgeLinkInsert,
  KnowledgeLinkRow,
  KnowledgeSourceRow,
  KnowledgeStageCursorRow,
} from './lib/store/knowledge-rows';

// -- preparation ------------------------------------------------------------
export {
  EMBED_BATCH_SIZE,
  KnowledgePipeline,
} from './lib/pipeline/knowledge-pipeline';
export type {
  DiscoveredFile,
  KnowledgeSourceReader,
  KnowledgeVectorSink,
  LocalKnowledgeEmbedder,
  PipelineDeps,
  PrepareOptions,
  PrepareOutcome,
} from './lib/pipeline/knowledge-pipeline';
export {
  FsKnowledgeSourceReader,
  MAX_SOURCE_FILE_BYTES,
  SKIPPED_DIRECTORIES,
} from './lib/pipeline/fs-source-reader';
export type { FsReaderReport } from './lib/pipeline/fs-source-reader';
/** Display redaction, shared so the wire and the store apply the same rules. */
export {
  redactLocalPaths,
  redactPath,
  redactUrl,
} from './lib/pipeline/display-redaction';

// -- export and import ------------------------------------------------------
export {
  IMPORTED_SOURCE_ROOT_PREFIX,
  KNOWLEDGE_EXCHANGE_FORMAT,
  KNOWLEDGE_EXCHANGE_VERSION,
  KnowledgeExchangeError,
  MAX_EXCHANGE_FILE_BYTES,
  isImportedSourceRoot,
  parseKnowledgeExport,
} from './lib/exchange/exchange-format';
export type {
  KnowledgeExchangeErrorCode,
  KnowledgeExportFile,
} from './lib/exchange/exchange-format';
export { buildKnowledgeExport } from './lib/exchange/knowledge-exporter';
export type {
  KnowledgeExportOptions,
  KnowledgeExportResult,
} from './lib/exchange/knowledge-exporter';
export { importKnowledgeExport } from './lib/exchange/knowledge-importer';
export type {
  KnowledgeImportDeps,
  KnowledgeImportResult,
} from './lib/exchange/knowledge-importer';

// -- retrieval --------------------------------------------------------------
export {
  CANDIDATE_LIMIT,
  KnowledgeSearchService,
  MAX_FUSED_SCORE,
  relevanceOf,
} from './lib/retrieval/knowledge-search.service';
export type {
  KnowledgeRow,
  KnowledgeSearchDeps,
  KnowledgeVectorCandidate,
  KnowledgeVectorSearch,
  SearchLogger,
} from './lib/retrieval/knowledge-search.service';

/**
 * The ONE reader of the `tech-decisions` record (U12). A second parser of that
 * format must not be written; extend this adapter instead.
 */
export {
  SCOPE_DECISION_AREAS,
  SCOPE_DECISIONS_RELATIVE_PATH,
  ScopeDecisionsAdapter,
  findTechDecisionBlocks,
} from './lib/retrieval/scope-decisions.adapter';
export type {
  DecisionStatus,
  ScopeDecisionRow,
  ScopeDecisionsFallback,
  ScopeDecisionsFileReader,
  ScopeDecisionsLogger,
  ScopeDecisionsResult,
} from './lib/retrieval/scope-decisions.adapter';
export {
  KnowledgeDecisionGate,
  KnowledgeDecisionResolver,
} from './lib/retrieval/knowledge-decision.resolver';
export type { KnowledgeProjectDecisionReader } from './lib/retrieval/knowledge-decision.resolver';
export { KnowledgeStoreDecisionReader } from './lib/retrieval/store-decision-reader';

// -- host adapters ----------------------------------------------------------
export {
  KnowledgeEmbedderUnavailableError,
  LocalKnowledgeEmbedderAdapter,
  localRerankerLookup,
} from './lib/host/local-embedder.adapter';
export type { LocalEmbeddingSource } from './lib/host/local-embedder.adapter';
export {
  KnowledgeVectorIndexUnavailableError,
  KnowledgeVectorStoreAdapter,
} from './lib/host/knowledge-vector.adapter';
export { StoreKnowledgeProjectBinding } from './lib/host/store-project-binding';
export {
  registerKnowledgeAbsent,
  registerKnowledgeServices,
} from './lib/di/register';
export type { KnowledgeRegistration } from './lib/di/register';

// -- evaluation -------------------------------------------------------------
export {
  formatKnowledgeEvalReport,
  runKnowledgeEval,
  scoreQuestion,
} from './lib/eval/knowledge-eval';
export type {
  AnswerableScore,
  EvalExpectedSource,
  EvalQuestion,
  EvalQuestionResult,
  EvalVerdict,
  KnowledgeEvalInput,
  KnowledgeEvalReport,
  UnanswerableScore,
} from './lib/eval/knowledge-eval';
