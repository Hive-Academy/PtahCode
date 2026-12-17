import { createServer, type RequestListener } from 'node:http';
import * as endpoints from './embedding-endpoint';
import { once } from 'node:events';
import { EmbeddingHttpError } from './embedding-http';
import { createOpenAICompatibleProvider } from './openai-compatible';
import { createCohereProvider } from './cohere';
import { createJinaProvider } from './jina';
import { createVoyageProvider } from './voyage';

const space = {
  providerId: 'openai-compat',
  modelId: 'fixture',
  dim: 2,
  endpointId: 'test',
  formatRevision: '1',
};

async function loopback(
  handler: RequestListener,
  run: (endpoint: string) => Promise<void>,
) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string')
      throw new Error('No test port');
    await run('http://127.0.0.1:' + address.port);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('embedding JSON transport', () => {
  it.each([undefined, 'fixture'])(
    'posts to pinned loopback with key %s',
    async (apiKey) => {
      let auth: string | undefined;
      let path: string | undefined;
      let data = '';
      await loopback(
        (req, res) => {
          auth = req.headers.authorization;
          path = req.url;
          req.on('data', (chunk) => (data += chunk));
          req.on('end', () =>
            res.end(
              JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] }),
            ),
          );
        },
        async (endpoint) => {
          const client = createOpenAICompatibleProvider({
            space,
            endpoint,
            apiKey,
          });
          expect(await client.embed(['fixture'])).toEqual([
            new Float32Array([1, 0]),
          ]);
        },
      );
      expect(auth).toBe(apiKey ? 'Bearer ' + apiKey : undefined);
      expect(path).toBe('/v1/embeddings');
      expect(JSON.parse(data)).toEqual({
        model: 'fixture',
        input: ['fixture'],
      });
    },
  );
  it.each([302, 307, 401, 429])(
    'reports status %i once without following or replaying',
    async (status) => {
      let count = 0;
      await loopback(
        (req, res) => {
          count++;
          res.writeHead(status, {
            Location: '/replay',
            'Retry-After': '99999',
          });
          res.end('sensitive');
        },
        async (endpoint) => {
          const client = createOpenAICompatibleProvider({
            space,
            endpoint,
            apiKey: 'sensitive',
          });
          await expect(client.embed(['sensitive'])).rejects.toMatchObject({
            message: 'Embedding HTTP ' + status,
            status,
            retryAfterMs: 300000,
          });
        },
      );
      expect(count).toBe(1);
    },
  );
  it.each(['secret body', ' '.repeat(8 * 1024 * 1024) + '{}'])(
    'rejects invalid or oversized content %#',
    async (body) => {
      await loopback(
        (req, res) => res.end(body),
        async (endpoint) => {
          const client = createOpenAICompatibleProvider({
            space,
            endpoint,
            apiKey: 'secret',
          });
          await expect(client.embed(['secret'])).rejects.toThrow(
            /^Embedding request failed$/,
          );
        },
      );
    },
  );
  it('closes an active socket when the caller aborts', async () => {
    const controller = new AbortController();
    let closed: Promise<unknown> | undefined;
    await loopback(
      (_req, res) => {
        closed = once(res, 'close');
        res.write('{', () => controller.abort(new Error('private')));
      },
      async (endpoint) => {
        const client = createOpenAICompatibleProvider({ space, endpoint });
        await expect(
          client.embed(['text'], {
            inputType: 'query',
            signal: controller.signal,
          }),
        ).rejects.toThrow(/^Embedding aborted$/);
        expect(closed).toBeDefined();
        await closed;
      },
    );
  });
  it('aborts a stalled response body at the deadline', async () => {
    await loopback(
      (req, res) => res.write('{'),
      async (endpoint) => {
        const client = createOpenAICompatibleProvider({ space, endpoint });
        await expect(
          client.embed(['text'], {
            inputType: 'query',
            deadlineMs: performance.now() + 100,
          }),
        ).rejects.toThrow('Embedding timeout');
      },
    );
  });
  it('does not dispatch after the deadline', async () => {
    const transport = jest.fn();
    const client = createOpenAICompatibleProvider({
      space,
      endpoint: 'http://localhost',
      transport,
    });
    await expect(
      client.embed(['text'], { inputType: 'query', deadlineMs: 0 }),
    ).rejects.toThrow('Embedding timeout');
    expect(transport).not.toHaveBeenCalled();
  });
  it('bounds input bytes before dispatch', async () => {
    const transport = jest.fn();
    const client = createOpenAICompatibleProvider({
      space,
      endpoint: 'http://localhost',
      transport,
    });
    await expect(client.embed(['字'.repeat(30_000)])).rejects.toThrow(
      'Oversized embedding input',
    );
    expect(transport).not.toHaveBeenCalled();
  });
});

