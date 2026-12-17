import type {
  EmbedderWorkerInbound,
  EmbedderWorkerOutbound,
  PipelineProgressInfo,
} from './embedder-worker-protocol';

const extract = () =>
  Object.assign(async () => ({ data: new Float32Array(768), dims: [1, 768] }), {
    dispose: jest.fn(async () => undefined),
  });

async function startWorker() {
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
  return { posted, send, pipeline };
}

describe('embedder worker load attempts', () => {
  beforeEach(() => {
    jest.resetModules();
    jest.useFakeTimers();
  });
  afterEach(() => {
    jest.useRealTimers();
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
      send({ id: 1, type: 'embed', texts: ['first'] });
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
      send({ id: 3, type: 'embed', texts: ['retry'] });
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
