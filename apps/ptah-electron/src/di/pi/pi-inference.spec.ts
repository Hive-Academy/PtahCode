import { bindPiModel } from '@ptah-extension/auth-providers';
import {
  estimatePiCapacity,
  preparePiRequest,
  PiUsageObserver,
} from './pi-inference';
const binding = bindPiModel({
  sourceId: 'unsloth-local',
  protocol: 'openai-completions',
  auth: 'api-key',
  apiRoot: 'http://127.0.0.1/v1',
  connectionId: 'saved',
  model: 'selected',
  contextWindow: 2048,
  keyRevision: 1,
  endpointRevision: 1,
  consentRevision: 1,
});
const body = {
  model: 'selected',
  stream: true,
  max_tokens: 100,
  messages: [{ role: 'user', content: 'hello' }],
};
describe('Pi inference', () => {
  it.each(['reasoning_content', 'reasoning', 'reasoning_text'])(
    'forwards and counts assistant %s',
    (field) => {
      const input = (value: string, count = 1, name = field) =>
        JSON.stringify({
          ...body,
          messages: Array.from({ length: count }, () => ({
            role: 'assistant',
            content: 'done',
            [name]: value,
          })),
        });
      const output = preparePiRequest(binding, input('思考'));
      expect(JSON.parse(output).messages).toEqual([
        { role: 'assistant', content: 'done', [field]: '思考' },
      ]);
      expect(() => preparePiRequest(binding, input('x', 1, 'unknown'))).toThrow(
        'invalid-request',
      );
      expect(() =>
        preparePiRequest(binding, input('a'.repeat(262145))),
      ).toThrow('invalid-request');
      const bytes =
        Buffer.byteLength(output) + 3000 - Buffer.byteLength('思考');
      const estimate = estimatePiCapacity(
        bytes,
        binding.contextWindow,
        binding.maxOutput,
      );
      expect(estimate.shortfall).toBeGreaterThan(0);
      expect(() => preparePiRequest(binding, input('界'.repeat(1000)))).toThrow(
        expect.objectContaining({ ...estimate, code: 'over-capacity' }),
      );
      const large = { ...binding, contextWindow: 3000000 };
      const block = '界'.repeat(200000);
      expect(preparePiRequest(large, input(block, 6))).toContain(field);
      expect(() => preparePiRequest(large, input(block, 7))).toThrow(
        'invalid-request',
      );
    },
  );
  it('enforces four MiB on incoming and serialized requests', () => {
    const large = { ...binding, contextWindow: 2_000_000 };
    const input = JSON.stringify({
      ...body,
      messages: Array.from({ length: 16 }, () => ({
        role: 'user',
        content: 'x'.repeat(260000),
      })),
    });
    expect(preparePiRequest(large, input).length).toBeGreaterThan(4_000_000);
    expect(() =>
      preparePiRequest(large, input.padEnd(4 * 1024 * 1024 + 1)),
    ).toThrow('invalid-request');
    const near = input.replaceAll(
      'x'.repeat(260000),
      'x'.repeat(260000 + Math.floor((4 * 1024 * 1024 - input.length) / 16)),
    );
    expect(() => preparePiRequest(large, near)).toThrow('invalid-request');
  });
  it.each([
    ['hello world', 5],
    ['const n = 42;', 6],
    ['مرحبا', 4],
    ['你好世界', 5],
  ] as const)('estimates the UTF-8 bytes of %s', (sample, expected) => {
    expect(estimatePiCapacity(Buffer.byteLength(sample), 2048, 512)).toEqual({
      estimatedTokens: expected,
      window: 2048,
      shortfall: 0,
    });
  });
  it('uses a measured ratio with a ten percent token margin and bounded effective ratio', () => {
    expect(estimatePiCapacity(1000, 2048, 512, 4).estimatedTokens).toBe(275);
    expect(estimatePiCapacity(1000, 2048, 512, 20).estimatedTokens).toBe(200);
    expect(estimatePiCapacity(1000, 2048, 512, 1).estimatedTokens).toBe(500);
  });
  it('admits the exact capacity edge and reports the first token over it', () => {
    const empty = { ...body, messages: [{ role: 'user', content: '' }] };
    const overhead = Buffer.byteLength(
      preparePiRequest(binding, JSON.stringify(empty)),
    );
    const input = (extra: number) =>
      JSON.stringify({
        ...body,
        messages: [
          { role: 'user', content: 'x'.repeat(2560 - overhead + extra) },
        ],
      });
    expect(Buffer.byteLength(preparePiRequest(binding, input(0)))).toBe(2560);
    expect(() => preparePiRequest(binding, input(1))).toThrow(
      expect.objectContaining({
        code: 'over-capacity',
        estimatedTokens: 1025,
        window: 2048,
        shortfall: 1,
      }),
    );
  });
  it('allows text and function tools and requests usage', () => {
    const request = {
      ...body,
      tools: [
        {
          type: 'function',
          function: { name: 'read', parameters: { type: 'object' } },
        },
      ],
    };
    expect(
      JSON.parse(preparePiRequest(binding, JSON.stringify(request))),
    ).toEqual({ ...request, stream_options: { include_usage: true } });
  });
  it.each([
    { headers: {} },
    { url: 'http://example.test' },
    { apiKey: 'marker' },
    { model: 'other' },
    { stream: false },
    { max_tokens: 513 },
    {
      messages: [
        {
          role: 'user',
          content: [{ type: 'image_url', image_url: 'https://example.test' }],
        },
      ],
    },
    { messages: [{ role: 'user', content: 'x'.repeat(3000) }] },
  ])('refuses out-of-contract worker fields', (patch) =>
    expect(() =>
      preparePiRequest(binding, JSON.stringify({ ...body, ...patch })),
    ).toThrow(),
  );
  it('preserves cumulative Anthropic usage and cache subsets', () => {
    const observer = new PiUsageObserver('anthropic-messages');
    expect(observer.counts()).toBeUndefined();
    observer.observe({
      type: 'message_start',
      message: {
        usage: {
          input_tokens: 7,
          output_tokens: 1,
          cache_read_input_tokens: 3,
          cache_creation_input_tokens: 4,
          cache_creation: { ephemeral_1h_input_tokens: 2 },
        },
      },
    });
    observer.observe({ type: 'message_delta', usage: { output_tokens: 5 } });
    expect(observer.counts()).toEqual({
      input: 7,
      output: 5,
      cacheRead: 3,
      cacheWrite: 4,
      cacheWrite1h: 2,
    });
  });
  it('marks impossible cache counts as unknown even after a later snapshot', () => {
    const observer = new PiUsageObserver('openai-completions');
    observer.observe({
      usage: {
        prompt_tokens: 8,
        completion_tokens: 3,
        prompt_tokens_details: { cached_tokens: 9 },
      },
    });
    observer.observe({ usage: { prompt_tokens: 10 } });
    expect(observer.counts()).toBeUndefined();
  });
  it.each([
    { input_tokens: -1 },
    { output_tokens: 1.5 },
    { cache_creation: { ephemeral_1h_input_tokens: 2 } },
  ])('keeps malformed Anthropic usage unknown', (patch) => {
    const observer = new PiUsageObserver('anthropic-messages');
    observer.observe({
      usage: { input_tokens: 1, output_tokens: 1, ...patch },
    });
    expect(observer.counts()).toBeUndefined();
  });
  function localHistory(id: string, tool = 'read') {
    return preparePiRequest(
      binding,
      JSON.stringify({
        ...body,
        messages: [
          {
            role: 'assistant',
            tool_calls: [
              {
                id,
                type: 'function',
                function: { name: tool, arguments: '{}' },
              },
            ],
          },
          { role: 'tool', tool_call_id: id, content: 'ok' },
        ],
      }),
    );
  }
  it.each(['functions.name:0', 'call|1'])(
    'round trips local call ID %s but keeps tool names strict',
    (id) => {
      expect(localHistory(id)).toContain(JSON.stringify(id));
      expect(() => localHistory('ok', id)).toThrow('invalid-request');
    },
  );
  it.each(['', 'a\nb', 'a\u007f', '\u0085', 'a'.repeat(129)])(
    'rejects empty, control or oversized local IDs',
    (id) => {
      expect(() => localHistory(id)).toThrow('invalid-request');
    },
  );
  const direct = bindPiModel({
    sourceId: 'anthropic',
    connectionId: 'anthropic',
    protocol: 'anthropic-messages',
    auth: 'api-key',
    apiRoot: 'https://api.anthropic.com/v1',
    model: 'selected',
    contextWindow: 8192,
    keyRevision: 1,
    endpointRevision: 1,
    consentRevision: 1,
  });
  it('restricts images to known user inputs and accounts for their token cost', () => {
    const model = 'claude-sonnet-4-6';
    const image = {
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
      },
    };
    const send = (role: string, content: unknown[], id = model) =>
      preparePiRequest(
        { ...direct, model: id, maxOutput: 512 },
        JSON.stringify({ ...body, model: id, messages: [{ role, content }] }),
      );
    expect(send('user', [image])).toContain(image.source.data);
    const tool = { type: 'tool_result', tool_use_id: 'call', content: [image] };
    expect(send('user', [tool])).toContain(image.source.data);
    expect(() => send('assistant', [tool])).toThrow('invalid-request');
    expect(() => send('user', [tool], 'unknown')).toThrow('invalid-request');
    expect(() =>
      send('user', [{ ...tool, content: Array(5).fill(image) }]),
    ).toThrow('invalid-request');
    expect(() => send('assistant', [image])).toThrow('invalid-request');
    expect(() => send('user', [image], 'unknown')).toThrow('invalid-request');
    expect(() => send('user', [image, image])).toThrow('over-capacity');
    expect(() => send('user', Array(5).fill(image))).toThrow('invalid-request');
  });
  it('validates each grouped result separately and trims oldest tool images before attachments', () => {
    const model = 'claude-sonnet-4-6';
    const image = (fill: number) => ({
      type: 'image',
      source: {
        type: 'base64',
        media_type: 'image/png',
        data: Buffer.concat([
          Buffer.from('89504e470d0a1a0a', 'hex'),
          Buffer.alloc(300 * 1024 - 8, fill),
        ]).toString('base64'),
      },
    });
    const first = image(1);
    const last = image(2);
    const tool = (id: string, ...images: unknown[]) => ({
      type: 'tool_result',
      tool_use_id: id,
      content: [{ type: 'text', text: id }, ...images],
    });
    const send = (contextWindow: number, ...content: unknown[]) =>
      preparePiRequest(
        { ...direct, model, contextWindow, maxOutput: 512 },
        JSON.stringify({
          ...body,
          model,
          messages: [{ role: 'user', content }],
        }),
      );
    const results = [tool('first', first), tool('last', last)];
    const wide = send(16384, ...results);
    expect(wide).toContain(first.source.data);
    expect(wide).toContain(last.source.data);
    expect(() => send(16384, tool('one', first, last))).toThrow(
      'invalid-request',
    );
    const narrow = send(8192, ...results);
    expect(narrow).not.toContain(first.source.data);
    expect(narrow).toContain('Tool image omitted');
    expect(narrow).toContain('"text":"first"');
    expect(narrow).toContain(last.source.data);
    const attachment = send(8192, first, results[1]);
    expect(attachment).toContain(first.source.data);
    expect(attachment).not.toContain(last.source.data);
  });
  it('uses only host effort and keeps signed thinking within the output and window limits', () => {
    const send = (model: string, effort: string, limit = 4096, extra = {}) =>
      JSON.parse(
        preparePiRequest(
          { ...direct, model, maxOutput: limit },
          JSON.stringify({
            ...body,
            model,
            max_tokens: limit,
            ...extra,
          }),
          undefined,
          effort,
        ),
      );
    expect(send('claude-sonnet-4-6', 'max')).toMatchObject({
      max_tokens: 4096,
      thinking: { type: 'adaptive' },
      output_config: { effort: 'max' },
    });
    expect(send('claude-sonnet-4-6', 'xhigh').output_config.effort).toBe(
      'high',
    );
    expect(send('claude-opus-4-7', 'xhigh').output_config.effort).toBe('xhigh');
    expect(send('claude-haiku-4-5', 'high').thinking.budget_tokens).toBe(3072);
    expect(send('claude-haiku-4-5', 'low', 1024)).not.toHaveProperty(
      'thinking',
    );
    expect(send('unknown', 'max')).not.toHaveProperty('thinking');
    expect(() =>
      send('claude-sonnet-4-6', 'low', 4096, {
        thinking: { type: 'adaptive' },
      }),
    ).toThrow('invalid-request');
    const content = [
      { type: 'thinking', thinking: 'fixture', signature: 'fixture' },
    ];
    expect(
      send('claude-opus-4-7', 'high', 4096, {
        messages: [{ role: 'assistant', content }],
      }).messages[0].content,
    ).toEqual(content);
    expect(() =>
      send('claude-opus-4-7', 'high', 4096, {
        messages: [{ role: 'user', content }],
      }),
    ).toThrow('invalid-request');
    expect(() =>
      send('claude-opus-4-7', 'high', 4096, {
        messages: [{ role: 'assistant', content: 'x'.repeat(18000) }],
      }),
    ).toThrow('over-capacity');
  });
  function anthropic(input: unknown, schema: unknown, id = 'call_1') {
    return preparePiRequest(
      direct,
      JSON.stringify({
        ...body,
        tools: [{ name: 'read', input_schema: schema }],
        messages: [
          {
            role: 'assistant',
            content: [{ type: 'tool_use', id, name: 'read', input }],
          },
        ],
      }),
    );
  }
  it('preserves schema and constructor data without changing prototypes', () => {
    const data = {
      constructor: { prototype: { piPolluted: true } },
      prototype: 'data',
      $schema: 'test',
      $ref: '#/$defs/a',
      $defs: { a: {} },
      $id: 'item',
    };
    const schema = { type: 'object', ...data };
    const result = anthropic(data, schema);
    expect(result).toContain(JSON.stringify(data));
    expect(result).toContain(JSON.stringify(schema));
    expect(Object.hasOwn(Object.prototype, 'piPolluted')).toBe(false);
    const unsafe = { nested: { ['__proto__']: { piPolluted: true } } };
    expect(() => anthropic(unsafe, schema)).toThrow('invalid-request');
    expect(() => anthropic(data, { ...schema, ...unsafe })).toThrow(
      'invalid-request',
    );
    expect(() => anthropic(data, schema, 'call|1')).toThrow('invalid-request');
  });
});
