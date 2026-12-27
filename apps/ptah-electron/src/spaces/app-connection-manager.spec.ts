import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { createServer, type ServerResponse } from 'node:http';
import * as os from 'node:os';
import * as path from 'node:path';
import { createInterface } from 'node:readline';
import { createMockStateStorage } from '@ptah-extension/platform-core/testing';
import {
  ElectronSecretStorage,
  type SafeStorageApi,
} from '@ptah-extension/platform-electron';
import { spaceKeyFromDigest } from '@ptah-extension/shared/mcp-apps-contracts';
import { AppConnectionManager } from './app-connection-manager';
import {
  SpaceConnectionStore,
  spaceAllowedHostsKey,
  spaceConnectionHost,
  spaceLastPathKey,
  spaceManifestKey,
} from './space-connection-store';
import {
  SPACE_REGISTRY_MAX_BYTES,
  SpaceDocumentRegistry,
} from './space-document-registry';
import { SPACE_APP_MIME_TYPE } from './space-document-source';

interface SampleState {
  readonly records: ReadonlyArray<{ id: string; status: string }>;
  readonly calls: Readonly<Record<string, number>>;
  readonly initializes: ReadonlyArray<Record<string, unknown>>;
  readonly redirectTargetRequests: ReadonlyArray<{
    method: string;
    hasAuthorization: boolean;
  }>;
}

type SampleFault = { target?: string } & (
  | { kind: 'unauthorized' | 'expire-session' | 'drop' }
  | { kind: 'delay'; delayMs: number }
  | { kind: 'redirect'; status: 307 | 308; method?: 'GET' | 'POST' }
);

interface SampleApp {
  readonly mcpUrl: string;
  readonly appKey: string;
  readonly agentKey: string;
  control: {
    state(): Promise<SampleState>;
    fault(fault: SampleFault): Promise<void>;
    reset(): Promise<void>;
  };
  stop(): Promise<void>;
}

async function startSampleApp(): Promise<SampleApp> {
  const serverPath = path.resolve(
    __dirname,
    '../../../ptah-electron-e2e/src/support/spaces-sample-app/server.mjs',
  );
  const child = spawn(process.execPath, [serverPath], {
    stdio: ['pipe', 'pipe', 'inherit'],
  });
  const exited = new Promise<void>((resolve) =>
    child.once('exit', () => resolve()),
  );
  const lines = createInterface({ input: child.stdout });
  const ready = await new Promise<{
    mcpUrl: string;
    controlUrl: string;
    appKey: string;
    agentKey: string;
  }>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error('Sample app timeout')),
      20_000,
    );
    lines.once('line', (line) => {
      clearTimeout(timer);
      resolve(JSON.parse(line) as never);
    });
    child.once('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error(`Sample app exited ${code}`));
    });
  });

  async function ctrl<T>(route: string, body?: unknown): Promise<T> {
    const res = await fetch(`${ready.controlUrl}/${route}`, {
      method: body === undefined ? 'GET' : 'POST',
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`Control ${route} HTTP ${res.status}`);
    return (await res.json()) as T;
  }

  return {
    mcpUrl: ready.mcpUrl,
    appKey: ready.appKey,
    agentKey: ready.agentKey,
    control: {
      state: () => ctrl<SampleState>('state'),
      fault: async (f) => {
        await ctrl('fault', f);
      },
      reset: async () => {
        await ctrl('reset', {});
      },
    },
    stop: async () => {
      lines.close();
      child.stdin.end();
      await exited;
    },
  };
}

function fakeSafeStorage(): SafeStorageApi {
  return {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'gnome_libsecret',
    encryptString: (text) =>
      Buffer.from(`v11${Buffer.from(text).toString('hex')}`),
    decryptString: (data) =>
      Buffer.from(data.toString().slice(3), 'hex').toString(),
  };
}

const dirs: string[] = [];
const platformDesc = Object.getOwnPropertyDescriptor(
  process,
  'platform',
) as PropertyDescriptor;

/** Yields to real I/O until `condition` holds; the deadline only stops a hang. */
async function until(
  condition: () => boolean | Promise<boolean>,
): Promise<void> {
  const deadline = Date.now() + 4_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error('Condition never held');
    await new Promise((r) => setImmediate(r));
  }
}

const heldTimerRestores: Array<() => void> = [];

/**
 * Holds every `setTimeout` of the given delays until the test fires it, so
 * that runner speed cannot fire it. Other delays stay real. `now` is the
 * manager clock that matches the held timers.
 */
function holdTimers(...delays: number[]) {
  const realSetTimeout = globalThis.setTimeout;
  const realClearTimeout = globalThis.clearTimeout;
  const held = new Map<
    ReturnType<typeof setTimeout>,
    { delayMs: number; run: () => void }
  >();
  let nowMs = 1_000_000;

  const setSpy = jest.spyOn(globalThis, 'setTimeout').mockImplementation(((
    run: (...a: unknown[]) => void,
    ms?: number,
    ...args: unknown[]
  ) => {
    if (ms === undefined || !delays.includes(ms)) {
      return realSetTimeout(run, ms, ...args);
    }
    const handle = realSetTimeout(() => undefined, 2_147_483_647);
    handle.unref();
    held.set(handle, { delayMs: ms, run: () => run(...args) });
    return handle;
  }) as typeof setTimeout);
  const clearSpy = jest.spyOn(globalThis, 'clearTimeout').mockImplementation(((
    handle: ReturnType<typeof setTimeout>,
  ) => {
    held.delete(handle);
    realClearTimeout(handle);
  }) as typeof clearTimeout);

  heldTimerRestores.push(() => {
    for (const handle of held.keys()) realClearTimeout(handle);
    held.clear();
    setSpy.mockRestore();
    clearSpy.mockRestore();
  });

  const pending = (delayMs: number) =>
    [...held].filter(([, t]) => t.delayMs === delayMs).map(([h]) => h);

  return {
    now: () => nowMs,
    pending,
    /** Advances the clock by `delayMs` and runs the timers of that delay. */
    fire(delayMs: number): void {
      const due = pending(delayMs);
      if (due.length === 0) throw new Error(`No pending ${delayMs} ms timer`);
      nowMs += delayMs;
      for (const handle of due) {
        const timer = held.get(handle);
        if (!timer) continue;
        realClearTimeout(handle);
        held.delete(handle);
        timer.run();
      }
    },
  };
}

/** A real `fetch` that counts, per HTTP method, the bodies read to their end. */
function observeBodyEnds() {
  const ended: Record<string, number> = {};
  const observed: typeof fetch = async (input, init) => {
    const res = await fetch(input, init);
    const method = init?.method ?? 'GET';
    if (!res.body) return res;
    const body = res.body.pipeThrough(
      new TransformStream({
        flush: () => {
          ended[method] = (ended[method] ?? 0) + 1;
        },
      }),
    );
    return new Response(body, { status: res.status, headers: res.headers });
  };
  return { fetch: observed, ended: (method: string) => ended[method] ?? 0 };
}

afterEach(() => {
  for (const restore of heldTimerRestores.splice(0)) restore();
});

async function createHarness(
  options: {
    requestTimeoutMs?: number;
    manifestPollMs?: number;
    offlineBackoffMs?: readonly number[];
    reportStateThrottleMs?: number;
    now?: () => number;
    fetch?: typeof fetch;
    clearOriginData?: jest.Mock<Promise<void>, [string]>;
  } = {},
) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'ptah-acm-'));
  dirs.push(dir);
  Object.defineProperty(process, 'platform', {
    ...platformDesc,
    value: 'linux',
  });

  const secrets = new ElectronSecretStorage(dir, fakeSafeStorage());
  const state = createMockStateStorage();
  const logger = { warn: jest.fn(), error: jest.fn() };
  const clearOriginData =
    options.clearOriginData ?? jest.fn(async (_host: string) => undefined);
  const registry = new SpaceDocumentRegistry();
  const teardowns: Array<{
    instanceId: string;
    spaceId: string;
    host: string;
    spaceKey: string;
  }> = [];

  const ref: { manager?: AppConnectionManager } = {};
  const store = new SpaceConnectionStore({
    state,
    secrets,
    clearOriginData,
    logger,
    onBeforeRemove: (id) => ref.manager?.teardownConnection(id),
    onAfterRemove: (host) => {
      registry.evictHost(host);
    },
    onConnectionSaved: (c) => ref.manager?.onConnectionUpdated(c),
  });
  const manager = new AppConnectionManager({
    store,
    state,
    registry,
    logger,
    fetch: options.fetch,
    requestTimeoutMs: options.requestTimeoutMs,
    manifestPollMs: options.manifestPollMs,
    offlineBackoffMs: options.offlineBackoffMs,
    reportStateThrottleMs: options.reportStateThrottleMs,
    now: options.now,
    onSpaceTeardown: (ev) => teardowns.push(ev),
  });
  ref.manager = manager;

  const addConnection = async (serverUrl: string, key?: string) => {
    const res = await store.saveConnection({ name: 'Sample', serverUrl, key });
    if (!res.ok) throw new Error(res.reason);
    return res.connection;
  };

  return {
    store,
    manager,
    registry,
    state,
    secrets,
    logger,
    clearOriginData,
    teardowns,
    addConnection,
  };
}

