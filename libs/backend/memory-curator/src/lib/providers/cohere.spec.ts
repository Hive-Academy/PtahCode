import { createCohereProvider } from './cohere';

describe('Cohere API', () => {
  const space = {
    providerId: 'cohere',
    modelId: 'embed-v4.0',
    dim: 256,
    endpointId: 'test',
    formatRevision: '1',
  };
  const options = { space, apiKey: 'fixture', rerankModel: 'rerank-v3.5' };
  it.each([
    ['embed-v5.0-fast', 768],
    ['embed-v5.0-pro', 768],
    ['embed-english-v3.0', undefined],
  ] as const)('selects the width for %s', async (modelId, width) => {
    const dim = width ?? 1024;
    const embedding = Array<number>(dim).fill(1);
    const transport = jest
      .fn()
      .mockResolvedValue({ embeddings: { float: [embedding] } });
    await createCohereProvider({
      ...options,
      space: { ...space, modelId, dim },
      transport,
    }).embed(['text']);
    expect(transport.mock.calls[0][1].output_dimension).toBe(width);
  });
  it.each([
    ['query', 'search_query'],
    ['document', 'search_document'],
  ] as const)('maps %s', async (inputType, task) => {
    const embedding = Array<number>(256).fill(1);
    const transport = jest
      .fn()
      .mockResolvedValue({ embeddings: { float: [embedding] } });
    const provider = createCohereProvider({ ...options, transport });
    expect(await provider.embed(['text'], { inputType })).toEqual([
      new Float32Array(256).fill(1 / 16),
    ]);
    expect(transport).toHaveBeenCalledWith(
      'https://api.cohere.com/v2/embed',
      {
        model: space.modelId,
        texts: ['text'],
        embedding_types: ['float'],
        input_type: task,
        output_dimension: 256,
      },
      'fixture',
      expect.any(AbortSignal),
    );
  });
  it('maps ranked positions to IDs in descending score order', async () => {
    const transport = jest.fn().mockResolvedValue({
      results: [
        { index: 0, relevance_score: 0.3 },
        { index: 2, relevance_score: 0.9 },
      ],
    });
    const provider = createCohereProvider({ ...options, transport });
    expect(
      await provider.rerank(
        'q',
        [
          { id: 'a', text: 'A' },
          { id: 'b', text: 'B' },
          { id: 'c', text: 'C' },
        ],
        2,
      ),
    ).toEqual([
      { id: 'c', score: 0.9 },
      { id: 'a', score: 0.3 },
    ]);
    expect(transport).toHaveBeenCalledWith(
      'https://api.cohere.com/v2/rerank',
      {
        model: options.rerankModel,
        query: 'q',
        documents: ['A', 'B', 'C'],
        top_n: 2,
      },
      'fixture',
      expect.any(AbortSignal),
    );
  });
});
