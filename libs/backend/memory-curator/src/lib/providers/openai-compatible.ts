import { createHttpEmbedder, type ProviderOptions } from './embedding-http';

export function createOpenAICompatibleProvider(
  options: ProviderOptions & { readonly endpoint: string },
) {
  return createHttpEmbedder(options, {
    provider: 'openai-compat',
    path: '',
    format: 'indexed',
    body: (model, input, _type, dim) => ({
      model,
      input,
      ...(model === 'text-embedding-3-small' ||
      model === 'text-embedding-3-large'
        ? { dimensions: dim }
        : {}),
    }),
  });
}
