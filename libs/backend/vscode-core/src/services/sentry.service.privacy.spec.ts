import 'reflect-metadata';
import * as Sentry from '@sentry/node';
import { context, propagation, trace } from '@opentelemetry/api';
import * as http from 'http';
import * as os from 'os';
import * as path from 'path';
import { gunzipSync } from 'zlib';
import type { AddressInfo } from 'net';
import type { Logger } from '../logging/logger';
import { SentryService } from './sentry.service';

const expectedIntegrations = [
  'InboundFilters',
  'FunctionToString',
  'LinkedErrors',
  'OnUncaughtException',
  'OnUnhandledRejection',
];
const listen = (server: http.Server) =>
  new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve((server.address() as AddressInfo).port),
    ),
  );
const close = (server: http.Server) =>
  new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );

describe('error report content', () => {
  const bodies: string[] = [];
  const carriers: Record<string, string>[] = [];
  const inject = () => {
    const carrier: Record<string, string> = {};
    propagation.inject(context.active(), carrier);
    carriers.push(carrier);
  };
  let spotlightRequests = 0;
  const spotlight = http.createServer((req, res) => {
    spotlightRequests++;
    req.resume();
    res.end('{}');
  });
  const inheritedTraceId = '1234567890abcdef'.repeat(2);
  const service = new SentryService({
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger);
  const saved = new Map<string, string | undefined>();
  const ingest = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (chunk: Buffer) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks);
      bodies.push(
        (req.headers['content-encoding'] === 'gzip'
          ? gunzipSync(body)
          : body
        ).toString(),
      );
      res.writeHead(200).end('{}');
    });
  });
  const app = http.createServer((req, res) => {
    req.on('data', () => undefined);
    req.on('end', () => {
      const error = new Error('handler failed MARKER_ERR');
      Object.assign(error, {
        cause: new Error(
          'inner cause at ' + path.join(os.homedir(), 'MARKER_DIR', 'f.txt'),
        ),
      });
      service.captureException(error, {
        errorSource: 'privacy-spec',
        extra: { body: 'MARKER_EXTRA' },
      });
      res.writeHead(500).end();
    });
  });
  beforeAll(async () => {
    for (const key of [
      ...Object.keys(process.env).filter((key) => key.startsWith('SENTRY_')),
      'SENTRY_SPOTLIGHT',
      'SENTRY_TRACE',
      'SENTRY_BAGGAGE',
      'NODE_ENV',
      'http_proxy',
      'https_proxy',
      'HTTP_PROXY',
      'HTTPS_PROXY',
    ]) {
      if (!saved.has(key)) saved.set(key, process.env[key]);
      delete process.env[key];
    }
    const port = await listen(ingest);
    await listen(app);
    const spotlightPort = await listen(spotlight);
    process.env['SENTRY_SPOTLIGHT'] = `http://127.0.0.1:${spotlightPort}`;
    process.env['SENTRY_TRACE'] =
      `${inheritedTraceId}-${'abcdef12'.repeat(2)}-1`;
    process.env['SENTRY_BAGGAGE'] =
      `sentry-trace_id=${inheritedTraceId},sentry-public_key=inventedpublickey`;
    service.initialize({
      dsn: `http://inventedpublickey@127.0.0.1:${port}/1`,
      environment: 'production',
      release: '0.0.0-test',
      platform: 'electron',
      extensionVersion: '0.0.0',
      tracesSampleRate: 1,
    });
    inject();
    trace
      .getTracer('invented')
      .startActiveSpan('invented third party span', (span) => {
        inject();
        span.end();
      });
    await service.startSpan('memory.search', {}, () => {
      inject();
    });
    await service.startSpan(
      'memory.search',
      { op: 'db.query', topK: 5, queryLength: 3, note: 'MARKER_ATTR' },
      () =>
        new Promise<void>((resolve, reject) => {
          const req = http.request(
            {
              hostname: '127.0.0.1',
              port: (app.address() as AddressInfo).port,
              path: '/fail/session/MARKER_PATH/workspace?q=MARKER_QUERY',
              method: 'POST',
              headers: {
                authorization: 'Bearer MARKER_HDR_TOKEN',
                'x-api-key': 'MARKER_HDR_KEY',
                cookie: 's=MARKER_COOKIE',
              },
            },
            (res) => {
              res.resume();
              res.on('end', resolve);
            },
          );
          req.setTimeout(5000, () =>
            req.destroy(new Error('loopback request timeout')),
          );
          req.on('error', reject);
          req.end('{"prompt":"MARKER_BODY"}');
        }),
    );
    service.startSpan('MARKER_SPAN_NAME', { op: 'x' }, () => 1);
    service.addBreadcrumb('MARKER_CAT_ok', 'crumb user@example.invalid', {
      secret: 'MARKER_CRUMB',
    });
    service.captureMessage(
      'message for user@example.invalid at ' +
        os.homedir() +
        ' token=MARKER_TOK',
    );
    // Invoke the installed SDK listener directly so Jest's rejection listener is not involved.
    const reason = new Error('rejected MARKER_REJECT ' + os.homedir());
    const promise = Promise.reject(reason);
    promise.catch(() => undefined);
    for (const listener of process.listeners('unhandledRejection')) {
      if (listener.name === 'sendUnhandledPromise') listener(reason, promise);
    }
    for (const value of [
      'C:\\Users\\acct\\MARKER_WINUSER\\x',
      '/Users/acct/MARKER_MACUSER/x',
      'file:///home/acct/MARKER_LINUXUSER/x',
      '%2Fhome%2FMARKER_ENCUSER%2Fx',
    ])
      service.captureException(new Error('path ' + value));
    service.captureException(
      new Error('MARKER_PROMPT please summarise my notes'),
    );
    service.captureException(
      new AggregateError(
        [new Error('MARKER_AGG_1'), new TypeError('MARKER_AGG_2')],
        'MARKER_AGG',
      ),
    );
    service.captureException('MARKER_NONERROR' as unknown as Error);
    service.captureException({ secret: 'MARKER_OBJ' } as unknown as Error);
    service.captureException(
      Object.assign(new Error('MARKER_CODE'), { code: 'ENOENT' }),
      {
        errorSource: 'privacy-spec',
        workspaceHash: '1234abcd',
        activeProvider: 'MARKER_CUSTOM_PROVIDER',
      },
    );
    service.captureException(
      Object.assign(new Error('MARKER_STATUS'), { status: 503 }),
      { errorSource: 'privacy-spec', activeProvider: 'openrouter' },
    );
    const root = __filename
      .replace(/\\/g, '/')
      .split('/libs/backend/vscode-core/')[0];
    for (const line of [
      '    at MARKER free text name (/invented/file.js:4:2)',
      '    at invented (/invented/libs/backend/MARKER_FILE.js:4:2)',
      '    at invented (/invented/node_modules/@invented-scope/x/index.js:4:2)',
      '    at invented (app:///invented-plan.txt:4:2)',
      `    at MARKER free text name (${root}/libs/backend/MARKER_FILE.js:4:2)`,
      `    at invented (${root}/libs/backend/MARKER_MESSAGE.js:4:2)`,
    ])
      service.captureException(
        new Error('MARKER_MESSAGE ' + 'x'.repeat(300) + '\n' + line),
      );
    const changedMessage = new Error('MARKER_ORIGINAL');
    changedMessage.stack =
      'Error: MARKER_ORIGINAL\n' +
      '    at MARKER_runtime (node:MARKER text:4:2)\n' +
      '    at MARKER_internal (internal/MARKER_clients/acme:5:3)';
    changedMessage.message = 'MARKER_REPLACEMENT';
    service.captureException(changedMessage, {
      errorSource: 'runtime-frame-spec',
    });
    const obj = {
      ['MARKER free text name']() {
        throw new Error('MARKER_COMPUTED');
      },
    };
    try {
      obj['MARKER free text name']();
    } catch (error) {
      service.captureException(error as Error);
    }
    Sentry.getCurrentScope().addAttachment({
      filename: 'MARKER_ATT.txt',
      data: 'MARKER_ATT',
    });
    service.captureException(new Error('MARKER_ATT_EVENT'));
    Sentry.getCurrentScope().clearAttachments();
    await service.flush(5000);
  }, 20000);
  afterAll(async () => {
    await service.shutdown(2000);
    await Promise.all([close(app), close(ingest), close(spotlight)]);
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  it('uses only the selected integrations', () => {
    expect(
      Sentry.getClient()
        ?.getOptions()
        .integrations.map((integration) => integration.name)
        .sort(),
    ).toEqual([...expectedIntegrations].sort());
  });
  it('limits the content of error reports', () => {
    const raw = bodies.join('\n');
    const markers = raw.match(/MARKER_[A-Z_]+/g) ?? [];
    expect(markers).toEqual([]);
    for (const value of [
      os.homedir(),
      ...(os.hostname().length >= 4 ? [os.hostname()] : []),
      'server_name',
      '"request"',
      '"extra"',
      '"user"',
      'context_line',
      'pre_context',
      'example.invalid',
    ])
      expect(raw).not.toContain(value);
    expect(carriers).toEqual([{}, {}, {}]);
    expect(spotlightRequests).toBe(0);
    expect(raw).not.toContain(inheritedTraceId);
    expect(raw).not.toMatch(/\bacct\b/);
    for (const text of [
      'MARKER free text name',
      '@invented-scope',
      'invented-plan.txt',
    ])
      expect(raw).not.toContain(text);
    const items = bodies.flatMap((body) => {
      const lines = body.trim().split('\n');
      const result: { type: string; payload: Sentry.Event }[] = [];
      for (let i = 1; i < lines.length; i += 2)
        result.push({
          type: JSON.parse(lines[i]).type,
          payload: JSON.parse(lines[i + 1]),
        });
      return result;
    });
    expect(items.filter((item) => item.type === 'event')).toHaveLength(22);
    const runtimeEvent = items.find(
      (item) => item.payload.tags?.['errorSource'] === 'runtime-frame-spec',
    )?.payload;
    expect(runtimeEvent?.exception?.values?.[0].stacktrace?.frames).toEqual([
      expect.objectContaining({
        filename: 'external',
        function: '?',
        lineno: 5,
        colno: 3,
      }),
      expect.objectContaining({
        filename: 'external',
        function: '?',
        lineno: 4,
        colno: 2,
      }),
    ]);
    expect(
      items.every((item) => ['event', 'transaction'].includes(item.type)),
    ).toBe(true);
    const error = items.find(
      (item) => item.payload.exception?.values?.length === 2,
    )?.payload;
    expect(error).toBeDefined();
    expect(
      (error?.exception?.values ?? []).every((value) => value.type === 'Error'),
    ).toBe(true);
    const frames = (error?.exception?.values ?? []).flatMap(
      (value) => value.stacktrace?.frames ?? [],
    );
    expect(frames.length).toBeGreaterThan(0);
    expect(
      frames.every((frame) =>
        /^(app:\/\/\/|external$|node:|internal\/|native$)/.test(
          frame.filename ?? '',
        ),
      ),
    ).toBe(true);
    expect(
      items.some((item) =>
        item.payload.exception?.values?.some(
          (value) => value.mechanism?.type === 'auto.node.onunhandledrejection',
        ),
      ),
    ).toBe(true);
    expect(
      items.some((item) =>
        item.payload.exception?.values?.some(
          (value) => value.type === 'AggregateError',
        ),
      ),
    ).toBe(true);
    expect(
      items.some(
        (item) =>
          item.payload.tags?.['errorCode'] === 'ENOENT' &&
          item.payload.tags?.['activeProvider'] === 'custom',
      ),
    ).toBe(true);
    expect(
      items.some(
        (item) =>
          item.payload.tags?.['errorCode'] === 'HTTP_503' &&
          item.payload.tags?.['activeProvider'] === 'openrouter',
      ),
    ).toBe(true);
    for (const { payload } of items) {
      expect(payload.breadcrumbs).toBeUndefined();
      expect(
        Object.keys(payload.sdk ?? {}).filter(
          (key) => !['name', 'version'].includes(key),
        ),
      ).toEqual([]);
      expect(payload.tags?.['workspaceHash']).toBeUndefined();
      for (const value of payload.exception?.values ?? [])
        expect(value.value).toBe('message withheld');
    }
    const transaction = items.find(
      (item) =>
        item.type === 'transaction' &&
        item.payload.transaction === 'memory.search',
    )?.payload;
    expect(transaction).toBeDefined();
    expect(
      Object.keys(transaction?.contexts?.trace?.data ?? {}).every((key) =>
        [
          'op',
          'trigger',
          'topK',
          'batchSize',
          'dims',
          'queryLength',
          'sentry.op',
          'sentry.origin',
          'sentry.source',
          'sentry.sample_rate',
        ].includes(key),
      ),
    ).toBe(true);
    for (const item of items)
      expect(
        Object.keys(item.payload.contexts ?? {}).filter(
          (key) => key !== 'trace',
        ),
      ).toEqual([]);
  });
});
