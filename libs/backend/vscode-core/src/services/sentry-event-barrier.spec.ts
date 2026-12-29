import os from 'os';
import type { ErrorEvent } from '@sentry/node';
import type { Envelope, TransactionEvent } from './sentry-event-barrier';
import {
  ALLOWED_MESSAGE_CONSTANTS,
  deriveAppRoots,
  sanitizeBreadcrumb,
  sanitizeEnvelope,
  sanitizeErrorEvent,
  sanitizeFrame,
  sanitizeSpanAttributes,
  sanitizeTags,
  sanitizeTransactionEvent,
  scrubText,
} from './sentry-event-barrier';

const errorEvent = (event: Partial<ErrorEvent>): ErrorEvent => ({
  type: undefined,
  ...event,
});
const trace = {
  trace_id: 'a'.repeat(32),
  span_id: 'b'.repeat(16),
  parent_span_id: 'c'.repeat(16),
};
const throwing = Object.defineProperty({}, 'message', {
  get() {
    throw new Error('fixture');
  },
});

describe('error report barrier', () => {
  beforeAll(() => {
    jest.spyOn(os, 'homedir').mockReturnValue('/home/horus');
    jest.spyOn(os, 'hostname').mockReturnValue('MARKER_HOST');
    jest
      .spyOn(os, 'userInfo')
      .mockReturnValue({ username: 'MARKER_ACCOUNT' } as ReturnType<
        typeof os.userInfo
      >);
  });
  afterAll(() => jest.restoreAllMocks());

  it.each([
    '/home/horus/MARKER_HOMEFILE.txt',
    '\\home\\horus\\MARKER_HOMEFILE.txt',
    encodeURIComponent('/home/horus/MARKER_HOMEFILE.txt'),
    'MARKER_HOST',
    'MARKER_ACCOUNT',
    'https://example.invalid/path?q=MARKER_QUERY',
    'custom://example.invalid/path',
    'user@example.invalid',
    'Bearer MARKER_AUTH',
    'Basic MARKER_AUTH',
    'Token MARKER_AUTH',
    'api_key=MARKER_KEY',
    'password: MARKER_PASSWORD',
    ['sk', 'invented'].join('-') + 'x'.repeat(24),
    ['ghp', 'invented'].join('_') + 'x'.repeat(24),
    ['eyJ' + 'a'.repeat(12), 'b'.repeat(12), 'c'.repeat(12)].join('.'),
    'a1'.repeat(24),
    'C:\\Users\\acct\\MARKER_WINUSER\\x',
    'C:\\\\Users\\\\acct\\\\MARKER_WINUSER\\\\x',
    'C:/Users/acct/MARKER_WINUSER/x',
    '\\\\MARKER_HOST\\share\\x',
    '/Users/acct/MARKER_MACUSER/x',
    'file:///home/acct/MARKER_LINUXUSER/x',
    '~/MARKER_PATH/x',
    '%2Fhome%2FMARKER_ENCUSER%2Fx',
    '127.0.0.42',
  ])('scrubs a textual fixture (%#)', (value) => {
    const result = scrubText(value);
    expect(result).not.toContain('MARKER_');
    expect(result).not.toMatch(/horus|acct/);
    expect(result).not.toBe(value);
  });
  it('bounds text and accepts only strings', () => {
    expect(scrubText({})).toBe('');
    expect(scrubText('a'.repeat(20000))).toHaveLength(1000);
  });
  it.each([
    [
      __filename,
      'app:///libs/backend/vscode-core/src/services/sentry-event-barrier.spec.ts',
    ],
    [
      'file://' + __filename,
      'app:///libs/backend/vscode-core/src/services/sentry-event-barrier.spec.ts',
    ],
    [
      __filename.replace(/\//g, '\\'),
      'app:///libs/backend/vscode-core/src/services/sentry-event-barrier.spec.ts',
    ],
    ['/opt/fixture/app.asar/libs/backend/core.js', 'external'],
    ['/opt/fixture/node_modules/pkg/index.js', 'external'],
    ['/opt/fixture/libs/backend/core.js', 'external'],
    ['app:///main.js', 'external'],
    ['app:///invented-plan.txt', 'external'],
    [__filename + '/../../private.js', 'external'],
    [__filename.replace(/\.ts$/, '.txt'), 'external'],
    ['node:fs', 'node:fs'],
    ['node:fs/promises', 'node:fs/promises'],
    ['node:internal/process/task_queues', 'node:internal/process/task_queues'],
    ['node:MARKER_secret', 'external'],
    ['node:MARKER text', 'external'],
    ['internal/MARKER_clients/acme', 'external'],
    ['internal/../fixture', 'external'],
    ['internal/' + 'x'.repeat(101), 'external'],
    ['internal/' + 'a/'.repeat(7) + 'a', 'external'],
    ['internal/fs/utils', 'external'],
    ['internal/inventedclient/acme', 'external'],
    ['node:internal/../fixture', 'external'],
    ['node:internal/' + 'x'.repeat(101), 'external'],
    ['node:internal/' + 'a/'.repeat(7) + 'a', 'external'],
  ])('keeps a bounded frame filename (%#)', (filename, expected) => {
    expect(
      sanitizeFrame({
        filename,
        function: 'Object.<anonymous>',
        lineno: 3,
        colno: 7,
        vars: { value: 'MARKER_VAR' },
        context_line: 'MARKER_CONTEXT',
      }),
    ).toEqual({
      filename: expected,
      function: expected === 'external' ? '?' : 'Object.<anonymous>',
      lineno: 3,
      colno: 7,
    });
  });
  it.each([
    'file:///opt/MARKER%20Install%20%C3%A9/app.asar/main.mjs',
    '/opt/MARKER%20Install%20%C3%A9/app.asar/main.mjs',
  ])(
    'matches SDK-decoded paths to an encoded module location (%#)',
    (location) => {
      const roots = deriveAppRoots(location);
      expect(roots).toEqual([
        '/opt/MARKER Install é/app.asar',
        '/opt/MARKER Install é/app.asar.unpacked',
      ]);
      expect(
        sanitizeFrame(
          {
            filename: '/opt/MARKER Install é/app.asar/main.mjs',
            function: 'invented',
          },
          false,
          roots,
        ),
      ).toEqual({ filename: 'app:///main.mjs', function: 'invented' });
    },
  );
  it('matches SDK-decoded paths for an install directory containing a hash', () => {
    const location = 'file:///opt/MARKER%23Install/app.asar/main.mjs';
    const roots = deriveAppRoots(location);
    expect(roots[0]).toBe('/opt/MARKER%23Install/app.asar');
    expect(
      sanitizeFrame(
        { filename: decodeURI(location), function: 'invented' },
        false,
        roots,
      ),
    ).toEqual({ filename: 'app:///main.mjs', function: 'invented' });
  });
  it.each(['Error', 'Exception'])(
    'bounds a class prefix before %s',
    (suffix) => {
      for (const length of [40, 41]) {
        const type = 'A'.repeat(length) + suffix;
        expect(
          sanitizeErrorEvent(errorEvent({ exception: { values: [{ type }] } }))
            ?.exception?.values?.[0].type,
        ).toBe(length === 40 ? type : 'Error');
      }
    },
  );
  it.each(['new Foo', 'async foo', 'Object.<anonymous>', 'foo.bar [as baz]'])(
    'keeps a function identifier (%#)',
    (name) => {
      expect(
        sanitizeFrame({ filename: __filename, function: name }).function,
      ).toBe(name);
    },
  );
  it.each(['MARKER free text name', 'foo bar', 'x'.repeat(129)])(
    'omits a textual function name (%#)',
    (name) => {
      expect(
        sanitizeFrame({ filename: __filename, function: name }).function,
      ).toBe('?');
    },
  );
  it('accepts rewritten paths only at the envelope boundary', () => {
    expect(sanitizeFrame({ filename: 'app:///main.js' }, true).filename).toBe(
      'app:///main.js',
    );
    expect(
      sanitizeFrame({ filename: 'app:///invented-plan.txt' }, true).filename,
    ).toBe('external');
  });
  it('validates structural fields independently of machine names', () => {
    const event = {
      platform: 'node',
      release: 'ptah-extension@1.2.3-alpha.beta',
      environment: 'production',
      sdk: { name: 'sentry.javascript.node', version: '10.78.0' },
    };
    expect(sanitizeErrorEvent(errorEvent(event))).toMatchObject(event);
    expect(
      sanitizeErrorEvent(
        errorEvent({
          platform: 'MARKER_PLATFORM',
          release: 'MARKER_RELEASE',
          environment: 'MARKER_ENV',
          sdk: { name: 'MARKER_SDK', version: 'MARKER_VERSION' },
        }),
      ),
    ).toEqual({ type: undefined, tags: {} });
  });
  it.each([
    'MARKER_NAME',
    'invented',
    'UserValue',
    'Error',
    'TypeError',
    'InventedError',
    'DOMException',
  ])('validates exception names (%#)', (type) => {
    expect(
      sanitizeErrorEvent(errorEvent({ exception: { values: [{ type }] } }))
        ?.exception?.values?.[0].type,
    ).toBe(
      ['MARKER_NAME', 'invented', 'UserValue'].includes(type) ? 'Error' : type,
    );
  });
  it('removes one matching frame for each frame parsed from a message', () => {
    const frame = {
      filename: __filename,
      function: 'invented',
      lineno: 4,
      colno: 2,
    };
    const parser = jest.fn(() => [frame]);
    const result = sanitizeErrorEvent(
      errorEvent({
        exception: {
          values: [
            {
              value: 'MARKER_MESSAGE',
              stacktrace: { frames: [frame, frame] },
            },
          ],
        },
      }),
      undefined,
      parser,
    );
    expect(parser).toHaveBeenCalledWith('MARKER_MESSAGE');
    expect(result?.exception?.values?.[0].stacktrace?.frames).toHaveLength(1);
  });
  it('keeps only validated envelope header fields', () => {
    const envelope = [
      {
        event_id: 'a'.repeat(32),
        sent_at: 'invented-time',
        dsn: 'http://inventedpublickey@127.0.0.1:1/1',
        sdk: {
          name: 'sentry.javascript.node',
          version: '10.78.0',
          packages: [{ name: 'MARKER_PACKAGE' }],
        },
        other: 'MARKER_HEADER',
        trace: {
          trace_id: 'MARKER_TRACE',
          public_key: 'MARKER KEY',
          release: 'MARKER_RELEASE',
          environment: 'MARKER_ENV',
          sample_rate: 'MARKER_RATE',
          sample_rand: '0.25',
          sampled: 'true',
        },
      },
      [[{ type: 'event', extra: 'MARKER_ITEM' }, {}]],
    ] as unknown as Envelope;
    sanitizeEnvelope(envelope);
    expect(envelope[0]).toEqual({
      event_id: 'a'.repeat(32),
      sent_at: 'invented-time',
      dsn: 'http://inventedpublickey@127.0.0.1:1/1',
      sdk: { name: 'sentry.javascript.node', version: '10.78.0' },
      trace: { sample_rand: '0.25', sampled: 'true' },
    });
    expect(envelope[1][0][0]).toEqual({ type: 'event' });
    expect(JSON.stringify(envelope)).not.toContain('MARKER_');
  });
  it('validates SDK span attributes', () => {
    expect(
      sanitizeSpanAttributes({
        'sentry.op': 'free text',
        'sentry.origin': 'free text',
        'sentry.source': 'free text',
        'sentry.sample_rate': '1',
      }),
    ).toEqual({});
    expect(
      sanitizeSpanAttributes({
        'sentry.op': 'db.query',
        'sentry.origin': 'auto.node',
        'sentry.source': 'custom',
        'sentry.sample_rate': 0.5,
      }),
    ).toEqual({
      'sentry.op': 'db.query',
      'sentry.origin': 'auto.node',
      'sentry.source': 'custom',
      'sentry.sample_rate': 0.5,
    });
    expect(sanitizeSpanAttributes({ 'sentry.sample_rate': Infinity })).toEqual(
      {},
    );
  });
  it('limits function and exception type forms', () => {
    expect(sanitizeFrame({ function: 'prompt: MARKER_TEXT' }).function).toBe(
      '?',
    );
    expect(
      sanitizeErrorEvent(
        errorEvent({
          exception: {
            values: [{ type: 'prompt: MARKER_TYPE', value: 'MARKER_TEXT' }],
          },
        }),
      )?.exception?.values,
    ).toEqual([{ type: 'Error', value: 'message withheld' }]);
  });
  it('rebuilds events with only selected fields', () => {
    const input = errorEvent({
      message: 'MARKER_PROMPT',
      logentry: { message: 'MARKER_LOG', params: ['MARKER_PARAM'] },
      user: { id: 'MARKER_USER' },
      extra: { value: 'MARKER_EXTRA' },
      request: { url: 'MARKER_URL' },
      server_name: 'MARKER_SERVER',
      breadcrumbs: [{ message: 'MARKER_CRUMB' }],
      contexts: { trace, custom: { value: 'MARKER_CONTEXT' } },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'MARKER_TEXT',
            mechanism: {
              type: 'generic',
              handled: true,
              exception_id: 1,
              parent_id: 0,
              is_exception_group: true,
              data: { text: 'MARKER_DATA' },
            },
          },
        ],
      },
    });
    const result = sanitizeErrorEvent(input);
    expect(result).not.toBe(input);
    expect(JSON.stringify(result)).not.toContain('MARKER_');
    expect(result).toEqual({
      type: undefined,
      tags: {},
      message: 'message withheld',
      contexts: { trace },
      exception: {
        values: [
          {
            type: 'TypeError',
            value: 'message withheld',
            mechanism: {
              type: 'generic',
              handled: true,
              exception_id: 1,
              parent_id: 0,
              is_exception_group: true,
            },
          },
        ],
      },
    });
    expect(ALLOWED_MESSAGE_CONSTANTS.size).toBe(0);
    expect(sanitizeBreadcrumb()).toBeNull();
  });
  it.each([
    [{ code: 'ENOENT' }, 'ENOENT'],
    [{ code: 'SQLITE_BUSY' }, 'SQLITE_BUSY'],
    [{ status: 503 }, 'HTTP_503'],
    [{ statusCode: 404 }, 'HTTP_404'],
    [{ code: 'MARKER_CODE', status: 999 }, undefined],
  ])('keeps a validated error code (%#)', (originalException, code) => {
    expect(
      sanitizeErrorEvent(errorEvent({}), { originalException })?.tags?.[
        'errorCode'
      ],
    ).toBe(code);
  });
  it('validates tags and excludes workspace identifiers', () => {
    expect(
      sanitizeTags({
        platform: 'electron',
        extensionVersion: '1.2.3-beta',
        errorSource: 'rpc:memory.search',
        activeProvider: 'openrouter',
        workspaceHash: '1234abcd',
        arbitrary: 'MARKER_VALUE',
      }),
    ).toEqual({
      platform: 'electron',
      extensionVersion: '1.2.3-beta',
      errorSource: 'rpc:memory.search',
      activeProvider: 'openrouter',
    });
    expect(
      sanitizeTags({
        platform: 'MARKER_PLATFORM',
        extensionVersion: 'MARKER_VERSION',
        errorSource: 'MARKER prompt',
        activeProvider: 'MARKER_PROVIDER',
      }),
    ).toEqual({ errorSource: 'other', activeProvider: 'custom' });
    expect(sanitizeTags({ activeProvider: 'claude-cli' })).toEqual({
      activeProvider: 'claude-cli',
    });
  });
  it.each([
    'AuthRpcHandlers.auth:getApiKeyStatus',
    'AuthRpcHandlers.auth:getAuthStatus',
    'ChatRpcHandlers.session:list',
  ])('keeps an RPC method error source (%s)', (errorSource) => {
    expect(sanitizeTags({ errorSource })).toEqual({ errorSource });
  });
  it.each([
    'Handler.' + ['sk', 'invented'].join('-') + 'x'.repeat(24),
    'Handler.auth:' + 'a1'.repeat(20),
    'Handler.auth::getStatus',
    'Handler.auth:get status',
    'Handler.auth=getStatus',
    'Handler.MARKER_HOST',
    'Handler.MARKER_ACCOUNT',
  ])('maps an unsafe error source to other (%#)', (errorSource) => {
    expect(sanitizeTags({ errorSource })).toEqual({ errorSource: 'other' });
  });
  it('keeps only selected span attributes', () => {
    expect(
      sanitizeSpanAttributes({
        op: 'db.query',
        trigger: 'manual',
        topK: 4,
        dims: Infinity,
        queryLength: 3,
        'sentry.sample_rate': 1,
        'sentry.origin': 'manual',
        note: 'MARKER_ATTR',
      }),
    ).toEqual({
      op: 'db.query',
      trigger: 'manual',
      topK: 4,
      queryLength: 3,
      'sentry.sample_rate': 1,
      'sentry.origin': 'manual',
    });
  });
  it('rebuilds selected transactions and spans', () => {
    const input: TransactionEvent = {
      type: 'transaction',
      transaction: 'memory.search',
      contexts: {
        trace: { ...trace, data: { topK: 4, note: 'MARKER_ATTR' } },
        custom: { text: 'MARKER_CONTEXT' },
      },
      spans: [
        {
          ...trace,
          start_timestamp: 1,
          data: { dims: 4, note: 'MARKER_ATTR' },
          description: 'memory.embed',
        },
        { ...trace, start_timestamp: 1, data: {}, description: 'MARKER_SPAN' },
      ],
      measurements: { invented: { value: 1, unit: 'none' } },
      breadcrumbs: [{ message: 'MARKER_CRUMB' }],
    };
    const result = sanitizeTransactionEvent(input);
    expect(result?.spans).toHaveLength(1);
    expect(result?.spans?.[0]?.data).toEqual({ dims: 4 });
    expect(result?.contexts?.trace?.data).toEqual({ topK: 4 });
    expect(JSON.stringify(result)).not.toContain('MARKER_');
    expect(result?.measurements).toBeUndefined();
    expect(result?.breadcrumbs).toBeUndefined();
    expect(
      sanitizeTransactionEvent({
        type: 'transaction',
        transaction: 'MARKER_UNKNOWN',
      }),
    ).toBeNull();
  });
  it('returns null when reading event fields fails', () => {
    expect(sanitizeErrorEvent(throwing as ErrorEvent)).toBeNull();
    expect(
      sanitizeErrorEvent(errorEvent({}), {
        originalException: Object.defineProperty({}, 'code', {
          get() {
            throw new Error('fixture');
          },
        }),
      }),
    ).toBeNull();
    expect(
      sanitizeTransactionEvent(
        Object.defineProperty({}, 'transaction', {
          get() {
            throw new Error('fixture');
          },
        }) as TransactionEvent,
      ),
    ).toBeNull();
  });
  it('selects envelope item types and dynamic sampling fields', () => {
    const envelope = [
      {
        extra: 'MARKER_HEADER',
        trace: {
          ...trace,
          public_key: 'inventedpublickey',
          release: 'ptah-extension@0.0.0',
          transaction: 'MARKER_SPAN',
          user_id: 'MARKER_USER',
        },
      },
      [
        [{ type: 'event', extra: 'MARKER_ITEM' }, {}],
        [{ type: 'session' }, {}],
        [{ type: 'client_report' }, {}],
        [
          { type: 'transaction' },
          { type: 'transaction', transaction: 'memory.search' },
        ],
        [{ type: 'attachment' }, 'MARKER_ATTACHMENT'],
      ],
    ] as unknown as Envelope;
    sanitizeEnvelope(envelope);
    expect(envelope[1].map((item) => item[0].type)).toEqual([
      'event',
      'transaction',
    ]);
    expect(envelope[0]['trace']).toEqual({
      trace_id: trace.trace_id,
      public_key: 'inventedpublickey',
      release: 'ptah-extension@0.0.0',
    });
    expect(JSON.stringify(envelope)).not.toContain('MARKER_');
  });
  it('empties envelope items when sampling metadata cannot be read', () => {
    const envelope = [
      Object.defineProperty({}, 'trace', {
        get() {
          throw new Error('fixture');
        },
      }),
      [[{ type: 'event', extra: 'MARKER_ITEM' }, {}]],
    ] as unknown as Envelope;
    sanitizeEnvelope(envelope);
    expect(envelope[1]).toEqual([]);
    expect(envelope[0]).toEqual({});
  });
});
