/**
 * RPC types — Knowledge library (`knowledge:` namespace), batch B4.
 *
 * A **knowledge base** is a private, workspace-free collection built from
 * external documents and local repositories. It is NOT a "Knowledge board",
 * which is the existing workspace-scoped `corpus:` snapshot of session
 * memories; the two share the Memory tab and nothing else.
 *
 * The method set is exactly version 1's user journey and nothing more: add a
 * Markdown or HTML folder and a local repository, prepare them locally, review
 * and exclude, store, turn the base on for a project after the U8 disclosure,
 * search, and delete everything derived from a source.
 *
 *   - `knowledge:listBases`         — every base with its live counts
 *   - `knowledge:createBase`        — name a new base
 *   - `knowledge:addSource`         — register a folder or local repository
 *   - `knowledge:listSources`       — the sources of one base and their state
 *   - `knowledge:prepareSource`     — start the LOCAL pipeline (progress is
 *                                     pushed on `knowledge:progress`)
 *   - `knowledge:cancelPrepare`     — stop a run; the stage cursor survives
 *   - `knowledge:getReview`         — what preparation found, for the user
 *   - `knowledge:setReviewDecision` — keep or exclude a source or document
 *   - `knowledge:commitSource`      — embed and store what was kept
 *   - `knowledge:deleteSource`      — cascade-delete everything derived from it
 *   - `knowledge:getBinding`        — is a base on for this project?
 *   - `knowledge:setBinding`        — turn one on or off (U8 disclosure gated)
 *   - `knowledge:search`            — concept cards with citations
 *   - `knowledge:coverage`          — the coverage table of a base
 *   - `knowledge:exportBase`        — write one base to a file the user shares
 *   - `knowledge:importBase`        — read such a file into a NEW base
 *   - `knowledge:listImportedMemories` — memories an import holds for review
 *   - `knowledge:discardImportedMemories` — delete some of those memories
 *
 * **Wire vocabulary.** `libs/shared` is `scope:shared` and may not import from
 * `scope:extension`, so the unions below are declared here and mirrored by
 * `@ptah-extension/knowledge-contracts`, exactly as `MemoryTypeWire` mirrors
 * the memory vocabulary. `knowledge-contracts` is the backend authority and
 * migration 0104 is the storage authority; a contract spec in that library
 * pins the two together.
 */

export type KnowledgeSourceKindWire =
  'markdown-folder' | 'html-folder' | 'local-repo';

export type KnowledgeSyncStateWire =
  'idle' | 'running' | 'review' | 'ready' | 'error';

export type KnowledgeQualityStatusWire = 'pass' | 'rejected' | 'flagged';

export type KnowledgeOriginWire =
  'user-authored' | 'third-party' | 'ai-generated' | 'unknown';

export type KnowledgeBindingWire =
  'neutral' | 'class-bound' | 'vendor-specific' | 'mixed';

export type KnowledgeCoverageStateWire =
  'both' | 'document-only' | 'code-only' | 'neither';

export type KnowledgeReviewDecisionWire = 'keep' | 'exclude';

/**
 * The four release branches of the decision gate, widest last.
 *
 * `open` releases `neutral` and `mixed` passages only; each later branch
 * releases everything the one before it did and more. Mirrors
 * `KNOWLEDGE_RELEASE_BRANCHES` in `knowledge-contracts`.
 */
export type KnowledgeReleaseBranchWire =
  'open' | 'proposed' | 'class-accepted' | 'product-accepted';

export type KnowledgePipelineStageWire =
  | 'discover'
  | 'extract'
  | 'quality'
  | 'dedup'
  | 'chunk'
  | 'classify'
  | 'review'
  | 'embed'
  | 'link';

// ---------------------------------------------------------------------------
// Bases
// ---------------------------------------------------------------------------

export interface KnowledgeBaseEntry {
  readonly id: string;
  readonly name: string;
  readonly description: string | null;
  readonly sourceCount: number;
  /** Every document found, kept or not. */
  readonly documentCount: number;
  /** How many of those the user or the quality gate left out. */
  readonly excludedDocumentCount?: number;
  readonly chunkCount: number;
  readonly conceptCount: number;
  /** `null` until the first source has been stored. */
  readonly lastPreparedAt: number | null;
  readonly createdAt: number;
}

