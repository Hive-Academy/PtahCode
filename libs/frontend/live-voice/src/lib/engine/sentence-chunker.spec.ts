import { SentenceChunker, stripMarkdown } from './sentence-chunker';
import { toSpokenText } from './spoken-text';

describe('SentenceChunker', () => {
  it('flushes sentences incrementally and glues short fragments', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('OK. ')).toEqual([]);
    expect(chunker.push('The first answer is ready. ')).toEqual([
      'OK. The first answer is ready.',
    ]);
    expect(chunker.push('Another answer follows. ')).toEqual([
      'Another answer follows.',
    ]);
  });

  it('does not split decimals or abbreviations across tokens', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('Dr. Smith measured 3.')).toEqual([]);
    expect(chunker.push('14 seconds. ')).toEqual([
      'Dr. Smith measured 3.14 seconds.',
    ]);
  });

  it('does not split after "U.S." inside a sentence', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('The servers in the U.S. ')).toEqual([]);
    expect(chunker.push('region are ready. ')).toEqual([
      'The servers in the U.S. region are ready.',
    ]);
    chunker.push('The servers are in the U.S.');
    expect(chunker.flush()).toEqual(['The servers are in the U.S.']);
  });

  it('does not split "No." before a digit, even across tokens', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('Please read ticket No. ')).toEqual([]);
    expect(chunker.push('42 before the release. ')).toEqual([
      'Please read ticket No. 42 before the release.',
    ]);
  });

  it('still ends a sentence at "no." before a word and at "لا." before a digit', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('The answer is no. Run ')).toEqual([
      'The answer is no.',
    ]);
    chunker.flush();
    expect([...chunker.push('The answer is no. '), ...chunker.flush()]).toEqual(
      ['The answer is no.'],
    );
    expect(chunker.push('الإجابة هي لا. 5 اختبارات ')).toEqual([
      'الإجابة هي لا.',
    ]);
  });

  it('recognizes Arabic and Urdu sentence endings', () => {
    const chunker = new SentenceChunker();
    expect(chunker.push('هل هذا التقدم مناسب؟ ')).toEqual([
      'هل هذا التقدم مناسب؟',
    ]);
    expect(chunker.push('یہ ایک مکمل جملہ ہے۔ ')).toEqual([
      'یہ ایک مکمل جملہ ہے۔',
    ]);
  });

  it('bounds run-on chunks and flushes the remainder', () => {
    const chunker = new SentenceChunker({ maxChars: 40 });
    const chunks = [...chunker.push('word '.repeat(30)), ...chunker.flush()];
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.every((chunk) => chunk.length <= 40)).toBe(true);
    expect(chunker.isEmpty).toBe(true);
  });

  it('chunks only the fallback paragraph with its list and link text', () => {
    const chunker = new SentenceChunker();
    const spoken = toSpokenText(
      [
        'Summary of work:',
        '1. Grok compared the providers',
        '2. Kimi reviewed [the plan](https://example.com/plan)',
        '',
        '| Agent | State |',
        '|---|---|',
        '| Explore | completed |',
      ].join('\n'),
    );
    const chunks = [...chunker.push(spoken), ...chunker.flush()];
    expect(chunks).toEqual([
      'Summary of work: Grok compared the providers.',
      'Kimi reviewed the plan.',
    ]);
  });

  it('strips list markers, table pipes and link destinations from captions', () => {
    expect(
      stripMarkdown(
        [
          '- Running: [Grok](https://example.com/g)',
          '| a | b |',
          '|---|---|',
          '| 1 | 2 |',
        ].join('\n'),
      ),
    ).toBe('Running: Grok. a: 1, b: 2.');
  });

  it('removes markdown decoration', () => {
    expect(stripMarkdown('## Heading **bold** and `code` ```secret```')).toBe(
      'Heading bold and code',
    );
  });
});
