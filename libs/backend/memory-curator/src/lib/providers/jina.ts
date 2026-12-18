import { createNativeAdapter, type NativeOptions } from './embedding-http';

export function createJinaProvider(options: NativeOptions) {
  return createNativeAdapter(options, {
    provider: 'jina',
    path: '/v1/embeddings',
    format: 'indexed',
    body: (model, input, type, dim) => ({
      model,
      input,
      ...(/^jina-embeddings-v(?:3|4|5-.*)$/.test(model)
        ? {
            dimensions: dim,
            task: type === 'query' ? 'retrieval.query' : 'retrieval.passage',
          }
        : {}),
    }),
    rerankPath: '/v1/rerank',
    top: 'top_n',
    results: 'results',
  });
}
