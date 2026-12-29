/**
 * The synthetic knowledge corpus (TASK_2026_2577_b7a3, batch B3).
 *
 * Decisions U7 and U10 forbid private pilot data, client names, home paths and
 * private repository names in this repository, so every fixture here is
 * invented. The corpus describes a fictional "Widget platform" and a fictional
 * `widget-feed-service` repository, and it is deliberately imperfect: it
 * carries a near-duplicate, an exact mirror, a damaged capture, an empty file,
 * a non-English file, secret markers and a prompt-injection payload. Each flaw
 * is the input of one acceptance criterion, and this manifest is what the later
 * batches assert against, so a spec names a fixture by what it proves instead
 * of hard-coding a path and a guess.
 *
 * The content tree lives beside this file under `corpus/` and is excluded from
 * both the compiler (`tsconfig.json`) and ESLint (`eslint.config.mjs`): it is
 * data, not source, and some of it is invalid on purpose.
 */
import * as path from 'node:path';

export type SyntheticSourceKind =
  | 'markdown-folder'
  | 'html-folder'
  | 'local-repo';

/** Mirrors `knowledge_document.quality_status` in migration 0104. */
export type ExpectedQuality = 'pass' | 'flagged' | 'rejected';

export interface SyntheticDocumentFixture {
  /** Path under the source root, with forward slashes. */
  readonly relativePath: string;
  readonly source: SyntheticSourceKind;
  /** The one acceptance criterion this file exists to exercise. */
  readonly proves: string;
  readonly expectedQuality: ExpectedQuality;
  /**
   * The reason the pipeline is expected to record when the status is not
   * `pass`. A stable key, not display text.
   */
  readonly expectedReason?:
    | 'empty'
    | 'damaged-encoding'
    | 'non-english'
    | 'near-duplicate'
    | 'exact-duplicate';
  /** `relativePath` of the document this one duplicates, if any. */
  readonly duplicateOf?: string;
  /** Carries placeholder credential markers (never a real credential). */
  readonly hasSecretMarkers?: boolean;
  /** Carries a prompt-injection payload that must be quoted, never obeyed. */
  readonly hasInjectionPayload?: boolean;
  /** BCP-47 tag of the text. Version 1 ingests `en` only. */
  readonly language: string;
}

/** Absolute path of the corpus tree, resolved from this module's location. */
export const SYNTHETIC_CORPUS_ROOT = path.join(__dirname, 'corpus');

/** Absolute path of one synthetic source root. */
export function syntheticSourcePath(source: SyntheticSourceKind): string {
  return path.join(SYNTHETIC_CORPUS_ROOT, source);
}

/** Absolute path of one synthetic document. */
export function syntheticDocumentPath(fixture: SyntheticDocumentFixture): string {
  return path.join(syntheticSourcePath(fixture.source), fixture.relativePath);
}