describe('AppConnectionManager (with real B1 sample server)', () => {
  let app: SampleApp;
  const activeManagers: AppConnectionManager[] = [];

  beforeAll(async () => {
    app = await startSampleApp();
  }, 30_000);

  afterAll(async () => {
    await app.stop();
  });

  beforeEach(async () => {
    await app.control.reset();
  });

  afterEach(async () => {
    Object.defineProperty(process, 'platform', platformDesc);
    await Promise.all(activeManagers.splice(0).map((m) => m.dispose()));
    await Promise.all(
      dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    );
  });

  it('announces UI extension capabilities, discovers Spaces, opens one-shot doc, and proxies app tools', async () => {
    const h = await createHarness();
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);

    const listed = await h.manager.listSpaces({});
    expect(listed.connections).toEqual([
      { connectionId: conn.id, state: 'connected' },
    ]);
    expect(listed.spaces).toHaveLength(1);
    const [space] = listed.spaces;
    const expectedKey = spaceKeyFromDigest(
      createHash('sha256').update('open_dashboard').digest(),
    );
    expect(space.spaceId).toBe(`${conn.id}:open_dashboard`);
    expect(space.spaceKey).toBe(expectedKey);
    expect(space.manifest?.home).toBe('/overview');

    const sampleState = await app.control.state();
    expect(sampleState.initializes[0]).toMatchObject({
      extensions: {
        'io.modelcontextprotocol/ui': {
          mimeTypes: [SPACE_APP_MIME_TYPE],
        },
      },
    });

    // Opens with manifest.home when no lastPath exists.
    const opened = await h.manager.openSpace({ spaceId: space.spaceId });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.host).toBe(spaceConnectionHost(conn.id, conn.serverUrl));
    expect(opened.spaceKey).toBe(expectedKey);
    expect(opened.toolInfo.name).toBe('open_dashboard');
    expect(opened.launchResult).toMatchObject({
      structuredContent: {
        path: '/overview',
        sample: { openedBy: 'spaces-sample-app' },
      },
    });

    // One-shot document registration in SpaceDocumentRegistry.
    expect(h.registry.isOpen(opened.host, opened.spaceKey)).toBe(true);
    const doc = h.registry.take(opened.host, opened.spaceKey);
    expect(doc?.mimeType).toBe(SPACE_APP_MIME_TYPE);
    expect(new TextDecoder().decode(doc?.body)).toContain(
      'data-page="/overview"',
    );
    expect(h.registry.take(opened.host, opened.spaceKey)).toBeNull();

    // Proxies app-visible tool.
    const callOk = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    expect(callOk.ok).toBe(true);
    expect((await app.control.state()).records[0].status).toBe('done');

    // Blocks model-only tool before reaching the server.
    const blocked = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: { name: 'agent_note' },
    });
    expect(blocked).toEqual({
      ok: false,
      error: { code: -32602, message: 'Tool is not available to the app' },
    });
    expect((await app.control.state()).calls['agent_note']).toBeUndefined();

    // Blocks mismatched connectionId.
    const wrongConn = await h.manager.appRequest({
      instanceId: opened.instanceId,
      connectionId: '11111111-1111-4111-8111-111111111111',
      method: 'tools/call',
      params: { name: 'list_records' },
    });
    expect(wrongConn).toEqual({
      ok: false,
      error: { code: -32602, message: 'Invalid params' },
    });

    // Proxies resources/read.
    const resRead = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'resources/read',
      params: { uri: 'ui://ptah-sample/dashboard' },
    });
    expect(resRead.ok).toBe(true);
  });

  it('uses lastPath -> manifest.home -> / fallback order on open', async () => {
    const h = await createHarness();
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const spaceId = `${conn.id}:open_dashboard`;
    await h.state.update(spaceLastPathKey(spaceId), '/records');

    const opened = await h.manager.openSpace({ spaceId });
    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.message);
    expect(opened.launchResult).toMatchObject({
      structuredContent: { path: '/records' },
    });
  });

  it('handles 401 without retry, sets state=unauthorized, stops timer, and redacts key/body', async () => {
    const timers = holdTimers(70_000, 71_000);
    const h = await createHarness({
      manifestPollMs: 70_000,
      offlineBackoffMs: [71_000],
      now: timers.now,
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);

    expect(timers.pending(70_000)).toHaveLength(1);
    await app.control.fault({ kind: 'unauthorized' });
    const res = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    expect(res).toEqual({
      ok: false,
      error: {
        code: -32001,
        message: 'Unauthorized',
        data: { httpStatus: 401 },
      },
    });

    const s = await app.control.state();
    expect(s.calls['update_record']).toBe(1);

    const listed = await h.manager.listSpaces({});
    expect(listed.connections[0]).toEqual({
      connectionId: conn.id,
      state: 'unauthorized',
      reason: 'unauthorized',
    });

    // The poll timer must be stopped while unauthorized.
    expect(timers.pending(70_000)).toEqual([]);
    expect(timers.pending(71_000)).toEqual([]);

    const leaks = JSON.stringify([
      res,
      h.logger.warn.mock.calls,
      h.logger.error.mock.calls,
    ]);
    expect(leaks).not.toContain(app.appKey);
    expect(leaks).not.toContain('Error POSTing to endpoint');
  });

  it('handles 404 session-expired without resending, disposes transport, and reconnects on next call', async () => {
    const h = await createHarness();
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);

    await app.control.fault({ kind: 'expire-session' });
    const failed = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    expect(failed).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: 'App server unreachable',
        data: { reason: 'session-expired' },
      },
    });
    // Never resends the failed call.
    const midState = await app.control.state();
    expect(midState.calls['update_record']).toBe(1);
    expect(midState.records[0].status).toBe('waiting');

    // Next request opens a fresh session and succeeds.
    const next = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    expect(next.ok).toBe(true);
    const finalState = await app.control.state();
    expect(finalState.initializes).toHaveLength(2);
    expect(finalState.records[0].status).toBe('done');
  });

  it.each([307, 308] as const)(
    'refuses POST %s redirect without retry or following',
    async (status) => {
      const h = await createHarness();
      activeManagers.push(h.manager);
      const conn = await h.addConnection(app.mcpUrl, app.appKey);
      const opened = await h.manager.openSpace({
        spaceId: `${conn.id}:open_dashboard`,
      });
      if (!opened.ok) throw new Error(opened.message);

      await app.control.fault({ kind: 'redirect', status });
      const res = await h.manager.appRequest({
        instanceId: opened.instanceId,
        method: 'tools/call',
        params: {
          name: 'update_record',
          arguments: { id: 'r1', status: 'done' },
        },
      });
      expect(res).toEqual({
        ok: false,
        error: {
          code: -32002,
          message: 'App server unreachable',
          data: { reason: 'network' },
        },
      });
      const s = await app.control.state();
      expect(s.calls['update_record']).toBe(1);
      expect(s.redirectTargetRequests).toEqual([]);
    },
  );

  it('refuses GET redirect without leaking Authorization header', async () => {
    const gets: Array<Promise<Response>> = [];
    const h = await createHarness({
      fetch: (input, init) => {
        const response = fetch(input, init);
        if (init?.method === 'GET') gets.push(response);
        return response;
      },
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);

    await app.control.fault({ kind: 'redirect', status: 307, method: 'GET' });
    await h.manager.listSpaces({ connectionId: conn.id });
    await until(() => gets.length > 0);
    await Promise.allSettled(gets);

    const s = await app.control.state();
    expect(s.redirectTargetRequests).toEqual([]);
  });

  it('closes transport immediately on dropped SSE stream and marks offline', async () => {
    // The request timer never fires, so the call can only settle on the drop.
    holdTimers(75_000);
    const h = await createHarness({ requestTimeoutMs: 75_000 });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);

    await app.control.fault({ kind: 'drop' });
    const res = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    expect(res).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: 'App server unreachable',
        data: { reason: 'network' },
      },
    });
    expect((await app.control.state()).calls['update_record']).toBe(1);
    expect(h.manager.getConnectionState(conn.id)).toBe('offline');
    // Subsequent listSpaces reconnects cleanly once server is reachable again.
    const listed = await h.manager.listSpaces({});
    expect(listed.connections[0].state).toBe('connected');
  });

  it('maps request timeout to reason=timeout and does not retry', async () => {
    const timers = holdTimers(75_000);
    const h = await createHarness({ requestTimeoutMs: 75_000 });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);

    await app.control.fault({ kind: 'delay', delayMs: 600_000 });
    const request = h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: {
        name: 'update_record',
        arguments: { id: 'r1', status: 'done' },
      },
    });
    await until(
      async () => (await app.control.state()).calls['update_record'] === 1,
    );
    timers.fire(75_000);
    expect(await request).toEqual({
      ok: false,
      error: {
        code: -32002,
        message: 'App server unreachable',
        data: { reason: 'timeout' },
      },
    });
    expect((await app.control.state()).calls['update_record']).toBe(1);
  });

  it('enforces max 8 in-flight requests per Space instance', async () => {
    const h = await createHarness({ requestTimeoutMs: 5_000 });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);

    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const spy = jest
      .spyOn(
        h.manager as unknown as {
          runSessionRequest: (...args: unknown[]) => Promise<unknown>;
        },
        'runSessionRequest',
      )
      .mockImplementation(async () => {
        await gate;
        return { content: [] };
      });

    const inflight = Array.from({ length: 8 }, () =>
      h.manager.appRequest({
        instanceId: opened.instanceId,
        method: 'tools/call',
        params: { name: 'list_records' },
      }),
    );

    const ninth = await h.manager.appRequest({
      instanceId: opened.instanceId,
      method: 'tools/call',
      params: { name: 'list_records' },
    });
    expect(ninth).toEqual({
      ok: false,
      error: { code: -32000, message: 'busy' },
    });

    release();
    const settled = await Promise.all(inflight);
    expect(settled.every((r) => r.ok)).toBe(true);
    spy.mockRestore();
  });

  it('throttles space:reportState to at most once per second and flushes latest path', async () => {
    let nowMs = 10_000;
    const timers = holdTimers(900);
    const h = await createHarness({
      reportStateThrottleMs: 1000,
      now: () => nowMs,
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const spaceId = `${conn.id}:open_dashboard`;

    await h.manager.reportSpaceState({ spaceId, path: '/one' });
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/one');

    nowMs += 100;
    await h.manager.reportSpaceState({ spaceId, path: '/two' });
    nowMs += 100;
    await h.manager.reportSpaceState({ spaceId, path: '/three' });
    // Still /one during throttle window.
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/one');

    nowMs += 1_000;
    expect(timers.pending(900)).toHaveLength(1);
    timers.fire(900);
    await until(() => h.state.get(spaceLastPathKey(spaceId)) === '/three');
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/three');
  });

  it('does not write a waiting path on dispose when its connection is being removed', async () => {
    let nowMs = 10_000;
    holdTimers(900);
    const h = await createHarness({
      reportStateThrottleMs: 1000,
      now: () => nowMs,
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const spaceId = `${conn.id}:open_dashboard`;

    await h.manager.reportSpaceState({ spaceId, path: '/one' });
    nowMs += 100;
    await h.manager.reportSpaceState({ spaceId, path: '/two' });
    jest.spyOn(h.store, 'isRemoving').mockReturnValue(true);

    await h.manager.dispose();
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/one');
  });

  it('writes a path waiting in the report throttle on dispose', async () => {
    let nowMs = 10_000;
    holdTimers(900);
    const h = await createHarness({
      reportStateThrottleMs: 1000,
      now: () => nowMs,
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);
    const spaceId = `${conn.id}:open_dashboard`;

    await h.manager.reportSpaceState({ spaceId, path: '/one' });
    nowMs += 100;
    await h.manager.reportSpaceState({ spaceId, path: '/two' });
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/one');

    await h.manager.dispose();
    expect(h.state.get(spaceLastPathKey(spaceId))).toBe('/two');
  });

  it('executes removal steps 1 -> 2 -> 3 -> 4 in strict order', async () => {
    const order: string[] = [];
    const clearOriginData = jest.fn(async (_host: string) => {
      order.push('step3:clearOriginData');
    });
    const h = await createHarness({ clearOriginData });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(app.mcpUrl, app.appKey);

    const opened = await h.manager.openSpace({
      spaceId: `${conn.id}:open_dashboard`,
    });
    if (!opened.ok) throw new Error(opened.message);
    await h.state.update(spaceLastPathKey(opened.spaceId), '/records');
    await h.state.update(spaceManifestKey(opened.spaceId), { version: 1 });

    h.registry.subscribeTeardown(() => order.push('step1:notifyTeardown'));
    const origDelete = h.secrets.delete.bind(h.secrets);
    jest.spyOn(h.secrets, 'delete').mockImplementation(async (slot) => {
      order.push('step2:deleteSecret');
      return origDelete(slot);
    });
    const origEvictHost = h.registry.evictHost.bind(h.registry);
    jest.spyOn(h.registry, 'evictHost').mockImplementation((host) => {
      order.push('step4:evictHost');
      return origEvictHost(host);
    });

    const removed = await h.store.removeConnection(conn.id);
    expect(removed).toEqual({ ok: true, warning: null });
    expect(order).toEqual([
      'step1:notifyTeardown',
      'step2:deleteSecret',
      'step3:clearOriginData',
      'step4:evictHost',
    ]);
    expect(h.teardowns).toHaveLength(1);
    expect(h.registry.isOpen(opened.host, opened.spaceKey)).toBe(false);
    expect(h.state.get(spaceLastPathKey(opened.spaceId))).toBeUndefined();
    expect(h.state.get(spaceManifestKey(opened.spaceId))).toBeUndefined();
    expect(h.state.get(spaceAllowedHostsKey(opened.spaceId))).toBeUndefined();
  });
});

describe('AppConnectionManager (protocol edge cases)', () => {
  const activeManagers: AppConnectionManager[] = [];

  afterEach(async () => {
    Object.defineProperty(process, 'platform', platformDesc);
    await Promise.all(activeManagers.splice(0).map((m) => m.dispose()));
    await Promise.all(
      dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    );
  });

  async function withMockMcpServer(
    handler: (
      method: string,
      params: Record<string, unknown>,
      headers: Record<string, string | string[] | undefined>,
    ) => { status?: number; body: unknown },
    run: (url: string) => Promise<void>,
  ) {
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      const out = handler(msg.method, msg.params ?? {}, req.headers);
      res.writeHead(out.status ?? 200, {
        'content-type': 'application/json',
        'mcp-session-id': 'sess-1',
      });
      res.end(
        JSON.stringify({
          jsonrpc: '2.0',
          id: msg.id,
          ...(out.status && out.status >= 400 ? {} : (out.body as object)),
        }),
      );
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as { port: number }).port;
    try {
      await run(`http://127.0.0.1:${port}/mcp`);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  function makeTool(name: string, extra: Record<string, unknown> = {}) {
    return {
      name,
      inputSchema: { type: 'object', properties: {} },
      ...extra,
    };
  }

  const validManifest = {
    version: 1,
    title: { en: 'App' },
    home: '/home',
    menu: [
      {
        id: 'g1',
        label: { en: 'Main' },
        items: [{ id: 'i1', path: '/home', label: { en: 'Home' } }],
      },
    ],
  };

  it('paginates tools/list, decodes base64 blob, enforces 5 MiB + MIME, passes through upstream errors, and redacts raw HTTP bodies', async () => {
    let manifestBad = false;
    let oversizedResource = false;
    let wrongMime = false;
    let connectDomains = [
      'https://api.example.com',
      'https://other.example.com',
    ];
    let resourceDomains = ['https://assets.example.com'];
    let returnHttp500 = false;
    const SECRET_BODY = 'SECRET_RAW_HTTP_BODY_9911';

    await withMockMcpServer(
      (method, params) => {
        if (returnHttp500 && method === 'tools/call') {
          return { status: 500, body: { raw: SECRET_BODY } };
        }
        if (method === 'initialize') {
          return {
            body: {
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            },
          };
        }
        if (method === 'tools/list') {
          if (!params['cursor']) {
            return {
              body: {
                result: {
                  tools: [
                    makeTool('launch_app', {
                      _meta: {
                        ui: {
                          resourceUri: 'ui://app/main',
                          visibility: ['app'],
                        },
                        'ptah.live/space': {
                          version: 1,
                          manifestTool: 'get_manifest',
                        },
                      },
                    }),
                  ],
                  nextCursor: 'page-2',
                },
              },
            };
          }
          return {
            body: {
              result: {
                tools: [
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                  makeTool('upstream_err', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            },
          };
        }
        if (method === 'tools/call') {
          if (params['name'] === 'get_manifest') {
            return {
              body: {
                result: {
                  content: [],
                  structuredContent: manifestBad
                    ? { version: 99 }
                    : validManifest,
                },
              },
            };
          }
          if (params['name'] === 'upstream_err') {
            return {
              body: {
                error: {
                  code: -32045,
                  message: 'Upstream quota reached',
                  data: { limit: 5 },
                },
              },
            };
          }
          return {
            body: {
              result: { content: [], structuredContent: { ok: true } },
            },
          };
        }
        if (method === 'resources/read') {
          if (oversizedResource) {
            return {
              body: {
                result: {
                  contents: [
                    {
                      uri: 'ui://app/main',
                      mimeType: SPACE_APP_MIME_TYPE,
                      text: 'x'.repeat(SPACE_REGISTRY_MAX_BYTES + 1),
                    },
                  ],
                },
              },
            };
          }
          return {
            body: {
              result: {
                contents: [
                  {
                    uri: 'ui://app/main',
                    mimeType: wrongMime ? 'text/html' : SPACE_APP_MIME_TYPE,
                    blob: Buffer.from('<main>blob</main>').toString('base64'),
                    _meta: { ui: { csp: { connectDomains, resourceDomains } } },
                  },
                ],
              },
            },
          };
        }
        return { body: { result: {} } };
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-secret-123');

        const listed = await h.manager.listSpaces({});
        expect(listed.spaces).toHaveLength(1);
        expect(listed.spaces[0].manifest?.home).toBe('/home');

        // Invalid manifest keeps last good + warning.
        manifestBad = true;
        await expect(
          h.manager.reportSpaceState({
            spaceId: listed.spaces[0].spaceId,
            menuChanged: true,
          }),
        ).resolves.toMatchObject({
          ok: true,
          manifest: validManifest,
          manifestWarning: expect.any(String),
        });
        const listedAfterBad = await h.manager.listSpaces({});
        expect(listedAfterBad.spaces[0].manifest?.home).toBe('/home');
        expect(listedAfterBad.spaces[0].manifestWarning).toBeTruthy();
        manifestBad = false;

        // Wrong MIME fails closed.
        wrongMime = true;
        expect(
          await h.manager.openSpace({ spaceId: listed.spaces[0].spaceId }),
        ).toMatchObject({ ok: false, reason: 'invalid-resource' });
        wrongMime = false;

        // Oversized > 5 MiB fails closed.
        oversizedResource = true;
        expect(
          await h.manager.openSpace({ spaceId: listed.spaces[0].spaceId }),
        ).toMatchObject({ ok: false, reason: 'invalid-resource' });

        // Base64 blob open succeeds.
        oversizedResource = false;
        const opened = await h.manager.openSpace({
          spaceId: listed.spaces[0].spaceId,
        });
        expect(opened.ok).toBe(true);
        if (!opened.ok) throw new Error(opened.message);
        const doc = h.registry.take(opened.host, opened.spaceKey);
        expect(new TextDecoder().decode(doc?.body)).toBe('<main>blob</main>');
        expect(opened.hostsChanged).toBeUndefined();
        expect(h.state.get(spaceAllowedHostsKey(opened.spaceId))).toBe(
          JSON.stringify([connectDomains, resourceDomains]),
        );
        connectDomains = [
          'https://other.example.com',
          'https://API.example.com/',
          'file://example.com',
        ];
        const reordered = await h.manager.openSpace({
          spaceId: opened.spaceId,
        });
        expect(reordered.ok).toBe(true);
        if (!reordered.ok) throw new Error(reordered.message);
        expect(reordered.hostsChanged).toBeUndefined();

        resourceDomains = ['https://new-assets.example.com'];
        await expect(
          h.manager.openSpace({ spaceId: opened.spaceId }),
        ).resolves.toMatchObject({
          ok: true,
          hostsChanged: true,
        });

        // Oversized resource in appRequest fails closed.
        oversizedResource = true;
        const appReadBig = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'resources/read',
          params: { uri: 'ui://app/main' },
        });
        expect(appReadBig).toEqual({
          ok: false,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'invalid-response' },
          },
        });
        oversizedResource = false;

        // Upstream JSON-RPC error passes through unchanged.
        const upstreamErr = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'upstream_err' },
        });
        expect(upstreamErr).toEqual({
          ok: false,
          error: {
            code: -32045,
            message: 'Upstream quota reached',
            data: { limit: 5 },
          },
        });

        // Raw HTTP 500 body never leaks into logs or error.
        returnHttp500 = true;
        const http500 = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'launch_app' },
        });
        expect(http500).toEqual({
          ok: false,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'http-error' },
          },
        });
        const allOutputs = JSON.stringify([
          http500,
          h.logger.warn.mock.calls,
          h.logger.error.mock.calls,
        ]);
        expect(allOutputs).not.toContain(SECRET_BODY);
        expect(allOutputs).not.toContain('key-secret-123');
        expect(allOutputs).not.toContain('Error POSTing to endpoint');
        returnHttp500 = false;

        // space:close aborts and evicts waiting doc.
        const opened2 = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened2.ok) throw new Error(opened2.message);
        expect(h.registry.isOpen(opened2.host, opened2.spaceKey)).toBe(true);
        expect(
          await h.manager.closeSpace({ instanceId: opened2.instanceId }),
        ).toEqual({ closed: true });
        expect(h.registry.isOpen(opened2.host, opened2.spaceKey)).toBe(false);
      },
    );
  });

  it('coalesces menu-changed manifest refreshes to max 1 in-flight + 1 queued and backs off offline timer', async () => {
    let manifestCalls = 0;
    let releaseManifest!: () => void;
    let blockManifest = true;
    let failOffline = false;

    await withMockMcpServer(
      (method, params) => {
        if (method === 'initialize') {
          return {
            body: {
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            },
          };
        }
        if (method === 'tools/list') {
          return {
            body: {
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            },
          };
        }
        if (method === 'tools/call' && params['name'] === 'get_manifest') {
          manifestCalls++;
          if (failOffline) {
            return { status: 503, body: { err: 'down' } };
          }
          return {
            body: { result: { content: [], structuredContent: validManifest } },
          };
        }
        return { body: { result: {} } };
      },
      async (url) => {
        // Polls run only when the test fires them.
        const timers = holdTimers(70_000, 71_000, 72_000);
        const h = await createHarness({
          manifestPollMs: 70_000,
          offlineBackoffMs: [71_000, 72_000],
          now: timers.now,
        });
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-1');
        const listed = await h.manager.listSpaces({});
        const spaceId = listed.spaces[0].spaceId;
        const baseCalls = manifestCalls;

        // Intercept runSessionRequest during manifest refresh to hold 1 in-flight.
        const orig = (
          h.manager as unknown as {
            refreshManifestInternal: (...args: unknown[]) => Promise<unknown>;
          }
        ).refreshManifestInternal.bind(h.manager);
        let notifyStarted!: () => void;
        const manifestStarted = new Promise<void>((resolve) => {
          notifyStarted = resolve;
        });
        jest
          .spyOn(
            h.manager as unknown as {
              refreshManifestInternal: (...args: unknown[]) => Promise<unknown>;
            },
            'refreshManifestInternal',
          )
          .mockImplementation(async (...args) => {
            if (blockManifest) {
              notifyStarted();
              await new Promise<void>((resolve) => {
                releaseManifest = resolve;
              });
            }
            return orig(...args);
          });

        const enqueue = jest.spyOn(
          h.manager as unknown as {
            enqueueManifestRefresh: (...args: unknown[]) => Promise<unknown>;
          },
          'enqueueManifestRefresh',
        );

        const p1 = h.manager.reportSpaceState({ spaceId, menuChanged: true });
        await manifestStarted;
        const p2 = h.manager.reportSpaceState({ spaceId, menuChanged: true });
        const p3 = h.manager.reportSpaceState({ spaceId, menuChanged: true });
        const p4 = h.manager.reportSpaceState({ spaceId, menuChanged: true });

        // All four must reach the queue while the first is still in flight.
        await until(() => enqueue.mock.calls.length === 4);
        blockManifest = false;
        releaseManifest();
        const refreshed = await Promise.all([p1, p2, p3, p4]);
        expect(refreshed).toEqual(
          Array(4).fill({
            ok: true,
            manifest: validManifest,
            manifestWarning: null,
          }),
        );
        // 1 in-flight + at most 1 queued = 2 executions.
        expect(manifestCalls - baseCalls).toBe(2);

        // Verify offline backoff executes polling on schedule without crashing.
        failOffline = true;
        await h.manager.refreshManifest(spaceId);
        const afterFirstFail = manifestCalls;
        timers.fire(71_000);
        // The failed poll schedules the next one with the next backoff step.
        await until(() => timers.pending(72_000).length === 1);
        expect(manifestCalls).toBeGreaterThan(afterFirstFail);
        expect(
          (await h.manager.listSpaces({ connectionId: conn.id })).connections[0]
            .state,
        ).toBe('offline');
      },
    );
  });

  it('refreshes cached tools on notifications/tools/list_changed and enforces 1m -> 2m -> 5m backoff schedule', async () => {
    let toolSetVersion = 1;
    const sseRef: { res: ServerResponse | null } = { res: null };
    let failNextCall = false;
    let return401 = false;

    const server = createServer(async (req, res) => {
      if (req.method === 'GET') {
        sseRef.res = res;
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
        });
        res.write(': connected\n\n');
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      if (return401) {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      if (failNextCall && msg.method === 'tools/call') {
        res.writeHead(503, { 'content-type': 'application/json' }).end('{}');
        return;
      }
      let result: unknown = {};
      if (msg.method === 'initialize') {
        result = {
          protocolVersion: '2025-03-26',
          capabilities: { tools: { listChanged: true }, resources: {} },
          serverInfo: { name: 'mock', version: '1.0.0' },
        };
      } else if (msg.method === 'tools/list') {
        result = {
          tools: [
            makeTool(toolSetVersion === 1 ? 'launch_v1' : 'launch_v2', {
              _meta: {
                ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                'ptah.live/space': {
                  version: 1,
                  manifestTool: 'get_manifest',
                },
              },
            }),
            makeTool('get_manifest', {
              _meta: { ui: { visibility: ['app'] } },
            }),
          ],
        };
      } else if (msg.method === 'tools/call') {
        result = { content: [], structuredContent: validManifest };
      }
      res.writeHead(200, {
        'content-type': 'application/json',
        'mcp-session-id': 'sess-sse',
      });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as { port: number }).port;

    try {
      const h = await createHarness({
        requestTimeoutMs: 5_000,
        manifestPollMs: 60_000,
        offlineBackoffMs: [60_000, 120_000, 300_000],
      });
      activeManagers.push(h.manager);
      const conn = await h.addConnection(`http://127.0.0.1:${port}/mcp`, 'k');

      const initial = await h.manager.listSpaces({});
      expect(initial.spaces.map((s) => s.launchToolName)).toEqual([
        'launch_v1',
      ]);

      await until(() => sseRef.res !== null);
      toolSetVersion = 2;
      sseRef.res?.write(
        'event: message\ndata: {"jsonrpc":"2.0","method":"notifications/tools/list_changed"}\n\n',
      );
      await until(async () => {
        const { spaces } = await h.manager.listSpaces({});
        return spaces[0]?.launchToolName === 'launch_v2';
      });

      const refreshed = await h.manager.listSpaces({});
      expect(refreshed.spaces.map((s) => s.launchToolName)).toEqual([
        'launch_v2',
      ]);

      // Verify exact 1m -> 2m -> 5m -> 5m offline backoff delays, then stop on 401.
      const scheduledDelays: number[] = [];
      const origSetTimeout = globalThis.setTimeout;
      const setTimeoutSpy = jest
        .spyOn(globalThis, 'setTimeout')
        .mockImplementation(((
          fn: (...a: unknown[]) => void,
          ms?: number,
          ...args: unknown[]
        ) => {
          if (ms === 60_000 || ms === 120_000 || ms === 300_000) {
            scheduledDelays.push(ms);
          }
          return origSetTimeout(fn, ms, ...args);
        }) as typeof setTimeout);

      try {
        const spaceId = `${conn.id}:launch_v2`;
        failNextCall = true;
        await h.manager.refreshManifest(spaceId);
        await h.manager.refreshManifest(spaceId);
        await h.manager.refreshManifest(spaceId);
        await h.manager.refreshManifest(spaceId);
        expect(scheduledDelays.slice(-4)).toEqual([
          60_000, 120_000, 300_000, 300_000,
        ]);

        // Recovery resets backoff to 60_000.
        failNextCall = false;
        await h.manager.refreshManifest(spaceId);
        expect(scheduledDelays[scheduledDelays.length - 1]).toBe(60_000);

        // 401 stops timer and schedules nothing further.
        const countBefore401 = scheduledDelays.length;
        return401 = true;
        await h.manager.refreshManifest(spaceId);
        expect(h.manager.getConnectionState(conn.id)).toBe('unauthorized');
        expect(scheduledDelays.length).toBe(countBefore401);
      } finally {
        setTimeoutSpy.mockRestore();
      }
    } finally {
      sseRef.res?.end();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });
});

