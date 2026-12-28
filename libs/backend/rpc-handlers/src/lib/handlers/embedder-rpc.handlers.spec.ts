import 'reflect-metadata';
import type { EmbedderStatusWire as EmbedderSnapshot } from '@ptah-extension/shared';
import { EmbedderRpcHandlers } from './embedder-rpc.handlers';

function makeLogger() {
  return {
    debug: jest.fn(),
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
  };
}

function makeRpcHandler() {
  const registered = new Map<string, (params: unknown) => Promise<unknown>>();
  return {
    registerMethod: jest.fn(
      (name: string, handler: (p: unknown) => Promise<unknown>) => {
        registered.set(name, handler);
      },
    ),
    _call: async (name: string, params: unknown): Promise<unknown> => {
      const h = registered.get(name);
      if (!h) throw new Error(`No handler for ${name}`);
      return h(params);
    },
  };
}

function makeEmbedderStatus(
  initial: Partial<EmbedderSnapshot> & { ready: boolean },
) {
  let snapshot: EmbedderSnapshot = {
    ready: initial.ready,
    downloading: initial.downloading ?? false,
    ...(initial.progress !== undefined ? { progress: initial.progress } : {}),
    ...(initial.error ? { error: initial.error } : {}),
  };
  return {
    getStatus: jest.fn(() => snapshot),
    retry: jest.fn(async () => undefined),
    setSnapshot(next: EmbedderSnapshot) {
      snapshot = next;
    },
  };
}

describe('EmbedderRpcHandlers', () => {
  let logger: ReturnType<typeof makeLogger>;
  let rpcHandler: ReturnType<typeof makeRpcHandler>;
  let embedderStatus: ReturnType<typeof makeEmbedderStatus>;

  beforeEach(() => {
    logger = makeLogger();
    rpcHandler = makeRpcHandler();
    embedderStatus = makeEmbedderStatus({ ready: true });
  });

  it('embedder:status returns the snapshot mapped to wire shape', async () => {
    embedderStatus.setSnapshot({
      ready: false,
      downloading: true,
      progress: 0.5,
    } as EmbedderSnapshot);
    const handler = new EmbedderRpcHandlers(
      logger as never,
      rpcHandler as never,
      embedderStatus as never,
    );
    handler.register();
    const result = (await rpcHandler._call('embedder:status', {})) as {
      status: { ready: boolean; downloading: boolean; progress?: number };
    };
    expect(result.status.ready).toBe(false);
    expect(result.status.downloading).toBe(true);
    expect(result.status.progress).toBe(0.5);
  });

  it('embedder:retry calls retry and reports ok:true when ready', async () => {
    const handler = new EmbedderRpcHandlers(
      logger as never,
      rpcHandler as never,
      embedderStatus as never,
    );
    handler.register();
    const result = (await rpcHandler._call('embedder:retry', {})) as {
      ok: boolean;
      message: string;
    };
    expect(embedderStatus.retry).toHaveBeenCalledTimes(1);
    expect(result.ok).toBe(true);
    expect(result.message).toContain('ready');
  });

  it('embedder:retry returns ok:false with sanitised message when retry throws', async () => {
    embedderStatus.retry.mockRejectedValueOnce(
      new Error(
        'Failed to fetch model from C:\\Users\\jane\\.cache\\huggingface',
      ),
    );
    embedderStatus.setSnapshot({
      ready: false,
      downloading: false,
      error: { message: 'fetch failed' },
    } as EmbedderSnapshot);
    const handler = new EmbedderRpcHandlers(
      logger as never,
      rpcHandler as never,
      embedderStatus as never,
    );
    handler.register();
    const result = (await rpcHandler._call('embedder:retry', {})) as {
      ok: boolean;
      message: string;
    };
    expect(result.ok).toBe(false);
    expect(result.message).toBe('The retry failed.');
    expect(result.message).not.toContain('jane');
  });

  describe('public projection', () => {
    beforeEach(() => {
      new EmbedderRpcHandlers(
        logger as never,
        rpcHandler as never,
        embedderStatus as never,
      ).register();
    });

    it('returns cold state and handles an unavailable source', async () => {
      const cold = { ready: false, downloading: false };
      embedderStatus.setSnapshot(cold);
      expect(await rpcHandler._call('embedder:status', {})).toEqual({
        status: cold,
      });
      embedderStatus.getStatus.mockImplementation(() => {
        throw new Error('private');
      });
      expect(await rpcHandler._call('embedder:status', {})).toEqual({
        status: { ...cold, error: { message: 'Model status is unavailable.' } },
      });
      expect(await rpcHandler._call('embedder:retry', {})).toMatchObject({
        ok: false,
      });
    });

    const push = {
      ready: true,
      downloading: true,
      downloadTarget: 'reranker',
      progress: 0.4,
      reembed: {
        jobId: 'job-1',
        generation: 2,
        sequence: 4,
        stage: 'waiting',
        reasonCode: 'busy',
        memory: { done: 1, total: 2 },
        code: { done: 0, total: 4 },
      },
    } as const;

    it('matches the push fields without nested source details', async () => {
      const raw = {
        ...push,
        endpoint: 'private',
        reembed: {
          ...push.reembed,
          root: 'private',
          memory: { ...push.reembed.memory, text: 'private' },
        },
      };
      embedderStatus.setSnapshot(raw);
      expect(await rpcHandler._call('embedder:status', {})).toStrictEqual({
        status: push,
      });
    });

    it('does not claim local readiness when only a job resumed', async () => {
      embedderStatus.setSnapshot({
        ...push,
        reembed: { ...push.reembed, stage: 'failed' },
      });
      embedderStatus.retry.mockImplementationOnce(async () => {
        embedderStatus.setSnapshot({ ...push, ready: false });
      });
      expect(await rpcHandler._call('embedder:retry', {})).toMatchObject({
        ok: false,
        status: { ready: false, reembed: push.reembed },
      });
    });

    it('excludes raw error messages and unknown codes from both responses', async () => {
      embedderStatus.setSnapshot({
        ready: false,
        downloading: false,
        error: { message: 'https://private', code: 'private' },
      });
      embedderStatus.retry.mockRejectedValueOnce(new Error('private'));
      for (const name of ['embedder:status', 'embedder:retry']) {
        expect(JSON.stringify(await rpcHandler._call(name, {}))).not.toContain(
          'private',
        );
      }
    });
  });

  it('registers all settings and status methods', () => {
    new EmbedderRpcHandlers(
      logger as never,
      rpcHandler as never,
      embedderStatus as never,
    ).register();
    for (const method of [
      'embedder:settings',
      'embedder:configure',
      'embedder:key',
    ]) {
      expect(EmbedderRpcHandlers.METHODS).toContain(method);
      expect(rpcHandler.registerMethod).toHaveBeenCalledWith(
        method,
        expect.any(Function),
      );
    }
    expect(EmbedderRpcHandlers.METHODS).toContain('embedder:status');
    expect(EmbedderRpcHandlers.METHODS).toContain('embedder:retry');
  });
});
