function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

/** A run this long, or this share of one sentence, is the agent speaking, not a coincidence. */
const MIN_ECHO_WORDS = 5;
const MIN_ECHO_SHARE = 0.7;

/**
 * True when the transcript is the agent's own speech heard again through the microphone:
 * its words are one run inside a recent spoken sentence (or two joined neighbours) and the
 * run is long, or covers most of that sentence. A short repeat such as "run the tests" after
 * "Should I run the tests now?" is the user, so it is not echo.
 */
export function isEchoOfSpeech(
  transcript: string,
  recentSpoken: readonly string[],
): boolean {
  const heard = words(transcript);
  if (heard.length < 3) return false;
  const needle = ` ${heard.join(' ')} `;
  const sentences = recentSpoken.map(words);
  const candidates = sentences.flatMap((sentence, index) => [
    sentence,
    ...(index + 1 < sentences.length
      ? [[...sentence, ...sentences[index + 1]]]
      : []),
  ]);
  return candidates.some(
    (sentence) =>
      sentence.length > 0 &&
      ` ${sentence.join(' ')} `.includes(needle) &&
      (heard.length >= MIN_ECHO_WORDS ||
        heard.length / sentence.length >= MIN_ECHO_SHARE),
  );
}
