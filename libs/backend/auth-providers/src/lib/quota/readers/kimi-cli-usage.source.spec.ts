import { EventEmitter } from 'node:events';
import { spawn as nodeSpawn, type SpawnOptions } from 'node:child_process';
import { homedir } from 'node:os';
import { join, posix, win32 } from 'node:path';
import { createMockLogger } from '@ptah-extension/shared/testing';
import type { Logger } from '@ptah-extension/vscode-core';
import { SLOW_LIMIT_LOOKUP_DEADLINE_MS } from '@ptah-extension/shared';
import { FALLBACK_COLD_TIMEOUT_BACKOFF_MS } from './fallback-usage.constants';
import {
  KIMI_CLI_COLD_TIMEOUT_MS,
  KIMI_CLI_MAX_STDOUT_BYTES,
  KIMI_CLI_TIMEOUT_MS,
  resetKimiCliUsageForTests,
  createKimiCliExecutor,
  createKimiCliUsageReader,
  kimiCliArgs,
  kimiCliCandidates,
  kimiCliEnv,
  parseKimiReadyLine,
  parseKimiUsageOutput,
  readKimiCliUsage,
  type KimiCliUsageOptions,
  type KimiSpawn,
} from './kimi-cli-usage.source';

// The production spawn must never run in these specs; the harness injects its own.
jest.mock('node:child_process', () => ({
  ...jest.requireActual<typeof import('node:child_process')>('node:child_process'),
  spawn: jest.fn(),
}));

const TOKEN = 'kimi-ephemeral-token-0123456789abcdef0123456';
const ORIGIN = 'http://127.0.0.1:51234';

const readyLine = (overrides: Record<string, unknown> = {}): string =>
  JSON.stringify({
    origin: ORIGIN,
    ws_url: 'ws://127.0.0.1:51234/ws',
    token: TOKEN,
    kimi_agent_protocol_version: '1.0.0',
    ...overrides,
  });

const usageBody = (usages: Record<string, unknown>, extra: Record<string, unknown> = {}): string =>
  JSON.stringify({
    code: 0,
    msg: 'success',
    data: { kind: 'ok', quota: { usages, extraUsage: null } },
    request_id: 'req-1',
    ...extra,
  });

const ALL_WINDOWS_BODY = usageBody({
  limit5h: { usedRatio: 0.421, resetAt: '2026-12-01T18:00:00Z' },
  limit7d: { usedRatio: 0.1 },
  monthTotal: { usedRatio: 0.05, resetAt: '2027-01-01T00:00:00Z' },
  monthCode: { usedRatio: 0.05, resetAt: '2027-01-01T00:00:00Z' },
});

type FakeChild = EventEmitter & {
  pid: number | undefined;
  stdout: EventEmitter;
  exitCode: number | null;
  signalCode: NodeJS.Signals | null;
  kill: jest.Mock;
};

function fakeChild(pid: number | undefined): FakeChild {
  const child = Object.assign(new EventEmitter(), {
    pid, stdout: new EventEmitter(),
    exitCode: null as number | null, signalCode: null as NodeJS.Signals | null,
    kill: jest.fn(),
  });
  child.kill.mockImplementation(() => close(child, null));
  return child;
}

function close(child: FakeChild, code: number | null): void {
  if (child.exitCode !== null || child.signalCode !== null) return;
  if (code === null) child.signalCode = 'SIGKILL';
  else child.exitCode = code;
  child.emit('exit', code);
  child.emit('close', code);
}

interface Behaviour { (child: FakeChild): void; readonly noPid?: true }
// A promise tick, not `queueMicrotask`: fake timers replace `queueMicrotask`.
const soon = (run: () => void): void => void Promise.resolve().then(run);
const say = (text: string, then?: (child: FakeChild) => void): Behaviour => (child) => soon(() => {
  child.stdout.emit('data', Buffer.from(text));
  then?.(child);
});
const readyThenClose: Behaviour = (child) => soon(() => {
  child.stdout.emit('data', Buffer.from(`${readyLine()}\n`));
  // The fake server stays up until the shutdown request; the runner's
  // stopRun closes it, exactly like the real backstop.
});
const hang: Behaviour = () => undefined;
const notFound: Behaviour = Object.assign((child: FakeChild) => soon(() => {
  child.emit('error', Object.assign(new Error('spawn kimi ENOENT'), { code: 'ENOENT' }));
  close(child, -2);
}), { noPid: true as const });

