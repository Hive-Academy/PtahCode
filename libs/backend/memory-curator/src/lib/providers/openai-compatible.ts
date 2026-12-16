import { createHttpEmbedder, type ProviderOptions } from './embedding-http';

export function createOpenAICompatibleProvider(
  options: ProviderOptions & { readonly endpoint: string },
) {
  return createHttpEmbedder(options, {
    provider: 'openai-compat',
    path: '',
    format: 'indexed',
    body: (model, input) => ({ model, input }),
  });
}
