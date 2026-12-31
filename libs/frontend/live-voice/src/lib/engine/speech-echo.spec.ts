import { isControlWord, isEchoOfSpeech, isEchoTail } from './speech-echo';

describe('isControlWord', () => {
  it.each([
    'stop',
    'Stop.',
    'WAIT!',
    'no',
    'No, wait.',
    'لا',
    'لأ',
    'لا!',
    'وقف',
    'وَقِّف',
    'استنى',
    'استني',
    'إستنى',
  ])('accepts %j', (text) => expect(isControlWord(text)).toBe(true));

  it.each([
    '',
    '...',
    'yes',
    'stop the build',
    'nothing',
    'لا تنشر',
    'توقفت',
    'الاختبارات',
  ])('rejects %j', (text) => expect(isControlWord(text)).toBe(false));
});

describe('isEchoTail', () => {
  it.each([
    ['passed', 'All tests have passed.'],
    ['Have passed', 'All tests have passed.'],
    ['نجحت', 'اكتمل البناء والاختبارات نجحت.'],
    ['الحاله الآن', 'هذه هي الحالة الآن.'],
  ])('matches %j at the end of %j', (heard, sentence) =>
    expect(isEchoTail(heard, sentence)).toBe(true),
  );

  it.each([
    ['yes', 'Should I deploy now?'],
    ['deploy', 'Should I deploy now?'],
    ['نعم', 'هل أنشر الآن؟'],
    ['أنشر', 'هل أنشر الآن؟'],
    // Three words and more follow the rules of isEchoOfSpeech.
    ['tests have passed', 'All tests have passed.'],
    ['', 'All tests have passed.'],
  ])('does not match %j against %j', (heard, sentence) =>
    expect(isEchoTail(heard, sentence)).toBe(false),
  );
});

describe('isEchoOfSpeech Arabic spelling variants', () => {
  it.each([
    ['taa marbuta', 'المهمه', 'انتهت المهمة.'],
    ['alef maqsura', 'مستشفي', 'هذا مستشفى كبير.'],
    ['hamza on waw', 'مسوول', 'أنا مسؤول عن هذا.'],
    ['hamza on yaa', 'رسايل', 'وصلت رسائل جديدة.'],
    ['Arabic-Indic digits', '12', 'اكتمل ١٢ اختبارا.'],
    ['Eastern Arabic-Indic digits', '456', 'اكتمل ۴۵۶ اختبارا.'],
    ['Western digits spoken', '٤٥٦', 'Ran 456 tests.'],
  ])('matches %s', (_label, heard, spoken) => {
    expect(isEchoOfSpeech(heard, [spoken], { overPlayback: true })).toBe(true);
  });

  it('matches a longer sentence written in the other spelling', () => {
    expect(
      isEchoOfSpeech('انتهت المهمه الاولي في 15 دقيقه', [
        'انتهت المهمة الأولى في ١٥ دقيقة.',
      ]),
    ).toBe(true);
  });

  it('keeps different Arabic words apart', () => {
    expect(
      isEchoOfSpeech('الملفات', ['انتهت المهمة.'], { overPlayback: true }),
    ).toBe(false);
  });
});
