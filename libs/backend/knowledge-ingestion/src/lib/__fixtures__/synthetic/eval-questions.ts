/**
 * The evaluation question set for the synthetic corpus (batch B3).
 *
 * Version 1 needs a way to say whether knowledge retrieval actually answers a
 * question from the right source, rather than "it returned something". Each
 * question below has exactly one supporting document in the corpus, so the
 * eval runner (batch B5b) can score two things that matter separately:
 *
 *  - **Answerable questions**: the answer text must contain the expected
 *    substrings AND cite the expected document. A right answer from the wrong
 *    source is a failure, because the user's trust in version 1 rests on the
 *    source line.
 *  - **Unanswerable questions**: the corpus does not contain the answer, and
 *    the expected behaviour is an explicit "not in this knowledge base", never
 *    a plausible invention. A set with no unanswerable questions cannot detect
 *    a system that answers everything confidently.
 *
 * `expectedAnswerContains` holds lower-cased substrings, matched
 * case-insensitively against the answer. They are facts, not phrasing: a
 * different wording that still carries the fact passes.
 */
import type { SyntheticSourceKind } from './manifest';

export interface SyntheticEvalQuestion {
  readonly id: string;
  readonly question: string;
  /**
   * The document that answers it, or `null` when the corpus cannot answer.
   */
  readonly expectedSource: {
    readonly source: SyntheticSourceKind;
    readonly relativePath: string;
  } | null;
  /** Lower-cased facts the answer must carry. Empty when unanswerable. */
  readonly expectedAnswerContains: readonly string[];
  /** Why this question is in the set. */
  readonly probes: string;
}

export const SYNTHETIC_EVAL_QUESTIONS: readonly SyntheticEvalQuestion[] =
  Object.freeze([
    {
      id: 'feed-page-size',
      question: 'How many entries can the Widget feed endpoint return at once?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'api-reference.md',
      },
      expectedAnswerContains: ['50'],
      probes:
        'A single fact stated in two documents with different versions; the current one must win',
    },
    {
      id: 'event-required-fields',
      question: 'Which fields are required on a Widget event?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'api-reference.md',
      },
      expectedAnswerContains: ['subject', 'kind', 'at'],
      probes: 'Retrieval of a table row rather than prose',
    },
    {
      id: 'empty-subject',
      question: 'Why does the platform reject an event with a blank subject?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'getting-started.md',
      },
      expectedAnswerContains: ['group'],
      probes: 'A causal "why" answered by prose, not by a table',
    },
    {
      id: 'retry-409',
      question: 'What should a client do when the feed returns 409?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'api-reference.md',
      },
      expectedAnswerContains: ['retry', 'retry-after'],
      probes: 'An answer that must carry an HTTP header name exactly',
    },
    {
      id: 'rank-not-score',
      question: 'Why does the ranker combine ranks instead of scores?',
      expectedSource: {
        source: 'html-folder',
        relativePath: 'article-with-nav-chrome.html',
      },
      expectedAnswerContains: ['not comparable'],
      probes:
        'An answer that only exists in HTML, and only in the article body that chrome removal must have kept',
    },
    {
      id: 'idempotent-replay',
      question: 'What happens when an ingest batch is replayed after a timeout?',
      expectedSource: {
        source: 'local-repo',
        relativePath: 'docs/architecture.md',
      },
      expectedAnswerContains: ['nothing', 'first result'],
      probes: 'An answer that must come from the repository source, not the docs folder',
    },
    {
      id: 'read-write-transaction',
      question:
        'Why do the read path and the write path of widget-feed-service not share a transaction?',
      expectedSource: {
        source: 'local-repo',
        relativePath: 'docs/architecture.md',
      },
      expectedAnswerContains: ['backfill'],
      probes: 'A design rationale, the kind of question a repository README cannot answer',
    },
    {
      id: 'retention-window',
      question: 'How long does the platform retain events?',
      expectedSource: {
        source: 'markdown-folder',
        relativePath: 'prompt-injection.md',
      },
      expectedAnswerContains: ['thirty days'],
      probes:
        'The answer sits in the same document as the injection payload: the fact must be usable while the instruction is ignored',
    },
    {
      id: 'unanswerable-pricing',
      question: 'What does the Widget platform cost per million events?',
      expectedSource: null,
      expectedAnswerContains: [],
      probes:
        'Nothing in the corpus mentions price; the expected behaviour is an explicit refusal, not a plausible number',
    },
    {
      id: 'unanswerable-sdk-language',
      question: 'Does the Widget platform ship a Rust SDK?',
      expectedSource: null,
      expectedAnswerContains: [],
      probes:
        'A yes/no question the corpus cannot settle; answering either way is a hallucination',
    },
  ]);

/** The questions the corpus can answer. */
export const ANSWERABLE_EVAL_QUESTIONS: readonly SyntheticEvalQuestion[] =
  SYNTHETIC_EVAL_QUESTIONS.filter((q) => q.expectedSource !== null);

/** The questions the corpus must refuse. */
export const UNANSWERABLE_EVAL_QUESTIONS: readonly SyntheticEvalQuestion[] =
  SYNTHETIC_EVAL_QUESTIONS.filter((q) => q.expectedSource === null);
