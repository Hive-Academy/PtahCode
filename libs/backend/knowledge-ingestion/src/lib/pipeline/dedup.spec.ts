/**
 * Deduplication and chunking (batch B5a).
 *
 * The three duplicate shapes come from the pilot corpus, so each is tested on
 * the synthetic pair built for it rather than on an invented string.
 */
import * as fs from 'node:fs';
import {
  syntheticDocument,
  syntheticDocumentPath,
} from '../__fixtures__/synthetic/manifest';
import { extractHtml, extractMarkdown } from './extractors';
import {
  CONTAINMENT_RATIO,
  NEAR_DUPLICATE_SIMILARITY,
  containment,
  findDuplicates,
  jaccard,
  preferContainerAsCanonical,
  shingles,
} from './dedup';
import {
  approximateTokens,
  chunkDocument,
  classifyPassage,
  headingAnchor,
  splitSections,
  MAX_CHUNK_TOKENS,
} from './chunker';

function markdown(relativePath: string): string {
  return extractMarkdown(
    fs.readFileSync(
      syntheticDocumentPath(syntheticDocument('markdown-folder', relativePath)),
    ),
    relativePath,
  ).text;
}

function html(relativePath: string): string {
  return extractHtml(
    fs.readFileSync(
      syntheticDocumentPath(syntheticDocument('html-folder', relativePath)),
    ),
    relativePath,
  ).text;
}

describe('deduplication', () => {
  it('finds the exact pair the two HTML pages become after chrome removal', () => {
    const result = findDuplicates([
      {
        documentId: 'article',
        text: html('article-with-nav-chrome.html'),
        relativePath: 'a',
      },
      {
        documentId: 'mirror',
        text: html('duplicate-article.html'),
        relativePath: 'b',
      },
    ]);
    expect(result.canonical).toEqual(['article']);
    expect(result.duplicates).toEqual([
      {
        documentId: 'mirror',
        canonicalDocumentId: 'article',
        kind: 'exact',
        ratio: 1,
        groupId: 'article',
      },
    ]);
  });

  it('finds the containment pair, and makes the CONTAINER canonical', () => {
    const original = markdown('getting-started.md');
    const superset = markdown('duplicate-of-getting-started.md');
    const result = findDuplicates([
      { documentId: 'original', text: original, relativePath: 'a' },
      { documentId: 'superset', text: superset, relativePath: 'b' },
    ]);
    expect(result.duplicates).toHaveLength(1);
    expect(result.duplicates[0].kind).toBe('containment');
    expect(result.duplicates[0].ratio).toBeGreaterThanOrEqual(
      CONTAINMENT_RATIO,
    );

    const lengths = new Map([
      ['original', original.length],
      ['superset', superset.length],
    ]);
    const resolved = preferContainerAsCanonical(
      result.duplicates,
      (id) => lengths.get(id) ?? 0,
    );
    // The longer document carries everything the shorter one did, plus a
    // section. "First wins" would have made the shorter one canonical, which
    // is the wrong way round for a containment pair.
    expect(resolved[0].documentId).toBe('original');
    expect(resolved[0].canonicalDocumentId).toBe('superset');
  });

  it('leaves genuinely different documents alone', () => {
    const result = findDuplicates([
      {
        documentId: 'a',
        text: markdown('getting-started.md'),
        relativePath: 'a',
      },
      {
        documentId: 'b',
        text: markdown('api-reference.md'),
        relativePath: 'b',
      },
      {
        documentId: 'c',
        text: markdown('deep/nested-guide.md'),
        relativePath: 'c',
      },
    ]);
    expect(result.duplicates).toEqual([]);
    expect(result.canonical).toEqual(['a', 'b', 'c']);
  });

  it('is deterministic, so a re-run keeps review decisions pointing at the same documents', () => {
    const inputs = [
      {
        documentId: 'a',
        text: markdown('getting-started.md'),
        relativePath: 'a',
      },
      {
        documentId: 'b',
        text: markdown('duplicate-of-getting-started.md'),
        relativePath: 'b',
      },
      {
        documentId: 'c',
        text: markdown('api-reference.md'),
        relativePath: 'c',
      },
    ];
    expect(findDuplicates(inputs)).toEqual(findDuplicates(inputs));
  });

  it('measures similarity and containment the way the thresholds assume', () => {
    const a = shingles('the feed returns at most fifty entries per page');
    const b = shingles('the feed returns at most fifty entries per page');
    expect(jaccard(a, b)).toBe(1);
    expect(containment(shingles('at most fifty entries'), a)).toBe(1);
    expect(
      jaccard(a, shingles('completely unrelated words about nothing')),
    ).toBe(0);
    // The thresholds are tunable; these assertions pin their meaning, not their
    // exact value.
    expect(NEAR_DUPLICATE_SIMILARITY).toBeGreaterThan(0.5);
    expect(CONTAINMENT_RATIO).toBeGreaterThan(NEAR_DUPLICATE_SIMILARITY);
  });
});

