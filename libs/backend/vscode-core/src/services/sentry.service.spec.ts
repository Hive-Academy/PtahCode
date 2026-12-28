import 'reflect-metadata';
import type { ErrorEvent, StackFrame } from '@sentry/node';

// Extract the beforeSend logic for unit testing without initialising the SDK.
// The filter helpers are module-scoped in sentry.service.ts, so we re-declare
// the same regexes here and test the observable contract: drop noisy frames,
// keep Ptah frames.

const NOISE_RE =
  /extensionHostProcess|vs\.workbench\.api\.node|workbench\.desktop\.main|gitlens|copilot|browse-lite|node:net|node:child_process|undici|gitkraken|googleapis/i;

const PTAH_RE =
  /libs[/\\](backend|frontend|shared)|apps[/\\]ptah-|ptah-extension[/\\]out[/\\]|dist[/\\]apps[/\\]ptah-/;

function collectFrames(event: ErrorEvent): StackFrame[] {
  return (
    event.exception?.values?.flatMap((v) => v.stacktrace?.frames ?? []) ?? []
  );
}

function isNoisyEvent(frames: StackFrame[], hasPtahFrame: boolean): boolean {
  if (hasPtahFrame) return false;
  if (frames.some((f) => NOISE_RE.test(f.filename ?? f.module ?? '')))
    return true;
  if (frames.some((f) => /resources[/\\]app\.asar/.test(f.filename ?? '')))
    return true;
  return false;
}

/** Minimal synthetic ErrorEvent factory */
function makeEvent(filenames: string[]): ErrorEvent {
  return {
    exception: {
      values: [
        {
          stacktrace: {
            frames: filenames.map((filename) => ({ filename })),
          },
        },
      ],
    },
  } as ErrorEvent;
}

function applyFilter(event: ErrorEvent): ErrorEvent | null {
  const frames = collectFrames(event);
  const hasPtahFrame = frames.some((f) =>
    PTAH_RE.test(f.filename ?? f.module ?? ''),
  );
  return isNoisyEvent(frames, hasPtahFrame) ? null : event;
}