export type KnowledgeListBasesParams = Record<string, never>;

export interface KnowledgeListBasesResult {
  readonly bases: readonly KnowledgeBaseEntry[];
}

export interface KnowledgeCreateBaseParams {
  readonly name: string;
  readonly description?: string;
}

export interface KnowledgeCreateBaseResult {
  readonly base: KnowledgeBaseEntry;
}

// ---------------------------------------------------------------------------
// Sources
// ---------------------------------------------------------------------------

export interface KnowledgeSourceEntry {
  readonly id: string;
  readonly baseId: string;
  readonly kind: KnowledgeSourceKindWire;
  readonly title: string;
  /** Absolute path on the user's machine. Never leaves the host. */
  readonly rootPath: string;
  /** It came from a knowledge base file: no folder, so it cannot be prepared. */
  readonly imported: boolean;
  /** `true` while the import that created the source still runs. */
  readonly importing: boolean;
  readonly sourceUrl: string | null;
  /** The date the user states the material was captured, `YYYY-MM-DD`. */
  readonly capturedDate: string;
  /** Commit SHA for a repository, else `null`. */
  readonly revision: string | null;
  readonly enabled: boolean;
  readonly syncState: KnowledgeSyncStateWire;
  readonly lastError: string | null;
  readonly lastSyncedAt: number | null;
  /** Every document found, kept or not. */
  readonly documentCount: number;
  /** How many of those the user or the quality gate left out. */
  readonly excludedDocumentCount?: number;
  readonly chunkCount: number;
}

export interface KnowledgeAddSourceParams {
  readonly baseId: string;
  readonly kind: KnowledgeSourceKindWire;
  readonly title: string;
  readonly rootPath: string;
  readonly sourceUrl?: string;
  readonly capturedDate: string;
}

export interface KnowledgeAddSourceResult {
  readonly source: KnowledgeSourceEntry;
}

export interface KnowledgeListSourcesParams {
  readonly baseId: string;
}

export interface KnowledgeListSourcesResult {
  readonly sources: readonly KnowledgeSourceEntry[];
}

export interface KnowledgePrepareSourceParams {
  readonly sourceId: string;
  /** Re-run from the first stage instead of resuming at the stage cursor. */
  readonly restart?: boolean;
}

export interface KnowledgePrepareSourceResult {
  /** The run that progress ticks will carry. */
  readonly runId: string;
  readonly startedAt: number;
}

export interface KnowledgeCancelPrepareParams {
  readonly sourceId: string;
}

export interface KnowledgeCancelPrepareResult {
  /** False when no run was in flight, which is not an error. */
  readonly cancelled: boolean;
  /** The last stage that committed, so the UI can say where it stopped. */
  readonly stage: KnowledgePipelineStageWire | null;
}

// ---------------------------------------------------------------------------
// Review and storage
// ---------------------------------------------------------------------------

/** One prepared document, as the review surface shows it. */
export interface KnowledgeReviewDocument {
  readonly id: string;
  readonly relativePath: string;
  readonly title: string;
  readonly qualityStatus: KnowledgeQualityStatusWire;
  /** Why it is flagged or rejected, in plain words. `null` when it passed. */
  readonly qualityReason: string | null;
  readonly origin: KnowledgeOriginWire;
  readonly language: string;
  readonly chunkCount: number;
  /** The document this one duplicates, when preparation found one. */
  readonly duplicateOfDocumentId: string | null;
  /** How much of this document the canonical one already contains, 0 to 1. */
  readonly containmentRatio: number | null;
  /** Credential-shaped text was found and redacted before storage. */
  readonly redactedSecretCount: number;
  /**
   * Invisible characters in the whole text (tag, zero-width, bidirectional and
   * other format characters). The preview shows them as codes.
   */
  readonly hiddenCharacterCount: number;
  /** The user's standing verdict, when one was recorded. */
  readonly decision: KnowledgeReviewDecisionWire | null;
  /** A short extract, so the user can judge without opening the file. */
  readonly preview: string;
}

