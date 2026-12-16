/**
 * Embedder worker entry — a single bundled `embedder-worker.mjs` driven by TWO
 * runtimes:
 *   - Electron `utilityProcess` (its own OS process, so a native ONNX `abort()`
 *     kills only the child; the main process gets an `exit` event and respawns).
 *     Bundled by ptah-electron's `build-embedder-worker` esbuild target.
 *   - Plain Node `worker_threads` in the headless CLI, which has no Electron
 *     `utilityProcess`. Bundled by ptah-cli's `build-embedder-worker` target.
 *
 * Runs `@huggingface/transformers` to embed text and cross-encode
 * (query, candidate) pairs for reranking, keeping the heavy ONNX runtime off
 * the host thread.
 *
 * Transport is auto-detected at startup: if `process.parentPort` exists (the
 * Electron utilityProcess global, whose 'message' events wrap the payload as
 * `{ data }`) we use it; otherwise we fall back to `node:worker_threads`
 * `parentPort` (raw payload). No `electron` import — the utilityProcess global
 * is provided by the runtime, keeping this file importable by the
 * (electron-free) backend lib bundle. Config (`modelCacheDir`) arrives via the
 * `init` message in BOTH transports, never via `workerData`.
 *
 * Protocol (matches `embedder-worker-protocol.ts`):
 *   request:  { type: 'init', modelCacheDir }
 *           | { id, type: 'embed',    texts: string[] }
 *           | { id, type: 'dispose' }
 *           | { id, type: 'rerank',   query, candidates: [{id,text}], topK }
 *           | { id, type: 'warmup' }
 *   response: { id, ok: true,  vectors: number[][] }
 *           | { id, ok: true,  ranked: [{id, score}] }
 *           | { id, ok: false, error: string }
 *   stream:   { type: 'pipeline-progress', info }
 */
import { parentPort as workerThreadsParentPort } from 'node:worker_threads';
import {
  LOCAL_INFERENCE,
  type EmbedderWorkerInbound,
  type PipelineProgressInfo,
} from './embedder-worker-protocol';
import { embedInBatches, type FeatureExtractor } from './embed-batches';

/**
 * Electron utilityProcess `process.parentPort` (a `MessagePortMain`): its
 * 'message' events wrap the payload as `{ data }`. Typed structurally so this
 * file needs no `electron` import.
 */
interface ElectronParentPortLike {
  on(event: 'message', cb: (e: { data: unknown }) => void): void;
  postMessage(msg: unknown): void;
}

const electronParentPort = (
  process as unknown as { parentPort?: ElectronParentPortLike }
).parentPort;

/**
 * Transport shim normalizing the two runtimes into a single `post(msg)` +
 * `subscribe(handler)` pair. Everything below (embed/rerank/warmup/dispose
 * dispatch and throttled `pipeline-progress` emission) is transport-agnostic.
 *
 * Electron delivers messages wrapped as `{ data }`; `node:worker_threads`
 * delivers the raw payload — the crux the two branches normalize.
 */
type PostFn = (msg: unknown) => void;
type MessageHandler = (msg: EmbedderWorkerInbound) => void;

let post: PostFn;
let subscribe: (handler: MessageHandler) => void;

if (electronParentPort) {
  const electronPort = electronParentPort;
  post = (msg) => electronPort.postMessage(msg);
  subscribe = (handler) =>
    electronPort.on('message', (e) => handler(e.data as EmbedderWorkerInbound));
} else if (workerThreadsParentPort) {
  const threadPort = workerThreadsParentPort;
  post = (msg) => threadPort.postMessage(msg);
  subscribe = (handler) =>
    threadPort.on('message', (payload: unknown) =>
      handler(payload as EmbedderWorkerInbound),
    );
} else {
  throw new Error(
    'embedder-worker.ts must be run as a worker (no Electron parentPort and no worker_threads parentPort)',
  );
}

/**
 * Writable model-cache directory injected by the main process via the `init`
 * message. Required when packaged: `@huggingface/transformers` defaults to
 * `<pkg>/.cache`, which lives inside `app.asar` (a file) and fails with
 * `ENOTDIR`. When absent (tests / unpackaged dev) the library default is used.
 */
