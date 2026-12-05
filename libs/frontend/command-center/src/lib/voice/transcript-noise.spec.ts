import { filterTranscriptNoise, splitNarrationEndPhrase } from './transcript-noise';

describe('filterTranscriptNoise (R-P1-1)', () => {
  it.each([
    ['empty', ''],
    ['whitespace', '   \n\t '],
    ['outro jingle tag', '[outro jingle]'],
    ['music tag', '[music]'],
    ['upper-case music tag', ' [MUSIC] '],
    ['laughs in parentheses', '(laughs)'],
    ['filler', 'um, uh'],
    ['stretched filler with punctuation', 'Umm... uhh. Hmm?'],
    ['several events and filler', '[music] (laughs) um [BLANK_AUDIO] *coughs* ♪'],
  ])('discards %s', (_label, input) => {
    expect(filterTranscriptNoise(input)).toBe('');
  });

  it('keeps meaningful speech mixed with tags and filler', () => {
    expect(filterTranscriptNoise('[music] um, deploy the build, uh, now. (laughs)')).toBe(
      'deploy the build, now.',
    );
  });

  it('keeps a terminal period from a dropped filler', () => {
    expect(filterTranscriptNoise('Run the tests um.')).toBe('Run the tests.');
  });

  it('leaves clean speech unchanged', () => {
    expect(filterTranscriptNoise('Open the settings page, please.')).toBe(
      'Open the settings page, please.',
    );
  });

  it.each([
    ['index access', 'Check items[0] in the loop'],
    ['parenthetical content', 'Fix the parser (in utils) first'],
    ['word glued to a bracket', 'Rename items[music] to tracks'],
    ['bracketed non-event word', 'Add a [todo] marker'],
    ['long parenthetical that mentions music', '(the music player crashes when you skip a track)'],
  ])('keeps legitimate brackets: %s', (_label, input) => {
    expect(filterTranscriptNoise(input)).toBe(input);
  });

  it('keeps words that only contain filler letters', () => {
    expect(filterTranscriptNoise('Summarize the umbrella error')).toBe(
      'Summarize the umbrella error',
    );
  });
});

describe('splitNarrationEndPhrase', () => {
  it.each(["that's all", 'Send it.', 'THATS ALL!', 'that’s all…'])(
    'treats a phrase-only clip "%s" as a cue with empty text',
    (input) => {
      expect(splitNarrationEndPhrase(input)).toEqual({ text: '', done: true });
    },
  );

  it('strips a terminal phrase and keeps the rest', () => {
    expect(splitNarrationEndPhrase('Fix the login bug, that’s all.')).toEqual({
      text: 'Fix the login bug',
      done: true,
    });
    expect(splitNarrationEndPhrase('Update the docs and send it')).toEqual({
      text: 'Update the docs and',
      done: true,
    });
  });

  it.each([
    "that's all the files",
    'send it to the review queue',
    'resend it',
    "Please don't send it",
    'Fix the bug',
  ])('does not treat an embedded or negated phrase "%s" as a cue', (input) => {
    expect(splitNarrationEndPhrase(input)).toEqual({ text: input, done: false });
  });
});
