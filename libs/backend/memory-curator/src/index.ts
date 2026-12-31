/**
 * @ptah-extension/memory-curator — public API.
 *
 * Letta-style tiered memory (core/recall/archival) curated automatically on
 * SDK PreCompact firings. Hybrid search via FTS5 (BM25) + sqlite-vec with
 * Reciprocal Rank Fusion fallback to BM25-only.
 */
export type {
  Memory,
  MemoryChunk,
  MemoryId,
  ChunkId,
  MemoryTier,
  MemoryKind,
  MemoryInsert,
  ChunkInsert,
  MemorySearchHit,
  MemorySearchResponse,
  MemoryListResponse,
  QuarantinedMemoryRow,
  QuarantinedMemoryPage,
  MemoryStatsResponse,
} from './lib/memory.types';
export { memoryId, chunkId } from './lib/memory.types';
export { MemoryStore } from './lib/memory.store';
export {
  MemoryExchangeError,
  MemoryExportSectionSchema,
} from './lib/exchange/memory-exchange-format';
export type {
  MemoryExchangeErrorCode,
  MemoryExportItem,
  MemoryExportSection,
} from './lib/exchange/memory-exchange-format';
export { buildMemoryExportSection } from './lib/exchange/memory-exporter';
export {
  MEMORY_IMPORT_QUARANTINE_REASON,
  assertMemoriesHaveWorkspace,
  importMemoryExportSection,
  parseMemoryExportSection,
} from './lib/exchange/memory-importer';
export { CodeSymbolStore } from './lib/code-symbol.store';
export type {
  CodeSymbolInsert,
  CodeSymbolSearchParams,
  CodeSymbolSearchResult,
  CodeSymbolListEntry,
} from './lib/code-symbol.store';
export { MemorySearchService } from './lib/memory-search.service';
/**
 * The hybrid ranking pipeline, shared by session-memory and knowledge search
 * (decision D15). Exported so the knowledge store reuses this implementation
 * instead of duplicating BM25, fusion and rerank orchestration.
 */
