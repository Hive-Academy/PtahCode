# PR 5 provider adapters

## Files

All implementation and test files live under `libs/backend/memory-curator/src/lib/providers/`.

| Implementation        | Focused spec               | Responsibility                                                                         |
| --------------------- | -------------------------- | -------------------------------------------------------------------------------------- |
| embedding-endpoint.ts | embedding-endpoint.spec.ts | Canonical destination, fixed native origins, DNS and IP policy                         |
| embedding-http.ts     | embedding-http.spec.ts     | One-shot JSON POST, lifetime and deadline, shared batching and native rerank contracts |
| provider-response.ts  | provider-response.spec.ts  | Indexed and ordered vector validation, normalization and ranking                       |
| openai-compatible.ts  | openai-compatible.spec.ts  | Compatible embedding requests                                                          |
| voyage.ts             | voyage.spec.ts             | Voyage v1                                                                              |
| cohere.ts             | cohere.spec.ts             | Cohere v2                                                                              |
| jina.ts               | jina.spec.ts               | Jina v1                                                                                |

## Exported signatures

The contracts `Space`, `Call`, `IEmbeddingProvider` and `IReranker` come from `@ptah-extension/persistence-sqlite`. These module signatures show inferred returns explicitly. Unexported types are included for clarity.

```ts
// embedding-endpoint.ts
export type NativeProvider = 'voyage' | 'cohere' | 'jina';
type ResolveHost = (hostname: string) => Promise<readonly { address: string }[]>;
export function isLoopbackEndpoint(url: URL): boolean;
export function normalizeEmbeddingEndpoint(provider: NativeProvider | 'openai-compat', endpoint?: string): string;
export function pinEmbeddingEndpoint(endpoint: string, resolve?: ResolveHost): Promise<string>;

// embedding-http.ts
type Key = string | undefined | null;
export type EmbeddingTransport = (url: string, body: Readonly<Record<string, unknown>>, key: Key, signal: AbortSignal) => Promise<unknown>;
export interface ProviderOptions {
  readonly space: Space;
  readonly endpoint?: string;
  readonly apiKey?: Key | (() => Key | Promise<Key>);
  readonly transport?: EmbeddingTransport;
}
export interface NativeOptions extends ProviderOptions {
  readonly rerankModel?: string;
}
export class EmbeddingHttpError extends Error {
  readonly status: number;
  readonly retryAfterMs?: number;
  constructor(status: number, retryAfterMs?: number);
}
interface Protocol {
  provider: NativeProvider | 'openai-compat';
  path: '' | '/v1/embeddings' | '/v2/embed';
  format: 'indexed' | 'cohere';
  body: (model: string, input: string[], type: Call['inputType'], dim: number) => Record<string, unknown>;
}
interface NativeProtocol extends Protocol {
  provider: NativeProvider;
  rerankPath: '/v1/rerank' | '/v2/rerank';
  top: 'top_n' | 'top_k';
  results: 'data' | 'results';
}
export type NativeAdapter = IEmbeddingProvider & IReranker & { readonly canRerank: boolean };
export function createHttpEmbedder(options: ProviderOptions, protocol: Protocol): IEmbeddingProvider;
export function createNativeAdapter(options: NativeOptions, protocol: NativeProtocol): NativeAdapter;

// provider-response.ts
export function decodeEmbeddings(body: unknown, count: number, dim: number, format: 'indexed' | 'cohere'): Float32Array[];
export function decodeRanking(body: unknown, field: 'data' | 'results', candidates: Parameters<IReranker['rerank']>[1], topK: number): { id: string; score: number }[];

// openai-compatible.ts, voyage.ts, cohere.ts, jina.ts respectively
export function createOpenAICompatibleProvider(options: ProviderOptions & { readonly endpoint: string }): IEmbeddingProvider;
export function createVoyageProvider(options: NativeOptions): NativeAdapter;
export function createCohereProvider(options: NativeOptions): NativeAdapter;
export function createJinaProvider(options: NativeOptions): NativeAdapter;
```

## Decisions

- Normalize before binding consent or selecting the key slot. The compatible result is the full URL including a single `/v1/embeddings`. Native results are fixed origins. Bind the passed space and endpoint together in the authorized host. The adapter copies and freezes the space. It has no secret store or consent state.
- Only call `isLoopbackEndpoint` on a parsed, normalized endpoint. It identifies local syntax. Each production POST validates all DNS results and opens a fresh socket to the first permitted literal, retaining Host and TLS identity. This avoids a second lookup and connection reuse. A DNS failure or mixed unsafe answer fails closed. Injected transports are trusted test substitutes and bypass socket setup.
- One monotonic deadline covers all batches including asynchronous key resolution. Query and rerank calls cap at 5 seconds, documents at 30 seconds. The router should pass its earlier remote cutoff with fallback time already reserved. Disposal aborts active work including rerank, whose existing signature accepts a deadline only. Missing rerank model yields `canRerank: false`.
- Conservative, adjustable batch limits are 96 inputs and 80,000 UTF-8 bytes, reduced for high dimensions to fit an 8 MiB response. The JSON request cap is 512 KiB. Per-model tokenization stays with the vendor. Oversized individual inputs fail without splitting a document across vectors. There is no POST retry. HTTP errors expose status and optional Retry-After capped at five minutes.

## Official API references checked

- [Voyage embeddings](https://docs.voyageai.com/reference/embeddings-api) use input_type query or document and indexed data entries. Only documented variable-width models receive output_dimension. [Voyage rerank](https://docs.voyageai.com/reference/reranker-api) uses top_k with index and relevance_score under data.
- [Cohere Embed v2](https://docs.cohere.com/v2/reference/embed) uses texts, search_query or search_document and embedding_types containing float. Ordered embeddings.float vectors correspond to the input positions. Embed v4.0 receives output_dimension. [Cohere Rerank v2](https://docs.cohere.com/v2/reference/rerank) uses top_n and results containing index and relevance_score.
- [Jina API](https://api.jina.ai/docs) and its [OpenAPI schemas](https://api.jina.ai/openapi.json) document indexed data entries and retrieval.query or retrieval.passage with dimensions for v3, v4 and v5 embedding models. V2 omits those fields. Rerank uses top_n and results containing index and relevance_score.
- [OpenAI](https://developers.openai.com/api/reference/resources/embeddings/methods/create) and [Mistral](https://docs.mistral.ai/api/endpoint/embeddings) document model and input with indexed data entries. [Ollama](https://docs.ollama.com/api/openai-compatibility) and [LM Studio](https://lmstudio.ai/docs/developer/openai-compat) expose the compatible endpoint. Fixtures exercise the common fields only.

## Checks

- Ran `npx prettier --write` and `npx eslint` on the 14 files above. Final lint exited cleanly.
- `ptah_get_diagnostics` on the same files returned zero errors and warnings after a retry for a pending compiler check.
- `npx jest --config libs/backend/memory-curator/jest.config.ts --runInBand --coverage=false --runTestsByPath` with the seven listed specs passed 95 tests in seven suites. Fake transports, injected DNS answers and loopback HTTP only.
- `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.spec.json` and `npx tsc --noEmit --project libs/backend/memory-curator/tsconfig.lib.json` both exited 0.

## Deviations and limits

No scope changes. The report and the listed provider files are the entire write set. Consent persistence, slot selection, router fallback and registration remain with their assigned batches. Live TLS and vendor accounts were not exercised. The dependency graph was still indexing at preflight. These were new modules in an empty provider directory.
