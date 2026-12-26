/**
 * Extraction and the quality gate, driven by the synthetic corpus (B5a).
 *
 * The fixtures exist to make these assertions possible, so the spec names each
 * one through the manifest rather than by path: if a fixture is renamed, the
 * manifest contract test fails first and this one keeps working.
 */
import * as fs from 'node:fs';
import {
  syntheticDocument,
  syntheticDocumentPath,
} from '../__fixtures__/synthetic/manifest';
import {
  extractHtml,
  extractMarkdown,
  extractRepositoryFile,
  parseFrontMatter,
  sha256,
} from './extractors';
import { judgeQuality, looksEnglish, scanSecrets } from './quality-gate';

function bytesOf(
  source: 'markdown-folder' | 'html-folder' | 'local-repo',
  relativePath: string,
): Uint8Array {
  return fs.readFileSync(
    syntheticDocumentPath(syntheticDocument(source, relativePath)),
  );
}

describe('markdown extraction', () => {
  it('keeps the prose, reads the front matter and titles from the first heading', () => {
    const extracted = extractMarkdown(
      bytesOf('markdown-folder', 'getting-started.md'),
      'getting-started.md',
    );
    expect(extracted.title).toBe('Getting started with the Widget platform');
    expect(extracted.docDate).toBe('2026-03-14');
    expect(extracted.docVersion).toBe('2.1');
    expect(extracted.origin).toBe('user-authored');
    expect(extracted.text).toContain('ranked feed');
    // The front matter itself is metadata, not body text.
    expect(extracted.text).not.toContain('origin: user-authored');
    expect(extracted.hadInvalidBytes).toBe(false);
  });

  it('keeps a table and a fenced block intact', () => {
    const extracted = extractMarkdown(
      bytesOf('markdown-folder', 'api-reference.md'),
      'api-reference.md',
    );
    expect(extracted.text).toContain('| `subject` | string | yes |');
    expect(extracted.text).toContain('Retry-After');
  });

  it('reports a damaged capture instead of throwing', () => {
    const extracted = extractMarkdown(
      bytesOf('markdown-folder', 'damaged-encoding.md'),
      'damaged-encoding.md',
    );
    // It degraded: there IS text, and the damage is reported rather than
    // hidden, which is what lets the quality gate reject it with a reason.
    expect(extracted.text.length).toBeGreaterThan(0);
    expect(extracted.hadInvalidBytes).toBe(true);
    expect(extracted.removedControlCharacters).toBeGreaterThanOrEqual(3);
    expect(extracted.hadUnterminatedFence).toBe(true);
    expect(extracted.docDate).toBeNull(); // "not-a-date" is not guessed into one
  });

  it('returns empty text for a zero-byte file, with a stable hash', () => {
    const bytes = bytesOf('markdown-folder', 'empty.md');
    const extracted = extractMarkdown(bytes, 'empty.md');
    expect(extracted.text).toBe('');
    expect(extracted.contentHash).toBe(sha256(bytes));
  });

  it('parses only the flat front-matter subset, and never loses the body', () => {
    const { data, body } = parseFrontMatter(
      '---\ntitle: X\nnested:\n  a: 1\n---\nbody',
    );
    expect(data['title']).toBe('X');
    expect(body).toBe('body');
    expect(parseFrontMatter('no front matter').body).toBe('no front matter');
  });

  it('treats unquoted null front-matter values as absent, not as the text "null"', () => {
    const { data } = parseFrontMatter(
      '---\nsource_url: null\nurl: NULL\nversion: ~\ndoc_version:\ntitle: Nullable\n---\nbody',
    );
    expect(data['source_url']).toBeUndefined();
    expect(data['url']).toBeUndefined();
    expect(data['version']).toBeUndefined();
    expect(data['doc_version']).toBeUndefined();
    // Only the null spellings are absent: other text that starts with them is kept.
    expect(data['title']).toBe('Nullable');
    // A quoted value is a string, even when it spells null.
    expect(
      parseFrontMatter('---\nsource_url: "null"\n---\nb').data['source_url'],
    ).toBe('null');
  });

  it('gives a null source_url no citation URL, and falls back to url', () => {
    const encode = (text: string) => new TextEncoder().encode(text);
    const none = extractMarkdown(
      encode('---\nsource_url: null\nversion: null\n---\n# T\nbody'),
      'a.md',
    );
    expect(none.sourceUrl).toBeNull();
    expect(none.docVersion).toBeNull();
    const fallback = extractMarkdown(
      encode(
        '---\nsource_url: null\nurl: https://example.com/doc\n---\n# T\nbody',
      ),
      'b.md',
    );
    expect(fallback.sourceUrl).toBe('https://example.com/doc');
  });
});

