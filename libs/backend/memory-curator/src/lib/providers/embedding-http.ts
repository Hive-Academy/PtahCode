import { request as httpRequest, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type {
  Call,
  IEmbeddingProvider,
  IReranker,
  Space,
} from '@ptah-extension/persistence-sqlite';
import { remainingMs } from '../search-deadline';
import {
  isLoopbackEndpoint,
  normalizeEmbeddingEndpoint,
  pinEmbeddingEndpoint,
  type NativeProvider,
} from './embedding-endpoint';
import { decodeEmbeddings, decodeRanking } from './provider-response';

const MAX_RESPONSE = 8 * 1024 * 1024;
const MAX_REQUEST = 512 * 1024;
type Key = string | undefined | null;
export type EmbeddingTransport = (
  url: string,
  body: Readonly<Record<string, unknown>>,
  key: Key,
  signal: AbortSignal,
) => Promise<unknown>;
export interface ProviderOptions {
  readonly space: Space;
  readonly endpoint?: string;
  readonly apiKey?: Key | (() => Key | Promise<Key>);
  readonly transport?: EmbeddingTransport;
  /** Check persistent consent again after asynchronous DNS resolution. */
  readonly beforeDispatch?: () => void;
}
export interface NativeOptions extends ProviderOptions {
  readonly rerankModel?: string;
}

export class EmbeddingHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super('Embedding HTTP ' + status);
  }
}

function retryDelay(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const delay = /^\d+$/.test(value)
    ? Number(value) * 1000
    : Date.parse(value) - Date.now();
  return Number.isFinite(delay)
    ? Math.min(300_000, Math.max(0, delay))
    : undefined;
}

async function readResponse(response: IncomingMessage): Promise<unknown> {
  const status = response.statusCode ?? 0;
  if (status < 200 || status >= 300) {
    response.destroy();
    throw new EmbeddingHttpError(
      status,
      retryDelay(response.headers['retry-after']),
    );
  }
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of response) {
    size += chunk.length;
    if (size > MAX_RESPONSE) throw new Error('Oversized embedding response');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, size).toString('utf8'));
}

// A one-shot socket to the validated literal prevents agent reuse or a second DNS lookup.
// Preserve the authorized host for HTTP routing and TLS certificate verification.
const postJson = async (
  endpoint: string,
  body: Readonly<Record<string, unknown>>,
  key: Key,
  signal: AbortSignal,
  beforeDispatch?: () => void,
) => {
  const url = new URL(endpoint);
  const data = Buffer.from(JSON.stringify(body));
  if (data.length > MAX_REQUEST) throw new Error('Oversized embedding request');
  const addresses = await pinEmbeddingEndpoint(endpoint);
  for (const hostname of addresses) {
    signal.throwIfAborted();
    beforeDispatch?.();
    const request = url.protocol === 'https:' ? httpsRequest : httpRequest;
    try {
      return await new Promise<unknown>((resolve, reject) => {
        const req = request(
          {
            method: 'POST',
            hostname,
            port: url.port || undefined,
            path: url.pathname,
            agent: false,
            rejectUnauthorized: true,
            signal,
            servername:
              url.hostname === hostname || url.hostname.startsWith('[')
                ? ''
                : url.hostname,
            headers: {
              Host: url.host,
              'Content-Type': 'application/json',
              'Content-Length': data.length,
              ...(key ? { Authorization: 'Bearer ' + key } : {}),
            },
          },
          (response) => resolve(readResponse(response)),
        );
        req.on('error', reject);
        req.end(data);
      });
    } catch (error) {
      // Only failures before TCP connection are safe to retry. Never replay a POST.
      const { syscall, code } = error as NodeJS.ErrnoException;
      if (
        (syscall !== 'connect' &&
          !(syscall === 'socket' && code === 'EAFNOSUPPORT')) ||
        ![
          'ECONNREFUSED',
          'ENETUNREACH',
          'EHOSTUNREACH',
          'EADDRNOTAVAIL',
          'EAFNOSUPPORT',
        ].includes(code ?? '')
      )
        throw error;
    }
  }
  throw new Error('Embedding connection failed');
};

interface Protocol {
  provider: NativeProvider | 'openai-compat';
  path: '' | '/v1/embeddings' | '/v2/embed';
  format: 'indexed' | 'cohere';
  body: (
    model: string,
    input: string[],
    type: Call['inputType'],
    dim: number,
  ) => Record<string, unknown>;
}
interface NativeProtocol extends Protocol {
  provider: NativeProvider;
  rerankPath: '/v1/rerank' | '/v2/rerank';
  top: 'top_n' | 'top_k';
  results: 'data' | 'results';
}

export function embeddable(text: string) {
  return (
    typeof text === 'string' &&
    text.length > 0 &&
    text.length <= 80_000 &&
    Buffer.byteLength(text) <= 80_000
  );
}

// Materialize the complete plan before the first paid request.
export function embeddingBatches<T>(
  items: readonly T[],
  dim: number,
  input: (item: T) => string,
) {
  const plan: T[][] = [];
  // Cohere caps each call at 96. Leave room for JSON framing and 25 bytes per float.
  const limit = Math.min(96, Math.floor(MAX_RESPONSE / (dim * 25 + 256)));
  let batch: T[] = [];
  let bytes = 0;
  for (const item of items) {
    const text = input(item);
    if (!embeddable(text))
      throw new Error(
        typeof text === 'string' && text.length
          ? 'Oversized embedding input'
          : 'Invalid embedding input',
      );
    const length = Buffer.byteLength(text);
    // Stay below the smallest Voyage aggregate token cap even for byte fallback.
    if (batch.length === limit || bytes + length > 80_000) {
      plan.push(batch);
      batch = [];
      bytes = 0;
    }
    batch.push(item);
    bytes += length;
  }
  if (batch.length) plan.push(batch);
  return plan;
}

