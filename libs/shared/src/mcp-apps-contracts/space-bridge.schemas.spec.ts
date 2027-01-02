import {
  SPACE_BRIDGE_ERROR,
  SPACE_BRIDGE_PRE_INIT_METHODS,
  SPACE_HOST_EXTENSION,
  SPACE_PROMPT_LIMITS,
  SPACE_SELECTION_LIMITS,
  SpaceNavigateParamsSchema,
  SpaceNavigateResultSchema,
  parseSpaceInbound,
} from './space-bridge.schemas';

const request = (
  method: string,
  params?: unknown,
  id: string | number = 1,
) => ({
  jsonrpc: '2.0',
  id,
  method,
  ...(params === undefined ? {} : { params }),
});
const notification = (method: string, params?: unknown) => ({
  jsonrpc: '2.0',
  method,
  ...(params === undefined ? {} : { params }),
});

describe('parseSpaceInbound requests', () => {
  it.each([
    ['ui/initialize', { protocolVersion: '2026-01-26', appCapabilities: {} }],
    ['ui/initialize', {}],
    ['ping', undefined],
    ['tools/call', { name: 'list_clients', arguments: { page: 1 } }],
    ['tools/call', { name: 'list_clients' }],
    ['resources/read', { uri: 'ui://example/dashboard' }],
    ['ui/open-link', { url: 'https://example.com' }],
    [
      'ui/message',
      { role: 'user', content: { type: 'text', text: 'Explain this' } },
    ],
    [
      'ui/message',
      {
        role: 'user',
        content: [
          { type: 'text', text: 'Line 1' },
          { type: 'image', data: 'abc' },
          { type: 'text', text: 'Line 2' },
        ],
      },
    ],
    ['ptah/space/submit-prompt', { prompt: 'Summarize' }],
    [
      'ptah/space/submit-prompt',
      {
        prompt: 'a'.repeat(SPACE_PROMPT_LIMITS.promptMax),
        path: '/clients/42',
        items: Array.from({ length: SPACE_PROMPT_LIMITS.itemsMax }, (_, i) => ({
          type: 'client',
          id: String(i),
          label: `Client ${i}`,
        })),
      },
    ],
  ])('accepts %p', (method, params) => {
    const result = parseSpaceInbound(request(method, params, 'a-1'));
    expect(result).toMatchObject({
      ok: true,
      kind: 'request',
      id: 'a-1',
      method,
    });
  });

  it('normalises ui/message content blocks into { prompt }', () => {
    const parsed = parseSpaceInbound(
      request('ui/message', {
        role: 'user',
        content: [
          { type: 'image', data: 'ignored' },
          { type: 'text', text: 'First line' },
          { type: 'resource', uri: 'ui://ignored' },
          { type: 'text', text: 'Second line' },
        ],
        extra: 'ignored',
      }),
    );
    expect(parsed).toEqual({
      ok: true,
      kind: 'request',
      id: 1,
      method: 'ui/message',
      params: { prompt: 'First line\nSecond line' },
    });
  });

  it.each([
    ['tools/call', { arguments: {} }],
    ['tools/call', { name: '', arguments: {} }],
    ['tools/call', { name: 'x', arguments: [] }],
    ['resources/read', { uri: 42 }],
    ['ui/open-link', {}],
    ['ptah/space/submit-prompt', { prompt: '' }],
    ['ptah/space/submit-prompt', { prompt: '   \n\t  ' }],
    [
      'ptah/space/submit-prompt',
      { prompt: 'x'.repeat(SPACE_PROMPT_LIMITS.promptMax + 1) },
    ],
    [
      'ptah/space/submit-prompt',
      { prompt: 'ok', path: 'https://evil.example/' },
    ],
    ['ptah/space/submit-prompt', { prompt: 'ok', path: '//evil' }],
    [
      'ptah/space/submit-prompt',
      {
        prompt: 'ok',
        items: Array.from(
          { length: SPACE_PROMPT_LIMITS.itemsMax + 1 },
          (_, i) => ({
            type: 'client',
            id: String(i),
            label: 'x',
          }),
        ),
      },
    ],
    [
      'ui/message',
      { role: 'assistant', content: { type: 'text', text: 'hi' } },
    ],
    ['ui/message', { role: 'user', content: { type: 'text', text: '   ' } }],
    [
      'ui/message',
      {
        role: 'user',
        content: {
          type: 'text',
          text: 'x'.repeat(SPACE_PROMPT_LIMITS.promptMax + 1),
        },
      },
    ],
    ['ui/message', { role: 'user', content: { type: 'image', data: 'abc' } }],
    ['ui/message', { role: 'user', content: [] }],
    ['ui/message', { role: 'user', content: [{ type: 'image', data: 'abc' }] }],
    ['ui/message', { role: 'user', content: [{ type: 'text', text: 123 }] }],
    [
      'ui/message',
      {
        role: 'user',
        content: Array.from({ length: 21 }, () => ({
          type: 'text',
          text: 'x',
        })),
      },
    ],
  ])('answers %p with bad params with -32602', (method, params) => {
    expect(parseSpaceInbound(request(method, params, 7))).toEqual({
      ok: false,
      reply: {
        id: 7,
        code: SPACE_BRIDGE_ERROR.invalidParams,
        message: 'Invalid params',
      },
    });
  });

  it.each([
    'unknown/method',
    'ui/update-model-context',
    'ui/request-display-mode',
    'ptah/space/save-file',
    'ptah/space/location-changed',
  ])('answers the unsupported request %p with -32601', (method) => {
    expect(parseSpaceInbound(request(method, {}, 3))).toEqual({
      ok: false,
      reply: {
        id: 3,
        code: SPACE_BRIDGE_ERROR.methodNotFound,
        message: 'Method not found',
      },
    });
  });
});