describe('AppConnectionManager (round-1 fixes)', () => {
  const activeManagers: AppConnectionManager[] = [];

  afterEach(async () => {
    Object.defineProperty(process, 'platform', platformDesc);
    await Promise.all(activeManagers.splice(0).map((m) => m.dispose()));
    await Promise.all(
      dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    );
  });

  function makeTool(name: string, extra: Record<string, unknown> = {}) {
    return {
      name,
      inputSchema: { type: 'object', properties: {} },
      ...extra,
    };
  }

  function makeManifest(home = '/home') {
    return {
      version: 1,
      title: { en: 'App' },
      home,
      menu: [
        {
          id: 'g1',
          label: { en: 'Main' },
          items: [{ id: 'i1', path: home, label: { en: 'Home' } }],
        },
      ],
    };
  }

  async function withCustomMcpServer(
    handler: (
      reqMethod: string,
      msg: {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      } | null,
      res: ServerResponse,
    ) => Promise<void> | void,
    run: (url: string) => Promise<void>,
  ) {
    const server = createServer(async (req, res) => {
      if (req.method === 'GET') {
        await handler('GET', null, res);
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      await handler('POST', msg, res);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as { port: number }).port;
    try {
      await run(`http://127.0.0.1:${port}/mcp`);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('prevents removal races during deferred readKey, concurrent open, and pending manifest writes', async () => {
    const fetchSpy = jest.fn(async () => new Response('{}', { status: 200 }));
    const h = await createHarness({
      fetch: fetchSpy as unknown as typeof fetch,
      manifestPollMs: 30,
    });
    activeManagers.push(h.manager);
    const conn = await h.addConnection(
      'https://app.example.com/mcp',
      'secret-key-1',
    );
    const spaceId = `${conn.id}:launch_app`;

    let notifyReadKey!: () => void;
    const readKeyStarted = new Promise<void>((resolve) => {
      notifyReadKey = resolve;
    });
    let releaseReadKey!: (v: string | undefined) => void;
    jest.spyOn(h.store, 'readKey').mockImplementationOnce(
      () =>
        new Promise<string | undefined>((resolve) => {
          notifyReadKey();
          releaseReadKey = resolve;
        }),
    );

    const open1 = h.manager.openSpace({ spaceId });
    await readKeyStarted;

    // Start removal while open1 is paused at readKey.
    const removePromise = h.store.removeConnection(conn.id);
    // Concurrent operations while removing must be rejected cleanly.
    const open2 = await h.manager.openSpace({ spaceId });
    expect(open2).toMatchObject({ ok: false, reason: 'not-found' });
    expect(
      await h.manager.reportSpaceState({ spaceId, path: '/blocked' }),
    ).toEqual({
      ok: false,
    });
    expect(await h.manager.listSpaces({ connectionId: conn.id })).toEqual({
      spaces: [],
      connections: [],
    });
    await h.manager.refreshManifest(spaceId);

    // Release deferred readKey after teardown.
    releaseReadKey('secret-key-1');
    expect(await open1).toMatchObject({ ok: false });
    expect(await removePromise).toEqual({ ok: true, warning: null });

    expect(fetchSpy).not.toHaveBeenCalled();
    expect(h.registry.size).toBe(0);
    expect(h.state.get(spaceLastPathKey(spaceId))).toBeUndefined();
    expect(h.state.get(spaceManifestKey(spaceId))).toBeUndefined();
  });

  it('drains pending manifest state writes before Step 2 deletes keys during removeConnection', async () => {
    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = { content: [], structuredContent: makeManifest('/home') };
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-drain');
        const spaceId = `${conn.id}:launch_app`;

        await h.manager.listSpaces({});

        // Intercept state.update for manifest key to simulate a slow write in progress during removal.
        const origUpdate = h.state.update.getMockImplementation();
        if (!origUpdate) throw new Error('Expected mock implementation');
        let notifyWriteStarted!: () => void;
        const writeStarted = new Promise<void>((resolve) => {
          notifyWriteStarted = resolve;
        });
        let releaseWrite!: () => void;
        const manifestKey = spaceManifestKey(spaceId);
        let blockManifestWrite = true;
        h.state.update.mockImplementation(async (k, v) => {
          if (blockManifestWrite && k === manifestKey && v !== undefined) {
            blockManifestWrite = false;
            notifyWriteStarted();
            await new Promise<void>((resolve) => {
              releaseWrite = resolve;
            });
          }
          return origUpdate(k, v);
        });

        const refreshPromise = h.manager.refreshManifest(spaceId);
        await writeStarted;

        const removePromise = h.store.removeConnection(conn.id);
        releaseWrite();

        await refreshPromise;
        expect(await removePromise).toEqual({ ok: true, warning: null });
        expect(h.state.get(manifestKey)).toBeUndefined();
        expect(h.registry.size).toBe(0);
      },
    );
  });

  it('invalidates cached tool permissions on disconnect and refuses newly hidden tools on reconnect', async () => {
    let toolHiddenAfterReconnect = false;
    let expireNext = false;
    let secretCalls = 0;

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (expireNext && msg.method === 'tools/call') {
          expireNext = false;
          res.writeHead(404, { 'content-type': 'application/json' }).end('{}');
          return;
        }
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
              makeTool('secret_tool', {
                _meta: {
                  ui: {
                    visibility: [toolHiddenAfterReconnect ? 'model' : 'app'],
                  },
                },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            result = { content: [], structuredContent: makeManifest('/home') };
          } else if (msg.params?.['name'] === 'secret_tool') {
            secretCalls++;
            result = { content: [], structuredContent: { ok: true } };
          } else {
            result = { content: [], structuredContent: { ok: true } };
          }
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-perm');
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);

        // First call succeeds.
        expect(
          await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'secret_tool' },
          }),
        ).toMatchObject({ ok: true });
        expect(secretCalls).toBe(1);

        // Force 404 session-expired; new session marks secret_tool as model-only.
        expireNext = true;
        toolHiddenAfterReconnect = true;
        const expiredRes = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'secret_tool' },
        });
        expect(expiredRes).toMatchObject({
          ok: false,
          error: { data: { reason: 'session-expired' } },
        });

        // Reconnect must re-run tools/list and refuse secret_tool before sending tools/call.
        const refused = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'secret_tool' },
        });
        expect(refused).toEqual({
          ok: false,
          error: { code: -32602, message: 'Tool is not available to the app' },
        });
        expect(secretCalls).toBe(1);
      },
    );
  });

  it('redacts upstream JSON-RPC errors containing keys, Authorization/Bearer, or serverUrl and avoids logging unvalidated tool names', async () => {
    const SECRET_KEY = 'super-secret-bearer-token-9988';
    let errorMode: 'safe' | 'nested-key' | 'url' | 'auth-header' = 'safe';

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        let payload: Record<string, unknown>;
        if (msg.method === 'initialize') {
          payload = {
            result: {
              protocolVersion: '2025-03-26',
              capabilities: { tools: {}, resources: {} },
              serverInfo: { name: 'mock', version: '1.0.0' },
            },
          };
        } else if (msg.method === 'tools/list') {
          payload = {
            result: {
              tools: [
                makeTool('launch_app', {
                  _meta: {
                    ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                    'ptah.live/space': {
                      version: 1,
                      manifestTool: 'get_manifest',
                    },
                  },
                }),
                makeTool('get_manifest', {
                  _meta: { ui: { visibility: ['app'] } },
                }),
                makeTool('unvalidated-bad-name-xyz', {
                  _meta: {
                    ui: { visibility: ['app'] },
                    'ptah.live/space': {
                      version: 1,
                      manifestTool: 'get_manifest',
                    },
                  },
                }),
                makeTool('err_tool', {
                  _meta: { ui: { visibility: ['app'] } },
                }),
              ],
            },
          };
        } else if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            payload = {
              result: { content: [], structuredContent: makeManifest('/home') },
            };
          } else if (msg.params?.['name'] === 'err_tool') {
            if (errorMode === 'safe') {
              payload = {
                error: {
                  code: -32045,
                  message: 'Quota exceeded',
                  data: { limit: 5 },
                },
              };
            } else if (errorMode === 'nested-key') {
              payload = {
                error: {
                  code: -32045,
                  message: 'Upstream failed',
                  data: { trace: [{ token: SECRET_KEY }] },
                },
              };
            } else if (errorMode === 'url') {
              payload = {
                error: {
                  code: -32045,
                  message: 'Upstream failed',
                  data: { endpoint: 'http://127.0.0.1/mcp' },
                },
              };
            } else {
              payload = {
                error: {
                  code: -32045,
                  message: 'Upstream failed',
                  data: { headers: { Authorization: 'redacted' } },
                },
              };
            }
          } else {
            payload = {
              result: { content: [], structuredContent: { ok: true } },
            };
          }
        } else if (msg.method === 'resources/read') {
          payload = {
            result: {
              contents: [
                {
                  uri: 'ui://app/main',
                  mimeType: SPACE_APP_MIME_TYPE,
                  text: '<p>ok</p>',
                },
              ],
            },
          };
        } else {
          payload = { result: {} };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...payload }));
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, SECRET_KEY);
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);

        // Unvalidated invalid launch tool name is not logged.
        expect(JSON.stringify(h.logger.warn.mock.calls)).not.toContain(
          'unvalidated-bad-name-xyz',
        );

        // Safe error passes through.
        errorMode = 'safe';
        expect(
          await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'err_tool' },
          }),
        ).toEqual({
          ok: false,
          error: {
            code: -32045,
            message: 'Quota exceeded',
            data: { limit: 5 },
          },
        });

        // Sensitive echoes are closed with -32002 invalid-response.
        for (const mode of ['nested-key', 'url', 'auth-header'] as const) {
          errorMode = mode;
          const res = await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'err_tool' },
          });
          expect(res).toEqual({
            ok: false,
            error: {
              code: -32002,
              message: 'App server unreachable',
              data: { reason: 'invalid-response' },
            },
          });
          expect(JSON.stringify(res)).not.toContain(SECRET_KEY);
          expect(JSON.stringify(res)).not.toContain('127.0.0.1');
        }
      },
    );
  });

  it('aborts openSpace immediately on manifest 401 and 404 with zero launches and 1 initialize', async () => {
    let manifestStatus: 200 | 401 | 404 = 401;
    let initCount = 0;
    let launchCount = 0;

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (msg.method === 'initialize') {
          initCount++;
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/list') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            if (manifestStatus !== 200) {
              res
                .writeHead(manifestStatus, {
                  'content-type': 'application/json',
                })
                .end('{}');
              return;
            }
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [],
                  structuredContent: makeManifest('/home'),
                },
              }),
            );
            return;
          }
          if (msg.params?.['name'] === 'launch_app') {
            launchCount++;
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [], structuredContent: { ok: true } },
              }),
            );
            return;
          }
        }
        if (msg.method === 'resources/read') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                contents: [
                  {
                    uri: 'ui://app/main',
                    mimeType: SPACE_APP_MIME_TYPE,
                    text: '<p>ok</p>',
                  },
                ],
              },
            }),
          );
        }
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-auth');
        const spaceId = `${conn.id}:launch_app`;

        // 401 on manifest fails openSpace with unauthorized, 1 initialize, 0 launches.
        manifestStatus = 401;
        expect(await h.manager.openSpace({ spaceId })).toEqual({
          ok: false,
          reason: 'unauthorized',
          message: 'Unauthorized',
          httpStatus: 401,
        });
        expect(initCount).toBe(1);
        expect(launchCount).toBe(0);

        // Subsequent openSpace does not reconnect until user updates connection.
        expect(await h.manager.openSpace({ spaceId })).toMatchObject({
          ok: false,
          reason: 'unauthorized',
        });
        expect(initCount).toBe(1);

        // User action rotates key -> resets state; now test 404 on manifest.
        await h.store.saveConnection({
          connectionId: conn.id,
          key: 'key-rotated',
        });
        manifestStatus = 404;
        expect(await h.manager.openSpace({ spaceId })).toEqual({
          ok: false,
          reason: 'session-expired',
          message: 'App server unreachable',
        });
        expect(initCount).toBe(2);
        expect(launchCount).toBe(0);

        // Separate user action reconnects and succeeds.
        manifestStatus = 200;
        const okRes = await h.manager.openSpace({ spaceId });
        expect(okRes.ok).toBe(true);
        expect(initCount).toBe(3);
        expect(launchCount).toBe(1);
      },
    );
  });

  it('serializes concurrent list/open behind delayed initialize (success and failure)', async () => {
    let failInitialize = false;
    let initializeInFlight = false;
    let initializeDone = false;
    let initCount = 0;
    const events: string[] = [];
    let releaseInitialize: (() => void) | null = null;

    await withCustomMcpServer(
      async (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        events.push(`start:${msg.method}`);
        if (msg.method === 'initialize') {
          initCount++;
          initializeInFlight = true;
          await new Promise<void>((resolve) => {
            releaseInitialize = resolve;
          });
          initializeInFlight = false;
          if (failInitialize) {
            res
              .writeHead(500, { 'content-type': 'application/json' })
              .end('{}');
            return;
          }
          initializeDone = true;
          events.push('end:initialize');
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        expect(initializeInFlight).toBe(false);
        expect(initializeDone).toBe(true);
        let result: unknown = {};
        if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = {
            content: [],
            structuredContent:
              msg.params?.['name'] === 'get_manifest'
                ? makeManifest('/home')
                : { ok: true },
          };
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        // Releases initialize only after both calls wait on the connection.
        const releaseAfterBothJoined = async (
          manager: AppConnectionManager,
        ) => {
          const connect = jest.spyOn(
            manager as unknown as {
              ensureConnected: (...args: unknown[]) => Promise<unknown>;
            },
            'ensureConnected',
          );
          await until(
            () => connect.mock.calls.length >= 2 && releaseInitialize !== null,
          );
          releaseInitialize?.();
          releaseInitialize = null;
        };

        // Success case: concurrent listSpaces + openSpace wait for one initialize.
        const h1 = await createHarness();
        activeManagers.push(h1.manager);
        const conn1 = await h1.addConnection(url, 'key-c1');
        const spaceId1 = `${conn1.id}:launch_app`;

        const joined1 = releaseAfterBothJoined(h1.manager);
        const [listed, opened] = await Promise.all([
          h1.manager.listSpaces({ connectionId: conn1.id }),
          h1.manager.openSpace({ spaceId: spaceId1 }),
          joined1,
        ]);
        expect(initCount).toBe(1);
        expect(listed.connections[0].state).toBe('connected');
        expect(opened.ok).toBe(true);
        const initEndIdx = events.indexOf('end:initialize');
        const firstToolsListIdx = events.indexOf('start:tools/list');
        expect(initEndIdx).toBeGreaterThanOrEqual(0);
        expect(firstToolsListIdx).toBeGreaterThan(initEndIdx);

        // Failure case: the held initialize fails; both concurrent calls fail without sending tools/list.
        events.length = 0;
        initCount = 0;
        initializeDone = false;
        failInitialize = true;

        const h2 = await createHarness();
        activeManagers.push(h2.manager);
        const conn2 = await h2.addConnection(url, 'key-c2');
        const joined2 = releaseAfterBothJoined(h2.manager);
        const [listedFail, openFail] = await Promise.all([
          h2.manager.listSpaces({ connectionId: conn2.id }),
          h2.manager.openSpace({ spaceId: `${conn2.id}:launch_app` }),
          joined2,
        ]);
        expect(initCount).toBe(1);
        expect(events).toEqual(['start:initialize']);
        expect(listedFail.connections[0]).toMatchObject({
          state: 'offline',
          reason: 'http-error',
        });
        expect(openFail).toMatchObject({ ok: false, reason: 'http-error' });
      },
    );
  });

  it('closes transport immediately on clean GET EOF and premature POST SSE EOF (with/without event ID) while keeping normal EOF clean', async () => {
    let getMode: 'eof' | 'open' = 'open';
    let postCallMode: 'normal-sse' | 'premature-no-id' | 'premature-with-id' =
      'normal-sse';
    let testToolCalls = 0;

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          if (getMode === 'eof') {
            res.writeHead(200, { 'content-type': 'text/event-stream' }).end();
            return;
          }
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (
          msg.method === 'tools/call' &&
          msg.params?.['name'] === 'ping_tool'
        ) {
          testToolCalls++;
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'mcp-session-id': 's1',
          });
          if (postCallMode === 'normal-sse') {
            res.write(
              `event: message\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [], structuredContent: { pong: true } },
              })}\n\n`,
            );
            res.end();
          } else if (postCallMode === 'premature-no-id') {
            res.write(': keepalive\n\n');
            res.end();
          } else {
            res.write('id: evt-1\n\n');
            res.end();
          }
          return;
        }
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
              makeTool('ping_tool', { _meta: { ui: { visibility: ['app'] } } }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = { content: [], structuredContent: makeManifest('/home') };
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const h = await createHarness({ requestTimeoutMs: 10_000 });
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-sse');

        // 1. Clean GET EOF closes transport immediately as offline/network.
        getMode = 'eof';
        await h.manager.listSpaces({});
        await until(() => h.manager.getConnectionState(conn.id) === 'offline');
        expect(h.manager.getConnectionState(conn.id)).toBe('offline');

        // 2. Normal POST SSE EOF after JSON-RPC result succeeds without closing transport.
        getMode = 'open';
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);
        postCallMode = 'normal-sse';
        expect(
          await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'ping_tool' },
          }),
        ).toMatchObject({ ok: true });
        expect(h.manager.getConnectionState(conn.id)).toBe('connected');

        // 3. Premature POST SSE EOF without event ID settles immediately without replay.
        postCallMode = 'premature-no-id';
        const callsBeforeNoId = testToolCalls;
        const noIdRes = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(noIdRes).toEqual({
          ok: false,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'network' },
          },
        });
        expect(testToolCalls - callsBeforeNoId).toBe(1);

        // 4. Premature POST SSE EOF with event ID settles immediately without replay.
        postCallMode = 'premature-with-id';
        const callsBeforeWithId = testToolCalls;
        const withIdRes = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(withIdRes).toEqual({
          ok: false,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'network' },
          },
        });
        expect(testToolCalls - callsBeforeWithId).toBe(1);
      },
    );
  });

  it('handles exact 5 MiB (5,242,880 B) and 5,242,881 B boundaries for both blob and text', async () => {
    let payloadMode: 'blob-exact' | 'blob-over' | 'text-exact' | 'text-over' =
      'blob-exact';

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = {
            content: [],
            structuredContent:
              msg.params?.['name'] === 'get_manifest'
                ? makeManifest('/home')
                : { ok: true },
          };
        } else if (msg.method === 'resources/read') {
          const item =
            payloadMode === 'blob-exact'
              ? {
                  uri: 'ui://app/main',
                  mimeType: SPACE_APP_MIME_TYPE,
                  blob: Buffer.alloc(SPACE_REGISTRY_MAX_BYTES).toString(
                    'base64',
                  ),
                }
              : payloadMode === 'blob-over'
                ? {
                    uri: 'ui://app/main',
                    mimeType: SPACE_APP_MIME_TYPE,
                    blob: Buffer.alloc(SPACE_REGISTRY_MAX_BYTES + 1).toString(
                      'base64',
                    ),
                  }
                : payloadMode === 'text-exact'
                  ? {
                      uri: 'ui://app/main',
                      mimeType: SPACE_APP_MIME_TYPE,
                      text: 'a'.repeat(SPACE_REGISTRY_MAX_BYTES),
                    }
                  : {
                      uri: 'ui://app/main',
                      mimeType: SPACE_APP_MIME_TYPE,
                      text: 'a'.repeat(SPACE_REGISTRY_MAX_BYTES + 1),
                    };
          result = { contents: [item] };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-5m');
        const spaceId = `${conn.id}:launch_app`;

        payloadMode = 'blob-exact';
        const exactBlob = await h.manager.openSpace({ spaceId });
        expect(exactBlob.ok).toBe(true);
        if (exactBlob.ok) {
          expect(
            h.registry.take(exactBlob.host, exactBlob.spaceKey)?.body
              .byteLength,
          ).toBe(SPACE_REGISTRY_MAX_BYTES);
        }

        payloadMode = 'blob-over';
        expect(await h.manager.openSpace({ spaceId })).toMatchObject({
          ok: false,
          reason: 'invalid-resource',
        });

        payloadMode = 'text-exact';
        const exactText = await h.manager.openSpace({ spaceId });
        expect(exactText.ok).toBe(true);
        if (exactText.ok) {
          expect(
            h.registry.take(exactText.host, exactText.spaceKey)?.body
              .byteLength,
          ).toBe(SPACE_REGISTRY_MAX_BYTES);
        }

        payloadMode = 'text-over';
        expect(await h.manager.openSpace({ spaceId })).toMatchObject({
          ok: false,
          reason: 'invalid-resource',
        });
      },
    );
  });

  it('serializes overlapping open/refresh manifest calls and prevents poll starvation under sustained traffic', async () => {
    let manifestCallIndex = 0;
    let firstManifestStarted!: () => void;
    const firstManifestGate = new Promise<void>((resolve) => {
      firstManifestStarted = resolve;
    });
    let releaseFirstManifest!: () => void;
    let holdFirstManifest = false;

    await withCustomMcpServer(
      async (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
              makeTool('ping_tool', { _meta: { ui: { visibility: ['app'] } } }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            const callNum = ++manifestCallIndex;
            if (holdFirstManifest) {
              holdFirstManifest = false;
              firstManifestStarted();
              await new Promise<void>((resolve) => {
                releaseFirstManifest = resolve;
              });
              result = {
                content: [],
                structuredContent: makeManifest('/stale'),
              };
            } else {
              result = {
                content: [],
                structuredContent: makeManifest(
                  callNum >= 2 ? '/fresh' : '/init',
                ),
              };
            }
          } else {
            result = { content: [], structuredContent: { ok: true } };
          }
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const timers = holdTimers(70_000);
        const h = await createHarness({
          manifestPollMs: 70_000,
          now: timers.now,
        });
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-poll');
        const spaceId = `${conn.id}:launch_app`;

        // Initial discovery populates manifest.
        await h.manager.listSpaces({});

        // Slow openSpace manifest refresh vs queued refreshManifest must preserve newer result.
        const enqueue = jest.spyOn(
          h.manager as unknown as {
            enqueueManifestRefresh: (...args: unknown[]) => Promise<unknown>;
          },
          'enqueueManifestRefresh',
        );
        holdFirstManifest = true;
        const openSlow = h.manager.openSpace({ spaceId });
        await firstManifestGate;
        const queuedRefresh = h.manager.refreshManifest(spaceId);
        await until(() => enqueue.mock.calls.length === 2);
        releaseFirstManifest();
        await Promise.all([openSlow, queuedRefresh]);

        const afterOverlap = await h.manager.listSpaces({
          connectionId: conn.id,
        });
        expect(afterOverlap.spaces[0].manifest?.home).toBe('/fresh');

        // Sustained appRequest traffic must not starve polling: it leaves the
        // pending poll timer in place instead of pushing it back.
        const opened = await h.manager.openSpace({ spaceId });
        if (!opened.ok) throw new Error(opened.message);
        const beforeTrafficPolls = manifestCallIndex;
        const scheduledPoll = timers.pending(70_000);
        expect(scheduledPoll).toHaveLength(1);
        for (let i = 0; i < 9; i++) {
          const reqRes = await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'ping_tool' },
          });
          expect(reqRes.ok).toBe(true);
        }
        expect(timers.pending(70_000)).toEqual(scheduledPoll);

        // Two consecutive intervals each poll once and schedule the next.
        for (const polls of [1, 2]) {
          timers.fire(70_000);
          await until(
            () =>
              manifestCallIndex === beforeTrafficPolls + polls &&
              timers.pending(70_000).length === 1,
          );
        }
      },
    );
  });
});

