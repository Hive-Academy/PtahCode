/**
 * The ports knowledge consumers depend on, and their DI tokens (batch B4).
 *
 * `agent-sdk`, `vscode-lm-tools` and `rpc-handlers` depend on THIS library and
 * never on `knowledge-ingestion`, exactly as they depend on `memory-contracts`
 * rather than `memory-curator` (D20). Each port is deliberately small: a
 * consumer that needs more should state why in a plan, not widen a port
 * quietly.
 */
import type { KnowledgeConceptCard } from './knowledge-card.types';
import type {
  KnowledgeDecisionContext,
  KnowledgeDecisionProvenance,
  KnowledgeSearchRequest,
} from './knowledge-retrieval.types';
import type { KnowledgeDecisionArea } from './knowledge-decision-areas';
import type { KnowledgePipelineStage } from './knowledge-domain.types';
import type { IKnowledgeInjectionSink } from './knowledge-injection';

/**
 * Why a search returned nothing. `null` results and empty results are
 * different facts, and the UI says different things about them.
 */
export type KnowledgeSearchOutcome =
  | 'ok'
  /** No base is enabled for this project (U9 limit 1). */
  | 'no-enabled-base'
  /** Nothing cleared `KNOWLEDGE_MIN_SCORE` after decision filtering. */
  | 'below-threshold'
  /** The query was shorter than `KNOWLEDGE_MIN_QUERY_LENGTH`. */
  | 'query-too-short'
  /** The request deadline expired; what was ranked so far is returned. */
  | 'deadline';

/**
 * How far the relevance of these cards was actually established.
 *
 * `reranked` means the cross-encoder scored every released passage and each
 * one cleared `KNOWLEDGE_MIN_RERANK_SCORE` — an ABSOLUTE judgement of whether
 * the passage answers the query. `not-reranked` means only the positional
 * gates ran, which can rank a corpus's best non-answer first, because
 * Reciprocal Rank Fusion scores rank POSITION: the worst candidate in a list
 * is still rank 1 of that list.
 *
 * The two paths of U9 treat it differently on purpose:
 *
 *  - **Host injection fails closed.** It injects only `reranked` results, so
 *    unverified passages are never pushed into a prompt the user did not ask
 *    for.
 *  - **`ptah_knowledge_search` still answers**, labelled low confidence. The
 *    agent asked for this search and can weigh a weak answer; silently
 *    returning nothing would be a worse failure for a tool call.
 */
export type KnowledgeSearchConfidence = 'reranked' | 'not-reranked';

export interface KnowledgeSearchResponse {
  readonly outcome: KnowledgeSearchOutcome;
  readonly cards: readonly KnowledgeConceptCard[];
  /** The branch the cards were filtered under, for the honest UI statement. */
  readonly branch: KnowledgeDecisionContext['branch'];
  /**
   * Required, never optional and never defaulted: a caller that must fail
   * closed has to be unable to forget it. An absent field would read as
   * "fine", which is the exact mistake this field exists to prevent.
   */
  readonly confidence: KnowledgeSearchConfidence;
  /**
   * Where the branch above came from: the workspace decision record, a state
   * the user set in the Setup Hub, or neither.
   *
   * Reported so the UI can say WHY a passage was released or withheld. "The
   * choice is open" and "you set this to open" look the same to a reader and
   * are not the same fact.
   */
  readonly decisionProvenance: KnowledgeDecisionProvenance;
}

/**
 * Read-only retrieval over a prepared base.
 *
 * Used by the host injector (U9 path 1) and by `ptah_knowledge_search` (U9
 * path 2). It never writes, never prepares and never embeds a source.
 */
export interface IKnowledgeSearch {
  search(request: KnowledgeSearchRequest): Promise<KnowledgeSearchResponse>;
}

/**
 * Resolves whether a project may use knowledge at all, and which base.
 *
 * Separate from `IKnowledgeSearch` because U9 limit 1 is an authorization
 * question, and a caller that forgets to ask it would otherwise still get
 * results.
 */
export interface IKnowledgeProjectBinding {
  /**
   * The base enabled for this workspace or New Project session, or `null`.
   * `null` is the normal answer and never an error.
   */
  enabledBaseId(input: {
    readonly workspaceRoot: string | null;
    readonly sessionId: string | null;
  }): Promise<string | null>;
}

/**
 * Matches an `AskUserQuestion` call to a decision area (U9 limit 2).
 *
 * Returns `null` for an unrecognised question, which is the safe direction: no
 * injection rather than the wrong injection.
 */
export interface IKnowledgeDecisionGate {
  matchDecisionArea(input: {
    readonly toolName: string;
    readonly toolInput: unknown;
  }): KnowledgeDecisionArea | null;
}

