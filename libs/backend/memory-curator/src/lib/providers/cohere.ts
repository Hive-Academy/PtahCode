import { createNativeAdapter, type NativeOptions } from './embedding-http';

export function createCohereProvider(options: NativeOptions) {
  return createNativeAdapter(options, {
    provider: 'cohere',
    path: '/v2/embed',
    format: 'cohere',
    body: (model, texts, type, dim) => ({
      model,
      texts,
      input_type: type === 'query' ? 'search_query' : 'search_document',
      embedding_types: ['float'],
      ...(model === 'embed-v4.0' ? { output_dimension: dim } : {}),
    }),
    rerankPath: '/v2/rerank',
    top: 'top_n',
    results: 'results',
  });
}
