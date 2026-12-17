import { createVoyageProvider } from './voyage';

describe('Voyage API', () => {
  const space = {
    providerId: 'voyage',
    modelId: 'voyage-4',
    dim: 256,
    endpointId: 'test',
    formatRevision: '1',
  };
  const options = { space, apiKey: 'fixture', rerankModel: 'rerank-2.5' };
  it.each([
    ['voyage-code-4', 512],
    ['voyage-3', undefined],
  ] as const)('selects the width for %s', async (modelId, width) => {
    const dim = width ?? 1024;
    const embedding = Array<number>(dim).fill(1);
    const transport = jest
      .fn()
      .mockResolvedValue({ data: [{ index: 0, embedding }] });
    await createVoyageProvider({
      ...options,
      space: { ...space, modelId, dim },
      transport,
    }).embed(['text']);
    expect(transport.mock.calls[0][1].output_dimension).toBe(width);
  });
  it.each([
    ['query', 'query'],
    ['document', 'document'],
  ] as const)('maps %s', async (inputType, task) => {
    const embedding = Array<number>(256).fill(1);
    const transport = jest
      .fn()
      .mockResolvedValue({ data: [{ index: 0, embedding }] });
    const provider = createVoyageProvider({ ...options, transport });
    expect(await provider.embed(['text'], { inputType })).toEqual([
      new Float32Array(256).fill(1 / 16),
    ]);
    expect(transport).toHaveBeenCalledWith(
      'https://api.voyageai.com/v1/embeddings',
      {
        model: space.modelId,
        input: ['text'],
        input_type: task,
        output_dimension: 256,
      },
      'fixture',
      expect.any(AbortSignal),
    );
  });
  it('maps ranked positions to IDs in descending score order', async () => {
    const transport = jest.fn().mockResolvedValue({
      data: [
        { index: 0, relevance_score: 0.3 },
        { index: 2, relevance_score: 0.9 },
      ],
    });
    const provider = createVoyageProvider({ ...options, transport });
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
      'https://api.voyageai.com/v1/rerank',
      {
        model: options.rerankModel,
        query: 'q',
        documents: ['A', 'B', 'C'],
        top_k: 2,
      },
      'fixture',
      expect.any(AbortSignal),
    );
  });
});