/**
 * Reads the decision record for the area a tool call belongs to (U12).
 *
 * The host implements it over the ONE `tech-decisions` adapter, because the
 * host is where the decision gate and the adapter already live together. The
 * `PreToolUse` seam in `agent-sdk` only consumes the result, which keeps
 * `agent-sdk` free of any dependency on `knowledge-ingestion`.
 *
 * The area is matched inside the implementation, not by the caller, so the
 * tool-to-area mapping has exactly one home.
 */
export interface IKnowledgeDecisionResolver {
  resolveForTool(input: {
    readonly toolName: string;
    readonly toolInput: unknown;
    readonly workspaceRoot: string | null;
  }): Promise<KnowledgeDecisionContext>;
}

/** One intra-run progress tick, pushed on `knowledge:progress`. */
export interface KnowledgeProgressTick {
  /** The run this tick belongs to, as `knowledge:prepareSource` returned it. */
  readonly runId: string;
  readonly sourceId: string;
  readonly baseId: string;
  readonly stage: KnowledgePipelineStage;
  /** Items finished in this stage. */
  readonly done: number;
  /** Items this stage will process, when it is known. */
  readonly total: number | null;
  /** The file or document in flight, relative to the source root. */
  readonly current: string | null;
  readonly at: number;
}

/**
 * Where the pipeline sends progress.
 *
 * A port rather than a direct emitter call, so `knowledge-ingestion` stays
 * free of host transport and the pipeline can be driven in a test with no
 * renderer at all.
 */
export interface IKnowledgeProgressSink {
  publish(tick: KnowledgeProgressTick): void;
}

/**
 * DI tokens. `Symbol.for` is globally interned, so a host and a library that
 * both reference the same description share one runtime symbol.
 */
export const KNOWLEDGE_CONTRACT_TOKENS = {
  KNOWLEDGE_SEARCH: Symbol.for('PtahKnowledgeSearch'),
  KNOWLEDGE_PROJECT_BINDING: Symbol.for('PtahKnowledgeProjectBinding'),
  KNOWLEDGE_DECISION_GATE: Symbol.for('PtahKnowledgeDecisionGate'),
  KNOWLEDGE_DECISION_RESOLVER: Symbol.for('PtahKnowledgeDecisionResolver'),
  KNOWLEDGE_PROGRESS_SINK: Symbol.for('PtahKnowledgeProgressSink'),
  KNOWLEDGE_INJECTION_SINK: Symbol.for('PtahKnowledgeInjectionSink'),
} as const;

/**
 * Named token for injectors of the search port, declared as its own
 * `Symbol.for` literal rather than a reference to the map above, so the static
 * di-lint alias resolver can trace it. Same dual-literal convention as
 * `memory-contracts`' `KNOWLEDGE_AGENT_TOKEN`.
 */
export const KNOWLEDGE_SEARCH_TOKEN = Symbol.for('PtahKnowledgeSearch');

/**
 * A search port that is always empty.
 *
 * A host without knowledge wiring injects this instead of leaving the token
 * unbound: an unbound token throws at resolve time in a surface that has
 * nothing to do with knowledge, which is a confusing failure for a feature
 * that is meant to be absent by default.
 */
export class NullKnowledgeSearch implements IKnowledgeSearch {
  async search(
    request: KnowledgeSearchRequest,
  ): Promise<KnowledgeSearchResponse> {
    return {
      outcome: 'no-enabled-base',
      cards: [],
      branch: request.decision.branch,
      confidence: 'not-reranked',
      decisionProvenance: request.decision.provenance,
    };
  }
}

/**
 * The remaining ports in their absent form.
 *
 * Same reason as {@link NullKnowledgeSearch}: a host with knowledge off still
 * constructs the injector, and an unbound token throws at resolve time in a
 * surface that has nothing to do with knowledge. Every one of these returns
 * the answer that means "nothing here", and each of those answers is a normal
 * value in its port's contract rather than an error.
 */
export class NullKnowledgeProjectBinding implements IKnowledgeProjectBinding {
  /** No base is ever enabled, which is the documented normal answer. */
  async enabledBaseId(): Promise<string | null> {
    return null;
  }
}

export class NullKnowledgeDecisionGate implements IKnowledgeDecisionGate {
  /** Every question is unrecognised, which is the safe direction: no injection. */
  matchDecisionArea(): KnowledgeDecisionArea | null {
    return null;
  }
}

export class NullKnowledgeInjectionSink implements IKnowledgeInjectionSink {
  /**
   * Drops the announcement. Only the "Knowledge used" strip reads it, and a
   * host with knowledge off has no strip to fill.
   */
  publish(): void {
    /* intentionally empty */
  }
}
