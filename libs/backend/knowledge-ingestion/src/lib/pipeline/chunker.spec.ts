import {
  chunkDocument,
  CHARACTERS_PER_TOKEN,
  MAX_CHUNK_TOKENS,
} from './chunker';

const CEILING = MAX_CHUNK_TOKENS * CHARACTERS_PER_TOKEN;

describe('chunkDocument', () => {
  it('shortens a very long heading and path, and keeps normal ones', () => {
    const long = 'Heading '.repeat(700).trim();
    const nested = Array.from(
      { length: 6 },
      (_, index) => `${'#'.repeat(index + 1)} ${long}`,
    ).join('\n');
    const text = `${nested}\n\nDeep text.\n\n# Title\n\n## Child\n\nMore text.\n`;
    const [deep, normal] = chunkDocument(text);

    expect(deep.heading).toHaveLength(1_000);
    expect(deep.heading.endsWith('…')).toBe(true);
    expect(deep.sectionPath).toHaveLength(4_000);
    expect(deep.sectionPath.startsWith('/Heading Heading')).toBe(true);
    expect(deep.anchor).toMatch(/^heading-heading-[a-z-]+$/);
    expect(chunkDocument(text)[0]).toEqual(deep);
    expect(normal).toMatchObject({
      heading: 'Child',
      sectionPath: '/Title/Child',
      anchor: 'child',
    });
  });

  it('keeps a short section whole', () => {
    const drafts = chunkDocument('# Title\n\nOne short paragraph.\n');
    expect(drafts).toHaveLength(1);
    expect(drafts[0].text).toBe('One short paragraph.');
  });

  it('splits a long section at blank lines', () => {
    const paragraph = 'word '.repeat(150).trim();
    const drafts = chunkDocument(
      `# Title\n\n${[paragraph, paragraph, paragraph, paragraph].join('\n\n')}\n`,
    );
    expect(drafts.length).toBeGreaterThan(1);
    for (const draft of drafts)
      expect(draft.text.length).toBeLessThanOrEqual(CEILING);
  });

  // A reference list or a pasted table has no blank line in it. One chunk of
  // thousands of tokens made an embed batch large enough to abort the worker.
  it('splits a long block that has no blank line, line by line', () => {
    const list = Array.from(
      { length: 200 },
      (_, index) =>
        `${index}. A reference entry with a title and a long link text`,
    ).join('\n');
    const drafts = chunkDocument(`# Sources\n\n${list}\n`);
    expect(drafts.length).toBeGreaterThan(1);
    for (const draft of drafts)
      expect(draft.text.length).toBeLessThanOrEqual(CEILING);
    // Nothing is lost and the lines stay in order.
    expect(drafts.map((draft) => draft.text).join('\n')).toBe(list);
  });

  it('cuts a single very long line at whitespace', () => {
    const line = 'token '.repeat(2000).trim();
    const drafts = chunkDocument(`# Dump\n\n${line}\n`);
    expect(drafts.length).toBeGreaterThan(1);
    for (const draft of drafts)
      expect(draft.text.length).toBeLessThanOrEqual(CEILING);
    expect(drafts.map((draft) => draft.text).join(' ')).toBe(line);
  });

  it('cuts a line without any whitespace at the size limit', () => {
    const blob = 'x'.repeat(CEILING * 3);
    const drafts = chunkDocument(`# Blob\n\n${blob}\n`);
    expect(drafts.length).toBeGreaterThan(1);
    for (const draft of drafts)
      expect(draft.text.length).toBeLessThanOrEqual(CEILING);
    expect(drafts.map((draft) => draft.text).join('')).toBe(blob);
  });
});