interface FetchCall {
  readonly url: string;
  readonly init?: { method?: string; headers?: Record<string, string>; signal?: AbortSignal; redirect?: RequestRedirect };
}
type MockResponse = { status: number; body: string };
type FetchHandler = (call: FetchCall) => MockResponse | Promise<MockResponse>;

function fakeFetch(handler: FetchHandler) {
  const calls: FetchCall[] = [];
  const fetchFn = async (url: string, init?: FetchCall['init']) => {
    const call: FetchCall = { url, init };
    calls.push(call);
    const response = await handler(call);
    if (response.status === 302) {
      if (init?.redirect === 'error') throw new TypeError('unexpected redirect');
      calls.push({ url: 'http://example.invalid/redirect', init });
    }
    return new Response(response.body, { status: response.status });
  };
  return { calls, fetchFn: fetchFn as typeof fetch };
}

const SHUTDOWN_BODY = '{"code":0,"msg":"success","data":{"ok":true},"request_id":"req-2"}';
const usageThenShutdown = (body: string, status = 200): FetchHandler => (call) =>
  call.url.endsWith('/api/v1/oauth/usage')
    ? { status, body }
    : { status: 200, body: SHUTDOWN_BODY };

let testIndex = 0;
function harness(behaviours: Behaviour[], handler: FetchHandler = usageThenShutdown(ALL_WINDOWS_BODY)) {
  testIndex += 1;
  const logger = createMockLogger();
  const calls: Array<{ executable: string; args: string[]; options: SpawnOptions }> = [];
  const children: FakeChild[] = [];
  const spawnProcess = jest.fn((executable: string, args: string[], options: SpawnOptions) => {
    calls.push({ executable, args, options });
    const behaviour = behaviours[Math.min(calls.length - 1, behaviours.length - 1)];
    const child = fakeChild(behaviour.noPid ? undefined : 5151);
    children.push(child);
    behaviour(child);
    return child;
  });
  const { calls: fetchCalls, fetchFn } = fakeFetch(handler);
  const temporaryCwd = { create: jest.fn(async () => 'fake-kimi-usage-cwd'), remove: jest.fn(async () => undefined) };
  const killTree = jest.fn(async () => undefined);
  const options = (more: Partial<KimiCliUsageOptions> = {}): KimiCliUsageOptions => ({
    ownerKey: `kimi#cli-store:test-${testIndex}`,
    logger: logger as Partial<Logger> as Logger,
    env: { PATH: '/bin', KIMI_API_KEY: 'never-forwarded', MOONSHOT_API_KEY: 'never-forwarded' },
    executables: ['kimi'],
    spawnProcess: spawnProcess as unknown as KimiSpawn,
    fetchFn,
    pickPort: async () => 51234,
    killTree,
    temporaryCwd,
    ...more,
  });
  return { logger, calls, children, fetchCalls, spawnProcess, temporaryCwd, killTree, options };
}

const expectNoTokenAnywhere = (h: ReturnType<typeof harness>, reading: unknown): void => {
  expect(JSON.stringify(reading)).not.toContain(TOKEN);
  expect(JSON.stringify(h.logger.debug.mock.calls)).not.toContain(TOKEN);
  expect(JSON.stringify(h.logger.warn.mock.calls)).not.toContain(TOKEN);
  expect(JSON.stringify(h.calls.map((call) => call.args))).not.toContain(TOKEN);
};

describe('parseKimiReadyLine', () => {
  it('accepts the live-verified ready line', () => {
    expect(parseKimiReadyLine(readyLine(), 51234)).toEqual({ origin: ORIGIN, token: TOKEN });
  });
  it('rejects a line without a token, a non-loopback origin or non-JSON', () => {
    expect(parseKimiReadyLine(readyLine({ token: '' }), 51234)).toBeUndefined();
    expect(parseKimiReadyLine(readyLine({ origin: 'http://192.168.1.10:51234' }), 51234)).toBeUndefined();
    expect(parseKimiReadyLine(readyLine({ origin: 'ws://127.0.0.1:51234' }), 51234)).toBeUndefined();
    expect(parseKimiReadyLine('kimi web listening on 51234', 51234)).toBeUndefined();
    expect(parseKimiReadyLine('{"log":"starting"}', 51234)).toBeUndefined();
  });
  it.each(['http://127.0.0.1:51235', `${ORIGIN}/evil?x=1`, `${ORIGIN}/?x=1`, `${ORIGIN}/#fragment`])(
    'rejects a ready origin outside the selected bare listener: %s', (origin) => {
      expect(parseKimiReadyLine(readyLine({ origin }), 51234)).toBeUndefined();
    },
  );
});