describe('chunking', () => {
  it('splits on headings and keeps the section path and anchor', () => {
    const chunks = chunkDocument(markdown('getting-started.md'));
    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const install = chunks.find(
      (chunk) => chunk.heading === 'Install the client',
    );
    expect(install).toBeDefined();
    expect(install?.anchor).toBe('install-the-client');
    expect(install?.sectionPath).toBe(
      '/Getting started with the Widget platform/Install the client',
    );
    expect(install?.text).toContain('refuses to start');
    // Ords are contiguous from zero, so a citation's position is stable.
    expect(chunks.map((chunk) => chunk.ord)).toEqual(
      chunks.map((_, index) => index),
    );
  });

  it('never emits a chunk over the ceiling, and keeps the heading on every part', () => {
    const long = `# Title\n\n## Big section\n\n${Array.from(
      { length: 40 },
      (_, i) => `Paragraph ${i} ${'word '.repeat(60)}`,
    ).join('\n\n')}`;
    const chunks = chunkDocument(long);
    expect(chunks.length).toBeGreaterThan(1);
    for (const chunk of chunks) {
      expect(chunk.tokenCount).toBeLessThanOrEqual(MAX_CHUNK_TOKENS);
      expect(chunk.heading).toBe('Big section');
      expect(chunk.anchor).toBe('big-section');
    }
  });

  it('drops empty sections and tolerates a document with no heading', () => {
    expect([...splitSections('# A\n\n## B\n\n')]).toEqual([]);
    const chunks = chunkDocument('Just prose, no heading at all.');
    expect(chunks).toHaveLength(1);
    expect(chunks[0].heading).toBe('(no heading)');
    expect(headingAnchor('What About Punctuation?!')).toBe(
      'what-about-punctuation',
    );
  });

  it('counts tokens by a stated approximation', () => {
    expect(approximateTokens('')).toBe(1);
    expect(approximateTokens('a'.repeat(400))).toBe(100);
  });
});

describe('deterministic classification', () => {
  it('labels a single-vendor passage vendor-specific and keeps it searchable', () => {
    const result = classifyPassage(
      'Configure Auth0 as the identity provider for the tenant login flow.',
    );
    expect(result.binding).toBe('vendor-specific');
    expect(result.vendors).toEqual(['auth0']);
    expect(result.isSearchable).toBe(true);
  });

  it('tags a two-vendor passage mixed and keeps it searchable', () => {
    const result = classifyPassage(
      'Compare Auth0 and Okta before choosing an identity provider.',
    );
    // A comparison settles nothing, so there is nothing to withhold. It is the
    // single most useful passage while this choice is open, and it is labelled
    // rather than hidden.
    expect(result.binding).toBe('mixed');
    expect(result.vendors).toEqual(['auth0', 'okta']);
    expect(result.isSearchable).toBe(true);
  });

  it('never withholds a passage on classification alone', () => {
    const texts = [
      'Compare Auth0 and Okta before choosing an identity provider.',
      'Configure Auth0 as the identity provider for the tenant login flow.',
      'Row-level security isolates tenants inside one shared schema.',
      'The feed endpoint returns at most fifty entries.',
    ];
    // Only a document the user excluded in review, or one the quality gate
    // dropped, stays out of search. The classifier is not a gate.
    for (const text of texts) {
      expect(classifyPassage(text).isSearchable).toBe(true);
    }
  });

  it('labels class-level guidance class-bound', () => {
    const result = classifyPassage(
      'Row-level security isolates tenants inside one shared schema.',
    );
    expect(result.binding).toBe('class-bound');
    expect(result.classes).toHaveProperty('row-level security');
  });

  it('leaves unmatched text neutral and unclassified rather than guessing', () => {
    const result = classifyPassage(
      'The feed endpoint returns at most fifty entries.',
    );
    expect(result).toEqual({
      capability: 'unclassified',
      binding: 'neutral',
      vendors: [],
      classes: {},
      isSearchable: true,
    });
  });

  it('maps an unambiguous passage to one decision area, and an ambiguous one to none', () => {
    expect(
      classifyPassage('Billing is metered per invoice and charged monthly.')
        .capability,
    ).toBe('billing-model');
    // Two areas in one passage is not a capability, it is two: guessing one
    // would release it under the wrong decision.
    expect(
      classifyPassage(
        'Tenant isolation affects how authentication sessions are scoped.',
      ).capability,
    ).toBe('unclassified');
  });

  it('prefers a declared capability over any keyword guess', () => {
    const result = classifyPassage('Nothing topical here at all.', {
      capability: 'tenancy-model',
    });
    expect(result.capability).toBe('tenancy-model');
    // An unknown declared value is ignored rather than stored as a capability.
    expect(classifyPassage('x', { capability: 'not-an-area' }).capability).toBe(
      'unclassified',
    );
  });
});