describe('AppConnectionManager (round-2 fixes)', () => {
  const activeManagers: AppConnectionManager[] = [];

  afterEach(async () => {
    Object.defineProperty(process, 'platform', platformDesc);
    await Promise.all(activeManagers.splice(0).map((m) => m.dispose()));
    await Promise.all(
      dirs.splice(0).map((d) => fs.rm(d, { recursive: true, force: true })),
    );
  });

  function makeTool(name: string, extra: Record<string, unknown> = {}) {
    return {
      name,
      inputSchema: { type: 'object', properties: {} },
      ...extra,
    };
  }

  function makeManifest(home = '/home') {
    return {
      version: 1,
      title: { en: 'App' },
      home,
      menu: [
        {
          id: 'g1',
          label: { en: 'Main' },
          items: [{ id: 'i1', path: home, label: { en: 'Home' } }],
        },
      ],
    };
  }

  async function withCustomMcpServer(
    handler: (
      reqMethod: string,
      msg: {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      } | null,
      res: ServerResponse,
      headers?: Record<string, string | string[] | undefined>,
    ) => Promise<void> | void,
    run: (url: string) => Promise<void>,
  ) {
    const server = createServer(async (req, res) => {
      if (req.method === 'GET') {
        await handler('GET', null, res, req.headers);
        return;
      }
      if (req.method !== 'POST') {
        res.writeHead(405).end();
        return;
      }
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        id?: number | string;
        method: string;
        params?: Record<string, unknown>;
      };
      if (msg.method === 'notifications/initialized') {
        res.writeHead(202).end();
        return;
      }
      await handler('POST', msg, res, req.headers);
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    const port = (server.address() as { port: number }).port;
    try {
      await run(`http://127.0.0.1:${port}/mcp`);
    } finally {
      server.closeAllConnections?.();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }

  it('Defect 1: listSpaces never contacts a connection removed mid-list and filters connections removed after processing', async () => {
    let serverBRequests = 0;
    let notifyAInitStarted!: () => void;
    const aInitStarted = new Promise<void>((resolve) => {
      notifyAInitStarted = resolve;
    });
    let releaseAInit!: () => void;

    const makeServer = (kind: 'A' | 'B') =>
      createServer(async (req, res) => {
        if (kind === 'B') serverBRequests++;
        if (req.method === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id?: number | string;
          method: string;
        };
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        if (kind === 'A' && msg.method === 'initialize') {
          notifyAInitStarted();
          await new Promise<void>((resolve) => {
            releaseAInit = resolve;
          });
        }
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: kind, version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool(`launch_${kind}`, {
                _meta: {
                  ui: { resourceUri: `ui://app/${kind}`, visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: `menu_${kind}`,
                  },
                },
              }),
              makeTool(`menu_${kind}`, {
                _meta: { ui: { visibility: ['app'] } },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = { content: [], structuredContent: makeManifest(`/${kind}`) };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': `s-${kind}`,
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      });

    const serverA = makeServer('A');
    const serverB = makeServer('B');
    await Promise.all([
      new Promise<void>((r) => serverA.listen(0, '127.0.0.1', r)),
      new Promise<void>((r) => serverB.listen(0, '127.0.0.1', r)),
    ]);
    const urlA = `http://127.0.0.1:${(serverA.address() as { port: number }).port}/mcp`;
    const urlB = `http://127.0.0.1:${(serverB.address() as { port: number }).port}/mcp`;

    try {
      // Case 1: removeConnection(B) completes while A's initialize is paused.
      const h1 = await createHarness();
      activeManagers.push(h1.manager);
      const connA1 = await h1.addConnection(urlA, 'key-a');
      const connB1 = await h1.addConnection(urlB, 'key-b');

      const listPromise1 = h1.manager.listSpaces({});
      await aInitStarted;
      expect(await h1.store.removeConnection(connB1.id)).toEqual({
        ok: true,
        warning: null,
      });
      releaseAInit();

      const res1 = await listPromise1;
      expect(serverBRequests).toBe(0);
      expect(res1.connections.map((c) => c.connectionId)).toEqual([connA1.id]);
      expect(res1.spaces.map((s) => s.connectionId)).toEqual([connA1.id]);

      // Case 2: A is processed first, then removed while B's initialize is paused.
      let notifyBInitStarted!: () => void;
      const bInitStarted = new Promise<void>((resolve) => {
        notifyBInitStarted = resolve;
      });
      let releaseBInit!: () => void;
      let holdB = false;

      const serverB2 = createServer(async (req, res) => {
        if (req.method === 'GET') {
          res.writeHead(405).end();
          return;
        }
        const chunks: Buffer[] = [];
        for await (const c of req) chunks.push(c as Buffer);
        const msg = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
          id?: number | string;
          method: string;
        };
        if (msg.method === 'notifications/initialized') {
          res.writeHead(202).end();
          return;
        }
        if (msg.method === 'initialize' && holdB) {
          notifyBInitStarted();
          await new Promise<void>((resolve) => {
            releaseBInit = resolve;
          });
        }
        let result: unknown = {};
        if (msg.method === 'initialize') {
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'B2', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_B2', {
                _meta: {
                  ui: { resourceUri: 'ui://app/B2', visibility: ['app'] },
                  'ptah.live/space': { version: 1, manifestTool: 'menu_B2' },
                },
              }),
              makeTool('menu_B2', { _meta: { ui: { visibility: ['app'] } } }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          result = { content: [], structuredContent: makeManifest('/B2') };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's-b2',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      });
      await new Promise<void>((r) => serverB2.listen(0, '127.0.0.1', r));
      const urlB2 = `http://127.0.0.1:${(serverB2.address() as { port: number }).port}/mcp`;

      try {
        holdB = true;
        const h2 = await createHarness();
        activeManagers.push(h2.manager);
        const connA2 = await h2.addConnection(urlB, 'key-a2');
        const connB2 = await h2.addConnection(urlB2, 'key-b2');

        const listPromise2 = h2.manager.listSpaces({});
        await bInitStarted;
        expect(await h2.store.removeConnection(connA2.id)).toEqual({
          ok: true,
          warning: null,
        });
        releaseBInit();

        const res2 = await listPromise2;
        expect(res2.connections.map((c) => c.connectionId)).toEqual([
          connB2.id,
        ]);
        expect(res2.spaces.map((s) => s.connectionId)).toEqual([connB2.id]);
      } finally {
        await new Promise<void>((r) => serverB2.close(() => r()));
      }
    } finally {
      await Promise.all([
        new Promise<void>((r) => serverA.close(() => r())),
        new Promise<void>((r) => serverB.close(() => r())),
      ]);
    }
  });

  it('Defect 2: openSpace fails cleanly without launching on a new generation after key rotation during manifest write', async () => {
    const initKeys: Array<string | undefined> = [];
    const launchesByKey: Array<string | undefined> = [];

    await withCustomMcpServer(
      (reqMethod, msg, res, headers) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        const auth =
          typeof headers?.['authorization'] === 'string'
            ? headers['authorization']
            : undefined;
        let result: unknown = {};
        if (msg.method === 'initialize') {
          initKeys.push(auth);
          result = {
            protocolVersion: '2025-03-26',
            capabilities: { tools: {}, resources: {} },
            serverInfo: { name: 'mock', version: '1.0.0' },
          };
        } else if (msg.method === 'tools/list') {
          result = {
            tools: [
              makeTool('launch_app', {
                _meta: {
                  ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                  'ptah.live/space': {
                    version: 1,
                    manifestTool: 'get_manifest',
                  },
                },
              }),
              makeTool('get_manifest', {
                _meta: { ui: { visibility: ['app'] } },
              }),
            ],
          };
        } else if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            result = { content: [], structuredContent: makeManifest('/home') };
          } else {
            launchesByKey.push(auth);
            result = { content: [], structuredContent: { ok: true } };
          }
        } else if (msg.method === 'resources/read') {
          result = {
            contents: [
              {
                uri: 'ui://app/main',
                mimeType: SPACE_APP_MIME_TYPE,
                text: '<p>ok</p>',
              },
            ],
          };
        }
        res.writeHead(200, {
          'content-type': 'application/json',
          'mcp-session-id': 's1',
        });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }));
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'old-key');
        const spaceId = `${conn.id}:launch_app`;

        let notifyWriteStarted!: () => void;
        const writeStarted = new Promise<void>((resolve) => {
          notifyWriteStarted = resolve;
        });
        let releaseWrite!: () => void;
        const origUpdate = h.state.update.bind(h.state);
        jest
          .spyOn(h.state, 'update')
          .mockImplementationOnce(async (key, value) => {
            await origUpdate(key, value);
            notifyWriteStarted();
            await new Promise<void>((resolve) => {
              releaseWrite = resolve;
            });
          });

        const openPromise = h.manager.openSpace({ spaceId });
        await writeStarted;

        // Rotate key while manifest state write is paused.
        const saved = await h.store.saveConnection({
          connectionId: conn.id,
          key: 'new-key',
        });
        expect(saved.ok).toBe(true);
        releaseWrite();

        const openResult = await openPromise;
        expect(openResult).toMatchObject({
          ok: false,
          reason: 'session-expired',
        });
        expect(initKeys).toEqual(['Bearer old-key']);
        expect(launchesByKey).toEqual([]);
      },
    );
  });

  it('Defect 3: redacts short keys embedded without boundaries in messages, property names, and nested values', async () => {
    const shortKey = 'abc';
    let leakMode: 'message' | 'propName' | 'nestedValue' = 'message';

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (msg.method === 'initialize') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/list') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                  makeTool('echo_err', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [],
                  structuredContent: makeManifest('/home'),
                },
              }),
            );
            return;
          }
          if (msg.params?.['name'] === 'launch_app') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [], structuredContent: { ok: true } },
              }),
            );
            return;
          }
          const errorPayload =
            leakMode === 'message'
              ? { code: -32045, message: `failed token: "prefix_${shortKey}"` }
              : leakMode === 'propName'
                ? {
                    code: -32045,
                    message: 'upstream error',
                    data: { [`prop_${shortKey}`]: 'val' },
                  }
                : {
                    code: -32045,
                    message: 'upstream error',
                    data: { nested: { token: `prefix_${shortKey}` } },
                  };
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({ jsonrpc: '2.0', id: msg.id, error: errorPayload }),
          );
          return;
        }
        if (msg.method === 'resources/read') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                contents: [
                  {
                    uri: 'ui://app/main',
                    mimeType: SPACE_APP_MIME_TYPE,
                    text: '<p>ok</p>',
                  },
                ],
              },
            }),
          );
        }
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, shortKey);
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);

        for (const mode of ['message', 'propName', 'nestedValue'] as const) {
          leakMode = mode;
          const res = await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'echo_err' },
          });
          expect(res).toEqual({
            ok: false,
            error: {
              code: -32002,
              message: 'App server unreachable',
              data: { reason: 'invalid-response' },
            },
          });
          expect(JSON.stringify(res)).not.toContain(shortKey);
        }
      },
    );
  });

  it('Defect 4: fails all overlapping openSpace calls when manifest refresh gets delayed 404 without launching or reinitializing', async () => {
    let initCount = 0;
    let launchCount = 0;
    let manifestCalls = 0;
    let notifySecondManifestStarted!: () => void;
    const secondManifestStarted = new Promise<void>((resolve) => {
      notifySecondManifestStarted = resolve;
    });
    let releaseManifest404!: () => void;

    await withCustomMcpServer(
      async (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (msg.method === 'initialize') {
          initCount++;
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/list') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            manifestCalls++;
            if (manifestCalls === 1) {
              res.writeHead(200, {
                'content-type': 'application/json',
                'mcp-session-id': 's1',
              });
              res.end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: {
                    content: [],
                    structuredContent: makeManifest('/home'),
                  },
                }),
              );
              return;
            }
            notifySecondManifestStarted();
            await new Promise<void>((resolve) => {
              releaseManifest404 = resolve;
            });
            res
              .writeHead(404, { 'content-type': 'application/json' })
              .end('expired');
            return;
          }
          launchCount++;
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [], structuredContent: { ok: true } },
            }),
          );
        }
      },
      async (url) => {
        const h = await createHarness();
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-404');
        const spaceId = `${conn.id}:launch_app`;

        // Prime discovery & initial manifest on the Space.
        const listed = await h.manager.listSpaces({ connectionId: conn.id });
        expect(listed.spaces).toHaveLength(1);
        expect(initCount).toBe(1);

        // Two overlapping openSpace calls on the already-discovered Space hit delayed menu 404.
        const open1 = h.manager.openSpace({ spaceId });
        await secondManifestStarted;
        const open2 = h.manager.openSpace({ spaceId });
        releaseManifest404();

        const [res1, res2] = await Promise.all([open1, open2]);
        expect(res1).toMatchObject({ ok: false, reason: 'session-expired' });
        expect(res2).toMatchObject({ ok: false, reason: 'session-expired' });
        expect(launchCount).toBe(0);
        expect(initCount).toBe(1);
      },
    );
  });

  it('Defect 5: catches unrelated response ID EOF immediately and keeps connection online on matching JSON-RPC error with SSE event ID', async () => {
    let mode:
      | 'normal'
      | 'wrong-id-eof'
      | 'error-with-event-id'
      | 'error-without-event-id'
      | 'result-with-event-id' = 'normal';

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (msg.method === 'initialize') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/list') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                  makeTool('ping_tool', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'resources/read') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                contents: [
                  {
                    uri: 'ui://app/main',
                    mimeType: SPACE_APP_MIME_TYPE,
                    text: '<p>ok</p>',
                  },
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [],
                  structuredContent: makeManifest('/home'),
                },
              }),
            );
            return;
          }
          if (msg.params?.['name'] === 'launch_app') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { content: [], structuredContent: { ok: true } },
              }),
            );
            return;
          }
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'mcp-session-id': 's1',
          });
          if (mode === 'wrong-id-eof') {
            res.end(
              'data: {"jsonrpc":"2.0","id":999,"result":{"ok":true}}\n\n',
            );
            return;
          }
          if (mode === 'error-with-event-id') {
            res.end(
              `id: evt-err-1\ndata: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32045, message: 'tool failed cleanly' },
              })}\n\n`,
            );
            return;
          }
          if (mode === 'error-without-event-id') {
            res.end(
              `data: ${JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                error: { code: -32045, message: 'tool failed no id' },
              })}\n\n`,
            );
            return;
          }
          res.end(
            `id: evt-ok-1\ndata: ${JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [], structuredContent: { pong: true } },
            })}\n\n`,
          );
        }
      },
      async (url) => {
        // The request timer never fires, so no call here can settle by timeout.
        holdTimers(75_000);
        const bodies = observeBodyEnds();
        const h = await createHarness({
          requestTimeoutMs: 75_000,
          fetch: bodies.fetch,
        });
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-sse-id');
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);

        // (c) Normal matching result with SSE event ID stays connected.
        mode = 'result-with-event-id';
        expect(
          await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'ping_tool' },
          }),
        ).toMatchObject({ ok: true });
        expect(h.manager.getConnectionState(conn.id)).toBe('connected');

        // (b1) Matching JSON-RPC error WITH SSE event ID returns upstream error and stays connected.
        mode = 'error-with-event-id';
        const postsBefore = bodies.ended('POST');
        const errWithId = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(errWithId).toEqual({
          ok: false,
          error: { code: -32045, message: 'tool failed cleanly' },
        });
        // Let the client consume the end of that POST stream.
        await until(() => bodies.ended('POST') > postsBefore);
        await new Promise((r) => setImmediate(r));
        expect(h.manager.getConnectionState(conn.id)).toBe('connected');

        // (b2) Matching JSON-RPC error WITHOUT SSE event ID returns upstream error and stays connected.
        mode = 'error-without-event-id';
        const errNoId = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(errNoId).toEqual({
          ok: false,
          error: { code: -32045, message: 'tool failed no id' },
        });
        expect(h.manager.getConnectionState(conn.id)).toBe('connected');

        // (a) Unrelated response ID (999) + EOF settles without the request timeout as network drop.
        mode = 'wrong-id-eof';
        const wrongIdRes = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(wrongIdRes).toEqual({
          ok: false,
          error: {
            code: -32002,
            message: 'App server unreachable',
            data: { reason: 'network' },
          },
        });
        expect(h.manager.getConnectionState(conn.id)).toBe('offline');
      },
    );
  });

  it('Defect 6: reconciles GET EOF with delayed POST 404 in both orders with single dispatch', async () => {
    const runOrder = async (order: 'get-first' | 'post-first') => {
      let getStreamRes: ServerResponse | null = null;
      let getClosed = false;
      const bodies = observeBodyEnds();

      await withCustomMcpServer(
        async (reqMethod, msg, res) => {
          if (reqMethod === 'GET') {
            res.writeHead(200, {
              'content-type': 'text/event-stream',
              'cache-control': 'no-cache',
            });
            res.write(': connected\n\n');
            getStreamRes = res;
            return;
          }
          if (!msg) return;
          if (msg.method === 'initialize') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  protocolVersion: '2025-03-26',
                  capabilities: { tools: {}, resources: {} },
                  serverInfo: { name: 'mock', version: '1.0.0' },
                },
              }),
            );
            return;
          }
          if (msg.method === 'tools/list') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  tools: [
                    makeTool('launch_app', {
                      _meta: {
                        ui: {
                          resourceUri: 'ui://app/main',
                          visibility: ['app'],
                        },
                        'ptah.live/space': {
                          version: 1,
                          manifestTool: 'get_manifest',
                        },
                      },
                    }),
                    makeTool('get_manifest', {
                      _meta: { ui: { visibility: ['app'] } },
                    }),
                    makeTool('ping_tool', {
                      _meta: { ui: { visibility: ['app'] } },
                    }),
                  ],
                },
              }),
            );
            return;
          }
          if (msg.method === 'resources/read') {
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  contents: [
                    {
                      uri: 'ui://app/main',
                      mimeType: SPACE_APP_MIME_TYPE,
                      text: '<p>ok</p>',
                    },
                  ],
                },
              }),
            );
            return;
          }
          if (msg.method === 'tools/call') {
            if (msg.params?.['name'] === 'get_manifest') {
              res.writeHead(200, {
                'content-type': 'application/json',
                'mcp-session-id': 's1',
              });
              res.end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: {
                    content: [],
                    structuredContent: makeManifest('/home'),
                  },
                }),
              );
              return;
            }
            if (msg.params?.['name'] === 'launch_app') {
              res.writeHead(200, {
                'content-type': 'application/json',
                'mcp-session-id': 's1',
              });
              res.end(
                JSON.stringify({
                  jsonrpc: '2.0',
                  id: msg.id,
                  result: { content: [], structuredContent: { ok: true } },
                }),
              );
              return;
            }
            if (order === 'get-first') {
              if (!getClosed && getStreamRes) {
                getClosed = true;
                getStreamRes.end();
              }
              // The 404 follows only after the client has read the GET EOF.
              await until(() => bodies.ended('GET') > 0);
              await new Promise((r) => setImmediate(r));
              res
                .writeHead(404, { 'content-type': 'application/json' })
                .end('expired');
            } else {
              res
                .writeHead(404, { 'content-type': 'application/json' })
                .end('expired');
              if (!getClosed && getStreamRes) {
                getClosed = true;
                getStreamRes.end();
              }
            }
          }
        },
        async (url) => {
          const h = await createHarness({
            requestTimeoutMs: 75_000,
            fetch: bodies.fetch,
          });
          activeManagers.push(h.manager);
          const disposeSpy = jest.spyOn(
            h.manager as unknown as {
              disposeTransport: (s: unknown) => Promise<void>;
            },
            'disposeTransport',
          );
          const conn = await h.addConnection(url, 'key-reconcile');
          const opened = await h.manager.openSpace({
            spaceId: `${conn.id}:launch_app`,
          });
          if (!opened.ok) throw new Error(opened.message);
          await until(() => getStreamRes !== null);

          const callsBefore = disposeSpy.mock.calls.length;
          const res = await h.manager.appRequest({
            instanceId: opened.instanceId,
            method: 'tools/call',
            params: { name: 'ping_tool' },
          });
          // Disposal aborts the streams, so no later signal can dispose again.
          await Promise.all(disposeSpy.mock.results.map((r) => r.value));

          expect(res).toEqual({
            ok: false,
            error: {
              code: -32002,
              message: 'App server unreachable',
              data: { reason: 'session-expired' },
            },
          });
          expect(disposeSpy.mock.calls.length - callsBefore).toBe(1);
          expect(h.manager.getConnectionState(conn.id)).toBe('connected');
        },
      );
    };

    await runOrder('get-first');
    await runOrder('post-first');
  });

  it('Defect 7: offline polls re-run discovery and recover manifests after stream drop', async () => {
    let initCount = 0;
    let toolsListCount = 0;
    let manifestCalls = 0;
    let manifestHome = '/v1';
    let dropNextToolCall = false;

    await withCustomMcpServer(
      (reqMethod, msg, res) => {
        if (reqMethod === 'GET') {
          res.writeHead(405).end();
          return;
        }
        if (!msg) return;
        if (msg.method === 'initialize') {
          initCount++;
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                protocolVersion: '2025-03-26',
                capabilities: { tools: {}, resources: {} },
                serverInfo: { name: 'mock', version: '1.0.0' },
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/list') {
          toolsListCount++;
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                tools: [
                  makeTool('launch_app', {
                    _meta: {
                      ui: { resourceUri: 'ui://app/main', visibility: ['app'] },
                      'ptah.live/space': {
                        version: 1,
                        manifestTool: 'get_manifest',
                      },
                    },
                  }),
                  makeTool('get_manifest', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                  makeTool('ping_tool', {
                    _meta: { ui: { visibility: ['app'] } },
                  }),
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'resources/read') {
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                contents: [
                  {
                    uri: 'ui://app/main',
                    mimeType: SPACE_APP_MIME_TYPE,
                    text: '<p>ok</p>',
                  },
                ],
              },
            }),
          );
          return;
        }
        if (msg.method === 'tools/call') {
          if (msg.params?.['name'] === 'get_manifest') {
            manifestCalls++;
            res.writeHead(200, {
              'content-type': 'application/json',
              'mcp-session-id': 's1',
            });
            res.end(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: {
                  content: [],
                  structuredContent: makeManifest(manifestHome),
                },
              }),
            );
            return;
          }
          if (dropNextToolCall) {
            dropNextToolCall = false;
            res.writeHead(200, {
              'content-type': 'text/event-stream',
              'mcp-session-id': 's1',
            });
            res.end(': empty stream drop\n\n');
            return;
          }
          res.writeHead(200, {
            'content-type': 'application/json',
            'mcp-session-id': 's1',
          });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { content: [], structuredContent: { ok: true } },
            }),
          );
        }
      },
      async (url) => {
        const timers = holdTimers(70_000, 71_000);
        const h = await createHarness({
          manifestPollMs: 70_000,
          offlineBackoffMs: [71_000],
          now: timers.now,
        });
        activeManagers.push(h.manager);
        const conn = await h.addConnection(url, 'key-recover');
        const opened = await h.manager.openSpace({
          spaceId: `${conn.id}:launch_app`,
        });
        if (!opened.ok) throw new Error(opened.message);
        expect(initCount).toBe(1);
        expect(toolsListCount).toBe(1);
        expect(manifestCalls).toBe(1);

        // Trigger premature empty SSE drop -> session becomes offline and launchSpaces clears.
        dropNextToolCall = true;
        manifestHome = '/v2-recovered';
        const dropRes = await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(dropRes.ok).toBe(false);
        expect(h.manager.getConnectionState(conn.id)).toBe('offline');

        // The offline backoff timer runs pollConnectionManifests recovery.
        timers.fire(71_000);
        await until(() => timers.pending(70_000).length === 1);
        expect(initCount).toBeGreaterThanOrEqual(2);
        expect(toolsListCount).toBeGreaterThanOrEqual(2);
        expect(manifestCalls).toBeGreaterThanOrEqual(2);
        expect(h.manager.getConnectionState(conn.id)).toBe('connected');
        expect(
          h.state.get<{ home?: string }>(
            spaceManifestKey(`${conn.id}:launch_app`),
          )?.home,
        ).toBe('/v2-recovered');

        // Unauthorized and removed connections stay stopped (no further polling/rediscovery).
        dropNextToolCall = true;
        await h.manager.appRequest({
          instanceId: opened.instanceId,
          method: 'tools/call',
          params: { name: 'ping_tool' },
        });
        expect(h.manager.getConnectionState(conn.id)).toBe('offline');
        const initsBeforeRemove = initCount;
        expect(timers.pending(71_000)).toHaveLength(1);
        expect(await h.store.removeConnection(conn.id)).toEqual({
          ok: true,
          warning: null,
        });
        expect(timers.pending(70_000)).toEqual([]);
        expect(timers.pending(71_000)).toEqual([]);
        expect(initCount).toBe(initsBeforeRemove);
      },
    );
  });
});
