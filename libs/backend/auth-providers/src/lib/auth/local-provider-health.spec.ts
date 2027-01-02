import { randomUUID } from 'node:crypto';
import { createServer, type RequestListener } from 'node:http';
import { networkInterfaces } from 'node:os';
import {
  createLocalProviderHealthProbe,
  localHealthFallbackOrigin,
  localHealthOrigin,
} from './local-provider-health';

async function serve(
  handler: RequestListener,
  {
    host = '127.0.0.1',
    port = 0,
  }: { host?: '127.0.0.1' | '::1'; port?: number } = {},
) {
  const server = createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server
      .once('error', reject)
      .listen({ port, host, ipv6Only: host === '::1' }, resolve);
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Missing test port');
  return {
    origin: `http://${host === '::1' ? '[::1]' : host}:${addr.port}`,
    port: addr.port,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

const NOW = new Date('2027-01-02T10:00:00.000Z');

function probeWith(key: string | undefined | Error, requiresKey = true) {
  const readKey = jest.fn(async () => {
    if (key instanceof Error) throw key;
    return key;
  });
  const probe = createLocalProviderHealthProbe(readKey, () => NOW);
  return {
    readKey,
    check: (baseUrl: string) =>
      probe({ providerId: 'unsloth-studio', baseUrl, requiresKey }),
  };
}

describe('localHealthOrigin', () => {
  it.each([
    ['http://127.0.0.1:8888', 'http://127.0.0.1:8888'],
    ['http://127.0.0.1:8888/', 'http://127.0.0.1:8888'],
    [' http://127.0.0.1:8888/v1/ ', 'http://127.0.0.1:8888'],
    ['https://[::1]:9000', 'https://[::1]:9000'],
    ['http://127.0.0.1', 'http://127.0.0.1'],
    ['http://localhost:8888/v1', 'http://127.0.0.1:8888'],
    ['https://localhost', 'https://127.0.0.1'],
  ])('accepts %s', (input, origin) => {
    expect(localHealthOrigin(input)).toBe(origin);
  });

  it.each([
    'http://LOCALHOST:8888',
    'http://localhost.evil.test:8888',
    'http://user:pw@localhost:8888',
    'http://192.168.1.2:8888',
    'http://127.0.0.1.evil.test:8888',
    'http://127.0.0.1:8888/other',
    'http://127.0.0.1:99999',
    'http://user@127.0.0.1:8888',
    'ftp://127.0.0.1:8888',
    '',
  ])('refuses %s', (input) => {
    expect(localHealthOrigin(input)).toBeUndefined();
    expect(localHealthFallbackOrigin(input)).toBeUndefined();
  });

  it.each([
    ['http://localhost:8888/v1', 'http://[::1]:8888'],
    ['https://localhost', 'https://[::1]'],
    ['http://127.0.0.1:8888', undefined],
    ['https://[::1]:9000', undefined],
  ])('falls back from %s to %s', (input, origin) => {
    expect(localHealthFallbackOrigin(input)).toBe(origin);
  });
});

describe('local provider health probe', () => {
  const secret = randomUUID();
  let server: Awaited<ReturnType<typeof serve>>;
  let body: unknown;
  let status = 200;

  beforeAll(async () => {
    server = await serve((req, res) => {
      if (req.url !== '/v1/models') {
        res.writeHead(404).end();
        return;
      }
      if (req.headers.authorization !== 'Bearer ' + secret) {
        res.writeHead(401).end();
        return;
      }
      res
        .writeHead(status)
        .end(typeof body === 'string' ? body : JSON.stringify(body));
    });
  });
  afterAll(() => server.close());
  beforeEach(() => {
    status = 200;
    body = { data: [] };
  });

  it('is ready when a listed model is loaded', async () => {
    body = {
      data: [
        { id: 'qwen3', loaded: true, context_length: 32768 },
        { id: 'gemma', loaded: false, context_length: 8192 },
        { id: secret },
      ],
    };
    const result = await probeWith(secret).check(server.origin + '/v1');
    expect(result).toEqual({
      providerId: 'unsloth-studio',
      state: 'ready',
      address: server.origin,
      models: [
        { id: 'qwen3', contextWindow: 32768, loaded: true },
        { id: 'gemma', loaded: false },
      ],
      checkedAt: NOW.toISOString(),
    });
    expect(JSON.stringify(result)).not.toContain(secret);
  });

  it('counts a loaded context size as loaded and a plain list as loaded', async () => {
    body = { data: [{ id: 'a', loaded_context_length: 4096 }] };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      {
        state: 'ready',
        models: [{ id: 'a', contextWindow: 4096, loaded: true }],
      },
    );
    body = { data: [{ id: 'b' }] };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'ready', models: [{ id: 'b' }] },
    );
  });

  it('is no-model when nothing is loaded or the list is empty', async () => {
    body = { data: [{ id: 'gemma', loaded: false }] };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'no-model', models: [{ id: 'gemma', loaded: false }] },
    );
    body = { data: [] };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'no-model', models: [] },
    );
  });

  it('tells a missing key from a refused key', async () => {
    await expect(
      probeWith(undefined).check(server.origin),
    ).resolves.toMatchObject({ state: 'missing-key' });
    await expect(
      probeWith(randomUUID()).check(server.origin),
    ).resolves.toMatchObject({ state: 'bad-key' });
  });

  it('is missing-key when an open server answers but the provider needs a key', async () => {
    const open = await serve((_, res) => {
      res.end(JSON.stringify({ data: [{ id: 'm', loaded: true }] }));
    });
    try {
      await expect(probeWith(undefined).check(open.origin)).resolves.toEqual({
        providerId: 'unsloth-studio',
        state: 'missing-key',
        address: open.origin,
        checkedAt: NOW.toISOString(),
      });
      await expect(
        probeWith(undefined, false).check(open.origin),
      ).resolves.toMatchObject({ state: 'ready' });
    } finally {
      await open.close();
    }
  });

  it('is models-unrecognised when the IDs that could be the loaded model were dropped', async () => {
    body = { data: [{ id: 'bad id with spaces', loaded: true }] };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'models-unrecognised', models: [] },
    );
    body = {
      data: [
        { id: 'gemma', loaded: false },
        { id: 'bad id', loaded: true },
      ],
    };
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      {
        state: 'models-unrecognised',
        models: [{ id: 'gemma', loaded: false }],
      },
    );
  });

  it('is check-failed for a secret-store error, a key-read timeout or a key not valid in a header', async () => {
    await expect(
      probeWith(new Error('locked ' + secret)).check(server.origin),
    ).resolves.toEqual({
      providerId: 'unsloth-studio',
      state: 'check-failed',
      address: server.origin,
      checkedAt: NOW.toISOString(),
    });
    await expect(
      probeWith('line\nbreak').check(server.origin),
    ).resolves.toMatchObject({ state: 'check-failed' });
    const clock = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(clock.signal);
    try {
      const probe = createLocalProviderHealthProbe(
        () => new Promise<never>(() => undefined),
        () => NOW,
      );
      const pending = probe({
        providerId: 'unsloth-studio',
        baseUrl: server.origin,
        requiresKey: true,
      });
      clock.abort();
      await expect(pending).resolves.toMatchObject({ state: 'check-failed' });
      expect(timeout).toHaveBeenCalledWith(8000);
    } finally {
      timeout.mockRestore();
    }
  });

  it('is unavailable for a server error or a broken body', async () => {
    status = 500;
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'unavailable' },
    );
    status = 200;
    body = 'not json';
    await expect(probeWith(secret).check(server.origin)).resolves.toMatchObject(
      { state: 'unavailable' },
    );
  });

  it('is unreachable when nothing listens at the address', async () => {
    const gone = await serve((_, res) => res.end());
    await gone.close();
    await expect(probeWith(secret).check(gone.origin)).resolves.toMatchObject({
      state: 'unreachable',
      address: gone.origin,
    });
  });

  it('is check-failed, not unreachable, when the check times out before the server answers', async () => {
    let received!: () => void;
    const arrived = new Promise<void>((resolve) => (received = resolve));
    const busy = await serve(() => received());
    const clock = new AbortController();
    const timeout = jest
      .spyOn(AbortSignal, 'timeout')
      .mockReturnValue(clock.signal);
    try {
      const pending = probeWith(secret).check(busy.origin);
      await arrived;
      clock.abort();
      await expect(pending).resolves.toMatchObject({
        state: 'check-failed',
        address: busy.origin,
      });
    } finally {
      timeout.mockRestore();
      await busy.close();
    }
  });

  it('never reads the key or sends a request for an address off this computer', async () => {
    const { readKey, check } = probeWith(secret);
    await expect(check('http://10.0.0.5:8888')).resolves.toEqual({
      providerId: 'unsloth-studio',
      state: 'unavailable',
      notLocal: true,
      address: 'http://10.0.0.5:8888',
      checkedAt: NOW.toISOString(),
    });
    expect(readKey).not.toHaveBeenCalled();
  });

  it.each([
    ['http://user:pw@10.0.0.5:8888/v1?token=abc', 'http://10.0.0.5:8888'],
    ['https://host.example/path#frag', 'https://host.example'],
    ['http://user@127.0.0.1:8888', 'http://127.0.0.1:8888'],
    ['not a url token=abc', ''],
    ['http://user:12/34@10.0.0.5:8888', ''],
    ['http://user:#pw@10.0.0.5:8888', ''],
  ])('shows only scheme, host and port of %s', async (baseUrl, address) => {
    await expect(probeWith(secret).check(baseUrl)).resolves.toMatchObject({
      state: 'unavailable',
      notLocal: true,
      address,
    });
  });
});