export interface KnowledgeGetReviewParams {
  readonly sourceId: string;
}

export interface KnowledgeGetReviewResult {
  readonly sourceId: string;
  readonly syncState: KnowledgeSyncStateWire;
  readonly documents: readonly KnowledgeReviewDocument[];
  /** Documents the pipeline rejected outright, counted for the summary line. */
  readonly rejectedCount: number;
  readonly flaggedCount: number;
  /** Local work still queued for this source, for the honest progress line. */
  readonly pendingChunkCount: number;
}

export interface KnowledgeSetReviewDecisionParams {
  readonly sourceId: string;
  /** Omit for a verdict on the whole source. */
  readonly documentId?: string;
  readonly decision: KnowledgeReviewDecisionWire;
  readonly reason?: string;
}

export interface KnowledgeSetReviewDecisionResult {
  /** Documents the verdict now applies to. */
  readonly affectedDocumentCount: number;
}

export interface KnowledgeCommitSourceParams {
  readonly sourceId: string;
}

export interface KnowledgeCommitSourceResult {
  readonly storedDocumentCount: number;
  readonly storedChunkCount: number;
  readonly conceptCount: number;
  /** Excluded documents, which reached neither the embedder nor the store. */
  readonly excludedDocumentCount: number;
}

export interface KnowledgeDeleteSourceParams {
  readonly sourceId: string;
}

/**
 * What the cascade removed. The UI shows these counts BEFORE confirming, so
 * "delete everything derived from a source" is a promise the user can check.
 */
export interface KnowledgeDeleteSourceResult {
  readonly documentCount: number;
  readonly chunkCount: number;
  readonly conceptCount: number;
  readonly linkCount: number;
  readonly vectorCount: number;
}

// ---------------------------------------------------------------------------
// Project binding (U8 and U9 limit 1)
// ---------------------------------------------------------------------------

export interface KnowledgeGetBindingParams {
  readonly workspaceRoot?: string | null;
  readonly sessionId?: string | null;
}

export interface KnowledgeGetBindingResult {
  /** `null` means no base is on here. The normal state, never an error. */
  readonly baseId: string | null;
  readonly enabled: boolean;
  /** When the user acknowledged the U8 chat-model disclosure. */
  readonly disclosureAckAt: number | null;
  /**
   * The decision state the user set for this project, or `null` when they have
   * not set one.
   *
   * `null` is not the same as `'open'`: it means the gate falls back to the
   * workspace decision record, which in version 1 is almost always absent and
   * therefore resolves to `open`. Telling the two apart is what lets the UI say
   * "not set" instead of claiming the user chose the narrowest branch.
   */
  readonly decisionBranch: KnowledgeReleaseBranchWire | null;
}

/**
 * One per-area decision state, as the Setup Hub shows and sets it.
 *
 * It carries the class or the product, not only the branch, because the
 * retrieval gate licenses vendors from those fields. A control that sent only
 * a branch would let the user pick "product accepted" and change nothing.
 */
export interface KnowledgeDecisionStateWire {
  readonly area: string;
  readonly branch: KnowledgeReleaseBranchWire;
  /** The accepted product, for `product-accepted`. */
  readonly choice: string | null;
  /** The accepted class, for `class-accepted`. */
  readonly className: string | null;
  readonly updatedAt: number;
}

export interface KnowledgeListDecisionStatesParams {
  readonly workspaceRoot?: string | null;
  readonly sessionId?: string | null;
}

export interface KnowledgeListDecisionStatesResult {
  /** Every area Ptah knows, whether or not the user has set a state. */
  readonly areas: readonly string[];
  /** Only the areas the user HAS set. An absent area means "not set". */
  readonly states: readonly KnowledgeDecisionStateWire[];
}

/**
 * Sets or clears one area's state.
 *
 * `branch: null` CLEARS it, which is not the same as setting `open`: cleared
 * falls back to the workspace decision record, and `open` is the user saying
 * the question is still open. Both release the same bindings; the provenance
 * the search reports differs, and that is what the user reads.
 *
 * This never writes to `.ptah/scope-decisions.md`. That file is the user's
 * document and Ptah does not edit it.
 */
