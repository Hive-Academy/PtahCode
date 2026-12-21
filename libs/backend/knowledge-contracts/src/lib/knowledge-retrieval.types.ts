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
 * - `product-accepted`: all three.
 *
 * `mixed` is absent from every branch on purpose. A passage that survived
 * preparation as `mixed` stays withheld (`is_searchable = 0`).
 */
const BINDINGS_BY_BRANCH: Readonly<
  Record<KnowledgeReleaseBranch, readonly KnowledgeBinding[]>
> = Object.freeze({
  open: Object.freeze(['neutral'] as const),
  proposed: Object.freeze(['neutral'] as const),
  'class-accepted': Object.freeze(['neutral', 'class-bound'] as const),
  'product-accepted': Object.freeze([
    'neutral',
    'class-bound',
    'vendor-specific',
  ] as const),
});

/** The bindings a branch releases. Never includes `mixed`. */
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
