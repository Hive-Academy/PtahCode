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
 * - `open` (and every fail-soft resolution): `neutral`, `class-bound` and
 *   `mixed`. Only single-vendor advice is withheld.
 * - `proposed`: the same as `open`. A proposal is not an acceptance, so it
 *   releases no more than an open choice does.
 * - `class-accepted`: adds `vendor-specific`, narrowed to vendors inside the
 *   accepted class by {@link vendorAllowList}.
 * - `product-accepted`: adds `vendor-specific`, narrowed to the chosen
 *   product.
 *
 * **`class-bound` is released on EVERY branch, and that is a correction.**
 * The earlier table withheld it until a class was accepted, which inverted the
 * purpose of the gate. An OPEN decision is precisely the moment the agent has
 * to COMPARE classes — managed auth against self-hosted, a payment processor
 * against a merchant of record — and class-bound passages are the material
 * that comparison is made of. Withholding them left the open branch with
 * nothing but `neutral` background, so the agent reasoned from its own priors
 * instead of from the user's documents, which is the exact failure the feature
 * exists to prevent. The rule is "keep the concept, do not take the tool for
 * granted": a class is a concept, a product is a tool.
 *
 * **`mixed` is released on EVERY branch too**, for the same reason stated
 * one level up: a passage naming two vendors in the same breath is a
 * COMPARISON, and a comparison asserts no settled choice.
 *
 * What stays withheld under an open or proposed branch is therefore exactly
 * one thing: a passage advising on a SINGLE vendor, which would read as a
 * recommendation of that vendor before anyone chose it.
 *
 * The honesty cost is paid by labelling, not by hiding. A `class-bound`
 * passage carries `applies to: <class>` (see {@link classLabel}) and a `mixed`
 * one carries `compares X and Y` (see `comparisonLabel`), so a reader cannot
 * mistake "this is how managed auth behaves" or "here are the trade-offs" for
 * "here is the answer".
 */
const BINDINGS_BY_BRANCH: Readonly<
  Record<KnowledgeReleaseBranch, readonly KnowledgeBinding[]>
> = Object.freeze({
  open: Object.freeze(['neutral', 'class-bound', 'mixed'] as const),
  proposed: Object.freeze(['neutral', 'class-bound', 'mixed'] as const),
  'class-accepted': Object.freeze([
    'neutral',
    'class-bound',
    'vendor-specific',
    'mixed',
  ] as const),
  'product-accepted': Object.freeze([
    'neutral',
    'class-bound',
    'vendor-specific',
    'mixed',
  ] as const),
});

/**
 * The bindings a branch MAY release.
 *
 * `vendor-specific` appearing here is a necessary condition and not a
 * sufficient one: on the two accepted branches it is narrowed further by
 * {@link vendorAllowList}, because "the class is settled" licenses the vendors
 * of THAT class and not every vendor in the base.
 */
export function bindingsForBranch(
  branch: KnowledgeReleaseBranch,
): readonly KnowledgeBinding[] {
  return BINDINGS_BY_BRANCH[branch];
}

/**
 * The vendor names a decision licenses, lower-cased. Empty means no
 * single-vendor passage may be released at all.
 *
 * - `open` / `proposed`: empty. Nothing is settled, so no vendor is endorsed.
 * - `product-accepted`: the chosen product, from the decision row's `choice`.
 * - `class-accepted`: the accepted class values.
 *
 * **A known limit of version 1, stated rather than hidden.** There is no
 * vendor-to-class map in the corpus: a chunk records the vendors its text
 * names, not which class each vendor belongs to. So on `class-accepted` a
 * vendor passage is released only when the record's class value NAMES the
 * vendor. Accepting "managed auth" does not by itself release an Auth0
 * passage, because nothing in the data says Auth0 is managed auth. The gate
 * fails closed in that case, which is the safe direction, and closing the gap
 * needs a vendor taxonomy rather than a wider rule here.
 */
export function vendorAllowList(
  decision: Pick<
    KnowledgeDecisionContext,
    'branch' | 'choice' | 'classes'
  >,
): readonly string[] {
  if (decision.branch === 'product-accepted') {
    return decision.choice ? [decision.choice.toLowerCase()] : [];
  }
  if (decision.branch === 'class-accepted') {
    return Object.values(decision.classes).map((value) => value.toLowerCase());
  }
  return [];
}

/** Whether one passage's BINDING may be released under one branch. */
export function isReleasable(
  binding: KnowledgeBinding,
  branch: KnowledgeReleaseBranch,
): boolean {
  return bindingsForBranch(branch).includes(binding);
}

/**
 * Whether one passage may be released, binding AND vendors together.
 *
 * `isReleasable` alone is not enough for `vendor-specific`: it answers "may
 * this branch ever release a vendor passage", and this answers "may it release
 * THIS one".
 */
export function isPassageReleasable(
  binding: KnowledgeBinding,
  vendors: readonly string[],
  decision: Pick<KnowledgeDecisionContext, 'branch' | 'choice' | 'classes'>,
): boolean {
  if (!isReleasable(binding, decision.branch)) return false;
  if (binding !== 'vendor-specific') return true;
  const allowed = new Set(vendorAllowList(decision));
  return vendors.some((vendor) => allowed.has(vendor.toLowerCase()));
}

/**
 * The label a `class-bound` passage carries, or `null` when it names no class.
 *
 * Mirrors `comparisonLabel` for `mixed`: the passage is released under an open
 * choice, so it has to say what it is scoped to.
 */
export function classLabel(classes: readonly string[]): string | null {
  const named = classes.filter((value) => value.trim().length > 0);
  if (named.length === 0) return null;
  return `applies to: ${named.join(', ')}`;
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
  /**
   * The product this decision settled on, from the decision row's `choice`.
   *
   * Only meaningful on `product-accepted`, where it is the single vendor whose
   * passages {@link vendorAllowList} licenses. `null` on every other branch,
   * and `null` on `product-accepted` only when the record omitted the choice —
   * which licenses no vendor at all rather than all of them.
   */
  readonly choice: string | null;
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
