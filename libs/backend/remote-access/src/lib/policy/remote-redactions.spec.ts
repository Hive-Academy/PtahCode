import {
  redactProviderBaseUrls,
  redactProviderStatus,
} from './remote-redactions';
import 'reflect-metadata';

// Mirror the RPC project's VS Code test environment. The unrelated AST
// loader uses import.meta.url, which this CommonJS Jest project cannot load.
jest.mock('vscode', () =>
  jest.requireActual('../../../../../../__mocks__/vscode'),
);
jest.mock(
  '../../../../workspace-intelligence/src/ast/wasm-bundle-dir',
  () => ({}),
);

import {
  AgentMessageRpcHandlers,
  ChatRpcHandlers,
} from '@ptah-extension/rpc-handlers';
import {
  CustomProviderEntrySchema,
  type AgentGetQueuedMessageBodyResult,
  type AuthGetApiKeyStatusResult,
  type AuthGetAuthStatusResponse,
  type ChatQueuedListResult,
  type CustomProviderEntry,
  type GitRemotesResult,
  type ProviderListCustomEntriesResult,
} from '@ptah-extension/shared';
import {
  redactApiKeyStatus,
  redactAuthStatus,
  redactCustomProviderEntries,
  redactGitRemotes,
  redactQueuedList,
  redactQueuedMessageBody,
  SCP_REMOTE_PATTERN,
} from './remote-redactions';

describe('auth:getAuthStatus', () => {
  const status = {
    hasApiKey: true,
    hasOpenRouterKey: false,
    authMethod: 'apiKey',
    anthropicProviderId: 'anthropic',
    availableProviders: [],
  } satisfies AuthGetAuthStatusResponse;

  it('removes apiKeyHint and saved native keyHint without mutating the host result', () => {
    const input = {
      ...status,
      apiKeyHint: '•••• abcd',
      nativeApiKeyStatus: {
        'codex-api': { status: 'saved', keyHint: '•••• efgh' },
        'gemini-api': { status: 'missing' },
      },
    } satisfies AuthGetAuthStatusResponse;
    expect(redactAuthStatus({ ...input, token: 'extra' })).toStrictEqual({
      ...status,
      nativeApiKeyStatus: {
        'codex-api': { status: 'saved' },
        'gemini-api': { status: 'missing' },
      },
    });
    expect(input.nativeApiKeyStatus['codex-api'].keyHint).toBe('•••• efgh');
  });

  it('accepts absent native status', () => {
    expect(redactAuthStatus(status)).toStrictEqual(status);
  });

  const provider = {
    id: 'anthropic',
    name: 'Anthropic',
    description: '',
    helpUrl: '',
    keyPrefix: '',
    keyPlaceholder: '',
    maskedKeyDisplay: '••••••••••••',
  };

  it('A3-1: forwards an already-masked provider display hint unchanged', () => {
    const input = {
      ...status,
      availableProviders: [provider],
    } satisfies AuthGetAuthStatusResponse;
    expect(redactAuthStatus(input)).toStrictEqual(input);
  });

  it.each([
    'sk-ant-' + 'a1B2'.repeat(10),
    'ptr1.device-token',
    'https://user:pass@host/x',
  ])(
    'A3-1: replaces a provider display hint that is not actually masked (%s)',
    (maskedKeyDisplay) => {
      const input = {
        ...status,
        availableProviders: [{ ...provider, maskedKeyDisplay }],
      } satisfies AuthGetAuthStatusResponse;
      expect(redactAuthStatus(input)).toStrictEqual({
        ...status,
        availableProviders: [{ ...provider, maskedKeyDisplay: '(hidden)' }],
      });
    },
  );

  it.each([
    null,
    {},
    { ...status, hasApiKey: 1 },
    { ...status, nativeApiKeyStatus: [] },
    { ...status, nativeApiKeyStatus: { 'codex-api': { status: 'other' } } },
  ])('rejects malformed auth status %#', (data) => {
    expect(() => redactAuthStatus(data)).toThrow();
  });

  it('strips userinfo embedded in a custom provider baseUrl', () => {
    const input = {
      ...status,
      availableProviders: [
        { ...provider, baseUrl: 'https://user:s3cr3t-value@host:8443/v1' },
      ],
    } satisfies AuthGetAuthStatusResponse;
    const result = redactAuthStatus(input);
    expect(JSON.stringify(result)).not.toContain('s3cr3t-value');
    expect(result).toStrictEqual({
      ...status,
      availableProviders: [{ ...provider, baseUrl: 'https://host:8443/v1' }],
    });
  });

  it('preserves a plain custom provider baseUrl', () => {
    const input = {
      ...status,
      availableProviders: [
        { ...provider, baseUrl: 'http://192.168.1.50:8000/v1' },
      ],
    } satisfies AuthGetAuthStatusResponse;
    expect(redactAuthStatus(input)).toStrictEqual(input);
  });

  it('leaves baseUrl absent when the provider has none', () => {
    const input = {
      ...status,
      availableProviders: [provider],
    } satisfies AuthGetAuthStatusResponse;
    const result = redactAuthStatus(input) as AuthGetAuthStatusResponse;
    expect(result.availableProviders[0]).not.toHaveProperty('baseUrl');
  });
});

