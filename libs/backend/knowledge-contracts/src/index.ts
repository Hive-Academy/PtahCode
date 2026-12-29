/**
 * Public surface of `@ptah-extension/knowledge-contracts`.
 *
 * Ports, DI tokens, the domain vocabulary, concept cards and the host-injection
 * limits of the Ptah knowledge feature (TASK_2026_2577_b7a3). Consumers —
 * `agent-sdk`, `vscode-lm-tools`, `rpc-handlers`, the renderer — depend on this
 * library and never on `knowledge-ingestion`, the same way they depend on
 * `memory-contracts` rather than `memory-curator` (D20).
 */
export {
  KNOWLEDGE_DECISION_AREAS,
  KNOWLEDGE_RELEASE_BRANCHES,
  isKnowledgeDecisionArea,
} from './lib/knowledge-decision-areas';
export type {
  KnowledgeDecisionArea,
  KnowledgeReleaseBranch,
} from './lib/knowledge-decision-areas';

export {
  KNOWLEDGE_AGREEMENTS,
  KNOWLEDGE_BINDINGS,
  KNOWLEDGE_COVERAGE_STATES,
  KNOWLEDGE_LINK_CONFIRMATIONS,
  KNOWLEDGE_LINK_ROLES,
  KNOWLEDGE_ORIGINS,
  KNOWLEDGE_PIPELINE_STAGES,
  KNOWLEDGE_QUALITY_STATUSES,
  KNOWLEDGE_REVIEW_DECISIONS,
  KNOWLEDGE_SOURCE_KINDS,
  KNOWLEDGE_STAGE_STATES,
  KNOWLEDGE_SUPPORTED_LANGUAGE,
  KNOWLEDGE_SYNC_STATES,
} from './lib/knowledge-domain.types';
export type {
  KnowledgeAgreement,
  KnowledgeBinding,
  KnowledgeCoverageState,
  KnowledgeLinkConfirmation,
  KnowledgeLinkRole,
  KnowledgeOrigin,
  KnowledgePipelineStage,
  KnowledgeQualityStatus,
  KnowledgeReviewDecision,
  KnowledgeSourceKind,
  KnowledgeStageState,
  KnowledgeSyncState,
} from './lib/knowledge-domain.types';

export { assertCardCitations } from './lib/knowledge-card.types';
export type {
  KnowledgeCardConflict,
  KnowledgeCitation,
  KnowledgeCodeCitation,
  KnowledgeConceptCard,
  KnowledgeDocumentCitation,
  KnowledgePassage,
} from './lib/knowledge-card.types';

export {
  KNOWLEDGE_DECISION_PROVENANCE,
  KNOWLEDGE_MAX_VECTOR_DISTANCE,
  bindingsForBranch,
  classLabel,
  isPassageReleasable,
  mergeDecisionState,
  vendorAllowList,
  isReleasable,
} from './lib/knowledge-retrieval.types';
export type {
  KnowledgeDecisionContext,
  KnowledgeDecisionProvenance,
  KnowledgeDecisionState,
  KnowledgeSearchRequest,
} from './lib/knowledge-retrieval.types';

export {
  KNOWLEDGE_BLOCK_CLOSE,
  KNOWLEDGE_BLOCK_NOTICE,
  KNOWLEDGE_BLOCK_OPEN,
  KNOWLEDGE_CHAT_MODEL_DISCLOSURE,
  comparisonLabel,
  KNOWLEDGE_INJECTION_MAX_CARDS,
  KNOWLEDGE_INJECTION_MAX_EXCERPT_CHARS,
  KNOWLEDGE_INJECTION_TOKEN_CEILING,
  KNOWLEDGE_MIN_QUERY_LENGTH,
  KNOWLEDGE_MIN_RERANK_SCORE,
  KNOWLEDGE_MIN_SCORE,
  knowledgeInjectionRefusal,
  KNOWLEDGE_ASK_USER_QUESTION_TOOL,
  KNOWLEDGE_MAX_QUERY_CHARS,
  KNOWLEDGE_PROMPT_SEAM_TOOL,
  KNOWLEDGE_PUBLISH_TOOL_PATTERN,
  KNOWLEDGE_SEARCH_TOOL_PATTERN,
  knowledgeQueryFromToolInput,
} from './lib/knowledge-injection';
export type {
  IKnowledgeInjectionSink,
  KnowledgeInjectedPassage,
  KnowledgeInjectedPayload,
  KnowledgeInjectionSeam,
} from './lib/knowledge-injection';

export {
  KNOWLEDGE_CONTRACT_TOKENS,
  KNOWLEDGE_SEARCH_TOKEN,
  NullKnowledgeDecisionGate,
  NullKnowledgeInjectionSink,
  NullKnowledgeProjectBinding,
  NullKnowledgeSearch,
} from './lib/knowledge-ports';
export type {
  IKnowledgeDecisionGate,
  IKnowledgeDecisionResolver,
  IKnowledgeProgressSink,
  IKnowledgeProjectBinding,
  IKnowledgeSearch,
  KnowledgeProgressTick,
  KnowledgeSearchConfidence,
  KnowledgeSearchOutcome,
  KnowledgeSearchResponse,
} from './lib/knowledge-ports';
