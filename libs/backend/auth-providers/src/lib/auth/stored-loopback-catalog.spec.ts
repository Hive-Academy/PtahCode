import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import { createStoredLoopbackCatalog } from './stored-loopback-catalog';

async function serve(handler: RequestListener) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject).listen(0, '127.0.0.1', resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Missing test port');
  return {
    origin: 'http://127.0.0.1:' + addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

describe('live stored loopback model catalog', () => {
  it('reads a protected catalog with the stored key, bypassing environment proxies', async () => {
    const secret = randomUUID();
    let proxyRequests = 0;
    const proxy = await serve((_, res) => {
      proxyRequests++;
      res.writeHead(403).end();
    });
    const server = await serve((req, res) => {
      if (req.url !== '/v1/models') {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== 'Bearer ' + secret) {
        res.writeHead(401).end();
        return;
      }
      res.end(
        JSON.stringify({
          data: [
            {
              id: 'loaded',
              loaded_context_length: 8192,
              context_length: 65536,
            },
            { id: 'manual', context_length: 65536, context_window: 32768 },
            {
              id: 'model@q4',
              loaded_context_length: null,
              max_model_len: 4096,
            },
            {
              id: 'other',
              context_length: null,
              max_model_len: 0,
              loaded_context_length: 1.5,
            },
            { id: 'unsloth', loaded: true, context_length: 32768 },
            { id: 'unsupported + id' },
            { id: secret },
          ],
        }),
      );
    });
    const env = { ...process.env };
    try {
      for (const name of [
        'HTTP_PROXY',
        'HTTPS_PROXY',
        'ALL_PROXY',
        'http_proxy',
        'https_proxy',
        'all_proxy',
      ])
        process.env[name] = proxy.origin;
      process.env['NO_PROXY'] = '';
      process.env['no_proxy'] = '';
      const list = (key?: string) =>
        createStoredLoopbackCatalog(async () => key)(
          'studio',
          server.origin,
          () => true,
        );
      expect(await list()).toEqual({ failure: 'missing-key' });
      expect(await list(randomUUID())).toEqual({ failure: 'refused' });
      expect(await list(secret)).toEqual({
        models: [
          { id: 'loaded', contextWindow: 8192 },
          { id: 'manual' },
          { id: 'model@q4', contextWindow: 4096 },
          { id: 'other' },
          { id: 'unsloth', contextWindow: 32768 },
        ],
        skippedIds: true,
      });
      expect(proxyRequests).toBe(0);
    } finally {
      for (const name of [
        'HTTP_PROXY',
        'HTTPS_PROXY',
        'ALL_PROXY',
        'http_proxy',
        'https_proxy',
        'all_proxy',
        'NO_PROXY',
        'no_proxy',
      ]) {
        if (env[name] === undefined) delete process.env[name];
        else process.env[name] = env[name];
      }
      await Promise.all([server.close(), proxy.close()]);
    }
  });

  it('never contacts a redirect target or a source replaced during key lookup', async () => {
    let destinations = 0;
    let localRequests = 0;
    const destination = await serve((_, res) => {
      destinations++;
      res.end();
    });
    const server = await serve((_, res) => {
      localRequests++;
      res.writeHead(307, { Location: destination.origin + '/v1/models' }).end();
    });
    try {
      const secret = randomUUID();
      expect(
        await createStoredLoopbackCatalog(async () => secret)(
          'studio',
          server.origin,
          () => true,
        ),
      ).toEqual({ failure: 'unavailable' });
      let current = true;
      const list = createStoredLoopbackCatalog(async () => {
        setImmediate(() => {
          current = false;
        });
        return secret;
      });
      expect(await list('studio', server.origin, () => current)).toEqual({
        failure: 'stale',
      });
      expect(localRequests).toBe(1);
      expect(destinations).toBe(0);
    } finally {
      await Promise.all([server.close(), destination.close()]);
    }
  });

  it('discards a response if the connection changed during the request', async () => {
    let current = true;
    const server = await serve((_, res) => {
      current = false;
      res.end(JSON.stringify({ data: [{ id: 'stale' }] }));
    });
    try {
      const list = createStoredLoopbackCatalog(async () => undefined);
      expect(await list('studio', server.origin, () => current)).toEqual({
        failure: 'stale',
      });
    } finally {
      await server.close();
    }
  });

  it('uses one eight-second deadline for a pending key lookup and a partially read body', async () => {
    let requests = 0;
    let completeLookup: (value: string) => void = () => {
      throw Error('No pending lookup');
    };
    const lookup = new Promise<string>((resolve) => {
      completeLookup = resolve;
    });
    const lookupDeadline = new AbortController();
    const bodyDeadline = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValueOnce(lookupDeadline.signal)
      .mockReturnValueOnce(bodyDeadline.signal);
    const server = await serve((_, res) => {
      requests++;
      res.writeHead(200);
      res.write('{"data":[');
      setImmediate(() => bodyDeadline.abort());
    });
    try {
      const pending = createStoredLoopbackCatalog(() => lookup)(
        'studio',
        server.origin,
        () => true,
      );
      lookupDeadline.abort();
      expect(await pending).toEqual({ failure: 'unavailable' });
      completeLookup(randomUUID());
      expect(
        await createStoredLoopbackCatalog(async () => undefined)(
          'studio',
          server.origin,
          () => true,
        ),
      ).toEqual({ failure: 'unavailable' });
      expect(timeout.mock.calls).toEqual([[8000], [8000]]);
      expect(requests).toBe(1);
    } finally {
      timeout.mockRestore();
      await server.close();
    }
  });

  it.each([
    'https://example.invalid',
    'http://127.1',
    'http://localhost',
    'http://127.0.0.1/path',
  ])('refuses an unpinned origin before key lookup', async (origin) => {
    const read = jest.fn(async () => undefined);
    expect(
      await createStoredLoopbackCatalog(read)('studio', origin, () => true),
    ).toHaveProperty('failure');
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    ['{"data":[]}', 'empty'],
    ['invalid', 'unavailable'],
    [' '.repeat(1024 * 1024 + 1), 'unavailable'],
  ])('bounds and validates the catalog response', async (body, failure) => {
    const server = await serve((_, res) => res.end(body));
    try {
      expect(
        await createStoredLoopbackCatalog(async () => undefined)(
          'studio',
          server.origin,
          () => true,
        ),
      ).toEqual({ failure });
    } finally {
      await server.close();
    }
  });
});
