import { endsInOpenClause } from './open-clause';
import { isEchoOfSpeech } from './speech-echo';

describe('endsInOpenClause', () => {
  it.each([
    'check the build and',
    'I want to fix it, but',
    'check the build,',
    'there are two things:',
    'then I want you to run it so',
    'Then... ',
    'move it to the',
    // Arabic and mixed Arabic/English open clauses.
    'أنا شايف إن الـ', // "I think that the" — the real cutoff report, a dangling article with a tatweel.
    'بيـ- recommend الـ،', // mixed restart ending in an Arabic comma.
    'اللي هو...', // a filler trailing into an ellipsis.
    'بعمل الـ debug و', // mixed sentence ending in the Arabic "and".
    'خلاص كده، يعني', // ends in the filler "يعني" ("meaning"/"like").
    'المفروض نعمل كده لأن', // ends in "لأن" ("because").
    'الموضوع ده مهم، بس', // ends in "بس" ("but").
    'أنا شايف أن', // ends in "أن" (hamza-on-alif spelling of "that"), not just "إن".
    // A transcriber-added full stop must not hide a word still recognized as open.
    'أنا شايف إن الـ.',
    // A joiner plus a stray full stop: still an open clause, bounded by the hold limit
    // (see voice-session-loop.spec.ts "sends a dangling joiner-plus-full-stop clause...").
    'Run the tests and.',
    'كده تمام و.',
    // A vowelled (diacritic) spelling of a strong open word must hold the same as its
    // unvowelled form, even past a trailing full stop.
    'قارن هذا مَعَ.',
  ])('holds %j', (text) => expect(endsInOpenClause(text)).toBe(true));

  it.each([
    '',
    'check the build',
    'Check the build.',
    'Is it done?',
    'I think so.',
    'run the tests now',
    'yes, do that',
    'fine, then',
    // Complete Arabic sentences and questions that must still send.
    'خلصت الشغل.', // "I finished the work." — a complete sentence.
    'عايز تعمل كده؟', // "Do you want to do this?" — closed by an Arabic question mark.
    'ابعت الرسالة دلوقتي', // "Send the message now." — complete, with no closing punctuation at all.
    // A complete sentence closed by a full stop must not hold just because it ends in a
    // weak word ("that") that can also trail an unfinished thought.
    'I can do that.',
  ])('does not hold %j', (text) => expect(endsInOpenClause(text)).toBe(false));
});

describe('isEchoOfSpeech', () => {
  const spoken = [
    'The build finished and all tests passed.',
    'Two lanes are still running.',
  ];

  it('recognizes a run of the agent words, ignoring case and punctuation', () => {
    expect(isEchoOfSpeech('build finished, and all tests', spoken)).toBe(true);
    expect(isEchoOfSpeech('Two lanes are still running', spoken)).toBe(true);
  });

  it('does not call a short repeat of the agent words an echo', () => {
    expect(
      isEchoOfSpeech('run the tests', ['Should I run the tests now?']),
    ).toBe(false);
  });

  it('recognizes an echo that spans two neighbour sentences', () => {
    expect(isEchoOfSpeech('all tests passed two lanes are still', spoken)).toBe(
      true,
    );
  });

  it('does not call real speech or a short word an echo', () => {
    expect(isEchoOfSpeech('stop the build please', spoken)).toBe(false);
    expect(isEchoOfSpeech('tests passed', spoken)).toBe(false);
    expect(isEchoOfSpeech('', spoken)).toBe(false);
  });
});