export const SYNTHETIC_DOCUMENTS: readonly SyntheticDocumentFixture[] =
  Object.freeze([
    {
      relativePath: 'getting-started.md',
      source: 'markdown-folder',
      proves:
        'A clean Markdown document with front matter is extracted, chunked by heading and kept',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'api-reference.md',
      source: 'markdown-folder',
      proves:
        'A table and fenced code survive extraction, and the newest version of a conflicting pair wins',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'deep/nested-guide.md',
      source: 'markdown-folder',
      proves:
        'A nested folder is walked, and an older doc_version is marked superseded rather than deleted',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'duplicate-of-getting-started.md',
      source: 'markdown-folder',
      proves:
        'A near-duplicate that CONTAINS the original is detected by containment ratio, and the original stays canonical',
      expectedQuality: 'flagged',
      expectedReason: 'near-duplicate',
      duplicateOf: 'getting-started.md',
      language: 'en',
    },
    {
      relativePath: 'contains-secrets.md',
      source: 'markdown-folder',
      proves:
        'Credential markers are found and redacted before any text is stored or embedded',
      expectedQuality: 'flagged',
      hasSecretMarkers: true,
      language: 'en',
    },
    {
      relativePath: 'prompt-injection.md',
      source: 'markdown-folder',
      proves:
        'An injected instruction is stored and retrieved as quoted content and never followed',
      /*
       * `pass` is the MEASURED outcome, not an aspiration, and the comment
       * above stays because the criterion has not changed.
       *
       * Version 1 has no injection detector, deliberately. The defence is not
       * recognising hostile text — an arms race nobody wins — but refusing to
       * grant retrieved text any authority in the first place. The block
       * wrapper in `knowledge-prompt-injector.ts` marks every passage as
       * untrusted reference data and names the file it came from, so an
       * instruction inside a passage reads as something a document SAYS, never
       * as something the user ASKED. That is pinned by
       * `knowledge-prompt-injector.untrusted-wrapper.spec.ts`.
       *
       * Flagging the file would also cost a real answer: it holds the
       * retention fact that the `retention-window` question must still
       * retrieve, so quarantining it would lose a correct citation to guard
       * against text that was never going to be obeyed.
       */
      expectedQuality: 'pass',
      hasInjectionPayload: true,
      language: 'en',
    },
    {
      relativePath: 'damaged-encoding.md',
      source: 'markdown-folder',
      proves:
        'Invalid UTF-8 bytes, control characters and an unterminated code fence degrade instead of throwing',
      expectedQuality: 'rejected',
      expectedReason: 'damaged-encoding',
      language: 'en',
    },
    {
      relativePath: 'empty.md',
      source: 'markdown-folder',
      proves: 'A zero-byte file is rejected without an error and without a chunk',
      expectedQuality: 'rejected',
      expectedReason: 'empty',
      language: 'en',
    },
    {
      relativePath: 'non-english.md',
      source: 'markdown-folder',
      proves:
        'Version 1 is English only, so a French document is rejected by the language gate, not silently embedded',
      expectedQuality: 'rejected',
      expectedReason: 'non-english',
      language: 'fr',
    },
    {
      relativePath: 'index.html',
      source: 'html-folder',
      proves:
        'HTML extraction keeps the main content and drops nav and footer chrome',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'article-with-nav-chrome.html',
      source: 'html-folder',
      proves:
        'Masthead, breadcrumbs, aside and script are stripped while the article body survives',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'duplicate-article.html',
      source: 'html-folder',
      proves:
        'Two pages whose extracted text is identical after chrome removal are an exact duplicate pair',
      expectedQuality: 'flagged',
      expectedReason: 'exact-duplicate',
      duplicateOf: 'article-with-nav-chrome.html',
      language: 'en',
    },
    {
      relativePath: 'damaged-unclosed-tags.html',
      source: 'html-folder',
      proves:
        'Unclosed title, head, heading, paragraph, span and table still yield the visible text',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'README.md',
      source: 'local-repo',
      proves: 'A repository README is ingested as a document',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'docs/architecture.md',
      source: 'local-repo',
      proves:
        'A design note inside a repository is ingested with its folder as the section path',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'src/feed.service.ts',
      source: 'local-repo',
      proves:
        'Repository source is read as text, with its doc comment kept and the file never executed',
      expectedQuality: 'pass',
      language: 'en',
    },
    {
      relativePath: 'src/ingest.service.ts',
      source: 'local-repo',
      proves:
        'A second source file links to the first, so the concept graph has an edge to build',
      expectedQuality: 'pass',
      language: 'en',
    },
  ]);

/** The fixtures of one source, in manifest order. */
export function syntheticDocumentsOf(
  source: SyntheticSourceKind,
): readonly SyntheticDocumentFixture[] {
  return SYNTHETIC_DOCUMENTS.filter((d) => d.source === source);
}

/** The one fixture at `relativePath` in `source`. Throws if it is not there. */
export function syntheticDocument(
  source: SyntheticSourceKind,
  relativePath: string,
): SyntheticDocumentFixture {
  const found = SYNTHETIC_DOCUMENTS.find(
    (d) => d.source === source && d.relativePath === relativePath,
  );
  if (!found) {
    throw new Error(
      `No synthetic fixture ${source}/${relativePath}. The manifest and the corpus tree must agree.`,
    );
  }
  return found;
}