describe('parseKimiUsageOutput', () => {
  const envelope = (body: string, status = 200) => JSON.stringify({ kind: 'usage', status, body });

  it('maps windows with provider-api sources and collapses duplicate monthly quota', () => {
    const output = parseKimiUsageOutput(envelope(ALL_WINDOWS_BODY), 1_000);
    expect(output?.kind).toBe('windows');
    const windows = output?.kind === 'windows' ? output.windows : [];
    expect(windows.map((window) => [window.key, window.kind, window.label])).toEqual([
      ['five_hour', 'five_hour', '5 Hour'],
      ['weekly', 'weekly', 'Weekly'],
      ['monthly', 'monthly', 'Monthly'],
    ]);
    expect(windows[0]).toMatchObject({
      durationMins: 300,
      used: { kind: 'percent', percent: 42.1 },
      usedSource: 'provider-api',
      usedObservedAt: 1_000,
      resetsAt: Date.parse('2026-12-01T18:00:00Z'),
      resetSource: 'provider-api',
      observedAt: 1_000,
    });
    expect(windows[1]).toMatchObject({ durationMins: 10_080, used: { kind: 'percent', percent: 10 } });
    expect(windows[1]?.resetsAt).toBeUndefined();
    expect(windows[2]).toMatchObject({
      used: { kind: 'percent', percent: 5 },
      usedSource: 'provider-api',
      resetsAt: Date.parse('2027-01-01T00:00:00Z'),
      resetSource: 'provider-api',
    });
  });

  it.each([
    { usedRatio: 0.0501, resetAt: '2027-01-01T00:00:00Z' },
    { usedRatio: 0.05, resetAt: '2027-01-02T00:00:00Z' },
    { usedRatio: 0.05 },
  ])('keeps a distinct code quota (%j)', (monthCode) => {
    const monthTotal = { usedRatio: 0.05, resetAt: '2027-01-01T00:00:00Z' };
    const output = parseKimiUsageOutput(envelope(usageBody({ monthTotal, monthCode })), 5);
    expect(output?.kind === 'windows' && output.windows.map((window) => window.key))
      .toEqual(['monthly', 'other:monthCode']);
  });

  it('keeps the code quota when it is the only monthly entry', () => {
    const output = parseKimiUsageOutput(envelope(usageBody({ monthCode: { usedRatio: 0.05 } })), 5);
    expect(output?.kind === 'windows' && output.windows.map((window) => window.key))
      .toEqual(['other:monthCode']);
  });

  it('reads whichever keys are present and tolerates extraUsage: null', () => {
    const output = parseKimiUsageOutput(envelope(usageBody({ limit5h: { usedRatio: 1.04 } })), 5);
    expect(output).toEqual({
      kind: 'windows',
      windows: [expect.objectContaining({ key: 'five_hour', used: { kind: 'percent', percent: 100 } })],
    });
  });

  it('maps data.kind error to not-signed-in, never to available', () => {
    const body = JSON.stringify({ code: 0, msg: 'success', data: { kind: 'error' }, request_id: 'r' });
    expect(parseKimiUsageOutput(envelope(body), 1)).toEqual({ kind: 'failed', reason: 'cli-not-signed-in' });
  });

  it.each([
    usageBody({}, { data: { kind: 'ok' } }),
    usageBody({}, { data: { kind: 'ok', quota: {} } }),
    usageBody({}, { code: 1 }),
  ])('rejects an invalid success envelope: %s', (body) => {
    expect(parseKimiUsageOutput(envelope(body), 1)).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
  });

  it('maps a 404 to unsupported and other non-200 to exit-error', () => {
    expect(parseKimiUsageOutput(envelope('not found', 404), 1)).toEqual({ kind: 'unsupported' });
    expect(parseKimiUsageOutput(envelope('oops', 500), 1)).toEqual({ kind: 'failed', reason: 'cli-exit-error' });
  });

  it('maps a malformed body to parse-failed and a malformed envelope to undefined', () => {
    expect(parseKimiUsageOutput(envelope('not json'), 1)).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
    expect(parseKimiUsageOutput(envelope('{"code":0}'), 1)).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
    expect(parseKimiUsageOutput('not json', 1)).toBeUndefined();
    expect(parseKimiUsageOutput('{"kind":"mystery"}', 1)).toBeUndefined();
  });

  it('maps the executor close envelopes', () => {
    expect(parseKimiUsageOutput('{"kind":"no-ready-line"}', 1)).toEqual({ kind: 'unsupported' });
    expect(parseKimiUsageOutput('{"kind":"bad-ready-line"}', 1)).toEqual({ kind: 'failed', reason: 'cli-parse-failed' });
    expect(parseKimiUsageOutput('{"kind":"fetch-failed"}', 1)).toEqual({ kind: 'failed', reason: 'cli-unavailable' });
  });
});

