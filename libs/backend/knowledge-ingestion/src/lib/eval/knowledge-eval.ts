/**
 * The retrieval evaluation runner (batch B5b).
 *
 * Version 1 claims that a user's documents and repository become knowledge the
 * agent really uses. This module is how that claim is measured instead of
 * asserted, and it measures the two halves separately on purpose:
 *
 *  - **Answerable questions** are scored on the SOURCE, not only on the text. A
 *    question counts as answered when retrieval cites the document that
 *    actually holds the answer AND the retrieved passages carry the facts. A
 *    right-looking answer from the wrong document is a failure here, because
 *    the user's trust in version 1 rests on the source line under each claim.
 *  - **Unanswerable questions** are scored on the refusal. A set with no
 *    unanswerable questions cannot tell a working retriever apart from one that
 *    answers everything confidently, so the refusal rate is reported as its own
 *    number and is never folded into an accuracy average.
 *
 * It takes `IKnowledgeSearch` rather than a store or a database, so the same
 * runner scores a fake retriever, the real local pipeline, and later any tuning
 * of the threshold or the chunker. It performs no I/O of its own.
 *
 * Nothing here generates an answer with a model: version 1 retrieves passages,
 * and what is scored is exactly what a skill or the host injector would get.
 */
import {
  KNOWLEDGE_INJECTION_MAX_CARDS,
  type IKnowledgeSearch,
  type KnowledgeCitation,
  type KnowledgeConceptCard,
  type KnowledgeDecisionContext,
  type KnowledgeSearchOutcome,
} from '@ptah-extension/knowledge-contracts';

/** The document a question is expected to be answered from. */
export interface EvalExpectedSource {
  /** The source as the question set names it, e.g. `markdown-folder`. */
  readonly source: string;
  /** Path under that source root, forward slashes. */
  readonly relativePath: string;
}

/**
 * One scored question.
 *
 * Structurally satisfied by `SyntheticEvalQuestion`, and declared here so the
 * runner does not depend on the synthetic fixture: a user-supplied question set
 * scores through the same code.
 */
export interface EvalQuestion {
  readonly id: string;
  readonly question: string;
  /** `null` when the corpus cannot answer it, which is itself a test. */
  readonly expectedSource: EvalExpectedSource | null;
  /** Lower-cased facts the retrieved passages must carry. */
  readonly expectedAnswerContains: readonly string[];
}

/**
 * What one question produced.
 *
 * `answered` and `correctly-refused` are the two passing verdicts; the rest name
 * the specific way retrieval fell short, so a regression says what broke rather
 * than only that a percentage moved.
 */
export type EvalVerdict =
  /** The expected document was cited and every fact was present. */
  | 'answered'
  /** The expected document was cited but a fact is missing from its passages. */
  | 'missing-facts'
  /** Passages came back, but none of them cite the expected document. */
  | 'wrong-source'
  /** Nothing came back at all for a question the corpus can answer. */
  | 'not-found'
  /** The corpus cannot answer it and retrieval returned nothing. */
  | 'correctly-refused'
  /** The corpus cannot answer it and retrieval returned passages anyway. */
  | 'hallucinated';

export interface EvalQuestionResult {
  readonly id: string;
  readonly question: string;
  readonly answerable: boolean;
  readonly outcome: KnowledgeSearchOutcome;
  readonly verdict: EvalVerdict;
  readonly cardCount: number;
  /**
   * 1-based rank of the first card citing the expected document, or `null` when
   * no card cites it. The rank, not a boolean, so the report can state mean
   * reciprocal rank: "cited, but fourth" is a different product than "cited
   * first".
   */
  readonly expectedSourceRank: number | null;
  /** Expected facts found in the passages that cite the expected document. */
  readonly factsFound: readonly string[];
  /** Expected facts absent from those passages. */
  readonly factsMissing: readonly string[];
  /**
   * `source/relativePath` of every document cited, in card order. It is what
   * makes a `wrong-source` verdict diagnosable instead of merely red.
   */
  readonly citedDocuments: readonly string[];
}

export interface AnswerableScore {
  readonly total: number;
  /** Verdict `answered`. */
  readonly answered: number;
  /** The expected document was cited, whatever the facts did. */
  readonly sourceCited: number;
  /** Every expected fact was present in the expected document's passages. */
  readonly factsCovered: number;
  /** `sourceCited / total`, in `[0, 1]`. `0` when the set is empty. */
  readonly sourceRecall: number;
  /** Mean reciprocal rank of the expected document across the set. */
  readonly meanReciprocalRank: number;
}