/** A runner without an IPv6 loopback cannot host the `[::1]` server. */
const hasIpv6Loopback = Object.values(networkInterfaces()).some((list) =>
  (list ?? []).some((entry) => entry.internal && entry.address === '::1'),
);
const itWithIpv6 = hasIpv6Loopback ? it : it.skip;

describe('local provider health probe for localhost', () => {
  const loaded = JSON.stringify({ data: [{ id: 'm', loaded: true }] });

  itWithIpv6('checks [::1] when nothing answers at 127.0.0.1', async () => {
    const ipv6 = await serve((_, res) => res.end(loaded), { host: '::1' });
    try {
      await expect(
        probeWith(undefined, false).check(`http://localhost:${ipv6.port}/v1`),
      ).resolves.toEqual({
        providerId: 'unsloth-studio',
        state: 'ready',
        address: ipv6.origin,
        models: [{ id: 'm', loaded: true }],
        checkedAt: NOW.toISOString(),
      });
    } finally {
      await ipv6.close();
    }
  });

  it('is unreachable at 127.0.0.1 when neither loopback address answers', async () => {
    const gone = await serve((_, res) => res.end());
    await gone.close();
    await expect(
      probeWith(undefined, false).check(`http://localhost:${gone.port}`),
    ).resolves.toMatchObject({ state: 'unreachable', address: gone.origin });
  });

  itWithIpv6.each([
    [200, 'ready'],
    [500, 'unavailable'],
  ])(
    'does not check [::1] when 127.0.0.1 answers %s',
    async (status, state) => {
      const ipv4 = await serve((_, res) => res.writeHead(status).end(loaded));
      const ipv6Hit = jest.fn();
      const ipv6 = await serve(
        (_, res) => {
          ipv6Hit();
          res.end(loaded);
        },
        { host: '::1', port: ipv4.port },
      );
      try {
        await expect(
          probeWith(undefined, false).check(`http://localhost:${ipv4.port}`),
        ).resolves.toMatchObject({ state, address: ipv4.origin });
        expect(ipv6Hit).not.toHaveBeenCalled();
      } finally {
        await ipv6.close();
        await ipv4.close();
      }
    },
  );
});