describe('provider:listCustomEntries', () => {
  function entry(
    overrides: Partial<CustomProviderEntry> = {},
  ): CustomProviderEntry {
    return CustomProviderEntrySchema.parse({
      id: 'my-vllm-box',
      name: 'My vLLM Box',
      baseUrl: 'http://192.168.1.50:8000',
      lane: 'openai',
      ...overrides,
    });
  }

  it('strips userinfo embedded in a custom entry baseUrl', () => {
    const input = {
      entries: [entry({ baseUrl: 'https://user:s3cr3t-value@host/v1' })],
    } satisfies ProviderListCustomEntriesResult;
    const result = redactCustomProviderEntries(input);
    expect(JSON.stringify(result)).not.toContain('s3cr3t-value');
    expect(result).toStrictEqual({
      entries: [entry({ baseUrl: 'https://host/v1' })],
    });
  });

  it('preserves every other field of a plain entry', () => {
    const input = {
      entries: [entry({ baseUrl: 'http://192.168.1.50:8000/v1' })],
    } satisfies ProviderListCustomEntriesResult;
    expect(redactCustomProviderEntries(input)).toStrictEqual(input);
  });

  it('accepts an empty entry list', () => {
    expect(redactCustomProviderEntries({ entries: [] })).toStrictEqual({
      entries: [],
    });
  });

  it.each([null, {}, { entries: {} }, { entries: [{}] }])(
    'rejects malformed custom entries %#',
    (data) => {
      expect(() => redactCustomProviderEntries(data)).toThrow();
    },
  );
});

describe('auth:getApiKeyStatus', () => {
  it('removes keyHint from every providers entry', () => {
    const providers = [
      {
        provider: 'anthropic',
        displayName: 'Claude',
        hasApiKey: true,
        isDefault: true,
      },
      {
        provider: 'codex-api',
        displayName: 'Codex',
        hasApiKey: true,
        isDefault: false,
      },
    ];
    const input = {
      providers: providers.map((row) => ({ ...row, keyHint: '•••• abcd' })),
    } satisfies AuthGetApiKeyStatusResult;
    expect(redactApiKeyStatus(input)).toStrictEqual({ providers });
    expect(input.providers[0].keyHint).toBe('•••• abcd');
  });

  it.each([
    null,
    {},
    { providers: {} },
    { providers: [null] },
    { providers: [{}] },
  ])('rejects malformed provider status %#', (data) => {
    expect(() => redactApiKeyStatus(data)).toThrow();
  });
});

