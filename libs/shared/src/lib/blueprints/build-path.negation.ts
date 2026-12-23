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

const NEUTRAL_WORDS = new Set(
  (
    'we i our us my use using used want wanted wants will would going go with to on ' +
    'build building built choose chose chosen pick picked prefer preferred plan planning planned ' +
    'already have has had the a an for it its is be and backend database db platform stack ' +
    'app project please like love need needed set up run running host hosted team decided ' +
    'decision stick sticking yes ok okay as were weve id well'
  ).split(' '),
);

/** Only neutral words are safe evidence of a platform choice. */
export function isCleanPlatformText(text: string): boolean {
  if (/[?!/]/u.test(text)) return false;
  const remaining = text.toLowerCase().replace(
    /(?<![\p{L}\p{N}_])(?:supabase|convex)(?![\p{L}\p{N}_])/gu,
    ' ',
  );
  return remaining
    .split(/[^\p{L}\p{N}']+/u)
    .every((word) => {
      const normalized = word.replace(/['\p{Nd}]/gu, '');
      return normalized === '' || NEUTRAL_WORDS.has(normalized);
    });
}
