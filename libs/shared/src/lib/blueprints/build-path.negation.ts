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

const PLATFORM_CUES = new Set(
  (
    'no not never without but except exclude excluded avoid ban banned forbid forbidden ' +
    'reject rejected out rather cannot nothing dont doesnt isnt arent wont ' +
    'or vs versus instead either than compare between alternative maybe perhaps unsure ' +
    'undecided consider might thinking wondering depends unless however'
  ).split(' '),
);

export function hasPlatformCue(text: string): boolean {
  const words = text.toLowerCase().split(/\W+/);
  return (
    words.some((word) => PLATFORM_CUES.has(word)) ||
    /n['’]t\b|\boff\s+the\s+table\b/i.test(text)
  );
}