describe('git:remotes', () => {
  const control = 'https://example.org/control.git';
  function fixture(fetchUrl: string, pushUrl = control): GitRemotesResult {
    return { remotes: [{ name: 'origin', fetchUrl, pushUrl }] };
  }

  it('https://user:token@host/x', () => {
    const result = redactGitRemotes(
      fixture('https://user:s3cr3t-userinfo-value@host/x'),
    );
    expect(JSON.stringify(result)).not.toContain('s3cr3t-userinfo-value');
    expect(result).toStrictEqual(fixture('https://host/x'));
  });

  it('https://host/x?access_token=abc', () => {
    const result = redactGitRemotes(
      fixture('https://host/x?access_token=s3cr3t-query-value'),
    );
    expect(JSON.stringify(result)).not.toContain('s3cr3t-query-value');
    expect(result).toStrictEqual(fixture('https://host/x'));
  });

  it('helper::token=short', () => {
    const result = redactGitRemotes(fixture('helper::token=short'));
    expect(JSON.stringify(result)).not.toContain('helper::token=short');
    expect(result).toStrictEqual(fixture('(hidden)'));
  });

  it('user@host:path', () => {
    expect(redactGitRemotes(fixture('user@host:path'))).toStrictEqual(
      fixture('user@host:path'),
    );
  });

  it('https://github.com/org/repo.git', () => {
    expect(
      redactGitRemotes(fixture('https://github.com/org/repo.git')),
    ).toStrictEqual(fixture('https://github.com/org/repo.git'));
  });

  it.each([
    [
      'https://h/r.git?access_token=shortvalue',
      'https://h/r.git',
      'shortvalue',
    ],
    ['https://u:p@h:8443/r.git?token=x#y', 'https://h:8443/r.git', 'u:p@'],
    ['https://[bad/r.git?t=x', '(hidden)', 't=x'],
    ['weird?token=x', '(hidden)', 'token=x'],
    ['ftp://user:shortvalue@host/r', '(hidden)', 'shortvalue'],
    ['https://host/ptr1.example', '(hidden)', 'ptr1.example'],
    ['host:••••abcd', '(hidden)', 'abcd'],
    ['host:Ab1' + 'x'.repeat(37), '(hidden)', 'Ab1'],
  ])('projects %s', (url, expected, secret) => {
    const result = redactGitRemotes(fixture(url, url));
    expect(JSON.stringify(result)).not.toContain(secret);
    expect(JSON.stringify(result)).not.toMatch(/[?#]/);
    expect(result).toStrictEqual(fixture(expected, expected));
  });

  for (const field of ['fetchUrl', 'pushUrl'] as const) {
    it.each([
      'helper::token=shortvalue',
      "ext::sh -c 'curl https://h/?t=shortvalue'",
      'ext::cmd',
      'persistent-https::https://u:shortvalue@h/r.git',
    ])('hides ' + field + ' %s', (url) => {
      const input = fixture(control);
      input.remotes[0][field] = url;
      const expected = fixture(control);
      expected.remotes[0][field] = '(hidden)';
      const result = redactGitRemotes(input);
      expect(result).toStrictEqual(expected);
      expect(JSON.stringify(result)).not.toContain(
        url === 'ext::cmd' ? 'cmd' : 'shortvalue',
      );
      expect(JSON.stringify(result)).not.toContain('::');
    });
  }

  it.each(['helper::token=shortvalue', 'ext::cmd'])(
    'scp regex alone rejects %s',
    (url) => {
      expect(SCP_REMOTE_PATTERN.test(url)).toBe(false);
    },
  );

  it.each([
    'git@github.com:org/repo.git',
    'git@host:/srv/r.git',
    'https://[::1]:8443/r.git',
    '/srv/git/r.git',
    'C:\\git\\r.git',
    'C:/git/r.git',
    '',
    'file:///srv/r.git',
    'ssh://host/r.git',
    'git://host/r.git',
    'http://host/r.git',
    '../shared.git',
    './sibling-repo',
    'shared.git',
  ])('preserves "%s"', (url) => {
    expect(redactGitRemotes(fixture(url))).toStrictEqual(fixture(url));
  });

  it('drops extra remote and envelope fields', () => {
    const clean = fixture(control);
    expect(
      redactGitRemotes({
        token: 'extra',
        remotes: [{ ...clean.remotes[0], password: 'extra' }],
      }),
    ).toStrictEqual(clean);
  });

  it('rejects non-object data', () => {
    expect(() => redactGitRemotes('origin')).toThrow();
  });
  it('rejects remotes not an array', () => {
    expect(() => redactGitRemotes({ remotes: {} })).toThrow();
  });
  it('rejects an element with a non-string URL field', () => {
    expect(() =>
      redactGitRemotes({
        remotes: [{ ...fixture(control).remotes[0], pushUrl: 1 }],
      }),
    ).toThrow();
  });
  it('rejects a class instance', () => {
    class Remote {
      name = 'origin';
      fetchUrl = control;
      pushUrl = control;
    }
    expect(() => redactGitRemotes({ remotes: [new Remote()] })).toThrow();
  });
});

describe('chat:queued-list', () => {
  const sessionId = '66666666-7777-4888-8999-aaaaaaaaaaaa';
  const tabId = '11111111-2222-4333-8444-555555555555';
  const clientMessageId = '33333333-4444-4555-8666-777777777777';
  const secondId = '11111111-4444-4555-8666-777777777777';
  const uuid = '550e8400-e29b-41d4-a716-446655440000';
  const items = [
    { clientMessageId, content: 'desktop', files: ['/home/user/report.txt'] },
    {
      clientMessageId: secondId,
      content: 'upload',
      files: ['/data/remote-access/uploads/ab1234/' + uuid + '.png'],
      images: [{ mediaType: 'image/png', data: 'aW1hZ2U=' }],
    },
  ];
  const projectedItems = [
    { clientMessageId, content: 'desktop', files: ['(host file)'] },
    {
      clientMessageId: secondId,
      content: 'upload',
      files: ['ptah-upload:' + uuid],
      images: [{ mediaType: 'image/png', data: '' }],
    },
  ];

  type Dependencies = ConstructorParameters<typeof ChatRpcHandlers>;
  function queue(): NonNullable<Dependencies[12]> {
    return {
      list: () => items,
      receipt: jest.fn(),
      receiptErrorCode: jest.fn(),
      isCommitted: jest.fn(),
      abandonPending: jest.fn(),
      withdraw: jest.fn(),
      steer: jest.fn(),
    };
  }

  async function callHandler(service: Dependencies[12], id?: string) {
    const registerMethod = jest.fn();
    const handlers = new ChatRpcHandlers(
      { debug: jest.fn(), error: jest.fn() } as unknown as Dependencies[0],
      { registerMethod } as unknown as Dependencies[1],
      {} as Dependencies[2],
      {} as Dependencies[3],
      {} as Dependencies[4],
      {} as Dependencies[5],
      {} as Dependencies[6],
      {} as Dependencies[7],
      {} as Dependencies[8],
      {} as Dependencies[9],
      null,
      null,
      service,
      undefined,
      undefined,
      { route: jest.fn().mockResolvedValue({ kind: 'ordinary' }) } as never,
    );
    handlers.register();
    const registration = registerMethod.mock.calls.find(
      ([method]) => method === 'chat:queued-list',
    );
    if (!registration) throw new Error('chat:queued-list was not registered');
    const invoke: (params: unknown) => Promise<unknown> = registration[1];
    return invoke({ sessionId, tabId, ...(id ? { clientMessageId: id } : {}) });
  }

  it('populated list', async () => {
    const raw = await callHandler(queue());
    expect(raw).toStrictEqual({ items });
    expect(redactQueuedList(raw)).toStrictEqual({ items: projectedItems });
  });

  it('empty-items receipt lookup', async () => {
    const raw = await callHandler(
      {
        ...queue(),
        receipt: () => 'rejected',
        receiptErrorCode: () => 'SESSION_CHANGED',
      },
      clientMessageId,
    );
    expect(raw).toEqual({
      items: [],
      receipt: 'rejected',
      receiptErrorCode: 'SESSION_CHANGED',
      receiptCommitted: false,
    });
    expect(redactQueuedList(raw)).toStrictEqual({
      items: [],
      receipt: 'rejected',
      receiptErrorCode: 'SESSION_CHANGED',
      receiptCommitted: false,
    });
  });

  it('receipt lookup for an unknown id', async () => {
    const raw = await callHandler(queue(), clientMessageId);
    expect(raw).toStrictEqual({
      items: [],
      receipt: undefined,
      receiptErrorCode: undefined,
      receiptCommitted: false,
    });
    expect(redactQueuedList(raw)).toStrictEqual({
      items: [],
      receiptCommitted: false,
    });
  });

  it('no queue service registered at all', async () => {
    const raw = await callHandler(null);
    expect(raw).toStrictEqual({ items: [] });
    expect(redactQueuedList(raw)).toStrictEqual({ items: [] });
  });

  it('populated items AND all three receipt fields set', () => {
    const receipt = {
      receipt: 'rejected',
      receiptErrorCode: 'SESSION_CHANGED',
      receiptCommitted: false,
    } as const;
    const input = { items, ...receipt } satisfies ChatQueuedListResult;
    expect(redactQueuedList(input)).toStrictEqual({
      items: projectedItems,
      ...receipt,
    });
  });

  it('drops extra fields and handles extensionless Windows uploads', () => {
    const files = [
      'C:\\uploads\\ab1234\\' + uuid,
      '/notuploads/device/' + uuid,
    ];
    expect(
      redactQueuedList({
        password: 'extra',
        items: [{ clientMessageId, content: 'files', files, token: 'extra' }],
      }),
    ).toStrictEqual({
      items: [
        {
          clientMessageId,
          content: 'files',
          files: ['ptah-upload:' + uuid, '(host file)'],
        },
      ],
    });
  });

  it.each([
    ['a bare array as data', []],
    ['data missing items', {}],
    ["receipt: 'other'", { items: [], receipt: 'other' }],
    ["receiptCommitted: 'yes'", { items: [], receiptCommitted: 'yes' }],
    [
      'an item with a numeric content',
      { items: [{ clientMessageId, content: 1 }] },
    ],
    ['a numeric receiptErrorCode', { items: [], receiptErrorCode: 1 }],
    ['a non-string file', { items: [{ ...items[0], files: [1] }] }],
    [
      'a malformed image',
      { items: [{ ...items[0], images: [{ mediaType: 'image/png' }] }] },
    ],
  ])('rejects %s', (_, data) => {
    expect(() => redactQueuedList(data)).toThrow();
  });
});

describe('agent:getQueuedMessageBody', () => {
  const agentId = '22222222-3333-4444-8555-666666666666';
  const messageId = '33333333-4444-4555-8666-777777777777';
  const uuid = '550e8400-e29b-41d4-a716-446655440000';
  const hostFile = '/home/dev/.ptah/private-notes.txt';
  const uploadFile =
    '/home/dev/.config/ptah/remote-access/uploads/device-ab12/' + uuid + '.png';
  const body = {
    text: 'retry this',
    turn: {
      model: 'gpt-5',
      reasoningEffort: 'high',
      files: [hostFile, uploadFile],
      images: [{ mediaType: 'image/png', data: 'aW1hZ2U=' }],
    },
  } satisfies AgentGetQueuedMessageBodyResult;

  type Dependencies = ConstructorParameters<typeof AgentMessageRpcHandlers>;
  async function callHandler(stored: AgentGetQueuedMessageBodyResult) {
    const registerMethod = jest.fn();
    const getMessage = jest.fn(async () => stored);
    new AgentMessageRpcHandlers(
      { registerMethod } as unknown as Dependencies[0],
      { getMessage } as unknown as Dependencies[1],
      {} as Dependencies[2],
      {} as Dependencies[3],
    ).register();
    const registration = registerMethod.mock.calls.find(
      ([method]) => method === 'agent:getQueuedMessageBody',
    );
    if (!registration)
      throw new Error('agent:getQueuedMessageBody was not registered');
    const invoke: (params: unknown) => Promise<unknown> = registration[1];
    const raw = await invoke({ agentId, messageId });
    expect(getMessage).toHaveBeenCalledWith(
      agentId,
      messageId,
      expect.anything(),
    );
    return raw;
  }

  it('replaces turn files with opaque refs and blanks held image bytes', async () => {
    const raw = await callHandler(body);
    expect(raw).toStrictEqual(body);
    const redacted = redactQueuedMessageBody(raw);
    expect(redacted).toStrictEqual({
      text: 'retry this',
      turn: {
        model: 'gpt-5',
        reasoningEffort: 'high',
        files: ['(host file)', 'ptah-upload:' + uuid],
        images: [{ mediaType: 'image/png', data: '' }],
      },
    });
    const wire = JSON.stringify(redacted);
    for (const leak of [
      '/home',
      'host-user',
      '.ptah',
      'private-notes',
      'remote-access',
      'uploads',
      'device-ab12',
      uuid + '.png',
      'aW1hZ2U=',
    ]) {
      expect(wire).not.toContain(leak);
    }
  });

  it('projects file refs exactly as chat:queued-list does', () => {
    const files = [hostFile, uploadFile, 'C:\\uploads\\ab1234\\' + uuid];
    const list = redactQueuedList({
      items: [{ clientMessageId: messageId, content: 'x', files }],
    });
    const single = redactQueuedMessageBody({ text: 'x', turn: { files } });
    expect(single).toStrictEqual({
      text: 'x',
      turn: {
        files: (list as { items: [{ files: string[] }] }).items[0].files,
      },
    });
  });

  it('passes a text-only body and a settings-only turn through unchanged', async () => {
    expect(
      redactQueuedMessageBody(await callHandler({ text: 'plain' })),
    ).toStrictEqual({ text: 'plain' });
    expect(
      redactQueuedMessageBody({ text: 't', turn: { model: 'm' } }),
    ).toStrictEqual({ text: 't', turn: { model: 'm' } });
  });

  it('drops extra fields at both levels', () => {
    expect(
      redactQueuedMessageBody({
        text: 't',
        hostPath: hostFile,
        turn: { files: [hostFile], cwd: hostFile },
      }),
    ).toStrictEqual({ text: 't', turn: { files: ['(host file)'] } });
  });

  it.each([
    ['a bare array as data', []],
    ['data missing text', { turn: {} }],
    ['a non-string file', { text: 't', turn: { files: [1] } }],
    [
      'a malformed image',
      { text: 't', turn: { images: [{ mediaType: 'image/png' }] } },
    ],
    ['a non-object turn', { text: 't', turn: hostFile }],
  ])('rejects %s', (_, data) => {
    expect(() => redactQueuedMessageBody(data)).toThrow();
  });
});

it('redacts password and query credentials from both provider URL replies', () => {
  const urls = [
    'https://user:password-sentinel@example.test/v1',
    'https://example.test/v1?token=query-sentinel',
  ];
  for (const baseUrl of urls) {
    expect(
      redactProviderBaseUrls({ baseUrl, defaultBaseUrl: baseUrl }),
    ).toEqual({
      baseUrl: 'https://example.test/v1',
      defaultBaseUrl: 'https://example.test/v1',
    });
    expect(
      redactProviderStatus({
        defaultProvider: 'openrouter',
        providers: [
          {
            name: 'openrouter',
            displayName: 'OpenRouter',
            hasApiKey: true,
            isDefault: true,
            authType: 'apiKey',
            requiresProxy: false,
            isLocal: false,
            baseUrl,
            baseUrlOverridden: true,
          },
        ],
      }),
    ).toMatchObject({ providers: [{ baseUrl: 'https://example.test/v1' }] });
  }
});

it.each([
  'https://api.example.com',
  'https://api.example.com/',
  'http://localhost:4000',
  'https://API.example.com:443/v1',
])('keeps the saved spelling of the credential-free address %s', (baseUrl) => {
  expect(redactProviderBaseUrls({ baseUrl, defaultBaseUrl: null })).toEqual({
    baseUrl,
    defaultBaseUrl: null,
  });
});

it.each([
  [
    'https://user:password-sentinel@api.example.com',
    'https://api.example.com/',
  ],
  ['https://api.example.com?token=query-sentinel', 'https://api.example.com/'],
  ['https://api.example.com#hash-sentinel', 'https://api.example.com/'],
])(
  'removes credentials from an address without a path: %s',
  (baseUrl, safe) => {
    expect(
      redactProviderBaseUrls({ baseUrl, defaultBaseUrl: null }),
    ).toMatchObject({ baseUrl: safe });
  },
);
