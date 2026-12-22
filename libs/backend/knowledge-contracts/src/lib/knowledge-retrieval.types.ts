/**
 * The retrieval filter and its decision gate (batch B4).
 *
 * Filtering happens BEFORE ranking, not after: a passage the current decision
 * state withholds must never occupy a slot that a releasable passage could
 * have taken. `bindingsForBranch` is the whole gate, in one place, so the rule
 * cannot drift between the injector, the agent tool and the eval runner.
 */
import type { KnowledgeReleaseBranch } from './knowledge-decision-areas';
import type { KnowledgeBinding } from './knowledge-domain.types';

/**
 * Which `binding` values a release branch may return.
 *
 * - `open` (and every fail-soft resolution): `neutral` only. The choice is
 *   open, so vendor-specific guidance is withheld.
 * - `proposed`: `neutral` only as well. A proposal is not an acceptance, so
 *   the caller shows the provisional plan and waits; it does not get to quote
 *   class-bound material as settled.
 * - `class-accepted`: `neutral` and `class-bound`, still withholding
 *   `vendor-specific`.
 * - `product-accepted`: all four.
 *
 * **`mixed` is released on EVERY branch, and that is a deliberate reversal.**
 * An earlier draft withheld it and had the rule backwards. A passage that
 * names two vendors in the same breath is a COMPARISON — a payment processor
 * against a merchant of record, two auth products — and a comparison asserts
 * no settled choice, so none of the reasons to withhold `vendor-specific`
 * under an open branch applies to it. It is also the single most useful thing
 * a base can say precisely WHILE the choice is open, which is when `open` and
 * `proposed` are the branches in force. Withholding it starved the decision
 * steps of the one kind of passage they exist to consume.
 *
 * The honesty cost is paid by labelling, not by hiding: a `mixed` passage
 * carries `compares X and Y` (see `comparisonLabel`) so a reader cannot
 * mistake "here are the trade-offs" for "here is the answer".
 */
const BINDINGS_BY_BRANCH: Readonly<
  Record<KnowledgeReleaseBranch, readonly KnowledgeBinding[]>
> = Object.freeze({
  open: Object.freeze(['neutral', 'mixed'] as const),
  proposed: Object.freeze(['neutral', 'mixed'] as const),
  'class-accepted': Object.freeze(['neutral', 'class-bound', 'mixed'] as const),
  'product-accepted': Object.freeze([
    'neutral',
    'class-bound',
    'vendor-specific',
    'mixed',
  ] as const),
});

/** The bindings a branch releases. Always includes `neutral` and `mixed`. */
export function bindingsForBranch(
  branch: KnowledgeReleaseBranch,
): readonly KnowledgeBinding[] {
  return BINDINGS_BY_BRANCH[branch];
}

/** Whether one passage may be released under one branch. */
export function isReleasable(
  binding: KnowledgeBinding,
  branch: KnowledgeReleaseBranch,
): boolean {
  return bindingsForBranch(branch).includes(binding);
}

/**
 * The furthest a vector neighbour may be and still count as evidence, as
 * COSINE DISTANCE: `0` is identical, `1` is unrelated, `2` is opposite.
 *
 * This exists because a nearest-neighbour index always returns neighbours. Ask
 * a prepared base a question it has no answer for and the vector half still
 * hands back its `k` closest chunks, every one of them far away; the fused
 * score cannot tell that apart from a good hit, because Reciprocal Rank Fusion
 * scores rank POSITION and the furthest neighbour in the index is still rank 1
 * of the list it came back in. Without this floor, "the base does not know"
 * would be answered with the base's least-irrelevant paragraph, and U9's "add
 * nothing when no passage is relevant" and the plan's two unanswerable
 * evaluation questions would both be unmeetable.
 *
 * The score threshold cannot do this job and the distance floor cannot do the
 * score threshold's job, so version 1 applies both: this one decides whether a
 * passage is evidence at all, and `KNOWLEDGE_MIN_SCORE` decides whether it is
 * strong enough to release.
 *
 * **It commits every host to one metric.** An `IKnowledgeSearch` implementation
 * must report cosine distance from its vector port; an index configured for
 * squared L2 would compare an unrelated number against this bound and silently
 * release or withhold everything. Calibrated against the synthetic evaluation
 * in `knowledge-ingestion/src/lib/eval/`.
 */
export const KNOWLEDGE_MAX_VECTOR_DISTANCE = 0.75;

/**
 * What the decision record says, as the single adapter resolved it.
 *
 * `tenancyModel` is read from the `tenancy-model` row specifically, so the
 * capability name and the P1 class dimension cannot drift apart. Absent
 * capabilities are treated as `open` (D10).
 */
export interface KnowledgeDecisionContext {
  readonly branch: KnowledgeReleaseBranch;
  /** The accepted or proposed tenancy model, when the record states one. */
  readonly tenancyModel: string | null;
  /** Required class dimensions, as `classes` of the accepted decision. */
  readonly classes: Readonly<Record<string, string>>;
  /** Extra conditions the record attached to the decision. */
  readonly conditions: readonly string[];
  /**
   * True when the adapter could not read a decision and fell back to `open`.
   * The caller uses it to say "the choice is open" honestly instead of
   * implying the user chose nothing.
   */
  readonly resolvedByFallback: boolean;
}

/** A knowledge search request, after the decision gate has been resolved. */
export interface KnowledgeSearchRequest {
  readonly baseId: string;
  readonly query: string;
  /** Hard cap on returned cards. */
  readonly limit: number;
  readonly decision: KnowledgeDecisionContext;
  /** Optional capability narrowing, e.g. one Stage A decision area. */
  readonly capability?: string;
  /** Milliseconds the caller allows. Retrieval degrades, it does not hang. */
  readonly budgetMs?: number;
}
