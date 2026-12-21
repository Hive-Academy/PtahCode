import {
  createServer,
  type IncomingMessage,
  type ServerResponse,
} from 'node:http';
import type { AddressInfo } from 'node:net';
import {
  bindPiModel,
  PI_MODEL_SOURCES,
  type PiSourceId,
} from '@ptah-extension/auth-providers';
import {
  PiInferenceError,
  sendWithConsent,
  type PiGrant,
  type PiSendHost,
} from './pi-consent';

const key = 'fake-key-for-Pi!';
const payload = JSON.stringify({
  model: 'selected',
  stream: true,
  max_tokens: 64,
  messages: [{ role: 'user', content: 'summary' }],
});
const done = 'data: [DONE]\n\n';
const openFrame =
  'data: ' +
  JSON.stringify({
    choices: [],
    usage: {
      prompt_tokens: 9,
      completion_tokens: 3,
      prompt_tokens_details: { cached_tokens: 2 },
    },
  }) +
  '\n\n';

describe('host authenticated inference', () => {
  let serve: (req: IncomingMessage, res: ServerResponse) => void;
  const server = createServer((req, res) => serve(req, res));
  let origin: string;
  beforeAll(async () => {
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin = 'http://127.0.0.1:' + (server.address() as AddressInfo).port;
  });
  afterAll(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });
  function fixture(sourceId: PiSourceId = 'unsloth-local') {
    const record = PI_MODEL_SOURCES[sourceId];
    const binding = bindPiModel({
      sourceId,
      connectionId: record.selector === 'anthropic' ? 'anthropic' : 'saved-123',
      protocol: record.protocol,
      apiRoot: (record.origin === 'loopback' ? origin : record.origin) + '/v1',
      auth: 'api-key',
      model: 'selected',
      contextWindow: 8192,
      keyRevision: 3,
      consentRevision: 4,
      endpointRevision: 5,
    });
    const lease = new AbortController();
    const grant = { ...binding, signal: lease.signal };
    const current = jest.fn<
      (PiGrant & { signal: AbortSignal }) | undefined,
      [string, string]
    >((chat, model) =>
      chat === 'chat' && model === 'selected' ? grant : undefined,
    );
    // The test transport maps the pinned production origin onto the owned listener.
    const transport = jest.fn<
      ReturnType<typeof fetch>,
      Parameters<typeof fetch>
    >((url, init) => fetch(origin + new URL(String(url)).pathname, init));
    const keys = {
      getProviderKey: jest.fn(
        async (_id: string): Promise<string | undefined> => key,
      ),
      getCredential: jest.fn(
        async (_slot: 'apiKey'): Promise<string | undefined> => key,
      ),
    };
    const host: PiSendHost = { grants: { current }, keys, fetch: transport };
    const chunks: string[] = [];
    const controller = new AbortController();
    const call = (
      body = payload,
      chat = 'chat',
      onChunk = (chunk: string) => {
        chunks.push(chunk);
      },
      selected = binding,
    ) =>
      sendWithConsent(host, chat, selected, body, onChunk, controller.signal);
    return {
      call,
      controller,
      lease,
      current,
      grant,
      keys,
      transport,
      chunks,
      binding,
    };
  }
  it.each(['unsloth-local', 'anthropic'] as const)(
    'uses the exact %s endpoint, slot and headers',
    async (source) => {
      const f = fixture(source);
      const direct = source === 'anthropic';
      let request: IncomingMessage | undefined;
      serve = (req, res) => {
        request = req;
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'x-reflected': key,
        });
        res.end(
          direct
            ? 'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7,"output_tokens":3}}}\n\nevent: message_stop\ndata: {"type":"message_stop"}\n\n'
            : openFrame + done,
        );
      };
      const usage = await f.call();
      const path = direct ? '/v1/messages' : '/v1/chat/completions';
      expect(f.transport.mock.calls[0][0]).toBe(
        (direct ? 'https://api.anthropic.com' : origin) + path,
      );
      expect(request?.method).toBe('POST');
      expect(request?.url).toBe(path);
      expect(request?.headers.authorization).toBe(
        direct ? undefined : 'Bearer ' + key,
      );
      expect(request?.headers['x-api-key']).toBe(direct ? key : undefined);
      expect(request?.headers['anthropic-version']).toBe(
        direct ? '2023-06-01' : undefined,
      );
      expect(f.keys.getCredential.mock.calls).toEqual(
        direct ? [['apiKey']] : [],
      );
      expect(f.keys.getProviderKey.mock.calls).toEqual(
        direct ? [] : [['saved-123']],
      );
      expect(usage).toEqual({
        input: 7,
        output: 3,
        cacheRead: direct ? 0 : 2,
        cacheWrite: 0,
      });
      expect(f.chunks.join('')).not.toContain(key);
    },
  );
  it('requires the exact live grant before looking up any slot', async () => {
    const f = fixture();
    await expect(f.call(payload, 'another chat')).rejects.toMatchObject({
      code: 'no-consent',
    });
    for (const patch of [
      { sourceId: 'anthropic' as const },
      { connectionId: 'another' },
      { endpoint: origin },
      { endpointRevision: 0 },
      { keyRevision: 0 },
      { consentRevision: 0 },
    ]) {
      f.current.mockReturnValueOnce({ ...f.grant, ...patch });
      await expect(f.call()).rejects.toMatchObject({ code: 'source-changed' });
    }
    f.current.mockReturnValue(undefined);
    await expect(f.call()).rejects.toThrow();
    expect(f.keys.getCredential).not.toHaveBeenCalled();
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
    expect(f.transport).not.toHaveBeenCalled();
  });
  it('rechecks grant after key lookup and blocks subsequent summaries', async () => {
    const f = fixture();
    f.keys.getProviderKey.mockImplementationOnce(async () => {
      f.lease.abort();
      return key;
    });
    await expect(f.call()).rejects.toThrow();
    await expect(f.call()).rejects.toThrow();
    expect(f.keys.getProviderKey).toHaveBeenCalledTimes(1);
    expect(f.transport).not.toHaveBeenCalled();
  });
  it('refuses missing keys and suppresses storage exceptions', async () => {
    const f = fixture();
    f.keys.getProviderKey
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(new Error(key));
    await expect(f.call()).rejects.toMatchObject({ code: 'key-missing' });
    await expect(f.call()).rejects.toMatchObject({ code: 'key-missing' });
    expect(f.transport).not.toHaveBeenCalled();
  });
  const secretMessage = 'private server diagnostic ' + key;
  async function assertSafeFault(
    result: Promise<unknown>,
    expected: Partial<PiInferenceError>,
  ) {
    const error: unknown = await result.catch((cause: unknown) => cause);
    expect(error).toBeInstanceOf(PiInferenceError);
    expect(error).toMatchObject(expected);
    if (!(error instanceof PiInferenceError))
      throw new Error('Expected Pi failure');
    expect(error).not.toHaveProperty('cause');
    for (const text of [String(error), JSON.stringify(error), error.stack]) {
      expect(text).not.toContain(key);
      expect(text).not.toContain('private server diagnostic');
    }
  }
  it.each([
    [401, 'key-rejected'],
    [403, 'key-rejected'],
    [429, 'rate-limited'],
    [500, 'server-error'],
    [503, 'server-error'],
  ] as const)('returns a sanitized HTTP %i failure', async (status, code) => {
    const f = fixture();
    f.transport.mockResolvedValueOnce(
      new Response(secretMessage, {
        status,
        statusText: secretMessage,
        headers: { 'x-error': secretMessage },
      }),
    );
    await assertSafeFault(
      f.call(),
      code === 'server-error' ? { code, status } : { code },
    );
  });
  it('suppresses underlying exceptions and caller abort reasons', async () => {
    const f = fixture();
    f.transport.mockRejectedValueOnce(new Error(secretMessage));
    await assertSafeFault(f.call(), { code: 'server-unreachable' });
    f.controller.abort(new Error(secretMessage));
    await assertSafeFault(f.call(), { code: 'aborted' });
    expect(f.keys.getProviderKey).toHaveBeenCalledTimes(1);
  });
  it('sanitizes an aborted network stream and a provider SSE error', async () => {
    const f = fixture();
    const headers = { 'content-type': 'text/event-stream' };
    f.transport.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new Error(secretMessage));
          },
        }),
        { headers },
      ),
    );
    await assertSafeFault(f.call(), { code: 'server-unreachable' });
    f.transport.mockResolvedValueOnce(
      new Response(
        'event: error\ndata: {"message":"private server diagnostic"}\n\n',
        { headers },
      ),
    );
    await assertSafeFault(f.call(), { code: 'server-error', status: 200 });
  });
  it('classifies timeout while a key lookup is pending', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      f.keys.getProviderKey.mockImplementationOnce(
        () => new Promise((resolve) => setTimeout(() => resolve(key), 31000)),
      );
      const check = assertSafeFault(f.call(), { code: 'timeout' });
      await jest.advanceTimersByTimeAsync(30000);
      await check;
      await jest.advanceTimersByTimeAsync(1000);
      expect(f.transport).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });
  it('gives a local model minutes, not seconds, for its first byte', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      f.transport.mockImplementationOnce(() => new Promise(() => undefined));
      let settled = false;
      const check = assertSafeFault(f.call(), { code: 'timeout' }).then(() => {
        settled = true;
      });
      await jest.advanceTimersByTimeAsync(299_000);
      expect(f.transport).toHaveBeenCalledTimes(1);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(1_000);
      await check;
    } finally {
      jest.useRealTimers();
    }
  });
  it('rejects invalid payloads before lookup', async () => {
    const f = fixture();
    await assertSafeFault(f.call(secretMessage), { code: 'invalid-request' });
    expect(f.keys.getProviderKey).not.toHaveBeenCalled();
  });
  it('uses previous provider input usage only for the same chat and binding', async () => {
    const f = fixture();
    const large = payload.replace('summary', 'x'.repeat(16000));
    const fresh = () =>
      new Response(openFrame + done, {
        headers: { 'content-type': 'text/event-stream' },
      });
    await assertSafeFault(f.call(large), {
      code: 'over-capacity',
      window: 8192,
    });
    f.transport.mockResolvedValueOnce(fresh()).mockResolvedValueOnce(fresh());
    await f.call();
    f.current.mockReturnValue(f.grant);
    await assertSafeFault(f.call(large, 'other'), { code: 'over-capacity' });
    const changed = { ...f.binding, keyRevision: f.binding.keyRevision + 1 };
    f.current.mockReturnValueOnce({
      ...f.grant,
      keyRevision: changed.keyRevision,
    });
    await assertSafeFault(f.call(large, 'chat', undefined, changed), {
      code: 'over-capacity',
    });
    await f.call(large);
    expect(f.keys.getProviderKey).toHaveBeenCalledTimes(2);
  });
  it('refuses redirects without sending a second request', async () => {
    const f = fixture();
    const paths: string[] = [];
    serve = (req, res) => {
      paths.push(req.url ?? '');
      res.writeHead(307, { location: origin + '/redirect' });
      res.end(key);
    };
    await expect(f.call()).rejects.toMatchObject({
      code: 'server-unreachable',
    });
    expect(paths).toEqual(['/v1/chat/completions']);
    expect(f.chunks).toEqual([]);
  });
  it('withdraws during streaming and refuses the next send', async () => {
    const f = fixture();
    serve = (_req, res) => {
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(openFrame);
    };
    await expect(
      f.call(payload, 'chat', () => f.lease.abort()),
    ).rejects.toThrow();
    await expect(f.call()).rejects.toThrow();
    expect(f.transport).toHaveBeenCalledTimes(1);
    expect(f.keys.getProviderKey).toHaveBeenCalledTimes(1);
  });
  it.each(['x', 'data'])(
    'allows short local key %s in normal frames',
    async (short) => {
      const f = fixture();
      f.keys.getProviderKey.mockResolvedValue(short);
      const frame =
        'data: {"choices":[{"delta":{"content":"example data"}}]}\n\n';
      f.transport.mockResolvedValue(
        new Response(frame + done, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
      await f.call();
      expect(f.chunks).toEqual([frame, done]);
      expect(f.transport.mock.calls[0][1]?.headers).toMatchObject({
        authorization: 'Bearer ' + short,
      });
    },
  );
  it('refuses a short Anthropic key before sending', async () => {
    const f = fixture('anthropic');
    f.keys.getCredential.mockResolvedValue(key.slice(1));
    await expect(f.call()).rejects.toMatchObject({ code: 'key-too-short' });
    expect(f.transport).not.toHaveBeenCalled();
  });
  it('finishes a reply with unknown usage after inconsistent totals', async () => {
    const f = fixture();
    const stream =
      'data: {"choices":[{"delta":{"content":"hello"}}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":8,"completion_tokens":3,"total_tokens":5}}\n\n' +
      done;
    f.transport.mockResolvedValue(
      new Response(stream, {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    await expect(f.call()).resolves.toBeUndefined();
    expect(f.chunks.join('')).toBe(stream);
  });
  it('keeps a progressing local stream past ten minutes and enforces idle timeout', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      f.transport.mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              stream = c;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      );
      const check = assertSafeFault(f.call(), { code: 'timeout' });
      for (let minute = 0; minute < 11; minute++) {
        await jest.advanceTimersByTimeAsync(60_000);
        stream.enqueue(Buffer.from(openFrame));
      }
      await jest.advanceTimersByTimeAsync(0);
      expect(f.chunks).toHaveLength(11);
      await jest.advanceTimersByTimeAsync(f.binding.record.idleMs);
      await check;
      stream.close();
    } finally {
      jest.useRealTimers();
    }
  });
  it('stops a continuously active local response at its safety limit', async () => {
    jest.useFakeTimers();
    try {
      const f = fixture();
      let stream!: ReadableStreamDefaultController<Uint8Array>;
      f.transport.mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(c) {
              stream = c;
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      );
      const pulse = setInterval(
        () => stream.enqueue(Buffer.from(openFrame)),
        60_000,
      );
      try {
        const check = assertSafeFault(f.call(), { code: 'timeout' });
        await jest.advanceTimersByTimeAsync(f.binding.record.totalMs - 1);
        expect(f.chunks).toHaveLength(119);
        await jest.advanceTimersByTimeAsync(1);
        await check;
      } finally {
        clearInterval(pulse);
        stream.close();
      }
    } finally {
      jest.useRealTimers();
    }
  });
  it('suppresses a reflected key at every byte boundary', async () => {
    const bytes = Buffer.from(
      'data: ' +
        JSON.stringify({ choices: [{ delta: { content: key } }] }) +
        '\n\n' +
        done,
    );
    for (let i = 0; i <= bytes.length; i++) {
      const f = fixture();
      f.transport.mockResolvedValue(
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(bytes.subarray(0, i));
              controller.enqueue(bytes.subarray(i));
              controller.close();
            },
          }),
          { headers: { 'content-type': 'text/event-stream' } },
        ),
      );
      await expect(f.call()).rejects.toMatchObject({ code: 'key-echo' });
      expect(f.chunks).toEqual([]);
    }
  });
  it.each(['unsloth-local', 'anthropic'] as const)(
    'withholds %s deltas that together reflect the key',
    async (source) => {
      for (let i = 1; i < key.length; i++) {
        const f = fixture(source);
        const body = [key.slice(0, i), key.slice(i)]
          .map(
            (content) =>
              'data: ' +
              JSON.stringify(
                source === 'anthropic'
                  ? {
                      type: 'content_block_delta',
                      index: 0,
                      delta: { type: 'text_delta', text: content },
                    }
                  : { choices: [{ index: 0, delta: { content } }] },
              ) +
              '\n\n',
          )
          .join('');
        f.transport.mockResolvedValue(
          new Response(body, {
            headers: { 'content-type': 'text/event-stream' },
          }),
        );
        await expect(f.call()).rejects.toMatchObject({ code: 'key-echo' });
        expect(f.chunks).toEqual([]);
      }
    },
  );
  it.each(['reasoning_content', 'reasoning', 'reasoning_text'])(
    'withholds a reflected fixture credential split across %s frames',
    async (field) => {
      const f = fixture('unsloth-local');
      const frames = [key.slice(0, 5), key.slice(5)].map(
        (part) =>
          'data: ' +
          JSON.stringify({ choices: [{ delta: { [field]: part } }] }) +
          '\n\n',
      );
      f.transport.mockResolvedValue(
        new Response(frames.join(''), {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
      await expect(f.call()).rejects.toMatchObject({ code: 'key-echo' });
      expect(f.chunks).toEqual([]);
    },
  );
  it('withholds thinking and signatures across frames and mixed blocks', async () => {
    for (const fields of [
      ['thinking', 'thinking', 'thinking'],
      ['signature', 'signature', 'signature'],
      ['text', 'text'],
      ['thinking', 'signature', 'text', 'partial_json'],
    ]) {
      const f = fixture('anthropic');
      const frames = fields.map((field, i) => {
        const fragment = key.slice(
          i * 4,
          i === fields.length - 1 ? undefined : (i + 1) * 4,
        );
        const index = fields.length === 3 ? 0 : i;
        const stop = index
          ? 'data: ' +
            JSON.stringify({ type: 'content_block_stop', index: index - 1 }) +
            '\n\n'
          : '';
        return (
          stop +
          'data: ' +
          JSON.stringify({
            type: 'content_block_delta',
            index,
            delta: { type: field + '_delta', [field]: fragment },
          }) +
          '\n\n'
        );
      });
      f.transport.mockResolvedValue(
        new Response(frames.join(''), {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
      await expect(f.call()).rejects.toMatchObject({ code: 'key-echo' });
      expect(f.chunks).toEqual([]);
    }
  });
  it('streams 200 KiB before message_stop after a possible prefix in thinking', async () => {
    const f = fixture('anthropic');
    const frames = [
      {
        type: 'message_start',
        message: { usage: { input_tokens: 7, output_tokens: 3 } },
      },
      { type: 'content_block_delta', index: 0, delta: { thinking: key[0] } },
      { type: 'content_block_delta', index: 0, delta: { signature: '!' } },
      { type: 'content_block_stop', index: 0 },
      ...Array.from({ length: 200 }, () => ({
        type: 'content_block_delta',
        index: 1,
        delta: { text: '!'.repeat(1024) },
      })),
    ].map((event) => 'data: ' + JSON.stringify(event) + '\n\n');
    f.transport.mockResolvedValue(
      new Response(frames.join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    await expect(f.call()).rejects.toMatchObject({ code: 'response-invalid' });
    expect(f.chunks).toEqual(frames);
  });
  it('releases benign reasoning frames intact', async () => {
    const f = fixture('anthropic');
    const frames = [
      {
        type: 'message_start',
        message: { usage: { input_tokens: 7, output_tokens: 3 } },
      },
      {
        type: 'content_block_start',
        index: 0,
        content_block: { type: 'thinking', thinking: 'ok' },
      },
      {
        type: 'content_block_delta',
        index: 0,
        delta: { type: 'signature_delta', signature: 'ok' },
      },
      { type: 'message_stop' },
    ].map((event) => 'data: ' + JSON.stringify(event) + '\n\n');
    f.transport.mockResolvedValue(
      new Response(frames.join(''), {
        headers: { 'content-type': 'text/event-stream' },
      }),
    );
    await f.call();
    expect(f.chunks).toEqual(frames);
  });
  it('suppresses provider errors, oversized events and truncated streams', async () => {
    for (const [body, code] of [
      ['event: error\ndata: ' + key + '\n\n', 'key-echo'],
      ['data: ' + 'x'.repeat(1048577), 'response-too-large'],
      [openFrame, 'response-invalid'],
    ]) {
      const f = fixture();
      f.transport.mockResolvedValue(
        new Response(body, {
          headers: { 'content-type': 'text/event-stream' },
        }),
      );
      await expect(f.call()).rejects.toMatchObject({ code });
      expect(f.chunks.join('')).not.toContain(key);
    }
  });
});
