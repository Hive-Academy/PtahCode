import {
  MESSAGE_TYPES,
  REMOTE_READABLE_SETTING_KEYS,
} from '@ptah-extension/shared';
import {
  agentSetConfigRule,
  normalizeRemotePromptAnswer,
  permissionResponseRule,
  settingsGetRule,
  settingsSetRule,
} from './remote-param-rules';

describe('agentSetConfigRule', () => {
  it('accepts allowed fields with valid values', () => {
    const params = {
      preferredAgentOrder: ['claude', 'codex'],
      maxConcurrentAgents: 2,
      workflowsDisabled: false,
      claudeModel: 'sonnet',
      codexAutoApprove: true,
      mcpExternalCallerAccess: 'full',
    };
    expect(agentSetConfigRule(params)).toEqual({ allow: true, params });
  });

  const invalidConfigs: unknown[] = [
    null,
    [],
    'invalid',
    { maxConcurrentAgents: 0 },
    { preferredAgentOrder: [1] },
    { codexSandboxMode: 'unknown' },
    { workflowsDisabled: 'false' },
    { constructor: true },
    { codexAutoApprove: 'false' },
    { mcpExternalCallerAccess: 'invalid' },
    { claudeModel: 'sonnet', permissionLevel: 'yolo' },
  ];

  it.each(invalidConfigs.map((params) => ({ params })))(
    'refuses malformed or restricted config $params',
    ({ params }) => {
      expect(agentSetConfigRule(params)).toEqual({
        allow: false,
        error: 'This action is unavailable remotely.',
      });
    },
  );
});

describe('permissionResponseRule', () => {
  it('preserves a standing approval on a shallow copy', () => {
    const params = Object.freeze({
      requestId: 'agent:1.a_b-c',
      decision: 'always_allow',
      details: { reason: 'approved' },
    });
    const result = permissionResponseRule(params);
    expect(result).toEqual({
      allow: true,
      params: { ...params, decision: 'always_allow' },
    });
    if (result.allow) {
      expect(result.params).not.toBe(params);
      expect((result.params as { details: unknown }).details).toBe(
        params.details,
      );
    }
    expect(params.decision).toBe('always_allow');
  });

  it.each(['allow', 'deny'])('copies a valid %s unchanged', (decision) => {
    const params = { requestId: 'x'.repeat(128), decision };
    const result = permissionResponseRule(params);
    expect(result).toEqual({ allow: true, params });
    if (result.allow) expect(result.params).not.toBe(params);
  });

  it.each([
    null,
    {},
    { requestId: '' },
    { requestId: 1 },
    { requestId: 'bad/id' },
    { requestId: 'a'.repeat(129) },
  ])('rejects unsafe or missing IDs in %j', (params) => {
    expect(permissionResponseRule(params)).toEqual({
      allow: false,
      error: 'Invalid request.',
    });
  });
});

describe('normalizeRemotePromptAnswer', () => {
  const sdk = MESSAGE_TYPES.SDK_PERMISSION_RESPONSE;

  it.each(['response', 'payload'])('preserves the SDK answer in %s', (key) => {
    const answer = Object.freeze({ id: 'prompt-1', decision: 'always_allow' });
    const frame = Object.freeze({ [key]: answer });
    const normalized = normalizeRemotePromptAnswer(sdk, frame);
    expect(normalized).toEqual({ id: 'prompt-1', decision: 'always_allow' });
    expect(normalized).toBe(answer);
    expect(frame[key]).toBe(answer);
    expect(answer.decision).toBe('always_allow');
  });

  it('prefers response over payload', () => {
    const response = { decision: 'deny' };
    const payload = { decision: 'always_allow' };
    expect(normalizeRemotePromptAnswer(sdk, { response, payload })).toBe(
      response,
    );
    expect(
      normalizeRemotePromptAnswer(sdk, { response: null, payload }),
    ).toEqual({
      decision: 'always_allow',
    });
  });

  it('passes other frame types through by identity', () => {
    const frame = { payload: { requestId: 'agent-1', decision: 'allow' } };
    const type = MESSAGE_TYPES.AGENT_MONITOR_PERMISSION_RESPONSE;
    expect(normalizeRemotePromptAnswer(type, frame)).toBe(frame);
  });
});

