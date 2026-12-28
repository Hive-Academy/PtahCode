import {
  bindPiModel,
  PI_MODEL_SOURCES,
  type PiStoredModel,
} from './pi-model-source';
const local: PiStoredModel = {
  sourceId: 'unsloth-local',
  connectionId: 'saved-1',
  protocol: 'openai-completions',
  auth: 'api-key',
  apiRoot: 'http://127.0.0.1:8000/v1',
  model: 'qwen',
  contextWindow: 2048,
  keyRevision: 2,
  consentRevision: 3,
  endpointRevision: 4,
};
describe('Pi stored source', () => {
  it('allows two hours locally and thirty minutes for Anthropic', () => {
    expect(PI_MODEL_SOURCES['unsloth-local'].totalMs).toBe(7_200_000);
    expect(PI_MODEL_SOURCES.anthropic.totalMs).toBe(1_800_000);
  });
  it('pins the protocol and versioned route once', () => {
    expect(Object.keys(PI_MODEL_SOURCES)).toEqual([
      'unsloth-local',
      'anthropic',
    ]);
    expect(
      bindPiModel({ ...local, apiRoot: local.apiRoot + '/' }),
    ).toMatchObject({
      endpoint: local.apiRoot + '/chat/completions',
      maxOutput: 512,
    });
    expect(
      bindPiModel({
        ...local,
        sourceId: 'anthropic',
        connectionId: 'anthropic',
        apiRoot: 'https://api.anthropic.com/v1',
        protocol: 'anthropic-messages',
      }).endpoint,
    ).toBe('https://api.anthropic.com/v1/messages');
  });
  it('accepts the built-in Unsloth provider', () =>
    expect(
      bindPiModel({ ...local, connectionId: 'unsloth-studio' }).connectionId,
    ).toBe('unsloth-studio'));
  it.each([
    'http://localhost/v1',
    'http://127.1/v1',
    'http://127.0.0.1/v1?',
    'http://127.0.0.1/v1#',
    'http://user@127.0.0.1/v1',
    'http://127.0.0.1/../v1',
    'http://127.0.0.1/v1/messages',
    'https://example.test/v1',
    'http://127.0.0.1:65536/v1',
  ])('rejects an unpinned local root %s', (apiRoot) =>
    expect(() => bindPiModel({ ...local, apiRoot })).toThrow(),
  );
  it.each([
    { sourceId: 'other' },
    { connectionId: 'openrouter' },
    { connectionId: 'mcp.oauth.saved' },
    { connectionId: 'cursor' },
    { auth: 'oauth' },
    { protocol: 'responses' },
    { contextWindow: 0 },
    { endpointRevision: 0 },
    { sourceId: 'anthropic', protocol: 'anthropic-messages' },
  ])('rejects unsupported or incomplete metadata', (patch) =>
    expect(() =>
      bindPiModel({ ...local, ...patch } as PiStoredModel),
    ).toThrow(),
  );
});
