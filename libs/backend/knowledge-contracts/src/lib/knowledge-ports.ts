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
  KnowledgeSearchRequest,
} from './knowledge-retrieval.types';
import type { KnowledgeDecisionArea } from './knowledge-decision-areas';
import type { KnowledgePipelineStage } from './knowledge-domain.types';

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

export interface KnowledgeSearchResponse {
  readonly outcome: KnowledgeSearchOutcome;
  readonly cards: readonly KnowledgeConceptCard[];
  /** The branch the cards were filtered under, for the honest UI statement. */
  readonly branch: KnowledgeDecisionContext['branch'];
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
    };
  }
}
