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
    // CodeRabbit 4813752640: a quoted mention is not a cue.
    'The button says "send it".',
    'The label reads “send it”.',
    // CodeRabbit 4813752644: a negation earlier in the same clause still negates.
    'Save the draft but do not automatically send it.',
    "We shouldn't ever send it",
  ])('does not treat an embedded or negated phrase "%s" as a cue', (input) => {
    expect(splitNarrationEndPhrase(input)).toEqual({ text: input, done: false });
  });

  it('still treats a terminal phrase after a closed negated clause as a cue', () => {
    expect(splitNarrationEndPhrase('Do not touch the tests, send it.')).toEqual({
      text: 'Do not touch the tests',
      done: true,
    });
  });
});

describe('filterTranscriptNoise numbers (CodeRabbit 4813752636)', () => {
  it.each([
    ['-5', '-5'],
    ['.5', '.5'],
    ['um, -5 degrees', '-5 degrees'],
    ['- , set it to five', 'set it to five'],
  ])('keeps a sign or decimal point on a number in "%s"', (input, expected) => {
    expect(filterTranscriptNoise(input)).toBe(expected);
  });
});

describe('filterTranscriptNoise real words (PtahReview 4813966800)', () => {
  it.each([
    ['ER diagram', 'Draw the ER diagram', 'Draw the ER diagram'],
    ['ERM schema', 'Update the ERM schema', 'Update the ERM schema'],
    ['4 mm', 'Set the padding to 4 mm.', 'Set the padding to 4 mm.'],
    ['MM unit after a number', 'Use 12 MM bolts', 'Use 12 MM bolts'],
  ])('keeps %s', (_label, input, expected) => {
    expect(filterTranscriptNoise(input)).toBe(expected);
  });

  it.each([
    ['lowercase hesitations', 'um, uh, erm, hmm, mhm, deploy it', 'deploy it'],
    ['sentence-start hesitation', 'Erm, deploy it', 'deploy it'],
    ['mm not after a number', 'mm, run the tests', 'run the tests'],
    ['mm after a number with a comma', 'set 4, mm, items', 'set 4, items'],
  ])('still drops %s', (_label, input, expected) => {
    expect(filterTranscriptNoise(input)).toBe(expected);
  });
});