export interface KnowledgeSetDecisionStateParams {
  readonly workspaceRoot?: string | null;
  readonly sessionId?: string | null;
  readonly area: string;
  readonly branch: KnowledgeReleaseBranchWire | null;
  readonly choice?: string | null;
  readonly className?: string | null;
}

export interface KnowledgeSetBindingParams {
  readonly baseId: string;
  readonly workspaceRoot?: string | null;
  readonly sessionId?: string | null;
  readonly enabled: boolean;
  /**
   * Must be `true` to enable: the host refuses to turn a base on until the
   * user has seen that retrieved passages are sent to the chat model (U8).
   */
  readonly disclosureAcknowledged?: boolean;
  /**
   * The decision state for this project. Omit to leave the stored one
   * unchanged; turning a base off never clears it.
   *
   * Version 1 has no writer for the workspace decision record, so without this
   * control the gate would permanently resolve to `open` and withhold every
   * `class-bound` and `vendor-specific` passage — much of a real SaaS corpus.
   * Setting it here makes the gate mean something without depending on the
   * unmerged wizard branch (U6).
   */
  readonly decisionBranch?: KnowledgeReleaseBranchWire;
}

export interface KnowledgeSetBindingResult {
  readonly enabled: boolean;
  readonly disclosureAckAt: number | null;
  readonly decisionBranch: KnowledgeReleaseBranchWire | null;
}

// ---------------------------------------------------------------------------
// Retrieval
// ---------------------------------------------------------------------------

export interface KnowledgeCitationWire {
  readonly kind: 'document' | 'code';
  readonly chunkId: string;
  readonly title: string;
  /** URL for a document that had one, else `null`. */
  readonly url: string | null;
  readonly relativePath: string;
  /** Section anchor for a document citation. */
  readonly anchor: string | null;
  /** Line range for a code citation. */
  readonly startLine: number | null;
  readonly endLine: number | null;
  readonly commitSha: string | null;
  readonly language: string | null;
  readonly origin: KnowledgeOriginWire;
  readonly extractedAt: number;
}

export interface KnowledgePassageWire {
  readonly chunkId: string;
  readonly heading: string;
  readonly excerpt: string;
  readonly score: number;
  readonly binding: KnowledgeBindingWire;
  readonly citation: KnowledgeCitationWire;
}

export interface KnowledgeConceptCardWire {
  readonly conceptId: string;
  readonly slug: string;
  readonly concept: string;
  readonly summary: string;
  readonly coverage: KnowledgeCoverageStateWire;
  readonly binding: KnowledgeBindingWire;
  readonly passages: readonly KnowledgePassageWire[];
}

export interface KnowledgeSearchParams {
  readonly baseId?: string;
  readonly query: string;
  readonly limit?: number;
  readonly workspaceRoot?: string | null;
  readonly sessionId?: string | null;
}

export interface KnowledgeSearchResult {
  /**
   * Why the result is what it is. An empty `cards` with `no-enabled-base` and
   * an empty `cards` with `below-threshold` are different facts and the UI
   * says different things about them.
   */
  readonly outcome:
    | 'ok'
    | 'no-enabled-base'
    | 'below-threshold'
    | 'query-too-short'
    | 'deadline';
  readonly cards: readonly KnowledgeConceptCardWire[];
  /** The release branch the cards were filtered under. */
  readonly branch: KnowledgeReleaseBranchWire;
  /**
   * Where that branch came from: the workspace decision record, a state the
   * user set in the Setup Hub, or neither.
   *
   * The UI needs it to explain the result. "The choice is open" and "you set
   * this to open" look identical to a reader and are not the same fact.
   */
  readonly decisionProvenance: 'record' | 'user-setting' | 'fallback';
}

export interface KnowledgeCoverageRow {
  readonly conceptId: string;
  readonly concept: string;
  readonly coverage: KnowledgeCoverageStateWire;
  readonly documentCitationCount: number;
  readonly codeCitationCount: number;
  /** Links awaiting the user's confirmation. */
  readonly pendingLinkCount: number;
}

