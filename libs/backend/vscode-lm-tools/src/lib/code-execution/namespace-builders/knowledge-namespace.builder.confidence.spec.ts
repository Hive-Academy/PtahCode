/**
 * `ptah_knowledge_search` answers an unverified result, labelled
 * (TASK_2026_2577_b7a3, the refusal decision, condition b).
 *
 * This is the deliberate opposite of host injection, which withholds the same
 * result (`knowledge-prompt-injector.fail-closed.spec.ts`). The asymmetry is
 * about who asked and who can check:
 *
 *  - Host injection is unrequested, so an unverified passage reaches the model
 *    as though the host vouched for it. It is withheld.
 *  - This tool call was made BY the agent, which can read the label, weigh the
 *    answer and re-query. Returning silence here would hide the base's content
 *    from a caller that asked for it directly, which is the worse failure.
 *
 * The label is a sentence rather than a boolean because its only reader is a
 * model reading a tool result.
 */
import 'reflect-metadata';
import type {
  IKnowledgeDecisionResolver,
  IKnowledgeProjectBinding,
  IKnowledgeSearch,
  KnowledgeSearchResponse,
} from '@ptah-extension/knowledge-contracts';
import { buildKnowledgeNamespace } from './knowledge-namespace.builder';

function setup(confidence: KnowledgeSearchResponse['confidence']) {
  const search = jest.fn().mockResolvedValue({
    outcome: 'ok',
    branch: 'product-accepted',
    cards: [{ conceptId: 'c1' }],
    confidence,
  });
  const namespace = buildKnowledgeNamespace({
    getKnowledgeSearch: () => ({ search }) as unknown as IKnowledgeSearch,
    getKnowledgeBinding: () =>
      ({
        enabledBaseId: jest.fn().mockResolvedValue('base-1'),
      }) as unknown as IKnowledgeProjectBinding,
    getKnowledgeDecisions: () =>
      ({
        resolveForTool: jest.fn().mockResolvedValue({
          branch: 'product-accepted',
          tenancyModel: 'pooled',
          choice: 'pooled',
          classes: {},
          conditions: [],
          resolvedByFallback: false,
          provenance: 'record',
        }),
      }) as unknown as IKnowledgeDecisionResolver,
    getWorkspaceRoot: () => '/ws',
    logger: { warn: jest.fn() },
  });
  return { namespace, search };
}

describe('ptah.knowledge.search reports unverified relevance', () => {
  it('returns the cards and labels them when the cross-encoder did not run', async () => {
    const { namespace } = setup('not-reranked');

    const result = await namespace.search('how do we authenticate tenants');

    // The cards are NOT withheld.
    expect(result).toMatchObject({
      baseId: 'base-1',
      outcome: 'ok',
      cards: [{ conceptId: 'c1' }],
    });
    expect('confidenceNote' in result && result.confidenceNote).toEqual(
      expect.stringContaining('low confidence: not reranked'),
    );
  });

  it('says what the weakness actually is, not just that there is one', async () => {
    // A label the model cannot act on is decoration. It has to name the
    // failure mode — topical rather than answering — and what to do about it.
    const { namespace } = setup('not-reranked');

    const result = await namespace.search('how do we authenticate tenants');
    const note = 'confidenceNote' in result ? (result.confidenceNote ?? '') : '';

    expect(note).toContain('without answering it');
    expect(note).toContain('cited source');
  });

  it('adds no label when the cross-encoder scored the passages', async () => {
    const { namespace } = setup('reranked');

    const result = await namespace.search('how do we authenticate tenants');

    // Absent, not empty: a caller checking the property must not see a
    // falsy-but-present note and report a warning that does not exist.
    expect('confidenceNote' in result).toBe(false);
  });
});
