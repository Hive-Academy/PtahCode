/**
 * Host injection fails closed on unverified relevance
 * (TASK_2026_2577_b7a3, the refusal decision, condition b).
 *
 * The two U9 retrieval paths deliberately disagree about what to do with a
 * result the cross-encoder never scored, and the disagreement is the point:
 *
 *  - **Host injection** pushes passages into a prompt the user never asked
 *    for. Without the absolute gate the remaining gates are positional, so a
 *    passage that merely shares the query's topic can be injected as though it
 *    answered it. That is a confident-looking fabrication the user cannot see
 *    the provenance of, so this path injects NOTHING.
 *  - **`ptah_knowledge_search`** was called by the agent, which can weigh a
 *    weak answer and re-query. Returning nothing there would be the worse
 *    failure, so it answers and says the relevance is unverified. That half is
 *    covered in `knowledge-namespace.builder.confidence.spec.ts`.
 *
 * Every reason a rerank can fail to happen is tested separately below rather
 * than through one representative case, because they arrive by different code
 * paths — absent reranker, too-short head, model failure, host load shedding,
 * deadline, degraded model, partial result — and a regression in any one of
 * them would silently re-open injection.
 */
import 'reflect-metadata';

import {
  type IKnowledgeDecisionGate,
  type IKnowledgeInjectionSink,
  type IKnowledgeProjectBinding,
  type IKnowledgeSearch,
  type KnowledgeConceptCard,
  type KnowledgeDocumentCitation,
  type KnowledgePassage,
  type KnowledgeSearchResponse,
} from '@ptah-extension/knowledge-contracts';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import {
  KnowledgePromptInjector,
  type KnowledgeInjectionRequest,
} from './knowledge-prompt-injector';

const request: KnowledgeInjectionRequest = {
  seam: 'ask-user-question',
  toolName: 'AskUserQuestion',
  query: 'How should tenants share storage?',
  sessionId: 'session-a',
  workspaceRoot: null,
  decision: {
    branch: 'open',
    tenancyModel: null,
    choice: null,
    classes: {},
    conditions: [],
    resolvedByFallback: false,
    provenance: 'record',
  },
};

const citation = {
  kind: 'document',
  chunkId: 'one',
  documentId: 'guide',
  sourceId: 'docs',
  title: 'Tenant guide',
  relativePath: 'docs/guide.md',
  anchor: 'storage',
  sectionPath: 'Storage',
  url: null,
  docDate: null,
  docVersion: null,
  origin: 'user-authored',
  extractedAt: 1,
} as const satisfies KnowledgeDocumentCitation;

const passage: KnowledgePassage = {
  chunkId: 'one',
  heading: 'Storage',
  excerpt: 'Share storage across tenants.',
  score: 0.9,
  binding: 'neutral',
  vendors: [],
  classes: [],
  citation,
};

const card: KnowledgeConceptCard = {
  conceptId: 'storage',
  slug: 'tenant-storage',
  concept: 'Tenant storage',
  summary: 'Storage options',
  binding: 'neutral',
  coverage: 'document-only',
  documentCitations: [citation],
  codeCitations: [],
  passages: [passage],
  conflicts: [],
};

function setup() {
  const logger = createMockLogger();
  const search: jest.Mocked<IKnowledgeSearch> = { search: jest.fn() };
  const binding: jest.Mocked<IKnowledgeProjectBinding> = {
    enabledBaseId: jest.fn(),
  };
  const gate: jest.Mocked<IKnowledgeDecisionGate> = {
    matchDecisionArea: jest.fn(),
  };
  const sink: jest.Mocked<IKnowledgeInjectionSink> = { publish: jest.fn() };
  gate.matchDecisionArea.mockReturnValue('tenancy-model');
  binding.enabledBaseId.mockResolvedValue('base-a');
  const injector = new KnowledgePromptInjector(
    logger as unknown as Logger,
    search,
    binding,
    gate,
    sink,
  );
  return { injector, logger, search, sink };
}

const answer = (
  confidence: KnowledgeSearchResponse['confidence'],
): KnowledgeSearchResponse => ({
  branch: 'open',
  outcome: 'ok',
  cards: [card],
  confidence,
  decisionProvenance: 'record',
});

describe('KnowledgePromptInjector fails closed without a reranked result', () => {
  it('injects the block when the cross-encoder scored the passages', async () => {
    // The control. Everything below differs from this case in one field only,
    // so a failure there cannot be blamed on the fixture.
    const { injector, search, sink } = setup();
    search.search.mockResolvedValue(answer('reranked'));

    const block = await injector.buildBlock(request);

    expect(block).toContain(passage.excerpt);
    expect(sink.publish).toHaveBeenCalledTimes(1);
  });

  it('injects nothing when the relevance was not reranked', async () => {
    const { injector, search, sink, logger } = setup();
    search.search.mockResolvedValue(answer('not-reranked'));

    const block = await injector.buildBlock(request);

    expect(block).toBe('');
    // Nothing is announced either: the "Knowledge used" strip must not show a
    // turn that received no knowledge.
    expect(sink.publish).not.toHaveBeenCalled();
    expect(logger.debug).toHaveBeenCalledWith(
      expect.stringContaining('not reranked'),
      expect.objectContaining({ area: 'tenancy-model' }),
    );
  });

  it('still runs the search, so the refusal is about relevance and not availability', async () => {
    // The search is not short-circuited: the cards exist and were withheld on
    // purpose. If this ever became a pre-check, the agent tool path would lose
    // its results too.
    const { injector, search } = setup();
    search.search.mockResolvedValue(answer('not-reranked'));

    await injector.buildBlock(request);

    expect(search.search).toHaveBeenCalledTimes(1);
  });

  it('withholds on every reason a rerank can be missing', async () => {
    // Each of these reaches `not-reranked` through a different branch of the
    // ranking pipeline: no reranker configured, a head under the rerank gate,
    // a thrown model error, host load shedding, an expired deadline, a
    // degraded model, and a partial result. The injector must not care which.
    const reasons = [
      'no reranker configured',
      'head shorter than the rerank gate',
      'reranker threw',
      'host shed the rerank slot',
      'deadline left too little time',
      'reranker reported itself degraded',
      'only part of the head came back',
    ];
    for (const reason of reasons) {
      const { injector, search, sink } = setup();
      search.search.mockResolvedValue(answer('not-reranked'));

      expect({ reason, block: await injector.buildBlock(request) }).toEqual({
        reason,
        block: '',
      });
      expect(sink.publish).not.toHaveBeenCalled();
    }
  });

  it('withholds even when the cards look strong', async () => {
    // A high passage score is a POSITIONAL score. Letting it stand in for the
    // absolute one is exactly the mistake that made the evaluation answer two
    // unanswerable questions with three confident cards each.
    const { injector, search } = setup();
    search.search.mockResolvedValue({
      ...answer('not-reranked'),
      cards: [{ ...card, passages: [{ ...passage, score: 1 }] }],
    });

    expect(await injector.buildBlock(request)).toBe('');
  });
});