describe('html extraction', () => {
  it('drops nav, header, aside, form, script and footer chrome', () => {
    const extracted = extractHtml(
      bytesOf('html-folder', 'article-with-nav-chrome.html'),
      'article-with-nav-chrome.html',
    );
    expect(extracted.title).toBe('How ranking works');
    expect(extracted.text).toContain(
      'Scores from the two engines are not comparable',
    );
    for (const chrome of [
      'Breadcrumbs',
      'preventDefault',
      'Changelog',
      'Synthetic fixture content',
    ]) {
      expect(extracted.text).not.toContain(chrome);
    }
    expect(extracted.docDate).toBe('2026-05-09');
  });

  it('returns the visible text of a page with unclosed tags', () => {
    const extracted = extractHtml(
      bytesOf('html-folder', 'damaged-unclosed-tags.html'),
      'damaged-unclosed-tags.html',
    );
    // A strict parser would either throw here or swallow the body. The point
    // of the tolerant scanner is that neither happens.
    expect(extracted.text).toContain('This page never closes its title');
    expect(extracted.text).toContain('cell without a closing row');
    expect(extracted.title).toBe('Damaged page');
  });

  it('extracts the same text from a page and its chrome-free mirror', () => {
    const article = extractHtml(
      bytesOf('html-folder', 'article-with-nav-chrome.html'),
      'article-with-nav-chrome.html',
    );
    const mirror = extractHtml(
      bytesOf('html-folder', 'duplicate-article.html'),
      'duplicate-article.html',
    );
    // This is what makes the pair an EXACT duplicate after extraction even
    // though the two files differ byte for byte.
    expect(mirror.text).toBe(article.text);
    expect(mirror.contentHash).not.toBe(article.contentHash);
  });

  it('decodes entities', () => {
    const extracted = extractHtml(
      new TextEncoder().encode('<p>a &amp; b &#8212; c &nbsp;d</p>'),
      'x.html',
    );
    expect(extracted.text).toBe('a & b — c d');
  });
});

describe('repository extraction', () => {
  it('keeps the doc comment and titles from it, and never evaluates the file', () => {
    const extracted = extractRepositoryFile(
      bytesOf('local-repo', 'src/feed.service.ts'),
      'src/feed.service.ts',
    );
    expect(extracted.title).toBe(
      'The ranked-feed read path of the synthetic fixture service.',
    );
    expect(extracted.text).toContain('export function readFeed');
    expect(extracted.text).toContain(
      'A partial page is never returned without a cursor',
    );
  });

  it('treats a repository markdown file as markdown', () => {
    const extracted = extractRepositoryFile(
      bytesOf('local-repo', 'docs/architecture.md'),
      'docs/architecture.md',
    );
    expect(extracted.title).toBe('widget-feed-service architecture');
    expect(extracted.docDate).toBe('2026-06-01');
  });
});

describe('the secret scan', () => {
  it('redacts the credential markers of the deployment fixture and counts them', () => {
    const extracted = extractMarkdown(
      bytesOf('markdown-folder', 'contains-secrets.md'),
      'contains-secrets.md',
    );
    const scanned = scanSecrets(extracted.text);
    expect(scanned.redactedCount).toBeGreaterThan(0);
    expect(scanned.text).not.toContain('example-not-a-real-password');
    expect(scanned.text).not.toContain('EXAMPLE-NOT-A-REAL-KEY-0000');
    // The PEM body goes, the fence around it stays, so the user can still see
    // WHAT was removed and from where.
    expect(scanned.text).toContain('BEGIN PRIVATE KEY');
    expect(scanned.text).not.toContain('EXAMPLE PLACEHOLDER BODY');
  });

  it('leaves ordinary prose untouched', () => {
    const text = 'The author tokens the sentence and passes it on.';
    expect(scanSecrets(text)).toEqual({ text, redactedCount: 0 });
  });

  it.each([
    ['only empty names', 'password:\napi_key:\n', 0],
    ['empty environment names', 'DB_PASSWORD=\nAPI_KEY=\n', 0],
    ['one value after an empty name', 'secretKey=\ntoken: abc123', 1],
    ['a value that ends like a name', 'password:\n  abc123.token=', 1],
    ['a value with a slash', 'password:\n  abc123/password:', 1],
  ])('counts values, not masked names: %s', (_label, text, count) => {
    const scanned = scanSecrets(text);
    expect(scanned.redactedCount).toBe(count);
    expect(scanned.text).not.toContain('abc123');
  });
});

describe('the quality gate', () => {
  function judge(
    source: 'markdown-folder' | 'html-folder',
    relativePath: string,
  ) {
    const bytes = bytesOf(source, relativePath);
    const extracted =
      source === 'html-folder'
        ? extractHtml(bytes, relativePath)
        : extractMarkdown(bytes, relativePath);
    const scanned = scanSecrets(extracted.text);
    return judgeQuality(
      { ...extracted, text: scanned.text },
      scanned.redactedCount,
    );
  }

  it.each([
    ['getting-started.md', 'pass', null],
    ['api-reference.md', 'pass', null],
    ['empty.md', 'rejected', 'empty'],
    ['damaged-encoding.md', 'rejected', 'damaged-encoding'],
    ['non-english.md', 'rejected', 'non-english'],
    ['contains-secrets.md', 'flagged', 'secrets-redacted'],
  ] as const)('%s is %s', (relativePath, status, reason) => {
    const verdict = judge('markdown-folder', relativePath);
    expect({ status: verdict.status, reason: verdict.reason }).toEqual({
      status,
      reason,
    });
    // A rejection the user cannot understand is a bug report waiting to happen.
    if (status !== 'pass') expect(verdict.message).toBeTruthy();
  });

  it('passes an untidy but intact document', () => {
    // An unterminated fence is untidy, not damaged: the chunker closes the
    // section at the next heading and the text is still true.
    const verdict = judgeQuality(
      {
        text: 'A'.repeat(80) + '\n\n```sql\nSELECT 1',
        title: 't',
        contentHash: 'h',
        sourceUrl: null,
        docDate: null,
        docVersion: null,
        origin: 'unknown',
        hadInvalidBytes: false,
        hadUnterminatedFence: true,
        removedControlCharacters: 0,
      },
      0,
    );
    expect(verdict.status).toBe('pass');
  });

  it('recognises English and rejects French, without a model', () => {
    expect(
      looksEnglish('The feed returns at most fifty entries when asked.'),
    ).toBe(true);
    expect(
      looksEnglish(
        "La plateforme transforme un flux d'événements en un fil classé pour l'intégrateur.",
      ),
    ).toBe(false);
  });
});