type Post = (path: string, body: Record<string, unknown>) => Promise<unknown>;

// One cutoff for key resolution, DNS, every batch and response consumption.
// The router supplies the remote cutoff after reserving local fallback time.
async function withDeadline<T>(
  call: Call,
  lifetime: AbortSignal,
  work: (signal: AbortSignal, check: () => void) => Promise<T>,
): Promise<T> {
  const cap = call.inputType === 'query' ? 5000 : 30000;
  const deadline = Math.min(
    call.deadlineMs ?? Infinity,
    performance.now() + cap,
  );
  const timeout = new AbortController();
  const signal = AbortSignal.any([
    lifetime,
    timeout.signal,
    ...(call.signal ? [call.signal] : []),
  ]);
  function check() {
    if (!(remainingMs(deadline) > 0) || timeout.signal.aborted)
      throw new Error('Embedding timeout');
    if (signal.aborted) throw new Error('Embedding aborted');
  }
  check();
  const timer = setTimeout(() => timeout.abort(), remainingMs(deadline));
  let cancel: (() => void) | undefined;
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => reject(new Error('Embedding aborted'));
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const value = await Promise.race([work(signal, check), stopped]);
    check();
    return value;
  } catch (error) {
    check();
    throw error;
  } finally {
    clearTimeout(timer);
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

function createClient(options: ProviderOptions, protocol: Protocol) {
  const { apiKey, transport, beforeDispatch } = options;
  const endpoint = normalizeEmbeddingEndpoint(
    protocol.provider,
    options.endpoint,
  );
  const local = isLoopbackEndpoint(new URL(endpoint));
  const space = Object.freeze({ ...options.space });
  const { dim, modelId } = space;
  if (
    space.providerId !== protocol.provider ||
    !modelId.trim() ||
    modelId.length > 1024 ||
    !Number.isInteger(dim) ||
    dim < 1 ||
    dim > 4096
  )
    throw new Error('Invalid embedding space');
  const lifetime = new AbortController();

  function run<T>(call: Call, work: (post: Post) => Promise<T>): Promise<T> {
    return withDeadline(call, lifetime.signal, async (signal, check) => {
      async function post(path: string, body: Record<string, unknown>) {
        check();
        try {
          const key = typeof apiKey === 'function' ? await apiKey() : apiKey;
          if ((!key && !local) || (key && !/^[!-~]+$/.test(key)))
            throw new Error('Invalid embedding credential');
          check();
          if (transport) {
            beforeDispatch?.();
            return await transport(endpoint + path, body, key, signal);
          }
          return await postJson(
            endpoint + path,
            body,
            key,
            signal,
            beforeDispatch,
          );
        } catch (error) {
          // degradation-audit: reported - never propagate secrets, HTTP parser errors or provider bodies.
          if (error instanceof EmbeddingHttpError) throw error;
        }
        throw new Error('Embedding request failed');
      }
      return work(post);
    });
  }

  const provider: IEmbeddingProvider = {
    space,
    dim,
    modelId,
    async embed(texts, call = { inputType: 'document' }) {
      return run(call, async (post) => {
        const vectors: Float32Array[] = [];
        for (const input of embeddingBatches(texts, dim, (text) => text)) {
          const result = await post(
            protocol.path,
            protocol.body(modelId, input, call.inputType, dim),
          );
          vectors.push(
            ...decodeEmbeddings(result, input.length, dim, protocol.format),
          );
        }
        return vectors;
      });
    },
    async dispose() {
      lifetime.abort();
    },
  };
  return { provider, run };
}

export function createHttpEmbedder(
  options: ProviderOptions,
  protocol: Protocol,
): IEmbeddingProvider {
  return createClient(options, protocol).provider;
}

export type NativeAdapter = IEmbeddingProvider &
  IReranker & { readonly canRerank: boolean };
export function createNativeAdapter(
  options: NativeOptions,
  protocol: NativeProtocol,
): NativeAdapter {
  const { rerankModel } = options;
  const { provider, run } = createClient(options, protocol);
  const reranker: IReranker = {
    async rerank(query, candidates, topK, deadlineMs) {
      if (
        !rerankModel?.trim() ||
        rerankModel.length > 1024 ||
        !query ||
        query.length > 80_000 ||
        !Number.isInteger(topK) ||
        topK < 1 ||
        topK > candidates.length ||
        candidates.length > 24 ||
        candidates.some((c) => !c.id.trim()) ||
        new Set(candidates.map((c) => c.id)).size !== candidates.length
      )
        throw new Error('Invalid rerank request');
      return run({ inputType: 'query', deadlineMs }, async (post) => {
        const result = await post(protocol.rerankPath, {
          model: rerankModel,
          query,
          documents: candidates.map((c) => c.text.slice(0, 512)),
          [protocol.top]: topK,
        });
        return decodeRanking(result, protocol.results, candidates, topK);
      });
    },
  };
  return { ...provider, ...reranker, canRerank: Boolean(rerankModel?.trim()) };
}