export {
  HYBRID_TABLES,
  RRF_K_DEFAULT,
  computeHybridWeights,
  countQueryTokens,
  hydrateVectorRows,
  rrfFuseRows,
  runFtsQueryPlan,
  runHybridRanking,
} from './lib/hybrid-ranking';
export type {
  FusedEntry,
  HybridRankingInput,
  HybridRankingResult,
  HybridTableSpec,
  RankableRow,
  RerankStatus,
  VectorSearchOutcome,
} from './lib/hybrid-ranking';
export type {
  MemSearchIndexFilter,
  MemSearchIndexResponse,
  MemTimelineRequest,
  MemTimelineResponse,
  MemGetObservationsRequest,
  MemGetObservationsResponse,
  MemoryIndexRowOut,
  MemMemoryFullOut,
  MemObservationRowOut,
} from './lib/memory-search.service';
export { ObservationQueueStore } from './lib/observation-queue.store';
export type {
  ObservationKind,
  ObservationQueueInsert,
  ObservationQueueRow,
  ObservationDraftRow,
  ObservationCaptureEvent,
  ObservationCaptureListener,
} from './lib/observation-queue.store';
export {
  SALIENCE_PIN_BONUS,
  SALIENCE_RANK_HALF_LIFE_MS,
  SALIENCE_USE_SATURATION,
  SALIENCE_USE_WEIGHT,
  baseSalience,
  rankSalience,
  salienceRankOrderBy,
} from './lib/salience-ranking';
export type { SalienceRankRow } from './lib/salience-ranking';
export {
  MemoryTriggerService,
  type TaskEndCurateOutcome,
} from './lib/triggers/memory-trigger.service';
export {
  DEFAULT_CUE_LIST,
  MEMORY_TRIGGER_DEFAULTS,
  MEMORY_TRIGGER_KEYS,
  MEMORY_TRIGGER_PREFIXES,
  MEMORY_TRIGGER_SECTION,
  flattenMemoryTriggers,
  readMemoryTriggers,
  type PopulatedMemoryTriggers,
} from './lib/triggers/memory-trigger-config';
export { BootScanRunner } from './lib/triggers/boot-scan-runner';
export type {
  BootScanPipeline,
  BootScanItemOutcome,
  BootScanResult,
  BootScanRunnerOptions,
} from './lib/triggers/boot-scan-runner';
export { BootScanScheduler } from './lib/triggers/boot-scan-scheduler';
export type {
  BootScanSchedulerConfigReader,
  BootScanSchedulerLogger,
  BootScanSchedulerOptions,
} from './lib/triggers/boot-scan-scheduler';
export { MemoryDiagnosticsService } from './lib/diagnostics.service';
export type {
  MemoryCuratorEvent,
  MemoryCuratorEventKind,
  MemoryDbHealth,
  MemoryDiagnosticsSnapshot,
} from './lib/diagnostics.types';
export { MemoryCuratorService } from './lib/memory-curator.service';
export type {
  CuratorRunOutcome,
  CuratorRunStats,
  MemoryCuratorEventListener,
} from './lib/memory-curator.service';
export { curatorRunMessage } from './lib/curator-llm/curator-activity-log';
export type {
  CuratorDeferralReason,
  CuratorRunReason,
} from './lib/curator-llm/curator-activity-log';
export type {
  ICuratorLLM,
  CuratorExtraction,
  CuratorStallReason,
  ExtractedMemoryDraft,
  ResolvedMemoryDraft,
} from './lib/curator-llm/curator-llm.interface';
export {
  clampTranscript,
  CURATOR_TRANSCRIPT_MAX_CHARS,
} from './lib/curator-llm/clamp-transcript';
export type { ClampedTranscript } from './lib/curator-llm/clamp-transcript';
export {
  planCuratorWindows,
  CURATOR_MAX_WINDOWS,
} from './lib/curator-llm/transcript-windows';
export type {
  CuratorWindow,
  CuratorWindowPlan,
} from './lib/curator-llm/transcript-windows';
export { embedderThreadBudget } from './lib/embedder/inference-budget';
export { EmbedderWorkerClient } from './lib/embedder/embedder-worker-client';
export { SearchWorkerClient } from './lib/search-worker.client';
export type { SearchWorkerClientOptions } from './lib/search-worker.client';
export type {
  ISearchWorkerFactory,
  ISearchWorkerProcess,
  ISqliteSearchWorker,
  SearchWorkerDatabaseConfig,
} from './lib/search-worker.port';
export type {
  Disposable,
  PipelineProgressInfo,
  PipelineProgressListener,
} from './lib/embedder/embedder-worker-client';
export type {
  IEmbedderWorkerProcess,
  IEmbedderWorkerProcessFactory,
} from './lib/embedder/worker-process.port';
export type { EmbedderWorkerInitMessage } from './lib/embedder/embedder-worker-protocol';
export { ReembedCoordinator } from './lib/reembed-coordinator';
export { EmbedderStatusService } from './lib/embedder/embedder-status.service';
export type {
  EmbedderStatusSnapshot,
  EmbedderStatusError,
  EmbedderStatusChangeListener,
} from './lib/embedder/embedder-status.service';
export { MemoryRetentionService } from './lib/retention/memory-retention.service';
export { RetentionRunBudget } from './lib/retention/retention-run-budget';
export { MemoryLifecycleStore } from './lib/retention/memory-lifecycle.store';
export type {
  MemoryLifecycleBatchResult,
  MemoryArchiveBatchResult,
  MemoryEvictBatchResult,
  MemoryLifecyclePreviewReading,
  OverCapWorkspace,
  OverCapWorkspacesReading,
} from './lib/retention/memory-lifecycle.store';
export { MemoryLifecycleService } from './lib/retention/memory-lifecycle.service';
export type {
  MemoryLifecycleStepResult,
  MemoryLifecycleNote,
  MemoryLifecyclePreview,
} from './lib/retention/memory-lifecycle.service';
export type {
  MemoryRetentionReport,
  MemoryRetentionRunOptions,
  MemoryRetentionRunReport,
  MemoryRetentionSkippedReport,
  RetentionSkipReason,
  RetentionStopReason,
} from './lib/retention/memory-retention.types';
export {
  MEMORY_LIFECYCLE_DEFAULTS,
  MEMORY_LIFECYCLE_KEYS,
  MEMORY_LIFECYCLE_SETTING_RANGES,
  readMemoryLifecycleSettings,
} from './lib/retention/memory-lifecycle-config';
export type { MemoryLifecycleSettings } from './lib/retention/memory-lifecycle-config';
export {
  DAY_MS,
  MEMORY_RETENTION_DEFAULTS,
  MEMORY_RETENTION_KEYS,
  MEMORY_RETENTION_LIMITS,
  RETENTION_CAP_EVICTION_GRACE_MS,
} from './lib/retention/memory-retention-config';
export type {
  MemoryRetentionLimits,
  MemoryRetentionSettings,
} from './lib/retention/memory-retention-config';
export { MEMORY_TOKENS } from './lib/di/tokens';
export type { MemoryDIToken } from './lib/di/tokens';
export { registerMemoryCuratorServices } from './lib/di/register';
export {
  registerMemoryOwnershipServices,
  isMemoryOwnershipComplete,
  registerUnavailableMemoryOwnership,
  UnavailableBotMemoryAdmission,
  UnavailableMemoryOwnerResolver,
} from './lib/di/register-memory-ownership';
export { MemoryOwnerLiveness } from './lib/memory-owner-liveness';
export type { MemoryOwnershipGate } from './lib/memory-owner-liveness';
export { SqliteBotSessionProvenance } from './lib/sqlite-bot-session-provenance';
export { MemoryOwnerResolver } from './lib/memory-owner-resolver';
export { BotMemoryAccess } from './lib/bot-memory-access';
export { BotMemoryAdmission } from './lib/bot-memory-admission';
export { MemoryBotRetentionParticipant } from './lib/retention/memory-bot-retention.participant';
export { UnavailableMemoryRetentionParticipant } from './lib/retention/unavailable-memory-retention.participant';
export {
  MemoryWriterAdapter,
  sha256Hex,
  formatSeedPrefix,
  parseSeedPrefix,
} from './lib/memory-writer.adapter';
export {
  deriveWorkspaceFingerprint,
  deriveGitHeadSha,
} from './lib/workspace-fingerprint';
export type {
  FingerprintResult,
  FingerprintSource,
} from './lib/workspace-fingerprint';
export { IndexingControlService } from './lib/control/indexing-control.service';
export { KnowledgeAgentService } from './lib/knowledge-agents/knowledge-agent.service';
export type {
  PrimeCorpusResult,
  QueryCorpusResult,
  RebuildCorpusResult,
  DeleteCorpusResult,
} from './lib/knowledge-agents/knowledge-agent.service';
export { CorpusStore } from './lib/knowledge-agents/corpus.store';
export type {
  CorpusChangeEvent,
  CorpusChangeListener,
} from './lib/knowledge-agents/corpus.store';
export { CorpusSuggestionService } from './lib/knowledge-agents/corpus-suggestion.service';
export type {
  CorpusSuggestion,
  SuggestOptions,
} from './lib/knowledge-agents/corpus-suggestion.service';
export type {
  BuildCorpusParams,
  CorpusRef,
  CorpusListEntry,
  CorpusRecord,
} from './lib/knowledge-agents/corpus.types';
export type {
  IndexingStatus,
  SymbolsCursor,
  IndexingProgressEvent,
  IndexingState,
  IndexingPipeline,
  IndexingRunDeps,
} from './lib/control/indexing-control.service';

export { resolveMemoryGraphParams, buildMemoryGraph } from './lib/memory-graph';
export type {
  ResolvedMemoryGraphParams,
  BuildMemoryGraphOptions,
} from './lib/memory-graph';
export { EmbeddingProviderRouter } from './lib/providers/embedding-provider-router';
export {
  embeddingDirectory,
  selectedRoute as selectedEmbeddingRoute,
  configure as configureEmbeddingWorkspace,
  readSelection as readEmbeddingSelection,
  keySlot as embeddingKeySlot,
} from './lib/providers/workspace-embedding-settings';
export {
  workspaceProgress,
  selections as embeddingSelections,
} from './lib/providers/workspace-vector-targets';
