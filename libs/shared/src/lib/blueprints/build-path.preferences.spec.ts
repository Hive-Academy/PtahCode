import { classifyPlatformField } from './build-path.preferences';

describe('classifyPlatformField: normalization bounds', () => {
  it.each([
    ['descending classes', '\u0315'.repeat(33) + '\u0300'.repeat(32)],
    ['separated marks', 'a\u0301 '.repeat(65)],
    ['supplementary marks', '\u{1d185}'.repeat(65)],
  ])('skips every normalization above 64 marks: %s', (_label, marks) => {
    const normalize = jest.spyOn(String.prototype, 'normalize');
    try {
      const result = classifyPlatformField('Convex ' + marks);
      expect(normalize).not.toHaveBeenCalled();
      expect(result).toEqual({
        mentions: ['supabase', 'convex'],
        clean: false,
      });
    } finally {
      normalize.mockRestore();
    }
  });

  it('still normalizes a field containing exactly 64 marks', () => {
    const normalize = jest.spyOn(String.prototype, 'normalize');
    try {
      const result = classifyPlatformField('Con' + '\u0301'.repeat(64) + 'vex');
      expect(normalize).toHaveBeenCalled();
      expect(result).toEqual({ mentions: ['convex'], clean: false });
    } finally {
      normalize.mockRestore();
    }
  });
});

describe('classifyPlatformField: loose spelling stays non-affirmative', () => {
  it.each([
    ['CОNVEX', 'convex'],
    ['СОNΝЕΧ', 'convex'],
    ['SΥPΑBΑSΕ', 'supabase'],
    ['ConvÉx maybe', 'convex'],
    ['Con<EM>v</EM>ex', 'convex'],
    ['Con&SHY;vex', 'convex'],
    ['Supa<b>base</b>', 'supabase'],
  ])('detects %s without calling it a choice', (text, platform) => {
    expect(classifyPlatformField(text)).toEqual({
      mentions: [platform],
      clean: false,
    });
  });
});
