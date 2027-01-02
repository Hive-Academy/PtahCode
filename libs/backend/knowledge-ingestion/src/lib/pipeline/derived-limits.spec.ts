import { KnowledgeExchangeError } from '../exchange/exchange-format';
import { chunkDocument } from './chunker';
import { DERIVED_LIMITS, DerivedBudget, shorten } from './derived-limits';

const MIB = 1024 * 1024;

describe('shorten', () => {
  it('keeps a short text and never cuts a character in half', () => {
    expect(shorten('abc', 3)).toBe('abc');
    expect(shorten('abcd', 3)).toBe('ab…');
    expect(shorten('a\u{1F600}bc', 3)).toBe('a…');
  });
});

describe('DerivedBudget', () => {
  it('stops at the number of chunks of one document', () => {
    const charge = new DerivedBudget().forDocument(4 * MIB);
    for (let n = 0; n < DERIVED_LIMITS.chunksPerDocument; n += 1) charge(1, 1);
    expect(() => charge(1, 1)).toThrow(KnowledgeExchangeError);
  });

  it('adds up the documents of one import', () => {
    const budget = new DerivedBudget();
    budget.forDocument(300 * MIB)(0, 300 * MIB);
    expect(() => budget.forDocument(300 * MIB)(0, 300 * MIB)).toThrow(
      KnowledgeExchangeError,
    );
  });

  it('stops while the sections are made, not after', () => {
    const text = '# h\n' + '## c\ntext\n'.repeat(1_000);
    let chunks = 0;
    expect(() =>
      chunkDocument(text, () => {
        chunks += 1;
        if (chunks === 3) throw new Error('stop');
      }),
    ).toThrow('stop');
    expect(chunks).toBe(3);
  });

  it('accepts a long document with many short entries', () => {
    const entry =
      '### An entry with a normal heading\n\nOne short sentence.\n\n';
    const text = `# Reference\n\n## Options\n\n${entry.repeat(20_000)}`;
    const charge = new DerivedBudget().forDocument(Buffer.byteLength(text));
    expect(chunkDocument(text, charge)).toHaveLength(20_000);
  });
});