describe('createKimiCliExecutor', () => {
  it('resolves the usage envelope without the token and shuts down with the bearer token', async () => {
    const { calls: fetchCalls, fetchFn } = fakeFetch(usageThenShutdown(ALL_WINDOWS_BODY));
    const spawnProcess = jest.fn(() => {
      const child = fakeChild(5151);
      readyThenClose(child);
      return child;
    });
    const executor = createKimiCliExecutor({
      env: { PATH: '/bin' }, fetchFn, spawnProcess: spawnProcess as unknown as KimiSpawn,
    });
    const handle = executor.start('kimi', [...kimiCliArgs(51234)], 'cwd');
    const output = await handle.result;
    expect(output).toContain('limit5h');
    expect(output).not.toContain(TOKEN);
    expect(JSON.parse(output)).toMatchObject({ kind: 'usage', status: 200 });
    const [usage, shutdown] = fetchCalls;
    expect(usage?.url).toBe(`${ORIGIN}/api/v1/oauth/usage`);
    expect(usage?.init?.method).toBeUndefined();
    expect(usage?.init?.headers?.authorization).toBe(`Bearer ${TOKEN}`);
    expect(shutdown?.url).toBe(`${ORIGIN}/api/v1/shutdown`);
    expect(shutdown?.init?.method).toBe('POST');
    expect(shutdown?.init?.headers?.authorization).toBe(`Bearer ${TOKEN}`);
  });

  it('still resolves the usage answer when the shutdown request fails', async () => {
    const { fetchFn } = fakeFetch((call) => {
      if (call.url.endsWith('/api/v1/shutdown')) throw new Error('socket hangup');
      return { status: 200, body: ALL_WINDOWS_BODY };
    });
    const spawnProcess = jest.fn(() => {
      const child = fakeChild(5151);
      readyThenClose(child);
      return child;
    });
    const executor = createKimiCliExecutor({
      env: {}, fetchFn, spawnProcess: spawnProcess as unknown as KimiSpawn,
    });
    const output = await executor.start('kimi', [...kimiCliArgs(51234)], 'cwd').result;
    expect(JSON.parse(output)).toMatchObject({ kind: 'usage', status: 200 });
  });

  it('resolves the usage answer without waiting for a slow shutdown to settle', async () => {
    let resolveShutdown!: (response: MockResponse) => void;
    const shutdownResponse = new Promise<MockResponse>((resolve) => { resolveShutdown = resolve; });
    const { fetchFn, calls: fetchCalls } = fakeFetch((call) =>
      call.url.endsWith('/api/v1/shutdown') ? shutdownResponse : { status: 200, body: ALL_WINDOWS_BODY });
    const spawnProcess = jest.fn(() => {
      const child = fakeChild(5151);
      readyThenClose(child);
      return child;
    });
    const executor = createKimiCliExecutor({
      env: {}, fetchFn, spawnProcess: spawnProcess as unknown as KimiSpawn,
    });
    const output = await executor.start('kimi', [...kimiCliArgs(51234)], 'cwd').result;
    // The usage answer resolved above even though the shutdown call below is
    // still pending: a stalling shutdown must never discard a valid read.
    expect(JSON.parse(output)).toMatchObject({ kind: 'usage', status: 200 });
    expect(fetchCalls.map((call) => call.url)).toEqual([
      `${ORIGIN}/api/v1/oauth/usage`, `${ORIGIN}/api/v1/shutdown`,
    ]);
    resolveShutdown({ status: 200, body: SHUTDOWN_BODY });
  });

  it('aborts an in-flight usage fetch on kill without issuing shutdown', async () => {
    const h = harness([readyThenClose], ({ init }) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true });
    }));
    const executor = createKimiCliExecutor({ env: {}, fetchFn: h.options().fetchFn,
      spawnProcess: h.options().spawnProcess });
    const handle = executor.start('kimi', kimiCliArgs(51234), 'cwd');
    await Promise.resolve();
    expect(h.fetchCalls).toHaveLength(1);
    const signal = h.fetchCalls[0]?.init?.signal;
    expect(signal?.aborted).toBe(false);

    handle.kill();

    expect(signal?.aborted).toBe(true);
    expect(JSON.parse(await handle.result)).toEqual({ kind: 'fetch-failed' });
    expect(h.fetchCalls).toHaveLength(1);
  });

  it('resolves a no-ready-line envelope when the child closes silently', async () => {
    const spawnProcess = jest.fn(() => {
      const child = fakeChild(5151);
      soon(() => close(child, 1));
      return child;
    });
    const executor = createKimiCliExecutor({ env: {}, spawnProcess: spawnProcess as unknown as KimiSpawn });
    const output = await executor.start('kimi', [...kimiCliArgs(51234)], 'cwd').result;
    expect(JSON.parse(output)).toEqual({ kind: 'no-ready-line' });
  });
});

