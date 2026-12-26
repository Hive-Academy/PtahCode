/**
 * The decision areas host injection recognises (approver-mandated, batch B4).
 *
 * These three ids are NOT written inline anywhere else: not in the injector,
 * not in its tests, not in the renderer labels, not in any future reader of the
 * decision record. The approver is checking them against the New Project
 * wizard branch, and if they differ, alignment must stay a one-line edit to
 * this file (plan, "One exported constant for the decision-area ids").
 *
 * Host injection fires only for an `AskUserQuestion` call whose question
 * matches one of these areas, in a project where the user enabled a base (U9
 * limits 1 and 2). An unmatched question injects nothing, which is the safe
 * failure direction: a missed match adds no knowledge rather than the wrong
 * knowledge, and the agent can still call `ptah_knowledge_search`.
 */
export const KNOWLEDGE_DECISION_AREAS = [
  'tenancy-model',
  'authentication',
  'billing-model',
] as const;

export type KnowledgeDecisionArea = (typeof KNOWLEDGE_DECISION_AREAS)[number];

/** Narrows an arbitrary string to a decision area. */
export function isKnowledgeDecisionArea(
  value: string,
): value is KnowledgeDecisionArea {
  return (KNOWLEDGE_DECISION_AREAS as readonly string[]).includes(value);
}

/**
 * The four release branches of the decision-state filter.
 *
 * These are THIS FEATURE's branch names, taken from the plan's filtering
 * table — they are deliberately not the wizard's status vocabulary. The single
 * `scope-decisions.adapter.ts` (batch B5b) owns the wizard's real status
 * strings in one exported constant of its own and maps them onto these
 * branches, so a wizard rename touches the adapter and nothing else (U12, and
 * the plan's rule "No guessed vocabulary").
 *
 * `open` is also what EVERY fail-soft path resolves to — a missing file, zero
 * blocks, several blocks, a size-cap breach, a schema failure — because
 * withholding vendor-specific guidance under an unknown decision is the safe
 * direction (plan, "The adapter fails soft, always").
 */
export const KNOWLEDGE_RELEASE_BRANCHES = [
  'open',
  'proposed',
  'class-accepted',
  'product-accepted',
] as const;
export type KnowledgeReleaseBranch =
  (typeof KNOWLEDGE_RELEASE_BRANCHES)[number];