describe('settingsGetRule', () => {
  const KEY = 'canvas.maxRunningSessions';
  const refused = {
    allow: false,
    error: 'This action is unavailable remotely.',
  };

  it('lists no address or key setting', () => {
    expect(
      REMOTE_READABLE_SETTING_KEYS.filter((key) =>
        /apiKey|baseUrl|cipher|custom\.entries|endpoint/i.test(key),
      ),
    ).toEqual([]);
  });

  it('allows a listed key', () => {
    expect(settingsGetRule({ key: KEY })).toEqual({
      allow: true,
      params: { key: KEY },
    });
  });

  it('passes on only the key, never extra parameters', () => {
    expect(
      settingsGetRule({ key: KEY, keys: ['apiKey'], workspace: '/x' }),
    ).toEqual({ allow: true, params: { key: KEY } });
  });

  it.each([
    ['another key', { key: 'apiKey' }],
    ['a provider key', { key: 'provider.openrouter.apiKey' }],
    ['a prefix', { key: 'canvas.maxRunning' }],
    ['a longer key', { key: `${KEY}.x` }],
    ['a key with a suffix', { key: `${KEY}X` }],
    ['an empty key', { key: '' }],
    ['a null key', { key: null }],
    ['an undefined key', { key: undefined }],
    ['a number key', { key: 7 }],
    ['an array key', { key: [KEY] }],
    ['an object key', { key: { key: KEY } }],
    ['a key object with toString', { key: { toString: () => KEY } }],
    [
      'a key object with Symbol.toPrimitive',
      { key: { [Symbol.toPrimitive]: () => KEY } },
    ],
    ['no key', {}],
    ['a keys list', { keys: [KEY] }],
    ['an upper-case first letter', { key: 'Canvas.maxRunningSessions' }],
    ['a lower-case name', { key: 'canvas.maxrunningsessions' }],
    ['a leading space', { key: ` ${KEY}` }],
    ['a trailing space', { key: `${KEY} ` }],
    ['a tab', { key: `\t${KEY}` }],
    ['a newline', { key: `${KEY}\n` }],
    ['a zero-width character', { key: `canvas.max\u200bRunningSessions` }],
    ['a Cyrillic lookalike', { key: 'canvas.maxRunningSessionѕ' }],
    [
      'a decomposed Unicode form',
      { key: 'cânvas.maxRunningSessions'.normalize('NFD') },
    ],
    ['the prototype name __proto__', { key: '__proto__' }],
    ['the prototype name constructor', { key: 'constructor' }],
    ['the prototype name prototype', { key: 'prototype' }],
    ['the prototype name hasOwnProperty', { key: 'hasOwnProperty' }],
    [
      'a key set through JSON __proto__',
      JSON.parse(`{"__proto__":{"key":"${KEY}"}}`),
    ],
    ['an inherited key', Object.create({ key: KEY })],
    ['null', null],
    ['undefined', undefined],
    ['a string', KEY],
    ['an array', [KEY]],
    ['a number', 7],
  ])('refuses %s', (_label, params) => {
    expect(settingsGetRule(params)).toEqual(refused);
  });

  it('reads the key once, so a getter cannot change it after the check', () => {
    let reads = 0;
    const params = {
      get key() {
        reads++;
        return reads === 1 ? KEY : 'provider.cursor.apiKey';
      },
    };
    const result = settingsGetRule(params);
    expect(reads).toBe(1);
    expect(result).toEqual({ allow: true, params: { key: KEY } });
  });

  it('accepts a null-prototype object that has its own key', () => {
    const params = Object.assign(Object.create(null), { key: KEY });
    expect(settingsGetRule(params)).toEqual({
      allow: true,
      params: { key: KEY },
    });
  });
});

describe('MCP caller access settings', () => {
  it('keeps access readable but requires agent:setConfig for writes', () => {
    const key = 'mcp.externalCallerAccess';
    expect(settingsGetRule({ key })).toMatchObject({ allow: true });
    expect(settingsSetRule({ key, value: 'read-only' })).toEqual({
      allow: false,
      error: 'This action is unavailable remotely.',
    });
    expect(
      agentSetConfigRule({ mcpExternalCallerAccess: 'read-only' }),
    ).toMatchObject({ allow: true });
  });
});
