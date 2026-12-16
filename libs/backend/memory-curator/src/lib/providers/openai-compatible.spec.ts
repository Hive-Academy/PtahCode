import { createOpenAICompatibleProvider } from './openai-compatible';
const space = {
  providerId: 'openai-compat',
  modelId: 'test',
  dim: 2,
  endpointId: 'test',
  formatRevision: '1',
};
describe('OpenAI compatibility', () => {
  it.each([
    ['Ollama', 'http://127.0.0.1:11434', 'nomic-embed-text', undefined],
    [
      'LM Studio',
      'http://localhost:1234/v1',
      'text-embedding-model',
      undefined,
    ],
    [
      'OpenAI',
      'https://api.openai.com/v1',
      'text-embedding-3-small',
      'fixture',
    ],
    [
      'Mistral',
      'https://api.mistral.ai/v1/embeddings',
      'mistral-embed',
      'fixture',
    ],
  ])('embeds via %s', async (_, endpoint, modelId, apiKey) => {
    const transport = jest.fn().mockResolvedValue({
      object: 'list',
      model: modelId,
      data: [{ object: 'embedding', index: 0, embedding: [3, 4] }],
    });
    const provider = createOpenAICompatibleProvider({
      space: { ...space, modelId },
      endpoint,
      apiKey,
      transport,
    });
    expect('rerank' in provider).toBe(false);
    expect(await provider.embed([])).toEqual([]);
    expect(transport).not.toHaveBeenCalled();
    expect(await provider.embed(['text'])).toEqual([
      new Float32Array([0.6, 0.8]),
    ]);
    expect(transport).toHaveBeenCalledWith(
      new URL(endpoint).origin + '/v1/embeddings',
      { model: modelId, input: ['text'] },
      apiKey,
      expect.any(AbortSignal),
    );
  });
  it('requires a key off loopback and redacts resolver failures', async () => {
    const transport = jest.fn();
    for (const apiKey of [
      undefined,
      () => {
        throw new Error('sensitive');
      },
    ]) {
      const provider = createOpenAICompatibleProvider({
        space,
        endpoint: 'https://example.org',
        apiKey,
        transport,
      });
      await expect(provider.embed(['sensitive'])).rejects.toThrow(
        'Embedding request failed',
      );
    }
    expect(transport).not.toHaveBeenCalled();
  });
  it('honors cancellation while awaiting credentials', async () => {
    const transport = jest.fn();
    const controller = new AbortController();
    let release!: (key: string) => void;
    const key = new Promise<string>((resolve) => {
      release = resolve;
    });
    const provider = createOpenAICompatibleProvider({
      space,
      endpoint: 'https://example.org',
      apiKey: () => key,
      transport,
    });
    const promise = provider.embed(['text'], {
      inputType: 'query',
      signal: controller.signal,
    });
    controller.abort('private');
    await expect(promise).rejects.toThrow('Embedding aborted');
    release('test');
    await Promise.resolve();
    expect(transport).not.toHaveBeenCalled();
  });
});