describe('SentryService noise filter (beforeSend logic)', () => {
  describe('should DROP (return null)', () => {
    it('(a) extensionHostProcess-only frames', () => {
      const event = makeEvent([
        '/usr/share/code/resources/app/out/extensionHostProcess.js',
      ]);
      expect(applyFilter(event)).toBeNull();
    });

    it('(b) gitlens-only frames', () => {
      const event = makeEvent([
        '/home/user/.vscode/extensions/eamodio.gitlens-14.0.0/dist/gitlens.js',
      ]);
      expect(applyFilter(event)).toBeNull();
    });

    it('(e) resources/app.asar VS Code core path without Ptah frame', () => {
      const event = makeEvent([
        '/Applications/Cursor.app/Contents/Resources/app.asar/out/vs/workbench/workbench.desktop.main.js',
      ]);
      expect(applyFilter(event)).toBeNull();
    });

    it('drops node:net frames with no Ptah context', () => {
      const event = makeEvent(['node:net', 'node:child_process']);
      expect(applyFilter(event)).toBeNull();
    });

    it('drops mixed noisy frames when no Ptah frame present', () => {
      const event = makeEvent([
        '/home/user/.vscode/extensions/eamodio.gitlens-14.0.0/dist/gitlens.js',
        '/usr/share/code/resources/app/out/extensionHostProcess.js',
      ]);
      expect(applyFilter(event)).toBeNull();
    });

    it('drops app.asar frame without Ptah path', () => {
      const event = makeEvent([
        'C:\\Users\\user\\AppData\\Local\\Programs\\cursor\\resources\\app.asar\\out\\vs\\platform\\ipc.js',
      ]);
      expect(applyFilter(event)).toBeNull();
    });
  });

  describe('should KEEP (return event)', () => {
    it('(c) dist/apps/ptah-electron/main.mjs frame', () => {
      const event = makeEvent([
        'D:/projects/ptah-extension/dist/apps/ptah-electron/main.mjs',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('(d) libs/backend/agent-sdk source frame', () => {
      const event = makeEvent([
        '/home/user/projects/ptah-extension/libs/backend/agent-sdk/src/lib/sdk-agent-adapter.ts',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('(f) resources/app.asar WITH a Ptah dist frame (Electron)', () => {
      const event = makeEvent([
        // VS Code asar frame present…
        '/Applications/Cursor.app/Contents/Resources/app.asar/out/vs/workbench/workbench.desktop.main.js',
        // …but so is a Ptah Electron frame — keep it
        '/Applications/Cursor.app/Contents/Resources/app.asar/dist/apps/ptah-electron/main.mjs',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('keeps events with no frames (unknown origin)', () => {
      const event = {
        exception: { values: [] },
        type: undefined,
      } as ErrorEvent;
      expect(applyFilter(event)).toBe(event);
    });

    it('keeps a Ptah frame even when a noisy frame is also present', () => {
      const event = makeEvent([
        // noise mixed in
        '/home/user/.vscode/extensions/eamodio.gitlens-14.0.0/dist/gitlens.js',
        // genuine Ptah frame
        '/home/user/projects/ptah-extension/libs/backend/memory-curator/src/lib/curator.ts',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('keeps a frontend lib frame', () => {
      const event = makeEvent([
        '/home/user/projects/ptah-extension/libs/frontend/chat-ui/src/lib/chat.component.ts',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('keeps a shared lib frame', () => {
      const event = makeEvent([
        '/home/user/projects/ptah-extension/libs/shared/utils/src/lib/utils.ts',
      ]);
      expect(applyFilter(event)).toBe(event);
    });

    it('keeps apps/ptah-electron source frame', () => {
      const event = makeEvent([
        '/home/user/projects/ptah-extension/apps/ptah-electron/src/main.ts',
      ]);
      expect(applyFilter(event)).toBe(event);
    });
  });
});

const sentryInitMock = jest.fn();
const transportSendMock = jest.fn(async (_envelope: unknown) => ({}));
const makeNodeTransportMock = jest.fn((_options: unknown) => ({
  send: transportSendMock,
  flush: async () => true,
}));
const sentryCloseMock = jest.fn(async (_timeout?: number) => true);
const sentryStartSpanMock = jest.fn(
  (_opts: unknown, fn: (...args: unknown[]) => unknown) => fn(),
);

jest.mock(
  '@sentry/node',
  () => ({
    init: (...args: unknown[]) => sentryInitMock(...args),
    makeNodeTransport: (options: unknown) => makeNodeTransportMock(options),
    close: (timeout?: number) => sentryCloseMock(timeout),
    startSpan: (opts: unknown, fn: (...args: unknown[]) => unknown) =>
      sentryStartSpanMock(opts, fn),
  }),
  { virtual: true },
);

import { SentryService } from './sentry.service';
import type { Logger } from '../logging/logger';

function makeServiceLogger(): Logger {
  return {
    info: jest.fn(),
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  } as unknown as Logger;
}

const baseOptions = {
  dsn: 'https://public@example.ingest.sentry.io/1',
  release: '1.2.3',
  platform: 'electron',
  extensionVersion: '1.2.3',
};

describe('SentryService — tracing', () => {
  const originalNodeEnv = process.env['NODE_ENV'];
  const originalSampleRate = process.env['SENTRY_TRACES_SAMPLE_RATE'];

  beforeEach(() => {
    sentryInitMock.mockClear();
    sentryStartSpanMock.mockClear();
    delete process.env['NODE_ENV'];
    delete process.env['SENTRY_TRACES_SAMPLE_RATE'];
  });

  afterAll(() => {
    if (originalNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = originalNodeEnv;
    if (originalSampleRate === undefined)
      delete process.env['SENTRY_TRACES_SAMPLE_RATE'];
    else process.env['SENTRY_TRACES_SAMPLE_RATE'] = originalSampleRate;
  });

  it('passes an explicit tracesSampleRate to Sentry.init', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({
      ...baseOptions,
      environment: 'production',
      tracesSampleRate: 0.42,
    });
    expect(sentryInitMock).toHaveBeenCalledTimes(1);
    expect(sentryInitMock.mock.calls[0][0]).toMatchObject({
      tracesSampleRate: 0.42,
    });
  });

  it('reads tracesSampleRate from SENTRY_TRACES_SAMPLE_RATE when not provided', () => {
    process.env['SENTRY_TRACES_SAMPLE_RATE'] = '0.25';
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    expect(sentryInitMock.mock.calls[0][0]).toMatchObject({
      tracesSampleRate: 0.25,
    });
  });

  it('defaults tracesSampleRate to 1.0 in development', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'development' });
    expect(sentryInitMock.mock.calls[0][0]).toMatchObject({
      tracesSampleRate: 1.0,
    });
  });

  it('defaults tracesSampleRate to 0.1 in production', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    expect(sentryInitMock.mock.calls[0][0]).toMatchObject({
      tracesSampleRate: 0.1,
    });
  });

  it('startSpan returns fn() result and does NOT call Sentry when uninitialized', () => {
    const svc = new SentryService(makeServiceLogger());
    const result = svc.startSpan('test.span', { op: 'db.query' }, () => 7);
    expect(result).toBe(7);
    expect(sentryStartSpanMock).not.toHaveBeenCalled();
  });

  it('startSpan wraps Sentry.startSpan when initialized', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    const result = svc.startSpan(
      'memory.search',
      { op: 'db.query', topK: 10 },
      () => 'ok',
    );
    expect(result).toBe('ok');
    expect(sentryStartSpanMock).toHaveBeenCalledTimes(1);
    expect(sentryStartSpanMock.mock.calls[0][0]).toMatchObject({
      name: 'memory.search',
      op: 'db.query',
      attributes: { op: 'db.query', topK: 10 },
    });
  });

  it('startSpan passes through a Promise return value', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    const result = svc.startSpan('memory.embed', { op: 'ai.embeddings' }, () =>
      Promise.resolve('async-ok'),
    );
    await expect(result).resolves.toBe('async-ok');
  });
});

describe('SentryService — opt-in lifecycle (#1695)', () => {
  const originalNodeEnv = process.env['NODE_ENV'];

  beforeEach(() => {
    jest.clearAllMocks();
    sentryCloseMock.mockImplementation(async () => true);
    delete process.env['NODE_ENV'];
  });

  afterAll(() => {
    if (originalNodeEnv === undefined) delete process.env['NODE_ENV'];
    else process.env['NODE_ENV'] = originalNodeEnv;
  });

  it('sends nothing before initialize: capture and breadcrumb are no-ops', () => {
    const svc = new SentryService(makeServiceLogger());
    expect(svc.isInitialized()).toBe(false);
    svc.captureException(new Error('boom'));
    svc.captureMessage('hello');
    svc.addBreadcrumb('category', 'message');
    expect(sentryInitMock).not.toHaveBeenCalled();
    expect(sentryStartSpanMock).not.toHaveBeenCalled();
  });

  it('reports off as soon as shutdown starts, so a re-enable during the close can initialize', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    let resolveClose: () => void = () => undefined;
    sentryCloseMock.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveClose = () => resolve(true);
        }),
    );
    const closing = svc.shutdown();
    expect(svc.isInitialized()).toBe(false);
    resolveClose();
    await closing;
    expect(sentryCloseMock).toHaveBeenCalledTimes(1);
  });

  it('initializes again after shutdown', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    await svc.shutdown();
    svc.initialize({ ...baseOptions, environment: 'production' });
    expect(sentryInitMock).toHaveBeenCalledTimes(2);
    expect(svc.isInitialized()).toBe(true);
  });

  type TestTransport = {
    send: (envelope: unknown) => PromiseLike<unknown>;
  };
  const transportOf = (callIndex: number): TestTransport => {
    const options = sentryInitMock.mock.calls[callIndex][0] as {
      transport: (opts: unknown) => TestTransport;
    };
    return options.transport({});
  };

  it('turns off client reports, which the SDK would send on its own', () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    expect(sentryInitMock.mock.calls[0][0]).toMatchObject({
      sendClientReports: false,
    });
  });

  it('sends through the SDK transport while reporting is on', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    await transportOf(0).send('event-1');
    expect(transportSendMock).toHaveBeenCalledWith('event-1');
  });

  it('drops every envelope from the moment shutdown starts, even if the flush is held or fails', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    const transport = transportOf(0);
    sentryCloseMock.mockImplementationOnce(async () => {
      throw new Error('flush failed');
    });
    await expect(svc.shutdown()).rejects.toThrow('flush failed');
    await transport.send('late-event');
    expect(transportSendMock).not.toHaveBeenCalled();
  });

  it('keeps the old client closed and the new client open after a re-enable during the close', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    const oldTransport = transportOf(0);
    let settleClose: () => void = () => undefined;
    sentryCloseMock.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          settleClose = () => resolve(true);
        }),
    );
    const closing = svc.shutdown();
    svc.initialize({ ...baseOptions, environment: 'production' });
    const newTransport = transportOf(1);
    settleClose();
    await closing;
    expect(svc.isInitialized()).toBe(true);
    await oldTransport.send('old-client-event');
    expect(transportSendMock).not.toHaveBeenCalled();
    await newTransport.send('new-client-event');
    expect(transportSendMock).toHaveBeenCalledTimes(1);
    expect(transportSendMock).toHaveBeenCalledWith('new-client-event');
    await svc.shutdown();
    await newTransport.send('after-second-opt-out');
    expect(transportSendMock).toHaveBeenCalledTimes(1);
  });

  it('keeps a client that failed to finish init closed', async () => {
    const svc = new SentryService(makeServiceLogger());
    let leaked: TestTransport | null = null;
    sentryInitMock.mockImplementationOnce((options: unknown) => {
      leaked = (
        options as { transport: (opts: unknown) => TestTransport }
      ).transport({});
      throw new Error('setup failed');
    });
    expect(() =>
      svc.initialize({ ...baseOptions, environment: 'production' }),
    ).toThrow('setup failed');
    expect(svc.isInitialized()).toBe(false);
    await (leaked as unknown as TestTransport).send('stray-event');
    expect(transportSendMock).not.toHaveBeenCalled();
  });

  it('drops breadcrumbs of a closed client and removes the Console integration', async () => {
    const svc = new SentryService(makeServiceLogger());
    svc.initialize({ ...baseOptions, environment: 'production' });
    const options = sentryInitMock.mock.calls[0][0] as {
      beforeBreadcrumb: (crumb: { message: string }) => unknown;
      integrations: (defaults: { name: string }[]) => { name: string }[];
    };
    const crumb = { message: 'while on' };
    expect(options.beforeBreadcrumb(crumb)).toBe(crumb);
    await svc.shutdown();
    expect(options.beforeBreadcrumb({ message: 'while off' })).toBeNull();
    expect(
      options
        .integrations([{ name: 'Console' }, { name: 'Http' }])
        .map((integration) => integration.name),
    ).toEqual(['Http']);
  });

  it('does not call the SDK close when it was never initialized', async () => {
    const svc = new SentryService(makeServiceLogger());
    await svc.shutdown();
    expect(sentryCloseMock).not.toHaveBeenCalled();
  });
});