let modelCacheDir: string | null = null;

interface TransformersEnv {
  cacheDir?: string;
  allowLocalModels?: boolean;
}

let envConfigured = false;

function configureTransformersEnv(env: TransformersEnv | undefined): void {
  if (envConfigured || !env || !modelCacheDir) return;
  env.cacheDir = modelCacheDir;
  env.allowLocalModels = false;
  envConfigured = true;
}

interface CrossEncoder {
  tokenizer(
    queries: string[],
    options: {
      text_pair: string[];
      padding: boolean;
      truncation: boolean;
      max_length: number;
    },
  ): Record<string, unknown>;
  model(inputs: Record<string, unknown>): Promise<{
    logits: { data: ArrayLike<number> };
  }>;
}

const LOAD_INACTIVITY_MS = 120_000;
const LOAD_LIMIT_MS = 600_000;
const PROGRESS_EMIT_THROTTLE_MS = 250;

type Target = keyof typeof LOCAL_INFERENCE;
interface Pipelines {
  embedder: FeatureExtractor;
  reranker: CrossEncoder;
}

function createLoader<T extends Target>(target: T) {
  type Pipeline = Pipelines[T] & { dispose(): Promise<void> };
  const { modelId, dtype } = LOCAL_INFERENCE[target];
  const task =
    target === 'embedder' ? 'feature-extraction' : 'text-classification';
  let cached: Promise<Pipeline> | undefined;
  let cancel: (() => void) | undefined;

  async function load(): Promise<Pipeline> {
    let active = true;
    let lastProgress = -Infinity;
    let inactivity: ReturnType<typeof setTimeout> | undefined;
    let limit: ReturnType<typeof setTimeout> | undefined;
    let resetWatchdog: () => void;
    const timeout = new Promise<never>((_, reject) => {
      cancel = () => reject(new Error(`${target} load cancelled`));
      resetWatchdog = () => {
        clearTimeout(inactivity);
        inactivity = setTimeout(
          () => reject(new Error(`${target} load stalled`)),
          LOAD_INACTIVITY_MS,
        );
      };
      resetWatchdog();
      limit = setTimeout(
        () => reject(new Error(`${target} load timeout`)),
        LOAD_LIMIT_MS,
      );
    });

    function progress(info: PipelineProgressInfo): void {
      if (!active) return;
      resetWatchdog();
      if (info.status === 'progress') {
        const now = Date.now();
        if (now - lastProgress < PROGRESS_EMIT_THROTTLE_MS) return;
        lastProgress = now;
      }
      post({
        type: 'pipeline-progress',
        info: { name: modelId, ...info, target },
      });
    }

    async function initialize(): Promise<Pipeline> {
      progress({ status: 'initiate' });
      const mod = (await import('@huggingface/transformers' as string)) as {
        pipeline: (
          task: string,
          model: string,
          options: Record<string, unknown>,
        ) => Promise<Pipeline>;
        env?: TransformersEnv;
      };
      if (!active) throw new Error('Model load expired');
      configureTransformersEnv(mod.env);
      const pipeline = await mod.pipeline(task, modelId, {
        dtype,
        progress_callback: (info: PipelineProgressInfo) => {
          if (info.status !== 'ready') progress(info);
        },
      });
      // Transformers.js 3 cannot cancel a pending pipeline. A late result
      // belongs to this attempt only and must never replace a retried load.
      if (!active) await pipeline.dispose();
      return pipeline;
    }

    try {
      // Observe initialization through settlement even when the watchdog
      // wins. Late pipeline and disposal failures belong to the old attempt.
      const attempt = initialize().then(
        (pipeline) => ({ pipeline }),
        (error: unknown) => ({ error }),
      );
      const result = await Promise.race([attempt, timeout]);
      if ('error' in result) throw result.error;
      progress({ status: 'ready' });
      return result.pipeline;
    } catch (error) {
      cached = undefined;
      progress({ status: 'failed' });
      throw error;
    } finally {
      active = false;
      cancel = undefined;
      clearTimeout(inactivity);
      clearTimeout(limit);
    }
  }

  return {
    get: () => (cached ??= load()),
    dispose: async () => {
      const pending = cached;
      if (!pending) return;
      // Let the cancelled load clear its own cache and watchdogs before
      // acknowledging disposal. Its callers still receive the load error.
      cancel?.();
      const pipeline = await pending.catch(() => {
        // degradation-audit: reported - load emitted failed progress for this target.
        return undefined;
      });
      if (cached === pending) cached = undefined;
      await pipeline?.dispose();
    },
  };
}

