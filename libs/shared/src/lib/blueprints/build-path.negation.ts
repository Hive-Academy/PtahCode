const NEGATION =
  /\b(no|not|without|never|don'?t|doesn'?t|do not|does not|isn'?t|aren'?t|won'?t|nothing)\b/;

/** True when a negation stands in the same clause just before the match. */
export function negatedBefore(text: string, index: number): boolean {
  const clause =
    text
      .slice(0, index)
      .split(/[.;!?,]/)
      .pop() ?? '';
  return NEGATION.test(clause.trim().split(/\s+/).slice(-3).join(' '));
}

const REFUSAL = /\b(?:forbidden|banned|avoid|rejected|ruled out|instead of)\b/;
const AFTER_REFUSAL =
  /^\s+(?:(?:is|was|has been)\s+)?(?:forbidden|banned|rejected|not allowed|ruled out|out)\b/;

/** Platform refusals can precede the name or be a short predicate after it. */
export function refusedPlatform(before: string, after: string): boolean {
  const prefix = before.trim().split(/\s+/).slice(-8).join(' ');
  return (
    NEGATION.test(prefix) || REFUSAL.test(prefix) || AFTER_REFUSAL.test(after)
  );
}
