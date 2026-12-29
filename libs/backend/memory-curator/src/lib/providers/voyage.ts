import { createNativeAdapter, type NativeOptions } from './embedding-http';

const variableDimensions = new Set([
  'voyage-4-large',
  'voyage-4',
  'voyage-4-lite',
  'voyage-3-large',
  'voyage-3.5',
  'voyage-3.5-lite',
  'voyage-code-3',
  'voyage-code-4',
]);

export function createVoyageProvider(options: NativeOptions) {
  return createNativeAdapter(options, {
    provider: 'voyage',
    path: '/v1/embeddings',
    format: 'indexed',
    body: (model, input, inputType, dim) => ({
      model,
      input,
      input_type: inputType,
      ...(variableDimensions.has(model) ? { output_dimension: dim } : {}),
    }),
    rerankPath: '/v1/rerank',
    top: 'top_k',
    results: 'data',
  });
}
