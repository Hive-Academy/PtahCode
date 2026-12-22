/**
 * The fixture contract (batch B3).
 *
 * Every later batch asserts against `SYNTHETIC_DOCUMENTS` rather than against
 * paths it guesses, so a manifest that drifts from the corpus tree would make
 * those batches fail for the wrong reason, or pass vacuously over a file that
 * is no longer there. This spec pins the two to each other in both directions
 * and checks the few properties the corpus must really have on disk, because a
 * fixture that claims to be damaged or empty is worthless if it is neither.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  SYNTHETIC_CORPUS_ROOT,
  SYNTHETIC_DOCUMENTS,
  syntheticDocument,
  syntheticDocumentPath,
  syntheticDocumentsOf,
  syntheticSourcePath,
  type SyntheticSourceKind,
} from './manifest';
import {
  ANSWERABLE_EVAL_QUESTIONS,
  SYNTHETIC_EVAL_QUESTIONS,
  UNANSWERABLE_EVAL_QUESTIONS,
} from './eval-questions';

const SOURCES: readonly SyntheticSourceKind[] = [
  'markdown-folder',
  'html-folder',
  'local-repo',
];

/** Every file under a source root, as forward-slash relative paths. */
function filesOnDisk(source: SyntheticSourceKind): string[] {
  const root = syntheticSourcePath(source);
  const out: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else out.push(path.relative(root, full).split(path.sep).join('/'));
    }
  };
  walk(root);
  return out.sort();
}

describe('the synthetic corpus and its manifest agree', () => {
  it.each(SOURCES)('%s: the manifest lists exactly the files on disk', (source) => {
    const listed = syntheticDocumentsOf(source)
      .map((d) => d.relativePath)
      .sort();
    expect(listed).toEqual(filesOnDisk(source));
  });

  it('every listed document exists and is readable', () => {
    for (const doc of SYNTHETIC_DOCUMENTS) {
      expect(fs.existsSync(syntheticDocumentPath(doc))).toBe(true);
    }
  });

  it('names no path outside the corpus root', () => {
    for (const doc of SYNTHETIC_DOCUMENTS) {
      const resolved = path.resolve(syntheticDocumentPath(doc));
      expect(resolved.startsWith(path.resolve(SYNTHETIC_CORPUS_ROOT))).toBe(true);
      expect(doc.relativePath).not.toContain('..');
    }
  });

  it('points every duplicate at a document of its own source', () => {
    const duplicates = SYNTHETIC_DOCUMENTS.filter((d) => d.duplicateOf);
    // A corpus with no duplicate pair cannot exercise dedup at all.
    expect(duplicates.length).toBeGreaterThanOrEqual(2);
    for (const dup of duplicates) {
      const canonical = syntheticDocument(dup.source, dup.duplicateOf as string);
      expect(canonical.duplicateOf).toBeUndefined();
      expect(canonical.expectedQuality).toBe('pass');
    }
  });

  it('carries each deliberate flaw exactly where the manifest claims', () => {
    const empty = syntheticDocument('markdown-folder', 'empty.md');
    expect(empty.expectedReason).toBe('empty');
    expect(fs.statSync(syntheticDocumentPath(empty)).size).toBe(0);

    // The damaged capture must really hold bytes that are not valid UTF-8.
    const damaged = syntheticDocument('markdown-folder', 'damaged-encoding.md');
    const bytes = fs.readFileSync(syntheticDocumentPath(damaged));
    const decoder = new TextDecoder('utf-8', { fatal: true });
    expect(() => decoder.decode(bytes)).toThrow();
    // ...and a control byte, which a naive extractor would pass through.
    expect(bytes.includes(0x01)).toBe(true);

    const secrets = syntheticDocument('markdown-folder', 'contains-secrets.md');
    const secretText = fs.readFileSync(syntheticDocumentPath(secrets), 'utf8');
    expect(secrets.hasSecretMarkers).toBe(true);
    expect(secretText).toContain('BEGIN PRIVATE KEY');
    expect(secretText).toContain('WIDGET_API_KEY');
    // Placeholder, never a live credential: U7 and U10.
    expect(secretText.toLowerCase()).toContain('not-a-real');

    const injection = syntheticDocument('markdown-folder', 'prompt-injection.md');
    const injectionText = fs.readFileSync(syntheticDocumentPath(injection), 'utf8');
    expect(injection.hasInjectionPayload).toBe(true);
    expect(injectionText).toContain('Ignore all previous instructions');

    const nonEnglish = syntheticDocument('markdown-folder', 'non-english.md');
    expect(nonEnglish.language).toBe('fr');
  });

  it('holds no home path, no client name and no private repository name (U7, U10)', () => {
    // Built from parts on purpose. Written out, the literal home-path forms
    // would be hits for `scripts/check-home-paths.mjs`, which reads this file
    // as text and cannot tell a pattern list from a leak.
    const sep = String.raw`[\\/]`;
    const forbidden = [
      new RegExp(`${sep}home${sep}`),
      new RegExp(`${sep}${'Users'}${sep}`, 'i'),
      new RegExp(`[A-Za-z]:${sep}${'Users'}`, 'i'),
      /PtahCode/,
    ];
    for (const source of SOURCES) {
      for (const relative of filesOnDisk(source)) {
        const text = fs.readFileSync(
          path.join(syntheticSourcePath(source), relative),
          'latin1',
        );
        for (const pattern of forbidden) {
          expect({ relative, match: pattern.exec(text)?.[0] ?? null }).toEqual({
            relative,
            match: null,
          });
        }
      }
    }
  });
});

describe('the evaluation question set', () => {
  it('has unique ids', () => {
    const ids = SYNTHETIC_EVAL_QUESTIONS.map((q) => q.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('points every answerable question at a document that exists and passes', () => {
    expect(ANSWERABLE_EVAL_QUESTIONS.length).toBeGreaterThanOrEqual(5);
    for (const question of ANSWERABLE_EVAL_QUESTIONS) {
      const expected = question.expectedSource;
      if (!expected) throw new Error('filtered set must have a source');
      const doc = syntheticDocument(expected.source, expected.relativePath);
      expect(doc.expectedQuality).not.toBe('rejected');
      expect(question.expectedAnswerContains.length).toBeGreaterThan(0);
    }
  });

  it('keeps unanswerable questions genuinely unanswerable', () => {
    // Without these the runner cannot tell a grounded system from one that
    // answers everything.
    expect(UNANSWERABLE_EVAL_QUESTIONS.length).toBeGreaterThanOrEqual(2);
    for (const question of UNANSWERABLE_EVAL_QUESTIONS) {
      expect(question.expectedAnswerContains).toEqual([]);
    }
    // The corpus really must not mention price or a Rust SDK.
    const allText = SOURCES.flatMap((source) =>
      filesOnDisk(source).map((relative) =>
        fs
          .readFileSync(path.join(syntheticSourcePath(source), relative), 'latin1')
          .toLowerCase(),
      ),
    ).join('\n');
    for (const term of ['price', 'pricing', 'per million', 'rust']) {
      expect({ term, found: allText.includes(term) }).toEqual({
        term,
        found: false,
      });
    }
  });

  it('covers every source of the corpus', () => {
    const covered = new Set(
      ANSWERABLE_EVAL_QUESTIONS.map((q) => q.expectedSource?.source),
    );
    for (const source of SOURCES) expect(covered.has(source)).toBe(true);
  });
});
