/**
 * `ptah.knowledge.search` — the agent's own read path (U9 path 2).
 *
 * The specs that matter here are the ones about what an explicit call may NOT
 * skip. An agent calling a tool is not a way around the project binding or the
 * decision gate, and every answer has to say which branch filtered it, or the
 * caller cannot tell "the base knows nothing" from "this branch withholds it".
 */
import 'reflect-metadata';
import type {
  IKnowledgeDecisionResolver,
  IKnowledgeProjectBinding,
  IKnowledgeSearch,
  KnowledgeDecisionContext,
} from '@ptah-extension/knowledge-contracts';
import {
  buildKnowledgeNamespace,
  KNOWLEDGE_TOOL_BUDGET_MS,
  KNOWLEDGE_TOOL_DEFAULT_LIMIT,
  KNOWLEDGE_TOOL_MAX_LIMIT,
} from './knowledge-namespace.builder';

function decision(
  overrides: Partial<KnowledgeDecisionContext> = {},
): KnowledgeDecisionContext {
  return {
    branch: 'product-accepted',
    tenancyModel: 'pooled',
    choice: 'pooled',
    classes: {},
    conditions: [],
    resolvedByFallback: false,
    provenance: 'record',
    ...overrides,
  };
}

function setup(
  options: {
    readonly baseId?: string | null;
    readonly decisionContext?: KnowledgeDecisionContext;
    readonly searchThrows?: Error;
    readonly bindingThrows?: Error;
    readonly omit?: 'search' | 'binding' | 'decisions';
    readonly workspaceRoot?: string;
  } = {},
) {
  const search = jest.fn().mockResolvedValue({
    outcome: 'ok',
    branch: (options.decisionContext ?? decision()).branch,
    cards: [{ conceptId: 'c1' }],
    // The default is the reranked case, so the assertions below stay about
    // the base, the branch and the decision gate. The `not-reranked` label is
    // covered on its own in `knowledge-namespace.builder.confidence.spec.ts`.
    confidence: 'reranked',
  });
  if (options.searchThrows) search.mockRejectedValue(options.searchThrows);
  const enabledBaseId = jest
    .fn()
    .mockResolvedValue(
      options.baseId === undefined ? 'base-1' : options.baseId,
    );
  if (options.bindingThrows)
    enabledBaseId.mockRejectedValue(options.bindingThrows);
  const resolveForTool = jest
    .fn()
    .mockResolvedValue(options.decisionContext ?? decision());
  const logger = { warn: jest.fn() };

  const namespace = buildKnowledgeNamespace({
    getKnowledgeSearch: () =>
      options.omit === 'search'
        ? undefined
        : ({ search } as unknown as IKnowledgeSearch),
    getKnowledgeBinding: () =>
      options.omit === 'binding'
        ? undefined
        : ({ enabledBaseId } as unknown as IKnowledgeProjectBinding),
    getKnowledgeDecisions: () =>
      options.omit === 'decisions'
        ? undefined
        : ({ resolveForTool } as unknown as IKnowledgeDecisionResolver),
    getWorkspaceRoot: () => options.workspaceRoot ?? '/ws',
    logger,
  });
  return { namespace, search, enabledBaseId, resolveForTool, logger };
}

