import {
  filterTranscriptNoise,
  isAcknowledgement,
  splitNarrationEndPhrase,
} from './transcript-noise';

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
    [
      'several events and filler',
      '[music] (laughs) um [BLANK_AUDIO] *coughs* ♪',
    ],
  ])('discards %s', (_label, input) => {
    expect(filterTranscriptNoise(input)).toBe('');
  });

  it('keeps meaningful speech mixed with tags and filler', () => {
    expect(
      filterTranscriptNoise('[music] um, deploy the build, uh, now. (laughs)'),
    ).toBe('deploy the build, now.');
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
    [
      'long parenthetical that mentions music',
      '(the music player crashes when you skip a track)',
    ],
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
    expect(splitNarrationEndPhrase(input)).toEqual({
      text: input,
      done: false,
    });
  });

  it('still treats a terminal phrase after a closed negated clause as a cue', () => {
    expect(splitNarrationEndPhrase('Do not touch the tests, send it.')).toEqual(
      {
        text: 'Do not touch the tests',
        done: true,
      },
    );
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

describe('filterTranscriptNoise Arabic filler (PR K)', () => {
  it.each([
    ['stretched alef madda', 'آآآ'],
    ['stretched alef', 'اااا'],
    ['stretched meem', 'ممم'],
    ['alef and meem', 'امم'],
    ['alef and stretched meem', 'اممم'],
    ['alef with hamza below and meem', 'إممم'],
  ])('discards %s alone', (_label, input) => {
    expect(filterTranscriptNoise(input)).toBe('');
  });

  it.each(['أمم', 'الأمم المتحدة', 'ام', 'إمام'])(
    'keeps the real word %j',
    (input) => {
      expect(filterTranscriptNoise(input)).toBe(input);
    },
  );

  it('keeps meaningful Arabic speech mixed with a filler', () => {
    expect(filterTranscriptNoise('آآآ انشر الكود دلوقتي')).toBe(
      'انشر الكود دلوقتي',
    );
  });
});

describe('splitNarrationEndPhrase Arabic end phrases (PR K)', () => {
  it.each(['خلاص', 'ابعت'])('treats "%s" as a cue with empty text', (input) => {
    expect(splitNarrationEndPhrase(input)).toEqual({ text: '', done: true });
  });

  it('strips a terminal Arabic phrase and keeps the rest', () => {
    expect(splitNarrationEndPhrase('انشر الكود خلاص')).toEqual({
      text: 'انشر الكود',
      done: true,
    });
  });

  // PtahReview logic finding 2: an Arabic negation before the phrase must not auto-submit.
  it.each(['لا ابعت', 'مش دلوقتي ابعت'])(
    'does not treat a negated Arabic phrase "%s" as a cue',
    (input) => {
      expect(splitNarrationEndPhrase(input)).toEqual({
        text: input,
        done: false,
      });
    },
  );
});

describe('filterTranscriptNoise glossary (PR K)', () => {
  it.each([
    ['Bataj', 'Ptah'],
    ['MCB', 'MCP'],
    ['Anaslos', 'Unsloth'],
    ['Anoslos', 'Unsloth'],
  ])('corrects %s to %s', (misheard, canonical) => {
    expect(filterTranscriptNoise(`Open ${misheard} settings`)).toBe(
      `Open ${canonical} settings`,
    );
  });

  it('does not touch a real word that only resembles a glossary entry', () => {
    expect(filterTranscriptNoise('Ask about MCBride the engineer')).toBe(
      'Ask about MCBride the engineer',
    );
  });

  it('leaves "فتاح" unchanged: a real Arabic name and word, not only a mishearing', () => {
    expect(filterTranscriptNoise('اسمه فتاح وهو يعمل هنا')).toBe(
      'اسمه فتاح وهو يعمل هنا',
    );
  });
});

describe('filterTranscriptNoise adjacent repetition (PR K)', () => {
  it.each([
    ['deploy it, deploy it', 'deploy it'],
    ['the the build', 'the build'],
    ['um, deploy it, deploy it', 'deploy it'],
    ['run the tests, run the tests, and deploy', 'run the tests, and deploy'],
  ])('collapses "%s" to "%s"', (input, expected) => {
    expect(filterTranscriptNoise(input)).toBe(expected);
  });

  it('collapses a triple repeat to one occurrence', () => {
    expect(filterTranscriptNoise('deploy it deploy it deploy it')).toBe(
      'deploy it',
    );
  });

  it('collapses a quadruple repeat fully, not halfway (PtahReview logic finding 1)', () => {
    expect(filterTranscriptNoise('the the the the build')).toBe('the build');
    expect(
      filterTranscriptNoise('deploy it deploy it deploy it deploy it'),
    ).toBe('deploy it');
  });

  it('leaves non-repeated speech unchanged', () => {
    expect(filterTranscriptNoise('the quick brown fox')).toBe(
      'the quick brown fox',
    );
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

describe('filterTranscriptNoise short one-word answers (B5)', () => {
  it.each([
    ['no', 'no'],
    ['yes', 'yes'],
    ['stop', 'stop'],
    ['wait', 'wait'],
    ['ok', 'ok'],
    ['OK!', 'OK!'],
    ['No.', 'No.'],
    ['لا', 'لا'],
    ['نعم', 'نعم'],
    ['وقف', 'وقف'],
    ['استنى', 'استنى'],
    ['خلاص', 'خلاص'],
    ['لا؟', 'لا؟'],
    ['وقف!', 'وقف!'],
    ['خلاص.', 'خلاص.'],
    ['um, no', 'no'],
    ['آآآ، لا', 'لا'],
    ['no لا', 'no لا'],
    ['stop وقف', 'stop وقف'],
    ['wait استنى', 'wait استنى'],
    ['ok خلاص', 'ok خلاص'],
  ])('keeps short answer %j as %j', (input, expected) => {
    expect(filterTranscriptNoise(input)).toBe(expected);
  });
});

describe('filterTranscriptNoise short-clip hallucinations (B5 fix)', () => {
  it.each([
    'thank you',
    'Thank you.',
    'THANKS!',
    'you',
    'You?',
    'bye',
    'Bye.',
    'thank you for watching',
    'thanks for watching',
    'subtitles',
    'Subtitles by Amara.org',
    'شكرا',
    'شكراً',
    'شُكْرًا!',
    'شكرا لكم',
    'شكراً لكم.',
    'أشكرك',
    'إلى اللقاء',
    'الترجمة',
  ])('drops known hallucination %j on a short (<250 ms) clip', (input) => {
    expect(filterTranscriptNoise(input, { shortClip: true })).toBe('');
  });

  it.each(['ترجمة نانسي قنقر', 'ترجمة نانسي'])(
    'drops the Arabic subtitle credit %j on a short (<250 ms) clip',
    (input) => {
      expect(filterTranscriptNoise(input, { shortClip: true })).toBe('');
    },
  );

  it.each(['عفوا', 'عفوا؟'])(
    'keeps the one-word reply %j even on a short (<250 ms) clip',
    (input) => {
      expect(filterTranscriptNoise(input, { shortClip: true })).toBe(input);
    },
  );

  it.each(['Thank you.', 'thanks', 'you', 'bye', 'شكرا', 'شكرا لكم'])(
    'keeps %j on a normal (>=250 ms) clip',
    (input) => {
      expect(filterTranscriptNoise(input, { shortClip: false })).toBe(input);
      expect(filterTranscriptNoise(input)).toBe(input);
    },
  );

  it.each([
    'no',
    'No.',
    'yes',
    'stop',
    'wait',
    'ok',
    'لا',
    'لا!',
    'نعم',
    'وقف',
    'وقف؟',
    'استنى',
    'خلاص',
  ])(
    'keeps short one-word answer %j even on a short (<250 ms) clip',
    (input) => {
      expect(filterTranscriptNoise(input, { shortClip: true })).toBe(input);
    },
  );
});

describe('filterTranscriptNoise over agent playback', () => {
  it.each([
    'Thank you.',
    'you',
    'Subtitles by Amara.org',
    'شكراً',
    'ترجمة نانسي قنقر',
  ])('drops %j on its own', (input) => {
    expect(filterTranscriptNoise(input, { overPlayback: true })).toBe('');
  });

  it.each([
    'no',
    'yes',
    'stop',
    'لا',
    'نعم',
    'وقف',
    'Okay, run the lint',
    'Yeah, deploy it',
    'تمام، انشر الكود',
    // Starts like a subtitle credit, but it is a real request.
    'ترجمة الملف ده محتاجة تتصلح',
  ])('keeps %j', (input) => {
    expect(filterTranscriptNoise(input, { overPlayback: true })).toBe(input);
  });

  it.each(['Yeah.', 'Okay.', 'أيوه', 'تمام'])(
    'keeps the acknowledgement %j for the caller to judge',
    (input) => {
      expect(filterTranscriptNoise(input, { overPlayback: true })).toBe(input);
      expect(filterTranscriptNoise(input, { shortClip: true })).toBe(input);
    },
  );
});

describe('isAcknowledgement', () => {
  it.each(['Yeah.', 'Okay.', 'OK', 'آه', 'أيوه.', 'أيوة', 'أوكي', 'تمام'])(
    'accepts %j',
    (input) => expect(isAcknowledgement(input)).toBe(true),
  );

  it.each(['', 'yes', 'no', 'Okay, run it', 'نعم', 'تمام، انشر الكود'])(
    'rejects %j',
    (input) => expect(isAcknowledgement(input)).toBe(false),
  );
});