export interface KnowledgeCoverageParams {
  readonly baseId: string;
}

export interface KnowledgeCoverageResult {
  readonly rows: readonly KnowledgeCoverageRow[];
}

// ---------------------------------------------------------------------------
// Export and import
// ---------------------------------------------------------------------------

/**
 * `knowledge:exportBase`. The host opens the save dialog, so the renderer never
 * sees or sends a file path.
 */
export interface KnowledgeExportBaseParams {
  readonly baseId: string;
  /**
   * Also write this machine's memories of one scope into the file. Off when
   * absent. Every imported memory is held back for review on the other side.
   */
  readonly includeMemories?: boolean;
  /**
   * The scope the memories come from: a workspace root, or `null` for the
   * unscoped memories. Memories of other workspaces are never exported.
   * Ignored unless `includeMemories` is set.
   */
  readonly workspaceRoot?: string | null;
}

export interface KnowledgeExportBaseResult {
  /** `false` when the user closed the save dialog or the write failed. */
  readonly saved: boolean;
  /**
   * `true` only when the host could not write the file; `saved` is then
   * `false`. A closed dialog is not a failure.
   */
  readonly failed: boolean;
  /** The file name only, never the folder. `null` when nothing was saved. */
  readonly fileName: string | null;
  readonly sourceCount: number;
  readonly documentCount: number;
  /** Memories written to the file; `0` when they were not asked for. */
  readonly memoryCount: number;
  readonly byteSize: number;
}

/**
 * `knowledge:importBase`. The host opens the file dialog, reads the file and
 * validates it. The import always creates a NEW base and always stops at the
 * review step: nothing is embedded until the user stores each source.
 */
export interface KnowledgeImportBaseParams {
  /**
   * The receiving workspace. The memories of the file are held for review in
   * it. Absent or `null` = unscoped.
   */
  readonly workspaceRoot?: string | null;
}

export interface KnowledgeImportBaseResult {
  /** `false` when the user closed the file dialog. */
  readonly imported: boolean;
  readonly base: KnowledgeBaseEntry | null;
  readonly sourceCount: number;
  readonly documentCount: number;
  /** Links in the file that no passage on this machine matched. */
  readonly droppedLinkCount: number;
  /** `true` when the base name was taken and a suffix was added. */
  readonly renamed: boolean;
  /**
   * Memories written as held back for review. They are not active, not
   * listed and not searched until the user accepts them.
   */
  readonly memoriesImported: number;
  /** Duplicates identified before the import finished or stopped. */
  readonly memoryDuplicateCount: number;
  /** The base was saved, but memory processing stopped before completion. */
  readonly memoryImportIncomplete?: boolean;
}

/**
 * `knowledge:listImportedMemories`. The memories an import is holding for
 * review, with the FULL text the user is asked to accept, not an excerpt.
 * Every text field the import stored is here: the content and its passages are
 * searched later, and the summary fields, concepts and files reach the model.
 * Accepting uses `memory:restoreQuarantined` with the same root, discarding
 * `knowledge:discardImportedMemories`.
 */
export interface KnowledgeListImportedMemoriesParams {
  /**
   * The receiving workspace; only memories held in it are listed. Absent or
   * `null` = unscoped.
   */
  readonly workspaceRoot?: string | null;
}

export interface KnowledgeImportedMemoryWire {
  readonly id: string;
  readonly tier: 'core' | 'recall' | 'archival';
  readonly kind: 'fact' | 'preference' | 'event' | 'entity';
  readonly subject: string | null;
  readonly content: string;
  readonly request: string | null;
  readonly investigated: string | null;
  readonly learned: string | null;
  readonly completed: string | null;
  readonly nextSteps: string | null;
  readonly concepts: readonly string[];
  readonly files: readonly string[];
  /** The passages that would be searched, in order. */
  readonly passages: readonly string[];
}

export interface KnowledgeListImportedMemoriesResult {
  readonly items: readonly KnowledgeImportedMemoryWire[];
  /** All memories held for review, which can exceed `items.length`. */
  readonly total: number;
}