describe('parseSpaceInbound notifications', () => {
  it.each([
    ['ui/notifications/initialized', undefined],
    ['ptah/space/location-changed', { path: '/clients', title: 'Clients' }],
    [
      'ptah/space/selection-changed',
      { items: [{ type: 'client', id: '42', label: 'Ana' }] },
    ],
    ['ptah/space/selection-changed', { items: [] }],
    ['ptah/space/menu-changed', {}],
    ['ui/notifications/size-changed', { width: 800, height: 600 }],
    ['notifications/message', { level: 'info', data: 'x' }],
  ])('accepts %p', (method, params) => {
    expect(parseSpaceInbound(notification(method, params))).toMatchObject({
      ok: true,
      kind: 'notification',
      method,
    });
  });

  it.each([
    [
      'ptah/space/location-changed',
      { path: 'https://evil.example/', title: 'x' },
    ],
    ['ptah/space/location-changed', { path: '/x' }],
    ['ptah/space/host-changed', {}],
    ['ptah/space/selection-changed', { items: [{ type: 'client', id: '1' }] }],
    [
      'ptah/space/selection-changed',
      {
        items: Array.from(
          { length: SPACE_SELECTION_LIMITS.itemsMax + 1 },
          (_, i) => ({
            type: 't',
            id: String(i),
            label: 'l',
          }),
        ),
      },
    ],
    [
      'ptah/space/selection-changed',
      {
        items: [
          {
            type: 't',
            id: '1',
            label: 'x'.repeat(SPACE_SELECTION_LIMITS.labelMax + 1),
          },
        ],
      },
    ],
    ['unknown/notification', {}],
    ['tools/call', { name: 'list_clients' }],
  ])('drops %p with no reply', (method, params) => {
    expect(parseSpaceInbound(notification(method, params))).toEqual({
      ok: false,
      reply: null,
    });
  });
});

describe('parseSpaceInbound responses', () => {
  it('accepts a result and an error response', () => {
    expect(
      parseSpaceInbound({ jsonrpc: '2.0', id: 'n1', result: { path: '/x' } }),
    ).toEqual({
      ok: true,
      kind: 'response',
      id: 'n1',
      result: { path: '/x' },
    });
    expect(
      parseSpaceInbound({
        jsonrpc: '2.0',
        id: 'n1',
        error: { code: -1, message: 'no' },
      }),
    ).toEqual({
      ok: true,
      kind: 'response',
      id: 'n1',
      error: { code: -1, message: 'no' },
    });
  });

  it('drops a response that has both result and error', () => {
    expect(
      parseSpaceInbound({
        jsonrpc: '2.0',
        id: 1,
        result: {},
        error: { code: 1, message: 'x' },
      }),
    ).toEqual({ ok: false, reply: null });
  });
});

describe('parseSpaceInbound envelope', () => {
  it.each([
    null,
    'text',
    [],
    { jsonrpc: '1.0', id: 1, method: 'ping' },
    { id: 1, method: 'ping' },
    { jsonrpc: '2.0', id: null, method: 'ping' },
    { jsonrpc: '2.0', id: {}, method: 'ping' },
    { jsonrpc: '2.0', id: 1.5, method: 'ping' },
    { jsonrpc: '2.0', id: 'x'.repeat(201), method: 'ping' },
    { jsonrpc: '2.0', id: 1, method: 42 },
  ])('drops the malformed envelope %p with no reply', (message) => {
    expect(parseSpaceInbound(message)).toEqual({ ok: false, reply: null });
  });
});

describe('outbound and constants', () => {
  it('announces the Ptah extension in the issue format', () => {
    expect(SPACE_HOST_EXTENSION).toEqual({
      'ptah.live/space': { version: 1, prompt: true },
    });
    expect(SPACE_BRIDGE_ERROR.chatUnavailable).toBe(-32002);
    expect(SPACE_PROMPT_LIMITS).toEqual({
      promptMax: 4000,
      itemsMax: 50,
      draftMax: 8000,
    });
  });

  it('allows only the handshake before initialized', () => {
    expect([...SPACE_BRIDGE_PRE_INIT_METHODS].sort()).toEqual(
      ['ping', 'ui/initialize', 'ui/notifications/initialized'].sort(),
    );
  });

  it('validates navigate params and result', () => {
    expect(
      SpaceNavigateParamsSchema.safeParse({
        path: '/clients',
        highlight: [{ type: 'client', id: '1' }],
      }).success,
    ).toBe(true);
    expect(
      SpaceNavigateParamsSchema.safeParse({ path: '//evil' }).success,
    ).toBe(false);
    expect(
      SpaceNavigateResultSchema.safeParse({ path: '/clients' }).success,
    ).toBe(true);
    expect(SpaceNavigateResultSchema.safeParse({}).success).toBe(false);
  });
});