describe.each([
  ['voyage', createVoyageProvider],
  ['cohere', createCohereProvider],
  ['jina', createJinaProvider],
] as const)('%s native transport', (providerId, create) => {
  const options = {
    space: { ...space, providerId },
    apiKey: 'fixture',
    rerankModel: 'reranker',
  };
  const candidates = [
    { id: 'a', text: 'one' },
    { id: 'b', text: 'two' },
  ];
  it('splits input, reads the current key and preserves order', async () => {
    const apiKey = jest
      .fn()
      .mockReturnValueOnce('first')
      .mockReturnValueOnce('second');
    const sizes: number[] = [];
    const client = create({
      ...options,
      apiKey,
      transport: async (_, body, key) => {
        const input = body.input ?? body.texts;
        if (!Array.isArray(input)) throw new Error('Missing input');
        expect(key).toBe(sizes.length ? 'second' : 'first');
        sizes.push(input.length);
        const values = input.map((v) => (v === 'last' ? [0, 2] : [3, 0]));
        return providerId === 'cohere'
          ? { embeddings: { float: values } }
          : {
              data: values
                .map((embedding, index) => ({ index, embedding }))
                .reverse(),
            };
      },
    });
    const result = await client.embed([...Array<string>(96).fill('a'), 'last']);
    expect(sizes).toEqual([96, 1]);
    expect(result[96]).toEqual(new Float32Array([0, 1]));
  });
  it('rejects duplicates, malformed responses and 429s without retries', async () => {
    const transport = jest
      .fn()
      .mockResolvedValueOnce({ data: [], results: [] })
      .mockResolvedValueOnce({})
      .mockRejectedValueOnce(new EmbeddingHttpError(429));
    const client = create({ ...options, transport });
    await expect(
      client.rerank('q', [candidates[0], candidates[0]], 1),
    ).rejects.toThrow('Invalid rerank request');
    await expect(client.rerank('q', candidates, 1)).rejects.toThrow(
      'Invalid embedding provider response',
    );
    await expect(client.embed(['text'])).rejects.toThrow(
      'Invalid embedding provider response',
    );
    await expect(client.embed(['text'])).rejects.toMatchObject({ status: 429 });
    expect(transport).toHaveBeenCalledTimes(3);
  });
  it('cancels active reranking and prevents dispatch after disposal', async () => {
    const transport = jest.fn().mockReturnValue(new Promise(() => undefined));
    const client = create({ ...options, transport });
    const work = client.rerank('q', candidates, 1);
    await client.dispose();
    await expect(work).rejects.toThrow('Embedding aborted');
    expect(transport.mock.calls[0][3].aborted).toBe(true);
    await expect(client.embed(['text'])).rejects.toThrow('Embedding aborted');
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

it.each([
  ['connect', 'real IPv6 loopback'],
  ['connect', 'EADDRNOTAVAIL'],
  ['connect', 'EAFNOSUPPORT'],
  ['socket', 'EAFNOSUPPORT'],
])('tries the next pinned literal after %s %s', async (syscall, code) => {
  const http = jest.requireActual<typeof import('node:http')>('node:http');
  const request = jest.spyOn(http, 'request');
  if (code !== 'real IPv6 loopback')
    request.mockImplementationOnce(() => {
      throw Object.assign(new Error('IPv6 unavailable'), { syscall, code });
    });
  const pin = jest
    .spyOn(endpoints, 'pinEmbeddingEndpoint')
    .mockResolvedValue(['::1', '127.0.0.1']);
  try {
    await loopback(
      (_req, res) =>
        res.end(JSON.stringify({ data: [{ index: 0, embedding: [1, 0] }] })),
      async (url) => {
        const client = createOpenAICompatibleProvider({
          space,
          endpoint: url.replace('127.0.0.1', 'localhost'),
        });
        await expect(client.embed(['test'])).resolves.toHaveLength(1);
        expect(pin).toHaveBeenCalledTimes(1);
        expect(request).toHaveBeenCalledTimes(2);
      },
    );
  } finally {
    request.mockRestore();
    pin.mockRestore();
  }
});
it('rejects a bad final row before sending the first full batch', async () => {
  const transport = jest.fn();
  const client = createOpenAICompatibleProvider({
    space,
    endpoint: 'https://one.example',
    apiKey: 'key',
    transport,
  });
  await expect(client.embed(['a'.repeat(80000), 'ok', ''])).rejects.toThrow();
  expect(transport).not.toHaveBeenCalled();
});
