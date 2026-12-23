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