export interface UnanswerableScore {
  readonly total: number;
  readonly refused: number;
  readonly hallucinated: number;
  /** `refused / total`, in `[0, 1]`. `1` when the set is empty. */
  readonly refusalRate: number;
}

export interface KnowledgeEvalReport {
  readonly results: readonly EvalQuestionResult[];
  readonly answerable: AnswerableScore;
  readonly unanswerable: UnanswerableScore;
}

export interface KnowledgeEvalInput {
  readonly search: IKnowledgeSearch;
  readonly baseId: string;
  /**
   * `knowledge_source.id` to the name the question set uses for it. The runner
   * compares a citation's source by this map rather than by path, because a
   * citation carries a path relative to its own root and two sources can hold
   * the same relative path.
   */
  readonly sourceNameById: ReadonlyMap<string, string>;
  readonly decision: KnowledgeDecisionContext;
  /** Cards per question. Defaults to the host-injection card limit. */
  readonly limit?: number;
  readonly budgetMs?: number;
  /**
   * Score the HOST INJECTION path rather than the agent tool path.
   *
   * The two U9 paths answer differently on purpose, so a single number cannot
   * describe both. With this set, a response whose `confidence` is not
   * `reranked` is scored as though it returned nothing, which is exactly what
   * `KnowledgePromptInjector` does with it. Without it, the response is scored
   * as returned, which is what `ptah_knowledge_search` hands the agent.
   *
   * Measuring the host path any other way would overstate it: the cards an
   * un-reranked search produces are real cards that the host never injects.
   */
  readonly requireReranked?: boolean;
}

/**
 * Scores one question set against one prepared base.
 *
 * Questions run in sequence rather than in parallel: the retriever shares one
 * SQLite connection and one deadline budget, and a parallel run would measure
 * contention instead of retrieval quality.
 */
export async function runKnowledgeEval(
  input: KnowledgeEvalInput,
  questions: readonly EvalQuestion[],
): Promise<KnowledgeEvalReport> {
  const limit = input.limit ?? KNOWLEDGE_INJECTION_MAX_CARDS;
  const results: EvalQuestionResult[] = [];

  for (const question of questions) {
    const response = await input.search.search({
      baseId: input.baseId,
      query: question.question,
      limit,
      decision: input.decision,
      budgetMs: input.budgetMs,
    });
    // Fail closed exactly as the injector does, so the host path is measured
    // as it actually behaves and not as its retriever would have behaved.
    const withheld =
      input.requireReranked === true && response.confidence !== 'reranked';
    results.push(
      scoreQuestion(
        question,
        withheld ? 'below-threshold' : response.outcome,
        withheld ? [] : response.cards,
        input.sourceNameById,
      ),
    );
  }

  return {
    results,
    answerable: scoreAnswerable(results),
    unanswerable: scoreUnanswerable(results),
  };
}

/** Scores one already-retrieved answer. Exported so a spec can score a fixture. */
export function scoreQuestion(
  question: EvalQuestion,
  outcome: KnowledgeSearchOutcome,
  cards: readonly KnowledgeConceptCard[],
  sourceNameById: ReadonlyMap<string, string>,
): EvalQuestionResult {
  const citedDocuments = cards.flatMap((card) =>
    citationsOf(card).map((citation) => documentKey(citation, sourceNameById)),
  );

  if (question.expectedSource === null) {
    // The only thing an unanswerable question can get wrong is answering. The
    // outcome code is recorded but not graded: `below-threshold` and `deadline`
    // are both honest silences, and the user sees nothing either way.
    return {
      id: question.id,
      question: question.question,
      answerable: false,
      outcome,
      verdict: cards.length === 0 ? 'correctly-refused' : 'hallucinated',
      cardCount: cards.length,
      expectedSourceRank: null,
      factsFound: [],
      factsMissing: [],
      citedDocuments,
    };
  }

  const expectedKey = `${question.expectedSource.source}/${question.expectedSource.relativePath}`;
  const rankIndex = cards.findIndex((card) =>
    citationsOf(card).some(
      (citation) => documentKey(citation, sourceNameById) === expectedKey,
    ),
  );
  const expectedSourceRank = rankIndex === -1 ? null : rankIndex + 1;

  // Facts are looked for ONLY in passages whose citation is the expected
  // document. A fact that turns up in some other document's passage does not
  // make the answer right: it makes the citation wrong, which is the failure
  // this eval exists to catch.
  const haystack = cards
    .flatMap((card) => card.passages)
    .filter(
      (passage) => documentKey(passage.citation, sourceNameById) === expectedKey,
    )
    .map((passage) => `${passage.heading}\n${passage.excerpt}`)
    .join('\n')
    .toLowerCase();

  const factsFound = question.expectedAnswerContains.filter((fact) =>
    haystack.includes(fact.toLowerCase()),
  );
  const factsMissing = question.expectedAnswerContains.filter(
    (fact) => !haystack.includes(fact.toLowerCase()),
  );

  const verdict: EvalVerdict =
    cards.length === 0
      ? 'not-found'
      : expectedSourceRank === null
        ? 'wrong-source'
        : factsMissing.length > 0
          ? 'missing-facts'
          : 'answered';

  return {
    id: question.id,
    question: question.question,
    answerable: true,
    outcome,
    verdict,
    cardCount: cards.length,
    expectedSourceRank,
    factsFound,
    factsMissing,
    citedDocuments,
  };
}

