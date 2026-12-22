/**
 * `ptah.knowledge` — the agent's own read path into a prepared base
 * (TASK_2026_2577, U9 path 2).
 *
 * The injector (path 1) decides FOR the agent at a decision step. This is the
 * path where the agent decides for itself, and the difference matters: nothing
 * here is automatic, so nothing here may be silent either. Every answer names
 * the base it came from and the decision branch that filtered it, because a
 * caller that does not know the branch cannot tell "the base has nothing" from
 * "the base has something this branch withholds".
 *
 * The three U9 limits that survive an explicit call are enforced here:
 *
 *  1. A base must be ENABLED for this project. `null` is the normal answer.
 *  2. The decision record still filters by binding, exactly as it does on the
 *     injection path. An explicit call is not a way around the gate.
 *  3. Results carry their citations. A passage with no source is not returned.
 *
 * The U9 limits that do NOT apply are the ones about budget: there is no token
 * ceiling and no per-session de-duplication, because the agent asked for this
 * and pays for it out of its own context. That asymmetry is deliberate.
 */
import type {
  IKnowledgeDecisionResolver,
  IKnowledgeProjectBinding,
  IKnowledgeSearch,
  KnowledgeConceptCard,
  KnowledgeReleaseBranch,
  KnowledgeSearchOutcome,
} from '@ptah-extension/knowledge-contracts';

export interface KnowledgeNamespaceDependencies {
  getKnowledgeSearch: () => IKnowledgeSearch | undefined;
  getKnowledgeBinding: () => IKnowledgeProjectBinding | undefined;
  getKnowledgeDecisions: () => IKnowledgeDecisionResolver | undefined;
  getWorkspaceRoot: () => string;
  logger?: {
    warn(message: string, metadata?: Record<string, unknown>): void;
  };
}

/** How many cards one explicit call may return. */
export const KNOWLEDGE_TOOL_DEFAULT_LIMIT = 5;
export const KNOWLEDGE_TOOL_MAX_LIMIT = 20;

/** Milliseconds an explicit call allows. Longer than the injection budget: a tool call is not holding a question card. */
export const KNOWLEDGE_TOOL_BUDGET_MS = 5_000;

export interface KnowledgeSearchToolOptions {
  /** One decision area, to narrow retrieval. */
  readonly capability?: string;
  readonly limit?: number;
  readonly sessionId?: string;
}

export type KnowledgeSearchToolResult =
  | {
      readonly baseId: string;
      readonly branch: KnowledgeReleaseBranch;
      readonly outcome: KnowledgeSearchOutcome;
      readonly cards: readonly KnowledgeConceptCard[];
      /** True when the decision record could not be read and `open` was assumed. */
      readonly decisionAssumedOpen: boolean;
      /**
       * Set only when the cross-encoder did NOT score these cards, so their
       * relevance rests on positional gates alone and may be topical rather
       * than answering. The agent asked for this search and can weigh a weak
       * answer, so the result is returned labelled instead of withheld — the
       * opposite of host injection, which fails closed on the same signal.
       *
       * It is a human-readable sentence rather than a flag because it is read
       * by a model: the tool result is what the agent sees, and a bare
       * `false` would carry none of the meaning.
       */
      readonly confidenceNote?: string;
    }
  | { readonly cards: readonly []; readonly error: string };

export interface KnowledgeNamespace {
  search(
    query: string,
    options?: KnowledgeSearchToolOptions,
  ): Promise<KnowledgeSearchToolResult>;
}

function clampLimit(limit: number | undefined): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit)) {
    return KNOWLEDGE_TOOL_DEFAULT_LIMIT;
  }
  return Math.min(Math.max(Math.trunc(limit), 1), KNOWLEDGE_TOOL_MAX_LIMIT);
}

export function buildKnowledgeNamespace(
  deps: KnowledgeNamespaceDependencies,
): KnowledgeNamespace {
  return {
    async search(
      query: string,
      options: KnowledgeSearchToolOptions = {},
    ): Promise<KnowledgeSearchToolResult> {
      const trimmed = typeof query === 'string' ? query.trim() : '';
      if (trimmed === '') {
        return { cards: [], error: 'A query is required.' };
      }
      const search = deps.getKnowledgeSearch();
      const binding = deps.getKnowledgeBinding();
      const decisions = deps.getKnowledgeDecisions();
      if (!search || !binding || !decisions) {
        return {
          cards: [],
          error: 'Knowledge is not available on this runtime.',
        };
      }

      const workspaceRoot = deps.getWorkspaceRoot();
      try {
        const baseId = await binding.enabledBaseId({
          workspaceRoot: workspaceRoot || null,
          sessionId: options.sessionId ?? null,
        });
        if (baseId === null) {
          // U9 limit 1. Said plainly, with the fix, because an agent that gets
          // "no results" from a base that is simply off will try again.
          return {
            cards: [],
            error:
              'No knowledge base is enabled for this project. Turn one on in Ptah before searching it.',
          };
        }

        const decision = await decisions.resolveForTool({
          toolName: 'ptah_knowledge_search',
          toolInput: { query: trimmed, capability: options.capability },
          workspaceRoot: workspaceRoot || null,
        });

        const result = await search.search({
          baseId,
          query: trimmed,
          limit: clampLimit(options.limit),
          decision,
          ...(options.capability ? { capability: options.capability } : {}),
          budgetMs: KNOWLEDGE_TOOL_BUDGET_MS,
        });

        return {
          baseId,
          branch: result.branch,
          outcome: result.outcome,
          cards: result.cards,
          decisionAssumedOpen: decision.resolvedByFallback,
          ...(result.confidence === 'reranked'
            ? {}
            : {
                confidenceNote:
                  'low confidence: not reranked. These passages were ranked ' +
                  'by keyword and embedding position only, so they may share ' +
                  'the topic of the query without answering it. Check each ' +
                  'cited source before relying on it.',
              }),
        };
      } catch (error: unknown) {
        // degradation-audit: reported - a failed search returns a named error
        // rather than throwing into the tool dispatcher, which would surface as
        // an opaque protocol failure instead of something the agent can act on.
        deps.logger?.warn('[ptah.knowledge] Search failed', {
          error: error instanceof Error ? error.message : String(error),
        });
        return { cards: [], error: 'Knowledge search failed.' };
      }
    },
  };
}
