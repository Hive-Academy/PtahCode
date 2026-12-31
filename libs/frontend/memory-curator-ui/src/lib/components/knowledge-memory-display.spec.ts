import type { KnowledgeImportedMemoryWire } from '@ptah-extension/shared';
import { memoryDisplay } from './knowledge-memory-display';

const titleOf = (content: string, subject: string | null = null): string => {
  const memory: KnowledgeImportedMemoryWire = {
    id: 'm1',
    tier: 'core',
    kind: 'preference',
    subject,
    content,
    request: null,
    investigated: null,
    learned: null,
    completed: null,
    nextSteps: null,
    concepts: [],
    files: [],
    passages: [],
  };
  return memoryDisplay(memory).title;
};

describe('memoryDisplay() title', () => {
  it('is the subject when there is one', () => {
    expect(titleOf('Use tabs.', ' Indentation ')).toBe('Indentation');
  });

  it('is the whole content when it is short', () => {
    expect(titleOf('  Use tabs.  ')).toBe('Use tabs.');
  });

  it('ends long content after a whole word', () => {
    // Character 60 is inside "indentation".
    expect(
      titleOf(
        'The user prefers tabs over spaces in every file and wants indentation kept.',
      ),
    ).toBe('The user prefers tabs over spaces in every file and wants…');
  });

  it('keeps a last word that ends exactly at the limit', () => {
    const start = `${'a'.repeat(29)} ${'b'.repeat(30)}`;
    expect(titleOf(`${start} more`)).toBe(`${start}…`);
  });

  it('cuts one word that is longer than the limit', () => {
    expect(titleOf('a'.repeat(61))).toBe(`${'a'.repeat(60)}…`);
  });

  it('never cuts the marker of a hidden character', () => {
    expect(titleOf(`${'a'.repeat(59)}\u{E0049}\u{E0067}`)).toBe(
      `${'a'.repeat(59)}⟦U+E0049⟧…`,
    );
  });

  it('says so when there is no text at all', () => {
    expect(titleOf('  ')).toBe('No subject');
  });
});
