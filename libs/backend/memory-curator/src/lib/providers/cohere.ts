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
      ...(['embed-v4.0', 'embed-v5.0-fast', 'embed-v5.0-pro'].includes(model)
        ? { output_dimension: dim }
        : {}),
    }),
    rerankPath: '/v2/rerank',
    top: 'top_n',
    results: 'results',
  });
}