/**
 * `knowledge:discardImportedMemories`. Deletes the named memories that are
 * still held for review in the given scope. A memory accepted in the meantime,
 * or of any other scope, stays.
 */
export interface KnowledgeDiscardImportedMemoriesParams {
  /** From 1 to 500 ids. */
  readonly ids: readonly string[];
  /** The scope the memories were listed in. Absent or `null` = unscoped. */
  readonly workspaceRoot?: string | null;
}

export interface KnowledgeDiscardImportedMemoriesResult {
  /** How many memories were deleted, which can be fewer than `ids.length`. */
  readonly discarded: number;
}

// ---------------------------------------------------------------------------
// The method registry
// ---------------------------------------------------------------------------

/**
 * The `knowledge:*` method map (batch B6a).
 *
 * Declared here rather than inline in `RpcMethodRegistry`, following the
 * `ProviderAccountRpcMethodRegistry` and `MachinesRpcMethodRegistry` pattern,
 * and merged in through `extends`.
 *
 * **It lands with its handler, in one commit, and cannot land alone.**
 * `assertManifestInvariants` requires the union of host-profile manifest
 * entries to equal `RPC_METHOD_NAMES` exactly, and `resolveRpcHandlerPlan`
 * throws at boot for an enabled entry with no handler. Batch B4 tried the names
 * on their own and had to revert them. Every key below must therefore appear in
 * `RPC_METHOD_ENTRIES` and be claimed by the `knowledge` manifest entry in the
 * same change.
 *
 * The key order matches {@link KNOWLEDGE_RPC_METHOD_NAMES}, which is what the
 * manifest entry registers, so the two lists can be compared by eye.
 */
export interface KnowledgeRpcMethodRegistry {
  'knowledge:listBases': {
    params: KnowledgeListBasesParams;
    result: KnowledgeListBasesResult;
  };
  'knowledge:createBase': {
    params: KnowledgeCreateBaseParams;
    result: KnowledgeCreateBaseResult;
  };
  'knowledge:addSource': {
    params: KnowledgeAddSourceParams;
    result: KnowledgeAddSourceResult;
  };
  'knowledge:listSources': {
    params: KnowledgeListSourcesParams;
    result: KnowledgeListSourcesResult;
  };
  'knowledge:prepareSource': {
    params: KnowledgePrepareSourceParams;
    result: KnowledgePrepareSourceResult;
  };
  'knowledge:cancelPrepare': {
    params: KnowledgeCancelPrepareParams;
    result: KnowledgeCancelPrepareResult;
  };
  'knowledge:getReview': {
    params: KnowledgeGetReviewParams;
    result: KnowledgeGetReviewResult;
  };
  'knowledge:setReviewDecision': {
    params: KnowledgeSetReviewDecisionParams;
    result: KnowledgeSetReviewDecisionResult;
  };
  'knowledge:commitSource': {
    params: KnowledgeCommitSourceParams;
    result: KnowledgeCommitSourceResult;
  };
  'knowledge:deleteSource': {
    params: KnowledgeDeleteSourceParams;
    result: KnowledgeDeleteSourceResult;
  };
  'knowledge:getBinding': {
    params: KnowledgeGetBindingParams;
    result: KnowledgeGetBindingResult;
  };
  'knowledge:setBinding': {
    params: KnowledgeSetBindingParams;
    result: KnowledgeSetBindingResult;
  };
  'knowledge:listDecisionStates': {
    params: KnowledgeListDecisionStatesParams;
    result: KnowledgeListDecisionStatesResult;
  };
  'knowledge:setDecisionState': {
    params: KnowledgeSetDecisionStateParams;
    result: KnowledgeListDecisionStatesResult;
  };
  'knowledge:search': {
    params: KnowledgeSearchParams;
    result: KnowledgeSearchResult;
  };
  'knowledge:coverage': {
    params: KnowledgeCoverageParams;
    result: KnowledgeCoverageResult;
  };
  'knowledge:exportBase': {
    params: KnowledgeExportBaseParams;
    result: KnowledgeExportBaseResult;
  };
  'knowledge:importBase': {
    params: KnowledgeImportBaseParams;
    result: KnowledgeImportBaseResult;
  };
  'knowledge:listImportedMemories': {
    params: KnowledgeListImportedMemoriesParams;
    result: KnowledgeListImportedMemoriesResult;
  };
  'knowledge:discardImportedMemories': {
    params: KnowledgeDiscardImportedMemoriesParams;
    result: KnowledgeDiscardImportedMemoriesResult;
  };
}