describe('ptah.knowledge.search', () => {
  it('reports the base and the branch that filtered the answer', async () => {
    const { namespace, search } = setup();

    const result = await namespace.search('how do we authenticate tenants');

    expect(result).toEqual({
      baseId: 'base-1',
      branch: 'product-accepted',
      outcome: 'ok',
      cards: [{ conceptId: 'c1' }],
      decisionAssumedOpen: false,
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({
        baseId: 'base-1',
        query: 'how do we authenticate tenants',
        limit: KNOWLEDGE_TOOL_DEFAULT_LIMIT,
        budgetMs: KNOWLEDGE_TOOL_BUDGET_MS,
      }),
    );
  });

  it('says the base is off rather than returning an empty result (U9 limit 1)', async () => {
    const { namespace, search, resolveForTool } = setup({ baseId: null });

    const result = await namespace.search('anything');

    // An agent told "no results" by a base that is merely switched off will
    // ask again. Naming the fix is the whole point of this branch.
    expect(result).toEqual({
      cards: [],
      error:
        'No knowledge base is enabled for this project. Turn one on in Ptah before searching it.',
    });
    expect(resolveForTool).not.toHaveBeenCalled();
    expect(search).not.toHaveBeenCalled();
  });

  it('still applies the decision gate on an explicit call', async () => {
    const context = decision({ branch: 'open' });
    const { namespace, search, resolveForTool } = setup({
      decisionContext: context,
    });

    await namespace.search('which identity provider');

    // Asking directly is not a way around the gate: the SAME resolved context
    // the injector would use is passed to the search.
    expect(resolveForTool).toHaveBeenCalledWith({
      toolName: 'ptah_knowledge_search',
      toolInput: { query: 'which identity provider', capability: undefined },
      workspaceRoot: '/ws',
    });
    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ decision: context }),
    );
  });

  it('reports when the decision record could not be read', async () => {
    const { namespace } = setup({
      decisionContext: decision({ branch: 'open', resolvedByFallback: true }),
    });

    const result = await namespace.search('tenancy options');

    // "The choice is open" and "we could not read your choices" are different
    // facts, and a caller that cannot tell them apart will misreport one.
    expect(result).toMatchObject({ decisionAssumedOpen: true });
  });

  it('narrows to one decision area when a capability is given', async () => {
    const { namespace, search } = setup();

    await namespace.search('login', { capability: 'authentication' });

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ capability: 'authentication' }),
    );
  });

  it.each([
    [undefined, KNOWLEDGE_TOOL_DEFAULT_LIMIT],
    [0, 1],
    [-5, 1],
    [3, 3],
    [2.7, 2],
    [999, KNOWLEDGE_TOOL_MAX_LIMIT],
    [Number.NaN, KNOWLEDGE_TOOL_DEFAULT_LIMIT],
  ])('clamps a limit of %p to %p', async (limit, expected) => {
    const { namespace, search } = setup();

    await namespace.search('anything', limit === undefined ? {} : { limit });

    expect(search).toHaveBeenCalledWith(
      expect.objectContaining({ limit: expected }),
    );
  });

  it.each([['   '], ['']])('rejects a blank query %j', async (query) => {
    const { namespace, enabledBaseId } = setup();

    expect(await namespace.search(query)).toEqual({
      cards: [],
      error: 'A query is required.',
    });
    expect(enabledBaseId).not.toHaveBeenCalled();
  });

  it.each(['search', 'binding', 'decisions'] as const)(
    'reports knowledge unavailable without the %s port',
    async (omit) => {
      const { namespace } = setup({ omit });

      expect(await namespace.search('anything')).toEqual({
        cards: [],
        error: 'Knowledge is not available on this runtime.',
      });
    },
  );

  it.each([
    ['search', { searchThrows: new Error('vec index gone') }],
    ['binding lookup', { bindingThrows: new Error('db locked') }],
  ])('returns a named error and warns when the %s throws', async (_n, opts) => {
    const { namespace, logger } = setup(opts);

    // A throw here would surface to the agent as an opaque protocol failure.
    expect(await namespace.search('anything')).toEqual({
      cards: [],
      error: 'Knowledge search failed.',
    });
    expect(logger.warn).toHaveBeenCalledWith(
      '[ptah.knowledge] Search failed',
      expect.objectContaining({ error: expect.any(String) }),
    );
  });

  it('passes a null workspace root rather than an empty string', async () => {
    const { namespace, enabledBaseId } = setup({ workspaceRoot: '' });

    await namespace.search('anything');

    expect(enabledBaseId).toHaveBeenCalledWith({
      workspaceRoot: null,
      sessionId: null,
    });
  });
});
