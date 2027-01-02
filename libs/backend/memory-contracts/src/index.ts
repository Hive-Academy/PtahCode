export type {
  MemoryHit,
  MemoryHitPage,
  MemoryRecord,
  MemoryListPage,
  MemoryReadScope,
  IMemoryReader,
  IMemoryLister,
} from './lib/memory-reader.port';
export {
  RRF_SEARCH_K,
  MIN_SOURCE_WEIGHT,
  workspaceScope,
} from './lib/memory-reader.port';
export type { IMemoryUsageRecorder } from './lib/memory-usage-recorder.port';
export type {
  ICuratorLLM,
  CuratorCallOptions,
  ExtractedMemoryDraft,
  ResolvedMemoryDraft,
  CuratorExtraction,
  CuratorStallReason,
  MemoryType,
} from './lib/curator-llm.port';
export type {
  CodeIndexFreshness,
  CodeSymbolHit,
  CodeSymbolHitPage,
  ICodeSymbolReader,
} from './lib/code-symbol-reader.port';
export type { ICompactionCallbackRegistry } from './lib/compaction-callback.port';
export type { ISymbolSink, SymbolChunkInsert } from './lib/symbol-sink.port';
export type {
  ITranscriptReader,
  TranscriptReadOptions,
} from './lib/transcript-reader.port';
export type { EmbedderDownloadPhase } from './lib/embedder-download.port';
export type {
  IKnowledgeAgent,
  BuildCorpusParams,
  CorpusRef,
  CorpusListEntry,
  CorpusRebuildResult,
  CorpusPrimeResult,
} from './lib/knowledge-agent.port';
export { MEMORY_CONTRACT_TOKENS, KNOWLEDGE_AGENT_TOKEN } from './lib/tokens';
export {
  NullMemoryReader,
  NullMemoryLister,
  NullMemoryUsageRecorder,
  NullSymbolSink,
  NullBotMemoryAccess,
} from './lib/null-implementations';
export type {
  MemoryOwnerContext,
  MemoryPartition,
  UnownedMemoryPartition,
  MemoryOwnershipErrorCode,
  AdmittedBotAccess,
  BotMemoryAdmissionRequest,
  IBotMemoryAdmission,
  IMemoryOwnerLiveness,
  BotMemoryAccessTypes,
  QuarantineRestoreSelector,
  IBotMemoryAccess,
  BotSessionRole,
  BotSessionProvenance,
  IBotSessionAssociation,
  CaptureOwnerResolution,
  IMemoryOwnerResolver,
} from './lib/memory-owner';
export {
  MemoryOwnershipError,
  resolveMemoryPartition,
  createAdmittedBotAccess,
  isAdmittedBotAccess,
  assertAdmitted,
} from './lib/memory-owner';