describe('readKimiCliUsage', () => {
  it('establishes an empty window set when the usages object has no known keys', async () => {
    const h = harness([readyThenClose], usageThenShutdown(usageBody({ futureWindow: { usedRatio: 0.1 } })));
    expect(await readKimiCliUsage(undefined, h.options())).toMatchObject({
      status: 'available', windowSetEstablished: true, windows: [],
    });
  });

  it('rejects an oversized usage body before attempting shutdown', async () => {
    const body = usageBody({ limit5h: { usedRatio: 0.1 } }, { msg: '界'.repeat(KIMI_CLI_MAX_STDOUT_BYTES / 2) });
    const h = harness([readyThenClose], usageThenShutdown(body));
    expect(await readKimiCliUsage(undefined, h.options())).toMatchObject({
      status: 'service-unavailable', statusReason: 'cli-unavailable', windowSetEstablished: false,
    });
    expect(h.fetchCalls).toHaveLength(1);
  });

  it.each([
    { route: '/usage', status: 'service-unavailable', callCount: 1 },
    { route: '/shutdown', status: 'available', callCount: 2 },
  ])('rejects a redirect from $route without following it', async ({ route, status, callCount }) => {
    const h = harness([readyThenClose], (call) => call.url.endsWith(route)
      ? { status: 302, body: '' }
      : usageThenShutdown(ALL_WINDOWS_BODY)(call));
    expect(await readKimiCliUsage(undefined, h.options())).toMatchObject({ status });
    expect(h.fetchCalls).toHaveLength(callCount);
    expect(h.fetchCalls.every(({ init }) => init?.redirect === 'error')).toBe(true);
  });

  it('reads the windows through a guarded spawn and removes the temporary directory', async () => {
    const h = harness([readyThenClose]);
    const reading = await readKimiCliUsage(undefined, h.options());
    expect(reading).toMatchObject({
      status: 'available', source: 'provider-cli', windowSetEstablished: true,
    });
    expect(reading.windows.map((window) => window.key)).toEqual([
      'five_hour', 'weekly', 'monthly',
    ]);
    expect(h.calls).toHaveLength(1);
    const [{ executable, args, options: spawnOptions }] = h.calls;
    expect(executable).toBe('kimi');
    expect(args).toEqual(['web', '--json', '--port', '51234']);
    expect(args).not.toContain('-p');
    expect(args).not.toContain('--print');
    expect(spawnOptions).toMatchObject({ shell: false, windowsHide: true, cwd: 'fake-kimi-usage-cwd',
      stdio: ['ignore', 'pipe', 'ignore'] });
    expect(spawnOptions.env).toEqual({ PATH: '/bin' });
    expect(h.fetchCalls.map((call) => call.url)).toEqual([
      `${ORIGIN}/api/v1/oauth/usage`, `${ORIGIN}/api/v1/shutdown`,
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    expect(h.temporaryCwd.remove).toHaveBeenCalledWith('fake-kimi-usage-cwd');
    expectNoTokenAnywhere(h, reading);
  });

  it('finds the ready line after a banner or log line', async () => {
    const h = harness([say('kimi web server starting, please wait...\n{"log":"bind ok"}\n', (child) =>
      child.stdout.emit('data', Buffer.from(`${readyLine()}\n`)))]);
    const reading = await readKimiCliUsage(undefined, h.options());
    expect(reading.status).toBe('available');
    expectNoTokenAnywhere(h, reading);
  });

  it('reports a malformed ready line as a parse failure', async () => {
    const h = harness([say('this is not the ready line\n', (child) => close(child, 0))]);
    expect(await readKimiCliUsage(undefined, h.options()))
      .toMatchObject({ status: 'service-unavailable', statusReason: 'cli-parse-failed', windows: [] });
  });

  it('reports a silent close before the ready line as an unsupported version', async () => {
    const h = harness([(child) => soon(() => close(child, 1))]);
    expect(await readKimiCliUsage(undefined, h.options()))
      .toMatchObject({ status: 'cli-version-unsupported', windows: [] });
  });

  it('reports a 404 on the usage route as an unsupported version', async () => {
    const h = harness([readyThenClose], usageThenShutdown('not found', 404));
    expect(await readKimiCliUsage(undefined, h.options()))
      .toMatchObject({ status: 'cli-version-unsupported', windows: [] });
  });

  it('reports data.kind error as not signed in', async () => {
    const body = JSON.stringify({ code: 0, msg: 'success', data: { kind: 'error' }, request_id: 'r' });
    const h = harness([readyThenClose], usageThenShutdown(body));
    const reading = await readKimiCliUsage(undefined, h.options());
    expect(reading).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-not-signed-in', windows: [] });
    expectNoTokenAnywhere(h, reading);
  });

  it('reports an unreachable server as unavailable without throwing the token', async () => {
    const h = harness([readyThenClose], () => {
      throw new Error(`connect ECONNREFUSED ${ORIGIN}`);
    });
    const reading = await readKimiCliUsage(undefined, h.options());
    expect(reading).toMatchObject({ status: 'service-unavailable', statusReason: 'cli-unavailable' });
    expectNoTokenAnywhere(h, reading);
  });

  it('kills a run that never prints the ready line within its window', async () => {
    jest.useFakeTimers();
    try {
      const h = harness([hang]);
      const pending = readKimiCliUsage(undefined, h.options());
      await jest.advanceTimersByTimeAsync(KIMI_CLI_COLD_TIMEOUT_MS + 1_000);
      expect(await pending).toMatchObject({ statusReason: 'cli-timeout' });
      expect(h.killTree).toHaveBeenCalledWith(5151);
      expect(h.children[0]?.kill).toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('gives cold reads the longer window and carries the retry instant onto the reading', async () => {
    resetKimiCliUsageForTests();
    jest.useFakeTimers();
    try {
      const h = harness([hang]);
      let settled = false;
      const pending = readKimiCliUsage(undefined, h.options({ now: () => 5_000 }));
      void pending.then(() => { settled = true; });
      await jest.advanceTimersByTimeAsync(KIMI_CLI_TIMEOUT_MS + 1_000);
      expect(settled).toBe(false);
      await jest.advanceTimersByTimeAsync(KIMI_CLI_COLD_TIMEOUT_MS - KIMI_CLI_TIMEOUT_MS);
      const retryAfter = 5_000 + FALLBACK_COLD_TIMEOUT_BACKOFF_MS;
      expect(await pending).toMatchObject({ statusReason: 'cli-timeout', retryAfter });
      expect(await readKimiCliUsage(undefined, h.options({ now: () => 6_000 })))
        .toMatchObject({ status: 'service-unavailable', statusReason: 'cli-backoff', retryAfter });
      expect(h.spawnProcess).toHaveBeenCalledTimes(1);
    } finally {
      jest.useRealTimers();
    }
  });

  it('returns to the normal window after a successful read', async () => {
    resetKimiCliUsageForTests();
    const warm = harness([readyThenClose]);
    expect((await readKimiCliUsage(undefined, warm.options())).status).toBe('available');
    jest.useFakeTimers();
    try {
      const h = harness([hang]);
      const pending = readKimiCliUsage(undefined, h.options());
      await jest.advanceTimersByTimeAsync(KIMI_CLI_TIMEOUT_MS + 1_000);
      expect(await pending).toMatchObject({ statusReason: 'cli-timeout' });
    } finally {
      jest.useRealTimers();
    }
  });

  it('keeps the cold window inside the slow-lane lookup deadline', () => {
    expect(KIMI_CLI_COLD_TIMEOUT_MS).toBeGreaterThan(KIMI_CLI_TIMEOUT_MS);
    expect(KIMI_CLI_COLD_TIMEOUT_MS).toBeLessThan(SLOW_LIMIT_LOOKUP_DEADLINE_MS);
  });

  it('shares one spawned server between concurrent reads', async () => {
    const h = harness([readyThenClose]);
    const shared = h.options();
    const [first, second] = await Promise.all([
      readKimiCliUsage(undefined, shared), readKimiCliUsage(undefined, shared),
    ]);
    expect(first.status).toBe('available');
    expect(second.status).toBe('available');
    expect(h.spawnProcess).toHaveBeenCalledTimes(1);
    expect(h.fetchCalls.filter((call) => call.url.endsWith('/oauth/usage'))).toHaveLength(1);
  });

  it('keeps a shared read alive when its first caller aborts', async () => {
    let usageStarted!: () => void;
    const started = new Promise<void>((resolve) => { usageStarted = resolve; });
    let sendUsage!: (response: MockResponse) => void;
    const usage = new Promise<MockResponse>((resolve) => { sendUsage = resolve; });
    const h = harness([readyThenClose], ({ url }) => {
      if (url.endsWith('/shutdown')) return { status: 200, body: SHUTDOWN_BODY };
      usageStarted();
      return usage;
    });
    const controller = new AbortController();
    const shared = h.options();
    const first = readKimiCliUsage(controller.signal, shared);
    const second = readKimiCliUsage(undefined, shared);
    await started;

    controller.abort();
    expect(await first).toMatchObject({ status: 'service-unavailable' });
    sendUsage({ status: 200, body: ALL_WINDOWS_BODY });

    expect(await second).toMatchObject({ status: 'available', windowSetEstablished: true });
    expect(h.spawnProcess).toHaveBeenCalledTimes(1);
  });

  it('reuses the cached reading, and a manual refresh bypasses it', async () => {
    const h = harness([readyThenClose]);
    expect((await readKimiCliUsage(undefined, h.options())).status).toBe('available');
    expect((await readKimiCliUsage(undefined, h.options())).status).toBe('available');
    expect(h.spawnProcess).toHaveBeenCalledTimes(1);
    expect((await readKimiCliUsage(undefined, h.options({ refresh: true }))).status).toBe('available');
    expect(h.spawnProcess).toHaveBeenCalledTimes(2);
  });

  it('reports a missing binary without spawning', async () => {
    const h = harness([notFound]);
    expect(await readKimiCliUsage(undefined, h.options({ executables: [] })))
      .toMatchObject({ statusReason: 'cli-not-found' });
    expect(h.spawnProcess).not.toHaveBeenCalled();
    expect(await readKimiCliUsage(undefined, h.options()))
      .toMatchObject({ statusReason: 'cli-not-found' });
  });

  it('tries the next candidate when one is missing', async () => {
    const h = harness([notFound, readyThenClose]);
    const reading = await readKimiCliUsage(undefined, h.options({ executables: ['kimi', 'C:/Users/dev/.kimi-code/bin/kimi.exe'] }));
    expect(reading.status).toBe('available');
    expect(h.calls.map((call) => call.executable)).toEqual(['kimi', 'C:/Users/dev/.kimi-code/bin/kimi.exe']);
  });
});

describe('createKimiCliUsageReader', () => {
  it.each(['cli-store', 'unknown'] as const)('refuses a nonmatching %s owner without spawning', async (identityKind) => {
    const reader = createKimiCliUsageReader(createMockLogger() as Partial<Logger> as Logger);
    const reading = await reader({
      target: {
        providerId: 'kimi',
        ownerRef: {
          providerId: 'kimi', identityKind,
          key: 'kimi#cli-store:0000000000000000', label: 'Kimi Code CLI login',
        },
      },
      refresh: false,
    });
    expect(reading).toMatchObject({ status: 'service-unavailable', sourceInvalid: true, windows: [] });
    expect(jest.mocked(nodeSpawn)).not.toHaveBeenCalled();
  });
});

describe('kimi process inputs', () => {
  it('never builds prompt-mode arguments', () => {
    expect(kimiCliArgs(51234)).toEqual(['web', '--json', '--port', '51234']);
    expect(kimiCliArgs(51234)).not.toContain('-p');
    expect(kimiCliArgs(51234)).not.toContain('--print');
  });

  it('Windows: the first kimi.exe on PATH, then the install directory; a .cmd shim is skipped', () => {
    const files = new Set(['C:\\tools\\kimi.exe', 'C:\\Users\\dev\\.kimi-code\\bin\\kimi.exe']);
    expect(kimiCliCandidates({ Path: 'C:\\shims;"C:\\tools"', USERPROFILE: 'C:\\Users\\dev' },
      'win32', (path) => files.has(path)))
      .toEqual(['C:\\tools\\kimi.exe', 'C:\\Users\\dev\\.kimi-code\\bin\\kimi.exe']);
    expect(kimiCliCandidates({ PATH: 'C:\\shims', USERPROFILE: 'C:\\Users\\dev' },
      'win32', (path) => path === 'C:\\shims\\kimi.cmd')).toEqual([]);
  });

  it('POSIX: falls back to the installer binary when spawning kimi on PATH fails', async () => {
    const installed = join(homedir(), '.kimi-code', 'bin', 'kimi');
    expect(kimiCliCandidates({}, 'linux', () => false)).toEqual(['kimi']);
    const executables = kimiCliCandidates({ PATH: '/empty' }, 'linux', (path) => path === installed);
    const h = harness([notFound, readyThenClose]);
    expect(await readKimiCliUsage(undefined, h.options({ executables }))).toMatchObject({ status: 'available' });
    expect(h.calls.map(({ executable }) => executable)).toEqual(['kimi', installed]);
  });

  it('POSIX: resolves a relative PATH entry against the host cwd, not a later runner cwd', () => {
    const resolved = posix.join('/host/cwd', 'shims', 'kimi');
    expect(kimiCliCandidates({ PATH: 'shims' }, 'linux', (path) => path === resolved, '/host/cwd'))
      .toEqual([resolved]);
    // An absolute PATH entry is used as-is; the host cwd is irrelevant to it.
    expect(kimiCliCandidates({ PATH: '/abs/shims' }, 'linux', (path) => path === '/abs/shims/kimi', '/host/cwd'))
      .toEqual(['/abs/shims/kimi']);
  });

  it('Windows: resolves a relative PATH entry against the host cwd, not a later runner cwd', () => {
    const resolved = win32.join('C:\\host\\cwd', 'shims', 'kimi.exe');
    expect(kimiCliCandidates({ PATH: 'shims', USERPROFILE: 'C:\\Users\\dev' }, 'win32',
      (path) => path === resolved, 'C:\\host\\cwd')).toEqual([resolved]);
  });

  it('forwards only the allow-listed environment, without provider keys', () => {
    expect(kimiCliEnv({ Path: 'p', SystemRoot: 'C:\\Windows', HOME: '/h', KIMI_CODE_HOME: '/k',
      KIMI_API_KEY: 'k', MOONSHOT_API_KEY: 'k', ANTHROPIC_API_KEY: 'k', PTAH_SESSION_ID: 's' }))
      .toEqual({ Path: 'p', SystemRoot: 'C:\\Windows', HOME: '/h', KIMI_CODE_HOME: '/k' });
  });

  it('caps the stdout kept while waiting for the ready line', async () => {
    const h = harness([say('x'.repeat(KIMI_CLI_MAX_STDOUT_BYTES + 1))]);
    expect(await readKimiCliUsage(undefined, h.options()))
      .toMatchObject({ statusReason: 'cli-parse-failed' });
  });
});