const embedder = createLoader('embedder');
const reranker = createLoader('reranker');

async function embed(texts: readonly string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  const vectors = await embedInBatches(await embedder.get(), texts);
  if (
    vectors.some(
      (v) =>
        v.length !== LOCAL_INFERENCE.embedder.dim || !v.every(Number.isFinite),
    )
  ) {
    throw new Error('Invalid ModernBERT embedding');
  }
  return vectors;
}

async function rerank(
  query: string,
  candidates: ReadonlyArray<{ id: string; text: string }>,
  topK: number,
): Promise<ReadonlyArray<{ id: string; score: number }>> {
  if (candidates.length === 0 || topK <= 0) return [];
  const classifier = await reranker.get();
  // Transformers.js 3.8.1's classification helper drops text_pair and
  // max_length, then applies softmax to a single logit (always 1).
  const inputs = classifier.tokenizer(
    candidates.map(() => query),
    {
      text_pair: candidates.map((candidate) => candidate.text),
      padding: true,
      truncation: true,
      max_length: LOCAL_INFERENCE.reranker.maxLength,
    },
  );
  const { logits } = await classifier.model(inputs);
  if (logits.data.length !== candidates.length) {
    throw new Error('Unexpected reranker output size');
  }
  const scored = candidates.map(({ id }, i) => {
    const logit = logits.data[i];
    if (!Number.isFinite(logit)) throw new Error('Invalid reranker score');
    return { id, score: 1 / (1 + Math.exp(-logit)) };
  });
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

async function warmup(): Promise<void> {
  await embed(['warmup']);
  try {
    await rerank('warmup', [{ id: 'x', text: 'warmup' }], 1);
  } catch {
    // degradation-audit: optional-capability - keep the embedder ready, retry on rerank.
  }
}

function workerError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error);
  // The wire carries a string. Preserve a network code even when fetch
  // exposes it only on the cause, without forwarding arbitrary cause data.
  for (const source of [error, error instanceof Error && error.cause]) {
    if (
      source &&
      typeof source === 'object' &&
      'code' in source &&
      typeof source.code === 'string' &&
      /^(ENETUNREACH|EHOSTUNREACH|EAI_AGAIN|ENOTFOUND|ECONNRESET|ETIMEDOUT)$/.test(
        source.code,
      )
    ) {
      return `${source.code}: ${message}`;
    }
  }
  return message;
}

async function handleMessage(msg: EmbedderWorkerInbound): Promise<void> {
  if (msg.type === 'init') {
    modelCacheDir = msg.modelCacheDir;
    return;
  }

  try {
    if (msg.type === 'embed') {
      const vectors = await embed(msg.texts ?? []);
      post({ id: msg.id, ok: true, vectors });
      return;
    }

    if (msg.type === 'dispose') {
      await Promise.all([embedder.dispose(), reranker.dispose()]);
      post({ id: msg.id, ok: true, vectors: [] });
      return;
    }

    if (msg.type === 'rerank') {
      const ranked = await rerank(
        msg.query ?? '',
        msg.candidates ?? [],
        msg.topK ?? 10,
      );
      post({ id: msg.id, ok: true, ranked });
      return;
    }

    if (msg.type === 'warmup') {
      await warmup();
      post({ id: msg.id, ok: true, ranked: [] });
      return;
    }

    post({
      id: (msg as { id: number }).id,
      ok: false,
      error: `unknown message type: ${(msg as { type: string }).type}`,
    });
  } catch (err: unknown) {
    post({
      id: msg.id,
      ok: false,
      error: workerError(err),
    });
  }
}

subscribe((msg) => {
  void handleMessage(msg);
});