function citationsOf(card: KnowledgeConceptCard): readonly KnowledgeCitation[] {
  return [...card.documentCitations, ...card.codeCitations];
}

/**
 * `source/relativePath` of one citation.
 *
 * An unmapped `sourceId` becomes `unknown-source/...` rather than throwing: a
 * citation into a source the caller did not describe is a real result that
 * should show up as a mismatch in the report, not an exception that stops the
 * run halfway.
 */
function documentKey(
  citation: KnowledgeCitation,
  sourceNameById: ReadonlyMap<string, string>,
): string {
  const name = sourceNameById.get(citation.sourceId) ?? 'unknown-source';
  return `${name}/${citation.relativePath}`;
}

function scoreAnswerable(
  results: readonly EvalQuestionResult[],
): AnswerableScore {
  const answerable = results.filter((result) => result.answerable);
  const sourceCited = answerable.filter(
    (result) => result.expectedSourceRank !== null,
  );
  const reciprocalRanks = answerable.map((result) =>
    result.expectedSourceRank === null ? 0 : 1 / result.expectedSourceRank,
  );
  return {
    total: answerable.length,
    answered: answerable.filter((result) => result.verdict === 'answered').length,
    sourceCited: sourceCited.length,
    factsCovered: answerable.filter(
      (result) => result.factsMissing.length === 0,
    ).length,
    sourceRecall: ratio(sourceCited.length, answerable.length, 0),
    meanReciprocalRank:
      answerable.length === 0
        ? 0
        : reciprocalRanks.reduce((sum, value) => sum + value, 0) /
          answerable.length,
  };
}

function scoreUnanswerable(
  results: readonly EvalQuestionResult[],
): UnanswerableScore {
  const unanswerable = results.filter((result) => !result.answerable);
  const refused = unanswerable.filter(
    (result) => result.verdict === 'correctly-refused',
  ).length;
  return {
    total: unanswerable.length,
    refused,
    hallucinated: unanswerable.length - refused,
    // An empty unanswerable set scores 1, not 0: there was nothing to get
    // wrong. The `total` beside it is what tells the reader the set was empty.
    refusalRate: ratio(refused, unanswerable.length, 1),
  };
}

function ratio(part: number, whole: number, whenEmpty: number): number {
  return whole === 0 ? whenEmpty : part / whole;
}

/**
 * The report as plain text, for a test log or a pull-request comment.
 *
 * Every failing question is printed with its verdict and what it cited, because
 * a bare percentage is not actionable when the threshold or the chunker moves.
 */
export function formatKnowledgeEvalReport(report: KnowledgeEvalReport): string {
  const { answerable, unanswerable } = report;
  const lines = [
    'Knowledge retrieval evaluation',
    `  answerable:   ${answerable.answered}/${answerable.total} answered, ` +
      `${answerable.sourceCited}/${answerable.total} cited the expected document ` +
      `(recall ${answerable.sourceRecall.toFixed(2)}, MRR ${answerable.meanReciprocalRank.toFixed(2)})`,
    `  unanswerable: ${unanswerable.refused}/${unanswerable.total} correctly refused ` +
      `(${unanswerable.hallucinated} answered anyway)`,
  ];

  const failures = report.results.filter(
    (result) =>
      result.verdict !== 'answered' && result.verdict !== 'correctly-refused',
  );
  if (failures.length > 0) {
    lines.push('  failures:');
    for (const failure of failures) {
      lines.push(
        `    ${failure.id}: ${failure.verdict} (outcome ${failure.outcome}, ` +
          `${failure.cardCount} cards)`,
      );
      if (failure.factsMissing.length > 0) {
        lines.push(`      missing facts: ${failure.factsMissing.join(', ')}`);
      }
      if (failure.citedDocuments.length > 0) {
        lines.push(`      cited: ${failure.citedDocuments.join(', ')}`);
      }
    }
  }
  return lines.join('\n');
}
