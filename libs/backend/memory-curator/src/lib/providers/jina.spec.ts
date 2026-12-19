import { createJinaProvider } from './jina';

describe('Jina API', () => {
  it('omits unsupported task and dimensions for v2 and disables unconfigured reranking', async () => {
    const modelId = 'jina-embeddings-v2-base-en';
    const transport = jest
      .fn()
      .mockResolvedValue({ data: [{ index: 0, embedding: [0, 1] }] });
    const provider = createJinaProvider({
      space: { ...space, modelId, dim: 2 },
      apiKey: 'fixture',
      transport,
    });
    expect(provider.canRerank).toBe(false);
    await provider.embed(['passage']);
    expect(transport.mock.calls[0][1]).toEqual({
      model: modelId,
      input: ['passage'],
    });
  });
  const space = {
    providerId: 'jina',
    modelId: 'jina-embeddings-v3',
    dim: 256,
    endpointId: 'test',
    formatRevision: '1',
  };
  const options = {
    space,
    apiKey: 'fixture',
    rerankModel: 'jina-reranker-v2-base-multilingual',
  };
  it.each([
    ['query', 'retrieval.query'],
    ['document', 'retrieval.passage'],
  ] as const)('maps %s', async (inputType, task) => {
    const embedding = Array<number>(256).fill(1);
    const transport = jest
      .fn()
      .mockResolvedValue({ data: [{ index: 0, embedding }] });
    const provider = createJinaProvider({ ...options, transport });
    expect(await provider.embed(['text'], { inputType })).toEqual([
      new Float32Array(256).fill(1 / 16),
    ]);
    expect(transport).toHaveBeenCalledWith(
      'https://api.jina.ai/v1/embeddings',
      { model: space.modelId, input: ['text'], task, dimensions: 256 },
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
    const provider = createJinaProvider({ ...options, transport });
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
      'https://api.jina.ai/v1/rerank',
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
