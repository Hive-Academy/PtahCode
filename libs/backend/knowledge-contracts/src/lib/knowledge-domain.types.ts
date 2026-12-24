/**
 * The knowledge domain vocabulary (TASK_2026_2577_b7a3, batch B4).
 *
 * Every union here mirrors a `CHECK` constraint of migration
 * `0104_knowledge_store.ts`. The migration is the authority: when the two
 * disagree, SQLite rejects the write at runtime, which is a worse failure than
 * a compile error, so each union below names its constraint and must be edited
 * together with it.
 *
 * None of these values is written inline anywhere else in the feature. That is
 * decision U12's rule for the decision vocabulary, applied to the whole
 * domain: aligning with a changed constraint stays a one-line edit here.
 */

/** `knowledge_source.kind`. Version 1 ingests exactly these three. */
export const KNOWLEDGE_SOURCE_KINDS = [
  'markdown-folder',
  'html-folder',
  'local-repo',
] as const;
export type KnowledgeSourceKind = (typeof KNOWLEDGE_SOURCE_KINDS)[number];

/** `knowledge_source.sync_state`. */
export const KNOWLEDGE_SYNC_STATES = [
  'idle',
  'running',
  'review',
  'ready',
  'error',
] as const;
export type KnowledgeSyncState = (typeof KNOWLEDGE_SYNC_STATES)[number];

/**
 * `knowledge_document.quality_status`.
 *
 * `flagged` is NOT a soft `rejected`: a flagged document is stored and
 * searchable, and the flag tells the review surface to show it first. A
 * `rejected` document is stored without chunks and never embedded.
 */
export const KNOWLEDGE_QUALITY_STATUSES = ['pass', 'rejected', 'flagged'] as const;
export type KnowledgeQualityStatus = (typeof KNOWLEDGE_QUALITY_STATUSES)[number];

/** `knowledge_document.origin`. Version 1 stores it without ranking on it. */
export const KNOWLEDGE_ORIGINS = [
  'user-authored',
  'third-party',
  'ai-generated',
  'unknown',
] as const;
export type KnowledgeOrigin = (typeof KNOWLEDGE_ORIGINS)[number];

/**
 * `knowledge_chunk.binding` — how tightly a passage is tied to one technology
 * choice. The decision-state filter in `knowledge-retrieval.types.ts` releases
 * the first three progressively, so their order matters: `neutral` is always
 * releasable, `vendor-specific` only once a product is accepted.
 *
 * `mixed` sits outside that progression rather than at the end of it. It means
 * "names two or more vendors", which is a COMPARISON, and a comparison claims
 * no settled choice — so it is releasable on every branch and is labelled
 * `compares X and Y` instead of being withheld.
 */
export const KNOWLEDGE_BINDINGS = [
  'neutral',
  'class-bound',
  'vendor-specific',
  'mixed',
] as const;
export type KnowledgeBinding = (typeof KNOWLEDGE_BINDINGS)[number];

/**
 * `knowledge_concept_link.role`.
 *
 * The role also decides WHICH target columns are set, enforced by a two-branch
 * `CHECK`: an `explains` edge carries a document and a chunk, an `implements`
 * edge carries a file path, a line range and a commit SHA. The two sets are
 * mutually exclusive, so a code location can never be read as a chunk.
 */
export const KNOWLEDGE_LINK_ROLES = ['explains', 'implements'] as const;
export type KnowledgeLinkRole = (typeof KNOWLEDGE_LINK_ROLES)[number];

/**
 * `knowledge_concept_link.confirmation_status`. A concept-to-code link is a
 * guess until the user confirms it, and it becomes `stale` when the code it
 * points at moves.
 */
export const KNOWLEDGE_LINK_CONFIRMATIONS = [
  'pending',
  'confirmed',
  'rejected',
  'stale',
] as const;
export type KnowledgeLinkConfirmation =
  (typeof KNOWLEDGE_LINK_CONFIRMATIONS)[number];

/**
 * `knowledge_concept.agreement` — whether the sources behind one concept say
 * the same thing. `conflict` is what the UI surfaces for the user to resolve;
 * version 1 never resolves it silently.
 */
export const KNOWLEDGE_AGREEMENTS = [
  'agree',
  'context-dependent',
  'conflict',
  'unknown',
] as const;
export type KnowledgeAgreement = (typeof KNOWLEDGE_AGREEMENTS)[number];

/** `knowledge_stage_cursor.state`, the per-stage resume state. */
export const KNOWLEDGE_STAGE_STATES = [
  'pending',
  'running',
  'done',
  'error',
] as const;
export type KnowledgeStageState = (typeof KNOWLEDGE_STAGE_STATES)[number];

/**
 * What a concept card is backed by. `neither` is a real answer and must be
 * reported as one: the base has no evidence, so the card states that and stops
 * instead of inventing a recommendation or a citation (criterion 14).
 */
export const KNOWLEDGE_COVERAGE_STATES = [
  'both',
  'document-only',
  'code-only',
  'neither',
] as const;
export type KnowledgeCoverageState = (typeof KNOWLEDGE_COVERAGE_STATES)[number];

/**
 * A review verdict on a source or one of its documents
 * (`knowledge_review_decision.decision`). An excluded target is a HARD stop: it
 * reaches neither the local embedder nor any store write (criterion 3).
 *
 * The verb is `keep`, not `include`, because that is the column's `CHECK`.
 */
export const KNOWLEDGE_REVIEW_DECISIONS = ['keep', 'exclude'] as const;
export type KnowledgeReviewDecision = (typeof KNOWLEDGE_REVIEW_DECISIONS)[number];

/**
 * The ordered stages of local preparation. The order is the resume order:
 * `knowledge_stage_cursor` records the last committed stage, and a resumed run
 * restarts at the stage after it, never earlier.
 */
export const KNOWLEDGE_PIPELINE_STAGES = [
  'discover',
  'extract',
  'quality',
  'dedup',
  'chunk',
  'classify',
  'review',
  'embed',
  'link',
] as const;
export type KnowledgePipelineStage = (typeof KNOWLEDGE_PIPELINE_STAGES)[number];

/** Version 1 prepares English only; anything else is rejected, not embedded. */
export const KNOWLEDGE_SUPPORTED_LANGUAGE = 'en';