// ---------------------------------------------------------------------------
// Push payloads
// ---------------------------------------------------------------------------

/**
 * `knowledge:progress`. Mirrors `indexing:progress`: a dedicated push message,
 * not the activity emitter, which forbids dual broadcast.
 */
export interface KnowledgeProgressPayload {
  readonly runId: string;
  readonly sourceId: string;
  readonly baseId: string;
  readonly stage: KnowledgePipelineStageWire;
  readonly done: number;
  /** `null` while the stage has not counted its work yet. */
  readonly total: number | null;
  /** The file in flight, relative to the source root. */
  readonly current: string | null;
  readonly at: number;
}

/**
 * One passage as it entered a turn.
 *
 * NOT `KnowledgePassageWire`: an injected passage carries the concept it came
 * from and the options a `mixed` one compares, and it carries no `binding`,
 * because the strip shows what the model was told rather than how the gate
 * classified it. Mirrors `KnowledgeInjectedPassage` in `knowledge-contracts`.
 */
export interface KnowledgeInjectedPassageWire {
  readonly chunkId: string;
  readonly conceptSlug: string;
  readonly heading: string;
  readonly excerpt: string;
  readonly score: number;
  /**
   * The options a `mixed` passage compares, empty for every other binding.
   *
   * The strip shows the same `compares X and Y` label the model saw: the user
   * should never read a stronger claim in the UI than the one that reached the
   * model.
   */
  readonly vendors: readonly string[];
  /**
   * The option classes a `class-bound` passage is scoped to, empty otherwise.
   *
   * Same contract as `vendors`: the strip shows the `applies to: <class>` label
   * the model saw, so the user cannot read class-scoped evidence as a general
   * recommendation.
   */
  readonly classes: readonly string[];
  readonly citation: KnowledgeCitationWire;
}

/** `knowledge:injected` — U9 limit 5, the "Knowledge used" turn strip. */
export interface KnowledgeInjectedEventPayload {
  readonly sessionId: string;
  readonly baseId: string;
  readonly decisionArea: string;
  readonly toolName: string;
  readonly passages: readonly KnowledgeInjectedPassageWire[];
  /** Tokens the block actually cost, always at or under the ceiling. */
  readonly tokenCount: number;
  readonly injectedAt: number;
}

/**
 * The `knowledge:` methods, in registry order.
 *
 * Exported so `rpc-handlers`' host-profile manifest can claim them as one
 * entry while the handler class is still to come (batch B6a), the same way
 * `MACHINES_RPC_METHOD_NAMES` and `REMOTE_ACCESS_RPC_METHOD_NAMES` are used
 * there. `assertManifestInvariants` requires the union of manifest entries to
 * be exactly `RPC_METHOD_NAMES`, so these names and that entry must land
 * together.
 */
export const KNOWLEDGE_RPC_METHOD_NAMES = [
  'knowledge:listBases',
  'knowledge:createBase',
  'knowledge:addSource',
  'knowledge:listSources',
  'knowledge:prepareSource',
  'knowledge:cancelPrepare',
  'knowledge:getReview',
  'knowledge:setReviewDecision',
  'knowledge:commitSource',
  'knowledge:deleteSource',
  'knowledge:getBinding',
  'knowledge:setBinding',
  'knowledge:listDecisionStates',
  'knowledge:setDecisionState',
  'knowledge:search',
  'knowledge:coverage',
  'knowledge:exportBase',
  'knowledge:importBase',
  'knowledge:listImportedMemories',
  'knowledge:discardImportedMemories',
] as const;

export type KnowledgeRpcMethodName =
  (typeof KNOWLEDGE_RPC_METHOD_NAMES)[number];
