import { getEventListeners } from 'node:events';
import { createServer } from 'node:http';
import { createSpaceFetch, runWithSpaceFetchSignal } from './space-fetch';

describe('createSpaceFetch', () => {
  it('forces redirect: error on GET and POST even when caller requests follow or manual', async () => {
    const seen: Array<{
      method: string | undefined;
      redirect: RequestRedirect | undefined;
    }> = [];
    const baseFetch = jest.fn(
      async (_url: string | URL, init?: RequestInit) => {
        seen.push({ method: init?.method, redirect: init?.redirect });
        return new Response('{}', { status: 200 });
      },
    );

    const wrapped = createSpaceFetch({ baseFetch });
    await wrapped('https://app.example.com/mcp', {
      method: 'GET',
      redirect: 'follow',
    });
    await wrapped('https://app.example.com/mcp', {
      method: 'GET',
      redirect: 'manual',
    });
    await wrapped('https://app.example.com/mcp', {
      method: 'POST',
      redirect: 'follow',
      body: '{}',
    });

    expect(seen).toEqual([
      { method: 'GET', redirect: 'error' },
      { method: 'GET', redirect: 'error' },
      { method: 'POST', redirect: 'error' },
    ]);
  });

  it('rejects if a custom baseFetch returns a 3xx redirect response', async () => {
    const cancel = jest.fn(async () => undefined);
    const wrapped = createSpaceFetch({
      baseFetch: async () =>
        ({
          status: 307,
          body: { cancel },
        }) as unknown as Response,
    });

    await expect(
      wrapped('https://app.example.com/mcp', { method: 'POST' }),
    ).rejects.toThrow(TypeError);
    expect(cancel).toHaveBeenCalledTimes(1);
  });

  it('does not follow real HTTP 307/308 redirects or leak Authorization headers', async () => {
    const targetSeen: Array<{
      method: string | undefined;
      auth: string | undefined;
    }> = [];
    const target = createServer((req, res) => {
      targetSeen.push({
        method: req.method,
        auth: req.headers.authorization,
      });
      res.writeHead(200).end('ok');
    });
    await new Promise<void>((resolve) =>
      target.listen(0, '127.0.0.1', resolve),
    );
    const targetPort = (target.address() as { port: number }).port;

    const source = createServer((_req, res) => {
      res.writeHead(307, {
        location: `http://127.0.0.1:${targetPort}/stolen`,
      });
      res.end();
    });
    await new Promise<void>((resolve) =>
      source.listen(0, '127.0.0.1', resolve),
    );
    const sourcePort = (source.address() as { port: number }).port;

    try {
      const wrapped = createSpaceFetch();
      await expect(
        wrapped(`http://127.0.0.1:${sourcePort}/mcp`, {
          method: 'GET',
          headers: { Authorization: 'Bearer secret-key' },
          redirect: 'follow',
        }),
      ).rejects.toThrow();
      await expect(
        wrapped(`http://127.0.0.1:${sourcePort}/mcp`, {
          method: 'POST',
          headers: { Authorization: 'Bearer secret-key' },
          redirect: 'follow',
          body: '{}',
        }),
      ).rejects.toThrow();
      expect(targetSeen).toEqual([]);
    } finally {
      await Promise.all([
        new Promise<void>((resolve) => target.close(() => resolve())),
        new Promise<void>((resolve) => source.close(() => resolve())),
      ]);
    }
  });

  it('creates an isolated per-POST AbortController wired to request and Space signals', async () => {
    const postSignals: AbortSignal[] = [];
    const wrapped = createSpaceFetch({
      baseFetch: async (_url, init) => {
        if (init?.signal) postSignals.push(init.signal);
        return new Response('{}', { status: 200 });
      },
    });

    const req1 = new AbortController();
    const req2 = new AbortController();

    await runWithSpaceFetchSignal(req1.signal, () =>
      wrapped('https://app.example.com/mcp', { method: 'POST', body: '{}' }),
    );
    await runWithSpaceFetchSignal(req2.signal, () =>
      wrapped('https://app.example.com/mcp', { method: 'POST', body: '{}' }),
    );

    expect(postSignals).toHaveLength(2);
    expect(postSignals[0]).not.toBe(req1.signal);
    expect(postSignals[1]).not.toBe(req2.signal);
    expect(postSignals[0]).not.toBe(postSignals[1]);

    req1.abort('timed out');
    expect(postSignals[0].aborted).toBe(true);
    expect(postSignals[0].reason).toBe('timed out');
    expect(postSignals[1].aborted).toBe(false);
  });

  it('wires connection-level AbortSignal into POST requests', async () => {
    const connAbort = new AbortController();
    let seenSignal: AbortSignal | undefined;
    const wrapped = createSpaceFetch({
      signal: connAbort.signal,
      baseFetch: async (_url, init) => {
        seenSignal = init?.signal ?? undefined;
        return new Response('{}', { status: 200 });
      },
    });

    await wrapped('https://app.example.com/mcp', {
      method: 'POST',
      body: '{}',
    });
    expect(seenSignal?.aborted).toBe(false);
    connAbort.abort('removed');
    expect(seenSignal?.aborted).toBe(true);
  });

  it('unlinks parent abort listeners on completed bodyless POSTs, rejections, and consumed/cancelled bodies', async () => {
    const parent = new AbortController();

    // 10 completed bodyless POSTs must leave zero listeners on parent signal.
    const bodylessFetch = createSpaceFetch({
      signal: parent.signal,
      baseFetch: async () => new Response(null, { status: 202 }),
    });
    for (let i = 0; i < 10; i++) {
      await bodylessFetch('https://app.example.com/mcp', {
        method: 'POST',
        body: '{}',
      });
    }
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0);

    // Fetch rejection must unlink immediately.
    const failingFetch = createSpaceFetch({
      signal: parent.signal,
      baseFetch: async () => {
        throw new Error('network down');
      },
    });
    await expect(
      failingFetch('https://app.example.com/mcp', {
        method: 'POST',
        body: '{}',
      }),
    ).rejects.toThrow('network down');
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0);

    // Active SSE stream retains abort listener while reading, then unlinks on completion.
    let streamController!: ReadableStreamDefaultController<Uint8Array>;
    const sseFetch = createSpaceFetch({
      signal: parent.signal,
      baseFetch: async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              streamController = controller;
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'text/event-stream' },
          },
        ),
    });
    const res = await sseFetch('https://app.example.com/mcp', {
      method: 'POST',
      body: '{}',
    });
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(1);
    streamController.enqueue(
      new TextEncoder().encode(
        'data: {"jsonrpc":"2.0","id":1,"result":{}}\n\n',
      ),
    );
    streamController.close();
    await res.text();
    expect(getEventListeners(parent.signal, 'abort')).toHaveLength(0);
  });

  it('signals premature POST SSE EOF only when no JSON-RPC response was received', async () => {
    const encoder = new TextEncoder();

    const makeSseResponse = (chunks: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) controller.enqueue(encoder.encode(c));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );

    let eofCount = 0;
    const wrappedPremature = createSpaceFetch({
      onPrematureSseEof: () => {
        eofCount++;
      },
      baseFetch: async () => makeSseResponse([': keepalive\n\n']),
    });
    const r1 = await wrappedPremature('https://app.example.com/mcp', {
      method: 'POST',
      body: '{}',
    });
    await r1.text();
    expect(eofCount).toBe(1);

    // Normal EOF after JSON-RPC result must not fire onPrematureSseEof.
    let okEofCount = 0;
    const wrappedOk = createSpaceFetch({
      onPrematureSseEof: () => {
        okEofCount++;
      },
      baseFetch: async () =>
        makeSseResponse([
          'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n',
        ]),
    });
    const r2 = await wrappedOk('https://app.example.com/mcp', {
      method: 'POST',
      body: '{}',
    });
    await r2.text();
    expect(okEofCount).toBe(0);
  });

  it('matches POST SSE completion by expected request ID and distinguishes error+eventId from premature EOF', async () => {
    const encoder = new TextEncoder();
    const makeSseResponse = (chunks: string[]) =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            for (const c of chunks) controller.enqueue(encoder.encode(c));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      );

    // Unrelated response ID (999) for request id 1 must trigger premature EOF.
    let unrelatedEof = 0;
    let unrelatedErrorReconnect = 0;
    const wrappedUnrelated = createSpaceFetch({
      onPrematureSseEof: () => {
        unrelatedEof++;
      },
      onExpectedErrorReconnect: () => {
        unrelatedErrorReconnect++;
      },
      baseFetch: async () =>
        makeSseResponse([
          'data: {"jsonrpc":"2.0","id":999,"result":{"ok":true}}\n\n',
        ]),
    });
    const resUnrelated = await wrappedUnrelated('https://app.example.com/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
    });
    await resUnrelated.text();
    expect(unrelatedEof).toBe(1);
    expect(unrelatedErrorReconnect).toBe(0);

    // Matching JSON-RPC error WITH SSE event ID does not trigger premature EOF,
    // and signals expected SDK error-reconnect.
    let errWithIdEof = 0;
    let errWithIdReconnect = 0;
    const wrappedErrWithId = createSpaceFetch({
      onPrematureSseEof: () => {
        errWithIdEof++;
      },
      onExpectedErrorReconnect: () => {
        errWithIdReconnect++;
      },
      baseFetch: async () =>
        makeSseResponse([
          'id: evt-1\ndata: {"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"boom"}}\n\n',
        ]),
    });
    const resErrWithId = await wrappedErrWithId('https://app.example.com/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
    });
    await resErrWithId.text();
    expect(errWithIdEof).toBe(0);
    expect(errWithIdReconnect).toBe(1);

    // Matching JSON-RPC error WITHOUT SSE event ID neither triggers premature EOF nor error-reconnect.
    let errNoIdEof = 0;
    let errNoIdReconnect = 0;
    const wrappedErrNoId = createSpaceFetch({
      onPrematureSseEof: () => {
        errNoIdEof++;
      },
      onExpectedErrorReconnect: () => {
        errNoIdReconnect++;
      },
      baseFetch: async () =>
        makeSseResponse([
          'data: {"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"boom"}}\n\n',
        ]),
    });
    const resErrNoId = await wrappedErrNoId('https://app.example.com/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
    });
    await resErrNoId.text();
    expect(errNoIdEof).toBe(0);
    expect(errNoIdReconnect).toBe(0);

    // Matching result WITH SSE event ID triggers neither callback.
    let resultWithIdEof = 0;
    let resultWithIdReconnect = 0;
    const wrappedResultWithId = createSpaceFetch({
      onPrematureSseEof: () => {
        resultWithIdEof++;
      },
      onExpectedErrorReconnect: () => {
        resultWithIdReconnect++;
      },
      baseFetch: async () =>
        makeSseResponse([
          'id: evt-2\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n\n',
        ]),
    });
    const resResultWithId = await wrappedResultWithId(
      'https://app.example.com/mcp',
      {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
      },
    );
    await resResultWithId.text();
    expect(resultWithIdEof).toBe(0);
    expect(resultWithIdReconnect).toBe(0);
  });

  it('notifies onPostPending with resolved HTTP status or null on rejection', async () => {
    const statuses: Array<number | null> = [];
    const wrapped = createSpaceFetch({
      onPostPending: (p) => {
        void p.then((status) => statuses.push(status));
      },
      baseFetch: async (url) => {
        if (String(url).endsWith('/404')) {
          return new Response('missing', { status: 404 });
        }
        throw new Error('offline');
      },
    });

    await wrapped('https://app.example.com/404', {
      method: 'POST',
      body: '{}',
    });
    await expect(
      wrapped('https://app.example.com/err', { method: 'POST', body: '{}' }),
    ).rejects.toThrow('offline');
    await Promise.resolve();
    expect(statuses).toEqual([404, null]);
  });

  it('triggers premature EOF on malformed JSON-RPC envelopes and truncated SSE frames without blank-line boundary', async () => {
    const cases = [
      'data: [{"jsonrpc":"2.0","id":1,"result":{}}]\n\n',
      'data: {"jsonrpc":"2.0","id":1,"error":{}}\n\n',
      'data: {"jsonrpc":"2.0","id":1,"result":null}\n\n',
      'data: {"jsonrpc":"2.0","id":1,"result":{},"error":{"code":-32000,"message":"bad"}}\n\n',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}\n',
      'data: {"jsonrpc":"2.0","id":1,"result":{"ok":true}}',
    ];
    for (const payload of cases) {
      let eofCount = 0;
      const wrapped = createSpaceFetch({
        onPrematureSseEof: () => {
          eofCount++;
        },
        baseFetch: async () =>
          new Response(
            new ReadableStream<Uint8Array>({
              start(controller) {
                controller.enqueue(new TextEncoder().encode(payload));
                controller.close();
              },
            }),
            {
              status: 200,
              headers: { 'content-type': 'text/event-stream' },
            },
          ),
      });
      const res = await wrapped('https://app.example.com/mcp', {
        method: 'POST',
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call' }),
      });
      await res.text();
      expect(eofCount).toBe(1);
    }
  });
});
