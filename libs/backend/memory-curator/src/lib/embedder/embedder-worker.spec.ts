import { MAX_EMBEDDER_THREADS } from './inference-budget';
import type {
  EmbedderWorkerInbound,
  EmbedderWorkerOutbound,
  PipelineProgressInfo,
} from './embedder-worker-protocol';

const extract = () =>
  Object.assign(async () => ({ data: new Float32Array(768), dims: [1, 768] }), {
    dispose: jest.fn(async () => undefined),
  });

const query = {
  id: 1,
  type: 'embed',
  interactive: true,
  texts: ['query'],
} as const;
const rank = {
  id: 5,
  type: 'rerank',
  query: 'q',
  candidates: [{ id: 'a', text: 'one' }],
  topK: 1,
} as const;

function barrier() {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

async function startWorker() {
  const setPriority = jest.fn();
  jest.doMock('node:os', () => ({
    constants: { priority: { PRIORITY_BELOW_NORMAL: 10 } },
    setPriority,
  }));
  const posted: EmbedderWorkerOutbound[] = [];
  let send!: (message: EmbedderWorkerInbound) => void;
  const pipeline = jest.fn();
  jest.doMock('node:worker_threads', () => ({
    parentPort: {
      on: (_event: string, handler: typeof send) => {
        send = handler;
      },
      postMessage: (message: EmbedderWorkerOutbound) => posted.push(message),
    },
  }));
  jest.doMock('@huggingface/transformers', () => ({ pipeline }));
  await import('./embedder-worker');
  return { posted, send, pipeline, setPriority };
}

describe('embedder worker load attempts', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
  });

  it('sets priority before loading both bounded sessions even if renicing fails', async () => {
    const { send, posted, pipeline, setPriority } = await startWorker();
    setPriority.mockImplementation(() => {
      throw new Error('denied');
    });
    pipeline.mockResolvedValueOnce(extract()).mockResolvedValueOnce({
      tokenizer: jest.fn(),
      model: jest.fn().mockRejectedValue(new Error('optional failure')),
    });
    send({
      type: 'init',
      modelCacheDir: null,
      intraOpThreads: 3,
      lowerProcessPriority: true,
    });
    send({ id: 1, type: 'warmup' });
    await jest.advanceTimersByTimeAsync(0);
    expect(setPriority).toHaveBeenCalledWith(10);
    expect(setPriority.mock.invocationCallOrder[0]).toBeLessThan(
      pipeline.mock.invocationCallOrder[0],
    );
    expect(pipeline).toHaveBeenCalledTimes(2);
    for (const [, , options] of pipeline.mock.calls) {
      expect(options.session_options).toEqual({
        intraOpNumThreads: 3,
        interOpNumThreads: 1,
        extra: { session: { intra_op: { allow_spinning: '0' } } },
      });
    }
    expect(posted).toContainEqual({ id: 1, ok: true, ranked: [] });
    send({ ...query, id: 2 });
    await jest.advanceTimersByTimeAsync(0);
    expect(posted).toContainEqual(expect.objectContaining({ id: 2, ok: true }));
  });

  it.each([undefined, 0, -1, 2.5, NaN])(
    'uses one thread without valid init (%s)',
    async (intraOpThreads) => {
      const { send, pipeline, setPriority } = await startWorker();
      pipeline.mockResolvedValue(extract());
      if (intraOpThreads !== undefined) {
        send({
          type: 'init',
          modelCacheDir: null,
          intraOpThreads,
          lowerProcessPriority: false,
        });
      }
      send(query);
      await jest.advanceTimersByTimeAsync(0);
      expect(pipeline.mock.calls[0][2].session_options.intraOpNumThreads).toBe(1);
      expect(setPriority).not.toHaveBeenCalled();
    },
  );

  it('caps a thread count above the budget maximum instead of dropping to one', async () => {
    const { send, pipeline } = await startWorker();
    pipeline.mockResolvedValue(extract());
    send({
      type: 'init',
      modelCacheDir: null,
      intraOpThreads: MAX_EMBEDDER_THREADS + 4,
      lowerProcessPriority: false,
    });
    send(query);
    await jest.advanceTimersByTimeAsync(0);
    expect(pipeline.mock.calls[0][2].session_options.intraOpNumThreads).toBe(MAX_EMBEDDER_THREADS);
  });

  it('serializes both models and interleaves interactive calls between intact batches', async () => {
    const { send, posted, pipeline } = await startWorker();
    const { gate, release } = barrier();
    const order: string[] = [];
    const run = jest.fn(async (batch: string[]) => {
      order.push(batch[0]);
      if (batch[0] === '0') await gate;
      return { data: new Float32Array(768 * batch.length).fill(+batch[0] || 0) };
    });
    pipeline.mockResolvedValueOnce(run).mockResolvedValueOnce({
      tokenizer: jest.fn(),
      model: async () => {
        order.push('rank');
        return { logits: { data: [1] } };
      },
    });
    const texts = Array.from({ length: 33 }, (_, i) => String(i));
    send({ ...query, id: 2, texts, interactive: false });
    await jest.advanceTimersByTimeAsync(0);
    send({ ...query, id: 3, texts: ['doc'], interactive: false });
    send(query);
    send(rank);
    await jest.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['0']);
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(order).toEqual(['0', 'query', 'rank', 'doc', '32']);
    expect(run).toHaveBeenNthCalledWith(1, texts.slice(0, 32), {
      pooling: 'cls',
      normalize: true,
    });
    const response = posted.find((msg) => 'id' in msg && msg.id === 2);
    if (!response || !('vectors' in response)) throw new Error('no vectors');
    expect(response.vectors.map((row) => row[0])).toEqual([
      ...Array(32).fill(0),
      32,
    ]);
  });

  it('cancels queued work and a load before releasing the running pipeline', async () => {
    const { send, posted, pipeline } = await startWorker();
    const { gate, release } = barrier();
    const run = Object.assign(
      jest.fn(async () => {
        await gate;
        return { data: new Float32Array(768 * 32) };
      }),
      { dispose: jest.fn() },
    );
    pipeline
      .mockResolvedValueOnce(run)
      .mockReturnValueOnce(new Promise(() => undefined));
    send({ ...query, texts: Array(33).fill('doc'), interactive: false });
    await jest.advanceTimersByTimeAsync(0);
    send({ ...query, id: 2 });
    send(rank);
    await jest.advanceTimersByTimeAsync(0);
    send({ type: 'dispose', id: 3 });
    await jest.advanceTimersByTimeAsync(0);
    for (const id of [2, rank.id]) {
      expect(posted).toContainEqual(
        expect.objectContaining({
          id,
          ok: false,
          error: expect.stringMatching(/cancelled/),
        }),
      );
    }
    expect(run.dispose).not.toHaveBeenCalled();
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.dispose).toHaveBeenCalledTimes(1);
    expect(posted).toContainEqual({ id: 3, ok: true, vectors: [] });
    expect(posted).toContainEqual(expect.objectContaining({ id: 1, ok: false }));
  });

  it('skips expired and cancelled work without releasing a running slot early', async () => {
    const { send, pipeline } = await startWorker();
    const { gate, release } = barrier();
    const run = jest.fn(async () => {
      await gate;
      return { data: new Float32Array(768) };
    });
    pipeline.mockResolvedValue(run);
    send(query);
    await jest.advanceTimersByTimeAsync(0);
    send({ ...query, id: 2, expiresAtMs: Date.now() + 10 });
    send({ ...query, id: 3 });
    send({ ...query, id: 4, texts: ['live'] });
    send({ id: 1, type: 'cancel' });
    send({ id: 3, type: 'cancel' });
    await jest.advanceTimersByTimeAsync(20);
    expect(run).toHaveBeenCalledTimes(1);
    release();
    await jest.advanceTimersByTimeAsync(0);
    expect(run).toHaveBeenCalledTimes(2);
    expect(run).toHaveBeenLastCalledWith(['live'], expect.anything());
  });

  it.each(['stalled', 'cancelled'])(
    'reports a %s load once and observes late rejection after retry',
    async (reason) => {
      const { posted, send, pipeline } = await startWorker();
      let reject!: (error: Error) => void;
      const first = new Promise<never>((_, fail) => {
        reject = fail;
      });
      pipeline.mockReturnValueOnce(first).mockResolvedValueOnce(extract());
      send({ id: 1, interactive: false, type: 'embed', texts: ['first'] });
      await jest.advanceTimersByTimeAsync(0);
      expect(pipeline).toHaveBeenCalledTimes(1);
      if (reason === 'cancelled') send({ id: 2, type: 'dispose' });
      await jest.advanceTimersByTimeAsync(reason === 'stalled' ? 120_000 : 0);
      expect(posted).toContainEqual({
        id: 1,
        ok: false,
        error: `embedder load ${reason}`,
      });
      expect(posted).toContainEqual({
        type: 'pipeline-progress',
        info: expect.objectContaining({ target: 'embedder', status: 'failed' }),
      });
      send({ id: 3, interactive: false, type: 'embed', texts: ['retry'] });
      await jest.advanceTimersByTimeAsync(0);
      expect(posted).toContainEqual(
        expect.objectContaining({ id: 3, ok: true }),
      );
      const count = posted.length;
      reject(new Error('late network failure'));
      await jest.advanceTimersByTimeAsync(0);
      expect(posted).toHaveLength(count);
      expect(jest.getTimerCount()).toBe(0);
    },
  );

  it('caps active downloads and disposes late results without announcing readiness', async () => {
    const { posted, send, pipeline } = await startWorker();
    const late = extract();
    let finish!: (value: typeof late) => void;
    let progress!: (info: PipelineProgressInfo) => void;
    pipeline.mockImplementationOnce(
      (
        _task: string,
        _model: string,
        options: { progress_callback: typeof progress },
      ) => {
        progress = options.progress_callback;
        return new Promise<typeof late>((resolve) => {
          finish = resolve;
        });
      },
    );
    send({ id: 1, type: 'warmup' });
    for (let i = 1; i <= 5; i++) {
      await jest.advanceTimersByTimeAsync(100_000);
      progress({ status: 'progress', progress: i });
    }
    await jest.advanceTimersByTimeAsync(100_000);
    expect(posted).toContainEqual({
      id: 1,
      ok: false,
      error: 'embedder load timeout',
    });
    const count = posted.length;
    progress({ status: 'progress', progress: 100 });
    finish(late);
    await jest.advanceTimersByTimeAsync(0);
    expect(late.dispose).toHaveBeenCalledTimes(1);
    expect(posted).toHaveLength(count);
    expect(jest.getTimerCount()).toBe(0);
  });

  it('preserves the network cause code in the warmup error', async () => {
    const { posted, send, pipeline } = await startWorker();
    pipeline.mockRejectedValueOnce(
      new Error('fetch failed', { cause: { code: 'ENOTFOUND' } }),
    );
    send({ id: 1, type: 'warmup' });
    await jest.advanceTimersByTimeAsync(0);
    expect(posted).toContainEqual({
      id: 1,
      ok: false,
      error: 'ENOTFOUND: fetch failed',
    });
  });

  it('answers warmup while the optional reranker is stalled', async () => {
    const { posted, send, pipeline } = await startWorker();
    pipeline
      .mockResolvedValueOnce(extract())
      .mockReturnValueOnce(new Promise(() => undefined));
    send({ id: 1, type: 'warmup' });
    await jest.advanceTimersByTimeAsync(0);
    expect(posted).toContainEqual({ id: 1, ok: true, ranked: [] });
    send({ ...query, id: 3 });
    await jest.advanceTimersByTimeAsync(0);
    expect(posted).toContainEqual(expect.objectContaining({ id: 3, ok: true }));
    send({ id: 2, type: 'dispose' });
    await jest.advanceTimersByTimeAsync(0);
  });
  it('terminates reranker progress even when warmup succeeds', async () => {
    const { posted, send, pipeline } = await startWorker();
    pipeline
      .mockResolvedValueOnce(extract())
      .mockRejectedValueOnce(new Error('offline'));
    send({ id: 1, type: 'warmup' });
    await jest.advanceTimersByTimeAsync(0);
    expect(posted).toContainEqual({
      type: 'pipeline-progress',
      info: expect.objectContaining({ target: 'reranker', status: 'failed' }),
    });
    expect(posted).toContainEqual({ id: 1, ok: true, ranked: [] });
  });
});
