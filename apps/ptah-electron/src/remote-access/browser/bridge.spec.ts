/**
 * @jest-environment jsdom
 */
// Browser bridge (implementation plan 4.13.2, design-spec.md 6.1 and 6.2).
// Lives outside src/assets because the Electron build ships every file there.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { TextEncoder } from 'node:util';

const ASSETS = join(__dirname, '..', '..', 'assets', 'remote-access');
const bridgeJs = readFileSync(join(ASSETS, 'bridge.js'), 'utf8');
const UPLOAD_STORE_TS = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  '..',
  'libs',
  'backend',
  'remote-access',
  'src',
  'lib',
  'store',
  'remote-upload-store.ts',
);

const TOKEN_KEY = 'ptah.remote.deviceToken.v1';
const STATE_KEY = 'ptah.remote.webviewState.v1';
const PAIRING_ID_KEY = 'ptah.remote.pairingId.v1';
const OTHER_KEYS = {
  'ptah.remote.drafts': 'similar key',
  'ptah.tabs.main': 'tabs',
  unrelated: 'value',
};

function seedStorage(): void {
  // Neighbours: a loop from the start would skip every second draft.
  for (const id of ['a', 'b', 'c', 'd']) {
    window.localStorage.setItem(`ptah.remote.drafts.v1.${id}`, '{}');
  }
  window.localStorage.setItem(PAIRING_ID_KEY, 'id-1');
  for (const [key, value] of Object.entries(OTHER_KEYS)) {
    window.localStorage.setItem(key, value);
  }
}

const draftCount = (): number =>
  Object.keys(window.localStorage).filter((key) =>
    key.startsWith('ptah.remote.drafts.v1.'),
  ).length;

function expectOtherKeysKept(): void {
  for (const [key, value] of Object.entries(OTHER_KEYS)) {
    expect(window.localStorage.getItem(key)).toBe(value);
  }
}
const TOKEN =
  'ptr1.ABCDEFGHJKMN.dummy-token-secret-value-for-tests-only-0000000';
const CONFIG = {
  workspaceRoot: '/work/space',
  workspaceName: 'space',
  platform: 'linux',
  initialView: null,
  zoneChangeDetectionFallback: false,
  isDevInstance: true,
};

class FakeSocket extends EventTarget {
  static instances: FakeSocket[] = [];
  readyState = 0;
  readonly sent: string[] = [];
  constructor(readonly url: string) {
    super();
    FakeSocket.instances.push(this);
  }
  send(data: string): void {
    this.sent.push(data);
  }
  close(code = 1000, reason = ''): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  }
  open(): void {
    this.readyState = 1;
    this.dispatchEvent(new Event('open'));
  }
  receive(frame: unknown): void {
    this.dispatchEvent(
      new MessageEvent('message', { data: JSON.stringify(frame) }),
    );
  }
  serverClose(code: number, reason = ''): void {
    this.readyState = 3;
    this.dispatchEvent(Object.assign(new Event('close'), { code, reason }));
  }
}

/** In-memory BroadcastChannel: every other open channel of the name gets the message later. */
class FakeChannel {
  static open: FakeChannel[] = [];
  static latencyMs = 1;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  constructor(readonly name: string) {
    FakeChannel.open.push(this);
  }
  postMessage(data: unknown): void {
    const peers = FakeChannel.open.filter(
      (peer) => peer !== this && peer.name === this.name,
    );
    setTimeout(() => {
      for (const peer of peers) {
        if (FakeChannel.open.includes(peer)) peer.onmessage?.({ data });
      }
    }, FakeChannel.latencyMs);
  }
  close(): void {
    FakeChannel.open = FakeChannel.open.filter((peer) => peer !== this);
  }
}

function setBroadcastChannel(value: unknown): void {
  (globalThis as Record<string, unknown>)['BroadcastChannel'] = value;
}

interface FakeLocation {
  protocol: string;
  host: string;
  hostname: string;
  replace: jest.Mock;
  reload: jest.Mock;
}

interface Env {
  location: FakeLocation;
  fetch: jest.Mock;
  messages: unknown[];
}

interface LoadOptions {
  token?: string | null;
  modules?: string[];
  protocol?: string;
  hostname?: string;
  storageBlocked?: boolean;
}

let messageListener: ((event: MessageEvent) => void) | null = null;
let bridgeCleanups: Array<() => void> = [];

function setVisibilityState(
  state: DocumentVisibilityState,
  doc = document,
): void {
  Object.defineProperty(doc, 'visibilityState', {
    configurable: true,
    value: state,
  });
}

function load(options: LoadOptions = {}): Env {
  document.head.textContent = '';
  document.body.textContent = '';
  document.body.appendChild(document.createElement('ptah-root'));
  const tag = document.createElement('script');
  tag.setAttribute('data-ptah-modules', JSON.stringify(options.modules ?? []));
  document.head.appendChild(tag);
  const token = options.token === undefined ? TOKEN : options.token;
  if (token) window.localStorage.setItem(TOKEN_KEY, token);

  const location: FakeLocation = {
    protocol: options.protocol ?? 'http:',
    host: `${options.hostname ?? '127.0.0.1'}:47811`,
    hostname: options.hostname ?? '127.0.0.1',
    replace: jest.fn(),
    reload: jest.fn(),
  };
  const fetchMock = jest.fn();
  const messages: unknown[] = [];
  messageListener = (event: MessageEvent): void => {
    messages.push(event.data);
    expect(event.origin).toBe('');
  };
  window.addEventListener('message', messageListener);

  const fakeWindow = new Proxy(window, {
    get(target, prop) {
      if (prop === 'location') return location;
      if (prop === 'fetch') return fetchMock;
      if (prop === 'localStorage' && options.storageBlocked) {
        throw new DOMException('blocked', 'SecurityError');
      }
      if (prop === 'addEventListener') {
        return (
          type: string,
          listener: EventListenerOrEventListenerObject,
          listenerOptions?: boolean | AddEventListenerOptions,
        ) => {
          target.addEventListener(type, listener, listenerOptions);
          bridgeCleanups.push(() =>
            target.removeEventListener(type, listener, listenerOptions),
          );
        };
      }
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
    set(target, prop, value) {
      return Reflect.set(target, prop, value);
    },
  });
  const docAdd = document.addEventListener.bind(document);
  const docSpy = jest
    .spyOn(document, 'addEventListener')
    .mockImplementation(
      (
        type: string,
        listener: EventListenerOrEventListenerObject | null,
        listenerOptions?: boolean | AddEventListenerOptions,
      ) => {
        if (!listener) return;
        docAdd(type, listener, listenerOptions);
        bridgeCleanups.push(() =>
          document.removeEventListener(type, listener, listenerOptions),
        );
      },
    );
  try {
    new Function('window', 'WebSocket', 'TextEncoder', bridgeJs)(
      fakeWindow,
      FakeSocket,
      TextEncoder,
    );
  } finally {
    docSpy.mockRestore();
  }
  return { location, fetch: fetchMock, messages };
}

const lastSocket = (): FakeSocket => {
  const socket = FakeSocket.instances[FakeSocket.instances.length - 1];
  if (!socket) throw new Error('no socket');
  return socket;
};

function authOk(
  socket = lastSocket(),
  capabilities?: unknown,
  features?: string[],
): void {
  socket.open();
  socket.receive({
    type: 'auth:ok',
    v: 1,
    deviceId: 'd1',
    expiresAt: Date.now() + 1000,
    config: CONFIG,
    capabilities,
    ...(features ? { features } : {}),
  });
}

function sessionReply(status: number, body?: unknown): Promise<Response> {
  return Promise.resolve({
    status,
    json: () => Promise.resolve(body),
  } as unknown as Response);
}

async function flush(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

/** The old page is cut off: the socket is closed, a late push and a call reach nothing. */
function expectOldPageCutOff(env: Env, ws: FakeSocket): void {
  expect(ws.readyState).toBe(3);
  const before = env.messages.length;
  ws.receive({ type: 'chat:chunk', payload: { text: 'late' } });
  expect(
    env.messages
      .slice(before)
      .filter((m) => (m as { type?: string }).type === 'chat:chunk'),
  ).toHaveLength(0);
  const sent = ws.sent.length;
  (
    window as unknown as { vscode: { postMessage(m: unknown): void } }
  ).vscode.postMessage({
    type: 'rpc:call',
    payload: { method: 'session:status', params: {}, correlationId: 'cut1' },
  });
  expect(ws.sent).toHaveLength(sent);
  expect(env.messages).toContainEqual(
    expect.objectContaining({
      type: 'rpc:response',
      correlationId: 'cut1',
      success: false,
    }),
  );
}

const overlay = (): HTMLElement | null =>
  document.getElementById('ptah-remote-overlay');
const overlayTitle = (): string =>
  document.getElementById('ptah-ro-title')?.textContent ?? '';
const overlayOpen = (): boolean => !!overlay() && !overlay()?.hidden;
const liveText = (): string =>
  overlay()?.querySelector('[role="status"]')?.textContent ?? '';
const visibleAction = (): HTMLElement | null =>
  Array.from(
    overlay()?.querySelectorAll<HTMLElement>('.ptah-ro-btn') ?? [],
  ).find((el) => !el.hidden) ?? null;

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(Math, 'random').mockReturnValue(0.5);
  FakeSocket.instances = [];
  window.localStorage.clear();
  window.sessionStorage.clear();
});

afterEach(() => {
  for (const cleanup of bridgeCleanups) cleanup();
  bridgeCleanups = [];
  setVisibilityState('visible');
  if (messageListener) window.removeEventListener('message', messageListener);
  messageListener = null;
  const w = window as unknown as Record<string, unknown>;
  delete w['vscode'];
  delete w['ptahConfig'];
  delete w['ptahClipboard'];
  delete w['ptahUpload'];
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('globals (R-P1-10, R-P1-13)', () => {
  it('defines vscode and ptahClipboard synchronously, ptahConfig only after auth:ok', () => {
    load();
    const w = window as unknown as Record<string, unknown>;
    const vscode = w['vscode'] as Record<string, unknown>;
    expect(typeof vscode['postMessage']).toBe('function');
    expect(typeof vscode['getState']).toBe('function');
    expect(typeof vscode['setState']).toBe('function');
    const clip = w['ptahClipboard'] as Record<string, unknown>;
    expect(typeof clip['readText']).toBe('function');
    expect(typeof clip['writeText']).toBe('function');
    expect(w['ptahDiag']).toBeUndefined();
    expect(w['ptahConfig']).toBeUndefined();
  });

  it('getState and setState use the state key and never the token key', () => {
    load();
    const vscode = (
      window as unknown as {
        vscode: { getState(): unknown; setState(s: unknown): void };
      }
    ).vscode;
    expect(vscode.getState()).toEqual({});
    vscode.setState({ view: 'chat' });
    expect(JSON.parse(window.localStorage.getItem(STATE_KEY) ?? '')).toEqual({
      view: 'chat',
    });
    expect(vscode.getState()).toEqual({ view: 'chat' });
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('never writes the token into the state', () => {
    load();
    const vscode = (
      window as unknown as { vscode: { setState(s: unknown): void } }
    ).vscode;
    vscode.setState({ leaked: TOKEN });
    expect(window.localStorage.getItem(STATE_KEY)).toBeNull();
  });

  it('sets a frozen remote ptahConfig from auth:ok', () => {
    load();
    authOk();
    const config = (
      window as unknown as { ptahConfig: Record<string, unknown> }
    ).ptahConfig;
    expect(Object.isFrozen(config)).toBe(true);
    expect(config).toMatchObject({
      isVSCode: false,
      isElectron: true,
      isRemoteClient: true,
      panelId: 'ptah.panel.remote',
      workspaceRoot: '/work/space',
      workspaceName: 'space',
      platform: 'linux',
      initialView: 'chat',
      isDevInstance: true,
    });
    expect(JSON.stringify(config)).not.toContain(TOKEN);
  });
});

describe('remote capabilities from auth:ok', () => {
  const snapshot = {
    v: 2,
    unavailable: [
      { method: 'openFile', reason: 'browser-fallback', fallback: 'upload' },
      { method: 'restart', reason: 'host-only' },
    ],
    permissionCeiling: 'yolo',
    alwaysAllow: true,
  };

  function remoteCapabilities(): unknown {
    return (
      window as unknown as { ptahConfig: { remoteCapabilities: unknown } }
    ).ptahConfig.remoteCapabilities;
  }

  it('preserves the complete snapshot', () => {
    load();
    authOk(lastSocket(), snapshot);
    expect(remoteCapabilities()).toStrictEqual(snapshot);
  });

  it('only requires method names in unavailable entries', () => {
    load();
    const capabilities = { ...snapshot, unavailable: [{ method: 'restart' }] };
    authOk(lastSocket(), capabilities);
    expect(remoteCapabilities()).toStrictEqual(capabilities);
  });

  it('deep-freezes the validated snapshot so a later script cannot unblock a method', () => {
    load();
    authOk(lastSocket(), snapshot);
    const capabilities = remoteCapabilities() as {
      permissionCeiling: string;
      unavailable: Array<{ method: string }>;
    };
    expect(() => {
      capabilities.permissionCeiling = 'auto-edit';
    }).toThrow(TypeError);
    expect(() => {
      capabilities.unavailable.push({ method: 'other' });
    }).toThrow(TypeError);
    expect(() => {
      capabilities.unavailable[0].method = 'other';
    }).toThrow(TypeError);
    expect(capabilities).toStrictEqual(snapshot);
    expect(Object.isFrozen(capabilities)).toBe(true);
    expect(Object.isFrozen(capabilities.unavailable)).toBe(true);
    expect(
      capabilities.unavailable.every((entry) => Object.isFrozen(entry)),
    ).toBe(true);
  });

  it.each<[string, unknown]>([
    ['missing', undefined],
    ['null', null],
    ['wrong type', 'invalid'],
    ['array', []],
    [
      'old snapshot',
      { ...snapshot, v: 1, permissionCeiling: 'auto-edit', alwaysAllow: false },
    ],
    ['future version', { ...snapshot, v: 3 }],
    ['string version', { ...snapshot, v: '2' }],
    ...['v', 'permissionCeiling', 'alwaysAllow', 'unavailable'].map(
      (field): [string, unknown] => [
        `missing ${field}`,
        Object.fromEntries(
          Object.entries(snapshot).filter(([key]) => key !== field),
        ),
      ],
    ),
    ['non-array unavailable', { ...snapshot, unavailable: {} }],
    ['null entry', { ...snapshot, unavailable: [null] }],
    [
      'missing method',
      { ...snapshot, unavailable: [...snapshot.unavailable, {}] },
    ],
    ['non-string method', { ...snapshot, unavailable: [{ method: 1 }] }],
    ['old ceiling', { ...snapshot, permissionCeiling: 'auto-edit' }],
    ['wrong ceiling type', { ...snapshot, permissionCeiling: true }],
    ['alwaysAllow false', { ...snapshot, alwaysAllow: false }],
    ['alwaysAllow string', { ...snapshot, alwaysAllow: 'true' }],
    ['alwaysAllow zero', { ...snapshot, alwaysAllow: 0 }],
  ])('uses the exact incomplete fallback for %s', (_, capabilities) => {
    load();
    authOk(lastSocket(), capabilities);
    expect(remoteCapabilities()).toStrictEqual({
      incomplete: true,
      permissionCeiling: 'auto-edit',
      alwaysAllow: false,
    });
    expect(Object.isFrozen(remoteCapabilities())).toBe(true);
  });
});

describe('startup and auth', () => {
  it('opens /pair without a token and makes no socket', () => {
    const env = load({ token: null });
    expect(env.location.replace).toHaveBeenCalledWith('/pair');
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('opens /pair when storage is blocked', () => {
    const env = load({ storageBlocked: true });
    expect(env.location.replace).toHaveBeenCalledWith('/pair');
    expect(FakeSocket.instances).toHaveLength(0);
  });

  it('connects to /ws on the page host and sends the v1 auth frame first', () => {
    load();
    const socket = lastSocket();
    expect(socket.url).toBe('ws://127.0.0.1:47811/ws');
    socket.open();
    expect(socket.sent).toHaveLength(1);
    expect(JSON.parse(socket.sent[0])).toEqual({
      type: 'auth',
      v: 1,
      token: TOKEN,
    });
  });

  it('uses wss on https', () => {
    load({ protocol: 'https:' });
    expect(lastSocket().url).toBe('wss://127.0.0.1:47811/ws');
  });

  it('loads the modules one by one, in order, after auth:ok', () => {
    load({ modules: ['./polyfills-AAAA.js', './main-BBBB.js'] });
    const modules = (): HTMLScriptElement[] =>
      Array.from(
        document.head.querySelectorAll<HTMLScriptElement>(
          'script[type="module"]',
        ),
      );
    expect(modules()).toHaveLength(0);
    authOk();
    expect(modules().map((s) => s.getAttribute('src'))).toEqual([
      './polyfills-AAAA.js',
    ]);
    modules()[0].dispatchEvent(new Event('load'));
    expect(modules().map((s) => s.getAttribute('src'))).toEqual([
      './polyfills-AAAA.js',
      './main-BBBB.js',
    ]);
  });

  it('queues pushes until the main module loads, then dispatches them in order', () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    const socket = lastSocket();
    socket.receive({ type: 'boot:progress', n: 1 });
    socket.receive({ type: 'chat:chunk', n: 2 });
    expect(env.messages).toHaveLength(0);
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    expect(env.messages).toEqual([
      { type: 'boot:progress', n: 1 },
      { type: 'chat:chunk', n: 2 },
    ]);
    socket.receive({ type: 'chat:chunk', n: 3 });
    expect(env.messages).toHaveLength(3);
  });
});

describe('RPC transport', () => {
  function ready(): Env {
    const env = load();
    authOk();
    return env;
  }

  it('sends rpc:call frames and passes rpc:response to the renderer', () => {
    const env = ready();
    const vscode = (
      window as unknown as { vscode: { postMessage(m: unknown): void } }
    ).vscode;
    const call = {
      type: 'rpc:call',
      payload: { method: 'chat:start', params: {}, correlationId: 'c1' },
    };
    vscode.postMessage(call);
    expect(JSON.parse(lastSocket().sent[1])).toEqual(call);
    lastSocket().receive({
      type: 'rpc:response',
      correlationId: 'c1',
      success: true,
      data: 1,
    });
    expect(env.messages).toContainEqual({
      type: 'rpc:response',
      correlationId: 'c1',
      success: true,
      data: 1,
    });
  });

  it('passes a HOST_ONLY error reply to the renderer unchanged', () => {
    const env = ready();
    const reply = {
      type: 'rpc:response',
      correlationId: 'c2',
      success: false,
      errorCode: 'HOST_ONLY',
      error: 'This action is available only on the desktop.',
    };
    lastSocket().receive(reply);
    expect(env.messages).toContainEqual(reply);
  });

  it('fails pending RPCs at once when the socket closes', async () => {
    const env = ready();
    const vscode = (
      window as unknown as { vscode: { postMessage(m: unknown): void } }
    ).vscode;
    vscode.postMessage({
      type: 'rpc:call',
      payload: { method: 'a', correlationId: 'p1' },
    });
    vscode.postMessage({
      type: 'rpc:call',
      payload: { method: 'b', correlationId: 'p2' },
    });
    env.fetch.mockReturnValue(new Promise(() => undefined));
    lastSocket().serverClose(1006);
    const failed = env.messages.filter(
      (m) => (m as { success?: boolean }).success === false,
    );
    expect(failed).toEqual([
      {
        type: 'rpc:response',
        correlationId: 'p1',
        success: false,
        error: 'Remote connection lost',
      },
      {
        type: 'rpc:response',
        correlationId: 'p2',
        success: false,
        error: 'Remote connection lost',
      },
    ]);
  });

  it('fails an outbound message over 32 MiB locally and sends nothing', () => {
    const env = ready();
    const vscode = (
      window as unknown as { vscode: { postMessage(m: unknown): void } }
    ).vscode;
    const sentBefore = lastSocket().sent.length;
    vscode.postMessage({
      type: 'rpc:call',
      payload: {
        method: 'chat:start',
        params: { blob: 'x'.repeat(32 * 1024 * 1024) },
        correlationId: 'big',
      },
    });
    expect(lastSocket().sent).toHaveLength(sentBefore);
    expect(env.messages).toContainEqual({
      type: 'rpc:response',
      correlationId: 'big',
      success: false,
      error: 'Message too large for a remote connection. Send fewer images.',
    });
    expect(overlayOpen()).toBe(false);
  });
});

describe('ending access from this device', () => {
  function sendEndAccess(method: string, extra = {}): void {
    (
      window as unknown as { vscode: { postMessage(message: unknown): void } }
    ).vscode.postMessage({
      type: 'rpc:call',
      payload: { method, correlationId: 'end-access', params: {}, ...extra },
    });
  }

  function expectStopped(env: Env): void {
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(15 * 60_000);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.fetch).not.toHaveBeenCalled();
    expect(jest.getTimerCount()).toBe(0);
  }

  it('self sign-out deletes the token and leaves without a revoked overlay or reconnect', () => {
    const env = load();
    authOk();
    sendEndAccess('remoteAccess:signOutAllDevices');
    expect(JSON.parse(lastSocket().sent.at(-1) ?? '{}').payload.method).toBe(
      'remoteAccess:signOutAllDevices',
    );
    seedStorage();
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith(
      '/pair?reason=signed-out-here',
    );
    expect(draftCount()).toBe(0);
    expect(window.localStorage.getItem(PAIRING_ID_KEY)).toBeNull();
    expectOtherKeysKept();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(overlayTitle()).not.toBe('Signed out from the desktop');
    expect(env.messages).toContainEqual({
      type: 'rpc:response',
      correlationId: 'end-access',
      success: false,
      error: 'Remote connection lost',
    });
    expectStopped(env);
  });

  it('self disable removes the revoked token and requires pairing again', () => {
    const env = load();
    authOk();
    sendEndAccess('remoteAccess:disable');
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is now off');
    expect(overlay()?.textContent).toContain(
      'You turned it off from this device. Turn it on again in Ptah on your computer, then pair this device again.',
    );
    expect(visibleAction()?.textContent).toBe('Pair again');
    expect(visibleAction()?.tagName).toBe('A');
    expect(visibleAction()?.getAttribute('href')).toBe('/pair?reason=invalid');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(jest.getTimerCount()).toBe(0);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.location.replace).not.toHaveBeenCalled();
  });

  it('self disable never schedules a reconnect, including on wake', () => {
    const env = load();
    authOk();
    sendEndAccess('remoteAccess:disable');
    lastSocket().serverClose(4410, 'disabled');
    expectStopped(env);
  });

  it('desktop sign-out without intent keeps the revoked overlay', () => {
    const env = load();
    authOk();
    lastSocket().serverClose(4401, 'revoked');
    expect(overlayTitle()).toBe('Signed out from the desktop');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
  });

  it.each([
    [
      'remoteAccess:signOutAllDevices',
      4401,
      'revoked',
      'Signed out from the desktop',
    ],
    [
      'remoteAccess:disable',
      4410,
      'disabled',
      'Remote access is off on the desktop',
    ],
  ])('expires %s intent after 30 seconds', (method, code, reason, title) => {
    load();
    authOk();
    sendEndAccess(method as string);
    jest.advanceTimersByTime(30_001);
    lastSocket().serverClose(code as number, reason as string);
    expect(overlayTitle()).toBe(title);
  });

  it.each(['serialization', 'send', 'not-ready', 'response'])(
    'clears intent after a failed %s',
    (failure) => {
      const env = load();
      authOk();
      const socket = lastSocket();
      if (failure === 'send')
        jest.spyOn(socket, 'send').mockImplementation(() => {
          throw new Error('send failed');
        });
      if (failure === 'not-ready') socket.readyState = 0;
      const circular: Record<string, unknown> = {};
      circular['self'] = circular;
      sendEndAccess(
        'remoteAccess:signOutAllDevices',
        failure === 'serialization' ? { params: circular } : {},
      );
      if (failure === 'response')
        socket.receive({
          type: 'rpc:response',
          correlationId: 'end-access',
          success: false,
          error: 'Method not found',
        });
      socket.serverClose(4401, 'revoked');
      expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
    },
  );

  it('keeps a newer token that another tab stored before the self turn-off close', () => {
    load();
    authOk();
    sendEndAccess('remoteAccess:disable');
    window.localStorage.setItem(TOKEN_KEY, 'newer-token');
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is now off');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe('newer-token');
  });

  it('does not mistake host quit for self disable', () => {
    load();
    authOk();
    sendEndAccess('remoteAccess:disable');
    lastSocket().serverClose(4410, 'quit');
    expect(overlayTitle()).not.toBe('Remote access is now off');
    jest.advanceTimersByTime(2000);
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is off on the desktop');
  });
});

describe('close precedence (design 6.2)', () => {
  it.each(['expired', 'revoked', 'invalid', 'auth-required'])(
    '4401 %s deletes the token and the unsent drafts and opens /pair with the exact reason',
    (reason) => {
      const env = load();
      authOk();
      seedStorage();
      lastSocket().serverClose(4401, reason);
      expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(draftCount()).toBe(0);
      expect(window.localStorage.getItem(PAIRING_ID_KEY)).toBeNull();
      expectOtherKeysKept();
      expect(env.location.replace).toHaveBeenCalledWith(
        `/pair?reason=${reason}`,
      );
      expect(env.fetch).not.toHaveBeenCalled();
    },
  );

  it('4401 auth-timeout keeps the token and the drafts and opens /pair?reason=auth-timeout', () => {
    const env = load();
    seedStorage();
    lastSocket().open();
    lastSocket().serverClose(4401, 'auth-timeout');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    expect(draftCount()).toBe(4);
    expect(window.localStorage.getItem(PAIRING_ID_KEY)).toBe('id-1');
    expect(env.location.replace).toHaveBeenCalledWith(
      '/pair?reason=auth-timeout',
    );
    jest.advanceTimersByTime(120_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('4410 shows O5 with Retry and never retries automatically', () => {
    const env = load();
    authOk();
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is off on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');
    jest.advanceTimersByTime(15 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('4429 before auth:ok shows O6: no session check, no retry', () => {
    const env = load();
    lastSocket().serverClose(4429, 'too-many');
    expect(overlayTitle()).toBe('Too many open Ptah tabs for this device');
    jest.advanceTimersByTime(15 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('4411 shows the opened-elsewhere state with Retry and never retries automatically', () => {
    const env = load();
    authOk();
    lastSocket().serverClose(4411, 'opened-elsewhere');
    expect(overlayTitle()).toBe('Opened on another tab or device');
    expect(visibleAction()?.textContent).toBe('Retry');
    jest.advanceTimersByTime(15 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('Retry after 4411 reconnects in this tab', () => {
    load();
    authOk();
    lastSocket().serverClose(4411, 'opened-elsewhere');
    visibleAction()?.click();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(overlayTitle()).toBe('Reconnecting');
  });

  it('Retry after O5 reconnects', () => {
    load();
    lastSocket().serverClose(4410, 'disabled');
    visibleAction()?.click();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(overlayTitle()).toBe('Reconnecting');
  });

  it('4400 reloads once per tab, then shows O9', () => {
    const first = load();
    authOk();
    lastSocket().serverClose(4400, 'protocol');
    expect(first.location.reload).toHaveBeenCalledTimes(1);

    const second = load();
    authOk();
    lastSocket().serverClose(4400, 'protocol');
    expect(second.location.reload).not.toHaveBeenCalled();
    expect(overlayTitle()).toBe('Something went wrong');
    expect(visibleAction()?.textContent).toBe('Reload');
  });

  it('1009 survives freeze/resume and reloads exactly once, then offers Reload on recurrence', () => {
    const first = load();
    authOk();
    lastSocket().serverClose(1009);
    expect(overlayTitle()).toBe('Message too large');
    expect(overlay()?.querySelector('.ptah-ro-meta')?.textContent).toBe(
      'Reloading...',
    );
    expect(visibleAction()).toBeNull();
    jest.advanceTimersByTime(500);
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    jest.advanceTimersByTime(1500);
    expect(first.location.reload).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(10_000);
    expect(first.location.reload).toHaveBeenCalledTimes(1);
    const second = load();
    authOk();
    lastSocket().serverClose(1009);
    jest.advanceTimersByTime(60_000);
    expect(second.location.reload).not.toHaveBeenCalled();
    expect(visibleAction()?.textContent).toBe('Reload');
    visibleAction()?.click();
    expect(second.location.reload).toHaveBeenCalledTimes(1);
  });

  it('4408 reconnects with backoff and no session check', () => {
    const env = load();
    authOk();
    lastSocket().serverClose(4408, 'slow-client');
    expect(overlayTitle()).toBe('Reconnecting');
    expect(overlay()?.querySelector('.ptah-ro-meta')?.textContent).toBe(
      'Next try in 1 s',
    );
    jest.advanceTimersByTime(999);
    expect(FakeSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(env.fetch).not.toHaveBeenCalled();
  });
});

describe('ambiguous failures and the session check', () => {
  it('sends the bearer token only in the Authorization header', async () => {
    const env = load();
    env.fetch.mockReturnValue(new Promise(() => undefined));
    lastSocket().serverClose(1006);
    expect(env.fetch).toHaveBeenCalledTimes(1);
    const [url, init] = env.fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/session');
    expect(init.headers).toEqual({ Authorization: `Bearer ${TOKEN}` });
    expect(init.credentials).toBe('omit');
    expect(init.cache).toBe('no-store');
    expect(lastSocket().url).not.toContain(TOKEN);
  });

  it('a missing-Origin upgrade refusal with session 200 stops after 5 failed upgrades', async () => {
    const env = load();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    for (let i = 0; i < 10; i += 1) {
      const socket = lastSocket();
      socket.serverClose(1006);
      await flush();
      jest.advanceTimersByTime(31_000);
      if (lastSocket() === socket) break;
    }
    expect(FakeSocket.instances).toHaveLength(5);
    expect(overlayTitle()).toBe('Cannot open the live connection to Ptah');
    expect(visibleAction()?.textContent).toBe('Retry');
    jest.advanceTimersByTime(10 * 60_000);
    expect(FakeSocket.instances).toHaveLength(5);
  });

  it('a dropped working connection does not count as a failed upgrade', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    for (let i = 0; i < 10; i += 1) {
      const socket = lastSocket();
      socket.serverClose(1006);
      await flush();
      jest.advanceTimersByTime(31_000);
      if (lastSocket() === socket) break;
    }
    // The working socket plus 5 failed upgrades.
    expect(FakeSocket.instances).toHaveLength(6);
    expect(overlayTitle()).toBe('Cannot open the live connection to Ptah');
  });

  it('an authenticated 1000 close reconnects without a session check', () => {
    const env = load();
    authOk();
    lastSocket().serverClose(1000);
    expect(env.fetch).not.toHaveBeenCalled();
    expect(overlayTitle()).toBe('Reconnecting');
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a silent socket after a retry shows O4 at minute ten and ignores late events', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    const silent = lastSocket();
    silent.open();
    jest.advanceTimersByTime(10 * 60_000);
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');
    silent.serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(env.fetch).toHaveBeenCalledTimes(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('a stalled session check ends at minute ten with O4', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() =>
      Promise.resolve({
        status: 401,
        json: () => new Promise(() => undefined),
      } as unknown as Response),
    );
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(10 * 60_000);
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('session 403 shows O7 and stops', async () => {
    const env = load();
    env.fetch.mockImplementation(() => sessionReply(403));
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('This address is not allowed by the desktop');
    expect(visibleAction()?.textContent).toBe('Reload');
    jest.advanceTimersByTime(15 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('session 401 acts as 4401 with the returned reason', async () => {
    const env = load();
    env.fetch.mockImplementation(() =>
      sessionReply(401, { reason: 'revoked' }),
    );
    lastSocket().serverClose(1005);
    await flush();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
  });

  it('network errors back off, and 10 minutes without success show O4', async () => {
    const env = load();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );
    for (
      let i = 0;
      i < 60 && overlayTitle() !== 'Cannot reach Ptah on the desktop';
      i += 1
    ) {
      const socket = lastSocket();
      socket.serverClose(1006);
      await flush();
      jest.advanceTimersByTime(31_000);
    }
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');
    const count = FakeSocket.instances.length;
    expect(count).toBeGreaterThan(5);
    jest.advanceTimersByTime(15 * 60_000);
    expect(FakeSocket.instances).toHaveLength(count);
  });

  it('session 502 and 503 retry with backoff', async () => {
    const env = load();
    env.fetch
      .mockImplementationOnce(() => sessionReply(502))
      .mockImplementationOnce(() => sessionReply(503));
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(2000);
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it('reconnects in place after auth without reloading, clears the overlay, and notifies the renderer', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    expect(
      document.head.querySelectorAll('script[type="module"]'),
    ).toHaveLength(1);

    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayOpen()).toBe(true);
    expect(overlayTitle()).toBe('Reconnecting');

    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(overlayOpen()).toBe(false);
    expect(
      document.head.querySelectorAll('script[type="module"]'),
    ).toHaveLength(1);
    expect(env.messages).toContainEqual({
      type: 'remote:reconnected',
      payload: {
        workspaceRoot: CONFIG.workspaceRoot,
        workspaceName: CONFIG.workspaceName,
      },
    });

    // Connection is marked authed again: new RPC calls go straight over the new socket.
    const vscode = (
      window as unknown as { vscode: { postMessage(m: unknown): void } }
    ).vscode;
    const call = {
      type: 'rpc:call',
      payload: { method: 'session:status', params: {}, correlationId: 'r1' },
    };
    vscode.postMessage(call);
    expect(JSON.parse(lastSocket().sent[1])).toEqual(call);
  });

  it('reloads instead of re-synchronising when the reconnect uses another pairing', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    const old = lastSocket();

    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    old.serverClose(1006);
    await flush();
    // Another tab paired again: a new token and pairing id.
    window.localStorage.setItem(TOKEN_KEY, 'token-of-the-new-pairing');
    window.localStorage.setItem(PAIRING_ID_KEY, 'id-2');
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(env.messages).not.toContainEqual(
      expect.objectContaining({ type: 'remote:reconnected' }),
    );
    expectOldPageCutOff(env, lastSocket());
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('reloads when only the pairing id differs at the reconnect', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    window.localStorage.setItem(PAIRING_ID_KEY, 'id-2');
    jest.advanceTimersByTime(1000);
    authOk();
    expect(env.location.reload).toHaveBeenCalledTimes(1);
  });

  describe('a pairing change in another tab, seen by a running page', () => {
    const started = (): ReturnType<typeof load> => {
      const env = load({ modules: ['./main-BBBB.js'] });
      authOk();
      document.head
        .querySelector<HTMLScriptElement>('script[type="module"]')
        ?.dispatchEvent(new Event('load'));
      return env;
    };
    const storageEvent = (key: string | null): void => {
      window.dispatchEvent(new StorageEvent('storage', { key }));
    };

    it('leaves the old view after a sign-out in another tab', () => {
      const env = started();
      const live = lastSocket();
      window.localStorage.removeItem(TOKEN_KEY);
      window.localStorage.removeItem(PAIRING_ID_KEY);
      storageEvent(TOKEN_KEY);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
      expectOldPageCutOff(env, live);
    });

    it('leaves the old view after a new pairing in another tab', () => {
      const env = started();
      window.localStorage.setItem(TOKEN_KEY, 'token-of-the-new-pairing');
      storageEvent(TOKEN_KEY);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
    });

    it('leaves the old view when another tab clears the storage', () => {
      const env = started();
      window.localStorage.clear();
      storageEvent(null);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
    });

    it('stays on an unrelated key or an unchanged token', () => {
      const env = started();
      storageEvent('another.key');
      storageEvent(TOKEN_KEY);
      expect(env.location.reload).not.toHaveBeenCalled();
    });

    it.each(['sign-out', 'new pairing'])(
      'rejects the first auth reply after a %s in another tab',
      (change) => {
        const env = load({ modules: ['./main-BBBB.js'] });
        const socket = lastSocket();
        if (change === 'sign-out') window.localStorage.removeItem(TOKEN_KEY);
        else window.localStorage.setItem(TOKEN_KEY, 'token-of-the-new-pairing');
        storageEvent(TOKEN_KEY);
        expect(env.location.reload).not.toHaveBeenCalled();

        authOk(socket);
        expect(env.location.reload).toHaveBeenCalledTimes(1);
        expect(socket.readyState).toBe(3);
        expect(document.head.querySelector('script[type="module"]')).toBeNull();
      },
    );
  });

  it('queues remote:reconnected when a reconnect finishes before the main module loads', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(1000);
    authOk();

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(env.messages).toHaveLength(0);

    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    expect(env.messages).toEqual([
      {
        type: 'remote:reconnected',
        payload: {
          workspaceRoot: CONFIG.workspaceRoot,
          workspaceName: CONFIG.workspaceName,
        },
      },
    ]);
  });

  it('reloads instead of pushing remote:reconnected on next auth:ok after a module script error', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('error'));
    expect(overlayTitle()).toBe('Something went wrong');

    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(env.messages).not.toContainEqual(
      expect.objectContaining({ type: 'remote:reconnected' }),
    );

    // The navigation is blocked (the mocked reload does nothing). The old page
    // is cut off: its socket is closed, a late push reaches nobody and a call
    // fails at once.
    const fresh = lastSocket();
    expectOldPageCutOff(env, fresh);

    // After 5 s the Reload button is there, and a click asks for one reload.
    jest.advanceTimersByTime(5000);
    expect(visibleAction()?.textContent).toBe('Reload');
    visibleAction()?.click();
    expect(env.location.reload).toHaveBeenCalledTimes(2);
    expect(FakeSocket.instances).toHaveLength(2);
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('closes the live socket when Reload is clicked right after a module error', () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('error'));
    expect(overlayTitle()).toBe('Something went wrong');
    const live = lastSocket();
    expect(live.readyState).toBe(1);

    visibleAction()?.click();

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expectOldPageCutOff(env, live);
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(env.location.reload).toHaveBeenCalledTimes(1);
    // A second click is safe with the socket already gone.
    visibleAction()?.click();
    expect(env.location.reload).toHaveBeenCalledTimes(2);
    expect(FakeSocket.instances).toHaveLength(1);
  });
});

describe('permission snapshot change on an in-place reconnect', () => {
  const v2 = {
    v: 2,
    permissionCeiling: 'yolo',
    alwaysAllow: true,
    unavailable: [
      { method: 'openFile', reason: 'browser-fallback', fallback: 'upload' },
      { method: 'restart', reason: 'host-only' },
    ],
  };

  async function startPage(capabilities?: unknown) {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk(lastSocket(), capabilities);
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    return env;
  }

  async function reconnectWith(
    env: ReturnType<typeof load>,
    capabilities?: unknown,
  ): Promise<void> {
    const before = FakeSocket.instances.length;
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(1000);
    expect(FakeSocket.instances).toHaveLength(before + 1);
    authOk(lastSocket(), capabilities);
  }

  function reconnectPushes(env: ReturnType<typeof load>): unknown[] {
    return env.messages.filter(
      (m) => (m as { type?: string }).type === 'remote:reconnected',
    );
  }

  it('keeps the page and delivers the push when the snapshot is equal', async () => {
    const env = await startPage(v2);
    await reconnectWith(env, JSON.parse(JSON.stringify(v2)));

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(reconnectPushes(env)).toHaveLength(1);
  });

  it('keeps the page when only the order of unavailable differs', async () => {
    const env = await startPage(v2);
    await reconnectWith(env, {
      ...v2,
      unavailable: [
        { reason: 'host-only', method: 'restart' },
        { fallback: 'upload', reason: 'browser-fallback', method: 'openFile' },
      ],
    });

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(reconnectPushes(env)).toHaveLength(1);
  });

  it('keeps the page when two incomplete snapshots meet', async () => {
    const env = await startPage({ v: 1 });
    await reconnectWith(env, undefined);

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(reconnectPushes(env)).toHaveLength(1);
  });

  it('reloads without a push when a v2 snapshot becomes incomplete', async () => {
    const env = await startPage(v2);
    await reconnectWith(env, { ...v2, v: 1 });

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(reconnectPushes(env)).toHaveLength(0);
  });

  it('reloads without a push when an incomplete snapshot becomes v2', async () => {
    const env = await startPage(undefined);
    await reconnectWith(env, v2);

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(reconnectPushes(env)).toHaveLength(0);
  });

  it('reloads when a method is added to unavailable', async () => {
    const env = await startPage(v2);
    await reconnectWith(env, {
      ...v2,
      unavailable: [
        ...v2.unavailable,
        { method: 'session:list', reason: 'host-only' },
      ],
    });

    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(reconnectPushes(env)).toHaveLength(0);
  });

  it('reloads when the reason or the fallback of an entry changes', async () => {
    const env = await startPage(v2);
    await reconnectWith(env, {
      ...v2,
      unavailable: [
        { method: 'openFile', reason: 'browser-fallback', fallback: 'link' },
        { method: 'restart', reason: 'host-only' },
      ],
    });

    expect(env.location.reload).toHaveBeenCalledTimes(1);
  });

  it('does not reload on the first connect, whatever the snapshot is', () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk(lastSocket(), v2);

    expect(env.location.reload).not.toHaveBeenCalled();
    expect(
      document.head.querySelectorAll('script[type="module"]'),
    ).toHaveLength(1);
  });

  it('does not reconnect again or push to the old page after the reload', async () => {
    const env = await startPage(v2);
    const sockets = FakeSocket.instances.length;
    await reconnectWith(env, undefined);
    expect(env.location.reload).toHaveBeenCalledTimes(1);

    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(sockets + 1);
    expect(reconnectPushes(env)).toHaveLength(0);
  });

  it('cuts the old page off while the reload is still pending', async () => {
    // The mocked reload does nothing, so the old document stays alive as it
    // does until a real navigation commits.
    const env = await startPage(v2);
    const sockets = FakeSocket.instances.length;
    const vscode = (
      window as unknown as { vscode: { postMessage(m: unknown): void } }
    ).vscode;
    const messagesBefore = env.messages.length;
    await reconnectWith(env, undefined);
    const fresh = lastSocket();
    expect(env.location.reload).toHaveBeenCalledTimes(1);

    // The socket is closed and detached: a push on it reaches nobody.
    expect(fresh.readyState).toBe(3);
    fresh.receive({ type: 'chat:chunk', payload: { text: 'late' } });
    expect(
      env.messages
        .slice(messagesBefore)
        .filter((m) => (m as { type?: string }).type === 'chat:chunk'),
    ).toHaveLength(0);

    // A call of the old page fails at once and nothing goes on the wire.
    const sentBefore = fresh.sent.length;
    vscode.postMessage({
      type: 'rpc:call',
      payload: { method: 'session:status', params: {}, correlationId: 'late1' },
    });
    expect(fresh.sent).toHaveLength(sentBefore);
    expect(env.messages).toContainEqual(
      expect.objectContaining({
        type: 'rpc:response',
        correlationId: 'late1',
        success: false,
      }),
    );

    // Closing the socket starts no retry, no overlay loop and no second reload.
    fresh.serverClose(1006);
    await flush();
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(sockets + 1);
    expect(env.location.reload).toHaveBeenCalledTimes(1);
    expect(reconnectPushes(env)).toHaveLength(0);
  });

  describe('a reload that does not happen', () => {
    async function blockedReload() {
      const env = await startPage(v2);
      const sockets = FakeSocket.instances.length;
      await reconnectWith(env, undefined);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
      return { env, sockets };
    }

    it('shows no button while a working reload has had less than 5 seconds', async () => {
      await blockedReload();

      jest.advanceTimersByTime(4999);

      expect(overlayTitle()).toBe('Reconnecting');
      expect(visibleAction()).toBeNull();
    });

    it('then shows a Reload button that is reachable and says what happened', async () => {
      await blockedReload();

      jest.advanceTimersByTime(5000);

      expect(overlayOpen()).toBe(true);
      expect(overlayTitle()).toBe('This page needs a reload');
      expect(overlay()?.textContent).not.toMatch(/automatic/i);
      const button = visibleAction();
      expect(button?.textContent).toBe('Reload');
      expect(button?.tagName).toBe('BUTTON');
      expect(button?.closest('[inert]')).toBeNull();
      expect(document.activeElement).toBe(button);
    });

    it('requests exactly one new reload per click and opens no socket', async () => {
      const { env, sockets } = await blockedReload();
      jest.advanceTimersByTime(5000);

      visibleAction()?.click();

      expect(env.location.reload).toHaveBeenCalledTimes(2);
      expect(FakeSocket.instances).toHaveLength(sockets + 1);
      // Still blocked: the button stays and nothing reloads by itself.
      jest.advanceTimersByTime(60_000);
      expect(env.location.reload).toHaveBeenCalledTimes(2);
      expect(visibleAction()?.textContent).toBe('Reload');
      expect(FakeSocket.instances).toHaveLength(sockets + 1);
    });

    it('keeps the button and the detached socket through freeze, resume, pageshow and online', async () => {
      const { env, sockets } = await blockedReload();
      jest.advanceTimersByTime(5000);

      for (const round of [1, 2]) {
        document.dispatchEvent(new Event('freeze'));
        document.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(1000);
        window.dispatchEvent(new Event('pageshow'));
        jest.advanceTimersByTime(1000);
        window.dispatchEvent(new Event('online'));
        jest.advanceTimersByTime(round * 1000);
        expect(visibleAction()?.textContent).toBe('Reload');
        expect(overlayTitle()).toBe('This page needs a reload');
        expect(FakeSocket.instances).toHaveLength(sockets + 1);
      }
      expect(env.location.reload).toHaveBeenCalledTimes(1);
      expect(reconnectPushes(env)).toHaveLength(0);
    });

    it('shows the button on a wake after the delay even if the timer was lost', async () => {
      const { env, sockets } = await blockedReload();
      jest.setSystemTime(Date.now() + 6000);
      // The hidden-tab timer did not run; a wake event notices the late reload.
      window.dispatchEvent(new Event('online'));

      expect(visibleAction()?.textContent).toBe('Reload');
      expect(FakeSocket.instances).toHaveLength(sockets + 1);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
    });
  });

  describe('other reload requests that do not happen', () => {
    it('offers the button after a protocol close whose reload is blocked', () => {
      const env = load();
      authOk();
      lastSocket().serverClose(4400);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
      expect(visibleAction()).toBeNull();

      jest.advanceTimersByTime(5000);

      expect(overlayTitle()).toBe('This page needs a reload');
      visibleAction()?.click();
      expect(env.location.reload).toHaveBeenCalledTimes(2);
      expect(FakeSocket.instances).toHaveLength(1);
    });

    it('offers the button after the timed reload for a too large message is blocked', () => {
      const env = load();
      authOk();
      lastSocket().serverClose(1009);
      jest.advanceTimersByTime(2000);
      expect(env.location.reload).toHaveBeenCalledTimes(1);
      expect(visibleAction()).toBeNull();

      jest.advanceTimersByTime(5000);

      expect(overlayTitle()).toBe('This page needs a reload');
      expect(visibleAction()?.textContent).toBe('Reload');
    });
  });

  it('cannot loop: the reloaded page starts fresh and connects without a reload', async () => {
    const first = await startPage(v2);
    await reconnectWith(first, undefined);
    expect(first.location.reload).toHaveBeenCalledTimes(1);

    // A reload evaluates the bridge again: modulesStarted is false again.
    const second = load({ modules: ['./main-BBBB.js'] });
    authOk(lastSocket(), undefined);

    expect(second.location.reload).not.toHaveBeenCalled();
    expect(reconnectPushes(second)).toHaveLength(0);
  });
});

describe('prompt reconnect on visibility, pageshow, and online', () => {
  it('reconnects immediately on visibilitychange when visible, ignoring hidden', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    // Backoff timer (1 s) is armed; socket is closed.
    expect(FakeSocket.instances).toHaveLength(1);

    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();
    expect(env.location.reload).not.toHaveBeenCalled();
    expect(overlayOpen()).toBe(false);
    expect(env.messages).toContainEqual({
      type: 'remote:reconnected',
      payload: {
        workspaceRoot: CONFIG.workspaceRoot,
        workspaceName: CONFIG.workspaceName,
      },
    });
  });

  it('reconnects immediately on pageshow and online without waiting for backoff', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    // Drop and land in backoff, then wake with online.
    lastSocket().serverClose(1006);
    await flush();
    expect(FakeSocket.instances).toHaveLength(1);
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(2);

    // Drop again and wake with pageshow (after the 250 ms burst window).
    lastSocket().serverClose(1006);
    await flush();
    expect(FakeSocket.instances).toHaveLength(2);
    jest.advanceTimersByTime(250);
    window.dispatchEvent(new Event('pageshow'));
    expect(FakeSocket.instances).toHaveLength(3);
  });

  it('aborts an in-flight session check when waking so its failure cannot schedule a duplicate retry', async () => {
    const env = load();
    authOk();
    const rejectors: Array<(err: unknown) => void> = [];
    env.fetch.mockImplementation(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          rejectors.push(reject);
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          );
        }),
    );

    lastSocket().serverClose(1006);
    expect(env.fetch).toHaveBeenCalledTimes(1);

    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(2);
    authOk();
    await flush();

    // Even if the old fetch rejected, the authenticated socket stays open and no extra retry fires.
    rejectors[0]?.(new TypeError('late rejection'));
    await flush();
    jest.advanceTimersByTime(60_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(overlayOpen()).toBe(false);
  });

  it('does not open a duplicate socket when one is already connecting or open', () => {
    load();
    // Socket 1 is connecting (readyState 0).
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);

    // Socket 1 is open (readyState 1).
    authOk();
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('does not auto-reconnect on visibility/pageshow/online when stopped', () => {
    load();
    authOk();
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is off on the desktop');

    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('still stops at the 10-minute outage limit even if visibility/online fire repeatedly', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    lastSocket().serverClose(1006);
    await flush();

    // Repeated wake events over 9 minutes must not reset the outage clock.
    for (let minute = 0; minute < 9; minute += 1) {
      jest.advanceTimersByTime(60_000);
      window.dispatchEvent(new Event('online'));
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      document.dispatchEvent(new Event('visibilitychange'));
      const sock2 = lastSocket();
      if (sock2.readyState !== 3) {
        sock2.serverClose(1006);
        await flush();
      }
    }

    // Crossing the 10-minute mark stops with cannot-reach.
    jest.advanceTimersByTime(60_000);
    await flush();
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');

    // A wake after the 10-minute stop gets a bounded 10 s wake window, not a fresh outage clock.
    const countAtStop = FakeSocket.instances.length;
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(countAtStop + 1);
    for (let i = 0; i < 6; i += 1) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(2_000);
      await flush();
    }
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');

    // Right after the wake window ended (less than 15 s after it started), further wake events open no socket.
    // Later wakes start a new window: see 'wake windows after the 10-minute limit'.
    const countAfterWakeWindow = FakeSocket.instances.length;
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(countAfterWakeWindow);
  });

  it('does not replace a CLOSING socket on visibilitychange so its close code is handled', () => {
    load();
    authOk();
    const sock = lastSocket();
    sock.readyState = 2; // WebSocket.CLOSING

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);

    sock.serverClose(4411, 'opened-elsewhere');
    expect(overlayTitle()).toBe('Opened on another tab or device');
    expect(FakeSocket.instances).toHaveLength(1);

    // Once stopped by 4411, further wake events do not open a socket.
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('allows one bounded wake attempt after the outage deadline passes while hidden and recovers on auth:ok', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    setVisibilityState('hidden');
    lastSocket().serverClose(1006);
    await flush();

    // Advance past the 10-minute outage deadline while the page is hidden/asleep.
    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    const countBeforeWake = FakeSocket.instances.length;

    // Waking the tab triggers one bounded connect attempt.
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 1);
    expect(overlayTitle()).toBe('Reconnecting');

    // When that wake attempt succeeds, the session is not stopped.
    authOk();
    expect(env.location.reload).not.toHaveBeenCalled();
    expect(overlayOpen()).toBe(false);
    expect(env.messages).toContainEqual({
      type: 'remote:reconnected',
      payload: {
        workspaceRoot: CONFIG.workspaceRoot,
        workspaceName: CONFIG.workspaceName,
      },
    });

    // Advancing past the wake bound does not stop the recovered session.
    jest.advanceTimersByTime(60_000);
    expect(overlayOpen()).toBe(false);
  });

  it('stops with cannot-reach once the bounded wake window is exhausted and grants no second window within 15 s', async () => {
    const env = load();
    authOk();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    setVisibilityState('hidden');
    lastSocket().serverClose(1006);
    await flush();

    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    const countBeforeWake = FakeSocket.instances.length;

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 1);

    // Every retry inside the 10 s wake window fails -> stops with cannot-reach when the window expires.
    for (let i = 0; i < 6; i += 1) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(2_000);
      await flush();
    }
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(visibleAction()?.textContent).toBe('Retry');

    // Within 15 s of the window start, further wake events do not grant another wake window.
    const countAfterFail = FakeSocket.instances.length;
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    expect(FakeSocket.instances).toHaveLength(countAfterFail);
  });

  it('grants the bounded wake window when the outage timer fires while already visible before visibilitychange', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    // Page is already visible when the overdue 10-minute outage timer fires (before visibilitychange).
    setVisibilityState('visible');
    lastSocket().serverClose(1006);
    await flush();

    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    const countBeforeWake = FakeSocket.instances.length;

    // A subsequent wake event still gets the bounded wake attempt by wall clock and recovers on auth:ok.
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 1);
    expect(overlayTitle()).toBe('Reconnecting');

    authOk();
    expect(env.location.reload).not.toHaveBeenCalled();
    expect(overlayOpen()).toBe(false);
    expect(env.messages).toContainEqual({
      type: 'remote:reconnected',
      payload: {
        workspaceRoot: CONFIG.workspaceRoot,
        workspaceName: CONFIG.workspaceName,
      },
    });
  });

  it('allows short backoff retries and online inside the 10 s wake window and keeps the session up on success', async () => {
    const env = load({ modules: ['./main-BBBB.js'] });
    authOk();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    setVisibilityState('hidden');
    lastSocket().serverClose(1006);
    await flush();

    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    const countBeforeWake = FakeSocket.instances.length;

    // First wake socket fails immediately while network is still coming up.
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 1);
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('Reconnecting');

    // Short backoff inside the 10 s wake window opens a second socket (~1 s with Math.random=0.5).
    jest.advanceTimersByTime(1_000);
    await flush();
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 2);

    // Second attempt also fails; a subsequent online event inside the window retries immediately and succeeds.
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('Reconnecting');

    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(countBeforeWake + 3);
    authOk();
    expect(overlayOpen()).toBe(false);
    expect(env.location.reload).not.toHaveBeenCalled();

    // Advancing past the 10 s wake window does not stop the recovered session.
    jest.advanceTimersByTime(60_000);
    expect(overlayOpen()).toBe(false);
  });
});

describe('token ownership across tabs (SEC-08, R-P1-24)', () => {
  const NEW_TOKEN =
    'ptr1.ZYXWVUTSRQPN.dummy-token-from-another-tab-for-tests-0000000';

  it('a late 4401 for the old token keeps the token another tab stored and reconnects with it', () => {
    const env = load();
    authOk();
    window.localStorage.setItem(TOKEN_KEY, NEW_TOKEN);
    lastSocket().serverClose(4401, 'revoked');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(NEW_TOKEN);
    expect(env.location.replace).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(2);
    lastSocket().open();
    expect(JSON.parse(lastSocket().sent[0])).toEqual({
      type: 'auth',
      v: 1,
      token: NEW_TOKEN,
    });
  });

  it('a late session 401 for the old token keeps the new token and reconnects', async () => {
    const env = load();
    let reply: (value: Response) => void = () => undefined;
    env.fetch.mockReturnValue(
      new Promise<Response>((resolve) => (reply = resolve)),
    );
    lastSocket().serverClose(1006);
    window.localStorage.setItem(TOKEN_KEY, NEW_TOKEN);
    reply({
      status: 401,
      json: () => Promise.resolve({ reason: 'revoked' }),
    } as unknown as Response);
    await flush();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(NEW_TOKEN);
    expect(env.location.replace).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(2);
  });
});

describe('overlay accessibility (design 6.1)', () => {
  it('is a named modal dialog that makes the app inert', () => {
    load();
    const el = overlay();
    expect(el?.getAttribute('role')).toBe('dialog');
    expect(el?.getAttribute('aria-modal')).toBe('true');
    expect(el?.getAttribute('aria-labelledby')).toBe('ptah-ro-title');
    expect(el?.getAttribute('aria-describedby')).toBe('ptah-ro-body');
    expect(overlayTitle()).toBe('Connecting to Ptah');
    const root = document.querySelector('ptah-root');
    expect(root?.hasAttribute('inert')).toBe(true);
    expect(root?.getAttribute('aria-hidden')).toBe('true');
    expect(document.activeElement?.id).toBe('ptah-ro-title');
    expect(
      document.querySelector('[role="alertdialog"], [role="alert"]'),
    ).toBeNull();
  });

  it('announces each state change once, without the retry seconds', async () => {
    const env = load();
    expect(liveText()).toBe('');
    env.fetch.mockReturnValue(new Promise(() => undefined));
    lastSocket().serverClose(1006);
    expect(liveText()).toBe(
      'Reconnecting. The connection dropped. Ptah tries again automatically. Actions that were in progress may have failed.',
    );
    const meta = overlay()?.querySelector('.ptah-ro-meta');
    expect(meta?.getAttribute('aria-hidden')).toBe('true');
    expect(liveText()).not.toMatch(/Next try/);
  });

  it('closes after auth:ok and restores the app', () => {
    load();
    authOk();
    expect(overlayOpen()).toBe(false);
    const root = document.querySelector('ptah-root');
    expect(root?.hasAttribute('inert')).toBe(false);
    expect(root?.hasAttribute('aria-hidden')).toBe(false);
  });

  it('focuses the action in an action state', () => {
    load();
    lastSocket().serverClose(4429, 'too-many');
    expect(document.activeElement).toBe(visibleAction());
  });
});

describe('upload helper (RT-06, PLAN 11)', () => {
  interface UploadApi {
    upload(
      file: unknown,
      kind: unknown,
      signal?: AbortSignal,
    ): Promise<unknown>;
  }
  interface SentRequest {
    method: string;
    headers: Record<string, string>;
    body: unknown;
    credentials: string;
    signal?: AbortSignal;
  }
  const RESULT = {
    uploadId: 'u-1',
    kind: 'image',
    size: 4,
    mediaType: 'image/png',
  };

  const api = (): UploadApi =>
    (window as unknown as { ptahUpload: UploadApi }).ptahUpload;
  const pngFile = (name = 'photo.png'): File =>
    new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' });
  const sent = (env: Env): [string, SentRequest] =>
    env.fetch.mock.calls[0] as [string, SentRequest];
  const reply = (status: number, body?: unknown): Promise<Response> =>
    Promise.resolve({
      status,
      ok: status >= 200 && status < 300,
      json: () => Promise.resolve(body),
    } as unknown as Response);

  it('posts the raw file with the bearer token, kind and extension, and returns the reply', async () => {
    const env = load();
    env.fetch.mockReturnValue(reply(200, RESULT));
    const file = pngFile();
    await expect(api().upload(file, 'image')).resolves.toEqual(RESULT);
    expect(env.fetch).toHaveBeenCalledTimes(1);
    const [url, request] = sent(env);
    expect(url).toBe('/api/upload');
    expect(request.method).toBe('POST');
    expect(request.credentials).toBe('omit');
    expect(request.body).toBe(file);
    expect(request.headers).toEqual({
      Authorization: 'Bearer ' + TOKEN,
      'X-Ptah-Upload-Kind': 'image',
      'X-Ptah-Upload-Ext': 'png',
    });
  });

  it('returns a file reply without mediaType and drops unknown reply fields', async () => {
    const env = load();
    env.fetch.mockReturnValue(
      reply(200, { uploadId: 'u-2', kind: 'file', size: 10, extra: TOKEN }),
    );
    const result = await api().upload(pngFile('notes.txt'), 'file');
    expect(result).toStrictEqual({ uploadId: 'u-2', kind: 'file', size: 10 });
    expect(sent(env)[1].headers['X-Ptah-Upload-Ext']).toBe('txt');
  });

  it('lowercases an uppercase extension', async () => {
    const env = load();
    env.fetch.mockReturnValue(reply(200, RESULT));
    await api().upload(pngFile('IMG_0001.JPG'), 'image');
    expect(sent(env)[1].headers['X-Ptah-Upload-Ext']).toBe('jpg');
  });

  it.each<[string, unknown]>([
    ['no name', undefined],
    ['no dot', 'noext'],
    ['hidden file name', '.bashrc'],
    ['trailing dot', 'report.'],
    ['unsafe characters', 'archive.tar-gz'],
    ['non-ascii', 'photo.pñg'],
    ['over 10 characters', 'data.abcdefghijk'],
  ])('omits X-Ptah-Upload-Ext for %s', async (_, name) => {
    const env = load();
    env.fetch.mockReturnValue(reply(200, RESULT));
    const blob = new Blob([new Uint8Array([1])], { type: 'image/png' });
    const file = name === undefined ? blob : pngFile(name as string);
    await api().upload(file, 'image');
    const headers = sent(env)[1].headers;
    expect(Object.keys(headers)).not.toContain('X-Ptah-Upload-Ext');
    expect(headers['X-Ptah-Upload-Kind']).toBe('image');
  });

  it('rejects without a request when no token is stored', async () => {
    const env = load({ token: null });
    await expect(api().upload(pngFile(), 'image')).rejects.toThrow(
      'not paired',
    );
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it('rejects without a request for an unknown kind or a missing file', async () => {
    const env = load();
    await expect(api().upload(pngFile(), 'yolo')).rejects.toThrow(Error);
    await expect(api().upload(null, 'file')).rejects.toThrow(Error);
    expect(env.fetch).not.toHaveBeenCalled();
  });

  it.each([401, 413, 415, 429, 500])(
    'rejects on HTTP %i with the status and never the token or reply body',
    async (status) => {
      const env = load();
      env.fetch.mockReturnValue(
        reply(status, { reason: 'secret-detail ' + TOKEN }),
      );
      const error = await api()
        .upload(pngFile(), 'image')
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(Error);
      const message = (error as Error).message;
      expect(message).toBe(`Upload failed (HTTP ${status})`);
      expect(message).not.toContain(TOKEN);
      expect(message).not.toContain('secret-detail');
      expect(env.fetch).toHaveBeenCalledTimes(1);
    },
  );

  it('passes the abort signal to the fetch and rejects once it aborts', async () => {
    const env = load();
    env.fetch.mockImplementation(
      (_url: string, init: { signal?: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(
              new DOMException('The operation was aborted.', 'AbortError'),
            ),
          );
        }),
    );
    const controller = new AbortController();
    const pending = api().upload(pngFile(), 'image', controller.signal);
    expect(sent(env)[1].signal).toBe(controller.signal);
    controller.abort();
    await expect(pending).rejects.toThrow(/^Upload failed: network error$/);
  });

  it('sends no signal when none is given', async () => {
    const env = load();
    env.fetch.mockReturnValue(reply(200, RESULT));
    await api().upload(pngFile(), 'image');
    expect(sent(env)[1].signal).toBeUndefined();
  });

  it('rejects on a network failure with a fixed message', async () => {
    const env = load();
    env.fetch.mockReturnValue(Promise.reject(new TypeError('Failed ' + TOKEN)));
    await expect(api().upload(pngFile(), 'image')).rejects.toThrow(
      /^Upload failed: network error$/,
    );
    expect(env.fetch).toHaveBeenCalledTimes(1);
  });

  it.each<[string, unknown]>([
    ['a non-object', 'ok'],
    ['a missing uploadId', { kind: 'image', size: 1 }],
    ['another kind', { uploadId: 'u', kind: 'file', size: 1 }],
    ['a negative size', { uploadId: 'u', kind: 'image', size: -1 }],
    [
      'a non-string mediaType',
      { uploadId: 'u', kind: 'image', size: 1, mediaType: 1 },
    ],
  ])('rejects a 200 reply with %s', async (_, body) => {
    const env = load();
    env.fetch.mockReturnValue(reply(200, body));
    await expect(api().upload(pngFile(), 'image')).rejects.toThrow(
      /^Upload failed: invalid reply$/,
    );
  });

  it('exposes only a frozen upload function and never the token', () => {
    load();
    const w = window as unknown as Record<string, unknown>;
    const exposed = w['ptahUpload'];
    expect(Object.isFrozen(exposed)).toBe(true);
    expect(Object.keys(exposed as object)).toEqual(['upload']);
    expect(typeof api().upload).toBe('function');
    for (const key of ['ptahUpload', 'vscode', 'ptahClipboard']) {
      const value = w[key] as Record<string, unknown>;
      for (const prop of Object.keys(value)) {
        expect(typeof value[prop]).toBe('function');
      }
    }
    expect(JSON.stringify(exposed)).not.toContain(TOKEN);
  });

  it('repeats UPLOAD_EXTENSION_PATTERN of remote-upload-store.ts', () => {
    const literal = (source: string): string => {
      const match = /const UPLOAD_EXTENSION_PATTERN = (\/.*\/[a-z]*);\n/.exec(
        source,
      );
      if (!match) throw new Error('UPLOAD_EXTENSION_PATTERN not found');
      return match[1];
    };
    expect(literal(bridgeJs)).toBe(
      literal(readFileSync(UPLOAD_STORE_TS, 'utf8')),
    );
  });
});

describe('wake probe (A1)', () => {
  const sentPings = (socket = lastSocket()) =>
    socket.sent
      .map((raw) => JSON.parse(raw) as { type: string; id?: number })
      .filter((frame) => frame.type === 'remote:ping');

  const authOkPing = (socket = lastSocket()) =>
    authOk(socket, undefined, ['ping']);

  it('coalesces a wake burst into one probe, ignores hidden wakes, and enforces 1.25 s between sends', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    // Hidden wakes (including online/focus/resume) are ignored without consuming the burst window.
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('resume'));
    expect(sentPings(sock)).toHaveLength(0);

    // Returning visible fires immediately; burst of all 5 wake events sends one probe.
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('resume'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);

    // Even after pong and > 250 ms burst window, a second probe waits for 1.25 s total.
    sock.receive({ type: 'remote:pong', id: 1 });
    jest.advanceTimersByTime(1_000);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toHaveLength(1);

    jest.advanceTimersByTime(250);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);

    // Only one probe in flight at a time even after 1.25 s if pong has not arrived yet.
    jest.advanceTimersByTime(2_000);
    window.dispatchEvent(new Event('online'));
    expect(sentPings(sock)).toHaveLength(2);
  });

  it('consumes pong locally and does not reconnect when pong arrives in time', () => {
    const env = load({ modules: ['./main-AAAA.js'] });
    authOkPing();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);

    jest.advanceTimersByTime(500);
    sock.receive({ type: 'remote:pong', id: 1 });
    expect(env.messages).not.toContainEqual(
      expect.objectContaining({ type: 'remote:pong' }),
    );

    jest.advanceTimersByTime(15_000);
    expect(FakeSocket.instances).toHaveLength(1);
    expect(overlayOpen()).toBe(false);
  });

  it('detaches, fails pending calls, closes best effort, and opens one immediate socket at deadline without /api/session', async () => {
    const env = load({ modules: ['./main-AAAA.js'] });
    authOkPing();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    const sock1 = lastSocket();
    const closeSpy = jest.spyOn(sock1, 'close');

    // Start a pending RPC call before the probe fails.
    const vscode = (
      window as unknown as { vscode: { postMessage: (m: unknown) => void } }
    ).vscode;
    vscode.postMessage({
      type: 'rpc:call',
      payload: { method: 'session:list', correlationId: 'c1', params: {} },
    });

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock1)).toEqual([{ type: 'remote:ping', id: 1 }]);

    // Just before 5 s: still on socket 1.
    jest.advanceTimersByTime(4_999);
    expect(FakeSocket.instances).toHaveLength(1);

    // At 5 s deadline: detaches, fails pending call, closes sock1, connects sock2 immediately without /api/session.
    jest.advanceTimersByTime(1);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(env.fetch).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(2);
    expect(env.messages).toContainEqual({
      type: 'rpc:response',
      correlationId: 'c1',
      success: false,
      error: 'Remote connection lost',
    });

    // Late events on detached sock1 are ignored.
    sock1.receive({ type: 'stream', payload: 'stale' });
    sock1.serverClose(4411, 'opened-elsewhere');
    expect(env.messages).not.toContainEqual({
      type: 'stream',
      payload: 'stale',
    });
    expect(overlayTitle()).toBe('Reconnecting');

    // Subsequent ambiguous close on sock2 still checks /api/session.
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    expect(env.fetch).toHaveBeenCalledTimes(1);
  });

  it('triggers immediate fast reconnect on synchronous probe send failure', () => {
    const env = load();
    authOkPing();
    const sock1 = lastSocket();
    jest.spyOn(sock1, 'send').mockImplementation(() => {
      throw new Error('broken');
    });

    window.dispatchEvent(new Event('online'));
    expect(env.fetch).not.toHaveBeenCalled();
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('clears the probe deadline on any inbound frame and still updates RTT only on matching pong id', () => {
    const env = load({ modules: ['./main-AAAA.js'] });
    authOkPing();
    document.head
      .querySelector<HTMLScriptElement>('script[type="module"]')
      ?.dispatchEvent(new Event('load'));
    const sock = lastSocket();

    // Probe 1 sent at t = 0 (initial timeout 5 s).
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);

    // Unrelated inbound frame at t = 100 ms clears the deadline.
    jest.advanceTimersByTime(100);
    sock.receive({ type: 'stream', payload: 'ok' });

    // Mismatched pong id is consumed locally and does not update RTT.
    sock.receive({ type: 'remote:pong', id: 999 });
    expect(env.messages).not.toContainEqual(
      expect.objectContaining({ type: 'remote:pong' }),
    );

    // Matching pong id arriving at t = 3000 ms (after the unrelated frame) updates RTT = 3000 ms.
    jest.advanceTimersByTime(2_900);
    sock.receive({ type: 'remote:pong', id: 1 });

    // Past the initial 5 s deadline: no reconnect happened.
    jest.advanceTimersByTime(6_000);
    expect(FakeSocket.instances).toHaveLength(1);

    // Probe 2 uses clamp(4 s, 3 * 3000 ms, 8 s) = 8 s deadline!
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);
    jest.advanceTimersByTime(7_999);
    expect(FakeSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('survives a 1.5 s each-way slow link across 20 wakes with zero reconnects', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    for (let i = 1; i <= 20; i += 1) {
      window.dispatchEvent(new Event('focus'));
      expect(sentPings(sock)).toHaveLength(i);
      jest.advanceTimersByTime(3_000);
      sock.receive({ type: 'remote:pong', id: i });
      jest.advanceTimersByTime(1_250);
    }
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('forces a second probe failure within 30 s through backoff and blocks wake bypass across auth:ok', () => {
    load();
    authOkPing();

    // Probe 1 fails at 5 s -> immediate reconnect + 30 s cooldown starts.
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(5_000);
    expect(FakeSocket.instances).toHaveLength(2);

    // Socket 2 authenticates (cooldown is kept across auth:ok).
    authOkPing();

    // Probe 2 fails at 5 s (inside 30 s cooldown) -> uses 1 s backoff (Math.random=0.5), not immediate.
    jest.advanceTimersByTime(1_250);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(lastSocket())).toEqual([{ type: 'remote:ping', id: 2 }]);
    jest.advanceTimersByTime(5_000);
    expect(FakeSocket.instances).toHaveLength(2);

    // Wakes during cooldown backoff cannot bypass the backoff timer.
    jest.advanceTimersByTime(300);
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(2);

    document.dispatchEvent(new Event('freeze'));
    jest.advanceTimersByTime(100);
    document.dispatchEvent(new Event('resume'));
    expect(FakeSocket.instances).toHaveLength(2);
    // Backoff still fires at its original 1000 ms deadline.
    jest.advanceTimersByTime(599);
    expect(FakeSocket.instances).toHaveLength(2);
    jest.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(3);

    // Once the 30 s cooldown expires, a probe failure fast-reconnects immediately again.
    authOkPing();
    jest.advanceTimersByTime(30_000);
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(5_000);
    expect(FakeSocket.instances).toHaveLength(4);
  });

  it('keeps old behavior without probing when auth:ok lacks ping feature', () => {
    load();
    authOk(); // no features field = old host
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('resume'));
    expect(sentPings(sock)).toHaveLength(0);

    jest.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('leaves CONNECTING, pre-auth, and CLOSING sockets alone on wake', () => {
    load();
    const sock1 = lastSocket();
    // CONNECTING (readyState 0)
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(1);
    expect(sentPings(sock1)).toHaveLength(0);

    // Pre-auth (readyState 1 before auth:ok)
    sock1.open();
    jest.advanceTimersByTime(300);
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(1);
    expect(sentPings(sock1)).toHaveLength(0);

    // CLOSING (readyState 2) after auth:ok
    authOkPing(sock1);
    sock1.readyState = 2;
    jest.advanceTimersByTime(300);
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(1);
    expect(sentPings(sock1)).toHaveLength(0);
  });

  it('coalesces a no-socket wake burst to one immediate reconnect', async () => {
    const env = load();
    authOkPing();
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    lastSocket().serverClose(1006);
    await flush();
    expect(FakeSocket.instances).toHaveLength(1);

    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('visibilitychange'));
    document.dispatchEvent(new Event('resume'));
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('closes with 1000 on freeze, forgets RTT, cancels probes/retries, and reconnects once on resume', () => {
    Object.defineProperty(document, 'wasDiscarded', {
      configurable: true,
      value: true,
    });
    let env: Env;
    try {
      env = load({ modules: ['./main-AAAA.js'] });
    } finally {
      Object.defineProperty(document, 'wasDiscarded', {
        configurable: true,
        value: false,
      });
    }
    authOkPing();
    const sock1 = lastSocket();
    const closeSpy = jest.spyOn(sock1, 'close');

    // Measure a 100 ms RTT (would clamp to 4 s), then start a second probe.
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(100);
    sock1.receive({ type: 'remote:pong', id: 1 });
    jest.advanceTimersByTime(1_250);
    window.dispatchEvent(new Event('focus'));

    // Freeze cancels probe, closes with 1000, forgets RTT, and stays disconnected until resume.
    document.dispatchEvent(new Event('freeze'));
    expect(closeSpy).toHaveBeenCalledWith(1000);
    expect(FakeSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(20_000);
    expect(FakeSocket.instances).toHaveLength(1);

    // Resume + focus burst reconnects once; probe uses initial 5 s timeout (RTT forgotten).
    document.dispatchEvent(new Event('resume'));
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(2);
    expect(env.fetch).not.toHaveBeenCalled();

    authOkPing();
    jest.advanceTimersByTime(300);
    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(4_500);
    expect(FakeSocket.instances).toHaveLength(2);
    jest.advanceTimersByTime(500);
    expect(FakeSocket.instances).toHaveLength(3);
  });

  function dispatchResumeEvents(doc = document, win: EventTarget = window) {
    doc.dispatchEvent(new Event('resume'));
    win.dispatchEvent(new Event('pageshow'));
    win.dispatchEvent(new Event('online'));
    win.dispatchEvent(new Event('focus'));
  }

  it('reconnects once when a tab resumed while hidden becomes visible', () => {
    load();
    authOkPing();
    const close = jest.spyOn(lastSocket(), 'close');
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('freeze'));
    expect(close).toHaveBeenCalledWith(1000);
    expect(lastSocket().readyState).toBe(3);

    dispatchResumeEvents();
    jest.advanceTimersByTime(11 * 60_000);
    expect(FakeSocket.instances).toHaveLength(1);

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('defers a retry pending at freeze until the resumed tab becomes visible', () => {
    load();
    authOkPing();
    lastSocket().serverClose(4408, 'slow-client');
    expect(overlay()?.querySelector('.ptah-ro-meta')?.textContent).toBe(
      'Next try in 1 s',
    );
    jest.advanceTimersByTime(500);
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    jest.advanceTimersByTime(10_000);
    expect(FakeSocket.instances).toHaveLength(1);

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('applies elapsed 10-minute outage limits on resume after freeze', async () => {
    const env = load();
    authOkPing();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );

    lastSocket().serverClose(1006);
    await flush();

    // Freeze suspends retries while outage clock already started.
    document.dispatchEvent(new Event('freeze'));
    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    expect(FakeSocket.instances).toHaveLength(1);

    // Resume after > 10 minutes grants one bounded 10 s wake window.
    document.dispatchEvent(new Event('resume'));
    expect(FakeSocket.instances).toHaveLength(2);
    for (let i = 0; i < 6; i += 1) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(2_000);
      await flush();
    }
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
  });

  it('never reconnects on focus or resume when stopped by 4411', () => {
    load();
    authOkPing();
    lastSocket().serverClose(4411, 'opened-elsewhere');
    expect(overlayTitle()).toBe('Opened on another tab or device');

    window.dispatchEvent(new Event('focus'));
    document.dispatchEvent(new Event('resume'));
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('clamps 3 * RTT to the 4 s timeout floor after a 1000 ms pong', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);
    jest.advanceTimersByTime(1_000);
    sock.receive({ type: 'remote:pong', id: 1 });

    jest.advanceTimersByTime(1_250);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);

    jest.advanceTimersByTime(3_999);
    expect(FakeSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('clears the probe deadline on non-JSON text and binary frames before parsing', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);
    jest.advanceTimersByTime(2_000);
    sock.dispatchEvent(new MessageEvent('message', { data: 'not-json{' }));
    // Past both the 5 s deadline and 8 s timeoutMaxMs so the un-ponged probe expires.
    jest.advanceTimersByTime(6_000);
    expect(FakeSocket.instances).toHaveLength(1);

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);
    jest.advanceTimersByTime(2_000);
    sock.dispatchEvent(
      new MessageEvent('message', { data: new ArrayBuffer(4) }),
    );
    jest.advanceTimersByTime(5_000);
    expect(FakeSocket.instances).toHaveLength(1);
  });

  it('reconnects on resume even when freeze follows a wake within the 250 ms burst window', () => {
    load();
    authOkPing();

    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(50);
    document.dispatchEvent(new Event('freeze'));
    jest.advanceTimersByTime(50);
    document.dispatchEvent(new Event('resume'));

    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('defers a wake inside the min-interval window and reconnects if the deferred probe times out', () => {
    load();
    authOkPing();
    const sock1 = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock1)).toEqual([{ type: 'remote:ping', id: 1 }]);
    sock1.receive({ type: 'remote:pong', id: 1 });

    jest.advanceTimersByTime(500);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock1)).toHaveLength(1);

    jest.advanceTimersByTime(749);
    expect(sentPings(sock1)).toHaveLength(1);

    jest.advanceTimersByTime(1);
    expect(sentPings(sock1)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);

    jest.advanceTimersByTime(3_999);
    expect(FakeSocket.instances).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(FakeSocket.instances).toHaveLength(2);
  });

  it('spaces the next probe from pong receipt time when latency shrinks between probes', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);
    jest.advanceTimersByTime(400);
    sock.receive({ type: 'remote:pong', id: 1 });

    jest.advanceTimersByTime(900);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toHaveLength(1);

    jest.advanceTimersByTime(349);
    expect(sentPings(sock)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);
  });

  it('defers when a prior probe deadline was cleared by another frame and unblocks by timeoutMaxMs if pong never arrives', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toEqual([{ type: 'remote:ping', id: 1 }]);
    jest.advanceTimersByTime(200);
    sock.receive({
      type: 'rpc:response',
      correlationId: 'c1',
      success: true,
      result: {},
    });

    jest.advanceTimersByTime(1_300);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toHaveLength(1);

    jest.advanceTimersByTime(6_499);
    expect(sentPings(sock)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);
  });

  it('cancels a pending deferred probe on freeze so nothing is sent after freeze', () => {
    load();
    authOkPing();
    const sock = lastSocket();
    const sendSpy = jest.spyOn(sock, 'send');

    window.dispatchEvent(new Event('focus'));
    sock.receive({ type: 'remote:pong', id: 1 });
    jest.advanceTimersByTime(500);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toHaveLength(1);

    sendSpy.mockClear();
    document.dispatchEvent(new Event('freeze'));
    document.dispatchEvent(new Event('resume'));
    const replacement = lastSocket();
    expect(replacement).not.toBe(sock);
    authOkPing(replacement);
    jest.advanceTimersByTime(750); // old deferred probe's due time
    expect(sendSpy).not.toHaveBeenCalled();
    expect(sentPings(replacement)).toHaveLength(0);
    jest.advanceTimersByTime(10_000);
    expect(sentPings(replacement)).toHaveLength(0);
  });

  it('reschedules a waiting deferred probe to lastPongAt + minIntervalMs when the outstanding pong arrives', () => {
    load();
    authOkPing();
    const sock = lastSocket();

    window.dispatchEvent(new Event('focus'));
    jest.advanceTimersByTime(200);
    sock.receive({
      type: 'rpc:response',
      correlationId: 'c1',
      success: true,
      result: {},
    });
    jest.advanceTimersByTime(300);
    window.dispatchEvent(new Event('focus'));
    expect(sentPings(sock)).toHaveLength(1);

    jest.advanceTimersByTime(100);
    sock.receive({ type: 'remote:pong', id: 1 });

    jest.advanceTimersByTime(1_249);
    expect(sentPings(sock)).toHaveLength(1);
    jest.advanceTimersByTime(1);
    expect(sentPings(sock)).toEqual([
      { type: 'remote:ping', id: 1 },
      { type: 'remote:ping', id: 2 },
    ]);
  });

  describe('two-tab continuity sharing storage', () => {
    beforeEach(() => {
      FakeChannel.open = [];
      FakeChannel.latencyMs = 1;
      setBroadcastChannel(FakeChannel);
    });

    afterEach(() => setBroadcastChannel(undefined));

    interface TabHandle {
      reload: jest.Mock;
      doc: Document;
      win: EventTarget;
      socket: FakeSocket;
      fetch: jest.Mock;
      overlayOpen: () => boolean;
      overlayTitle: () => string;
      retryButton: () => HTMLElement | null;
      dispatchWakeBurst: () => void;
    }

    function createSessionStorage(): Storage {
      const store = new Map<string, string>();
      return {
        get length() {
          return store.size;
        },
        clear() {
          store.clear();
        },
        getItem(key: string) {
          return store.get(key) ?? null;
        },
        key(index: number) {
          return Array.from(store.keys())[index] ?? null;
        },
        removeItem(key: string) {
          store.delete(key);
        },
        setItem(key: string, value: string) {
          store.set(key, String(value));
        },
      };
    }

    /** A tab loaded hidden has no `socket` yet; its specs read FakeSocket.instances. */
    function loadTab(
      visibility: DocumentVisibilityState = 'visible',
    ): TabHandle {
      const doc = document.implementation.createHTMLDocument('tab');
      doc.body.appendChild(doc.createElement('ptah-root'));
      const tag = doc.createElement('script');
      tag.setAttribute('data-ptah-modules', '[]');
      doc.head.appendChild(tag);
      setVisibilityState(visibility, doc);
      Object.defineProperty(doc, 'wasDiscarded', {
        configurable: true,
        value: false,
      });

      const target = new EventTarget();
      const sessionStorage = createSessionStorage();
      const reload = jest.fn();
      const fakeWin = {
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent: target.dispatchEvent.bind(target),
        localStorage: window.localStorage,
        sessionStorage,
        location: {
          protocol: 'http:',
          host: '127.0.0.1:47811',
          replace: jest.fn(),
          reload,
        },
        fetch: jest.fn(),
      };

      const before = FakeSocket.instances.length;
      new Function('window', 'document', 'WebSocket', 'TextEncoder', bridgeJs)(
        fakeWin,
        doc,
        FakeSocket,
        TextEncoder,
      );
      const socket = FakeSocket.instances[before];
      if (!socket && visibility === 'visible') {
        throw new Error('tab did not open socket');
      }
      bridgeCleanups.push(() => {
        doc.dispatchEvent(new Event('freeze'));
      });

      const tabOverlayOpen = (): boolean => {
        const el = doc.getElementById('ptah-remote-overlay');
        return !!el && !el.hidden;
      };
      const tabOverlayTitle = (): string =>
        doc.getElementById('ptah-ro-title')?.textContent ?? '';
      const tabRetryButton = (): HTMLElement | null =>
        Array.from(
          doc
            .getElementById('ptah-remote-overlay')
            ?.querySelectorAll<HTMLElement>('.ptah-ro-btn') ?? [],
        ).find((el) => !el.hidden) ?? null;

      return {
        reload,
        doc,
        win: target,
        socket,
        fetch: fakeWin.fetch,
        overlayOpen: tabOverlayOpen,
        overlayTitle: tabOverlayTitle,
        retryButton: tabRetryButton,
        dispatchWakeBurst: () => {
          target.dispatchEvent(new Event('focus'));
          doc.dispatchEvent(new Event('resume'));
          doc.dispatchEvent(new Event('visibilitychange'));
          target.dispatchEvent(new Event('pageshow'));
          target.dispatchEvent(new Event('online'));
        },
      };
    }

    function hostAuthFactory() {
      let activeHostSocket: FakeSocket | null = null;
      return (sock: FakeSocket) => {
        if (activeHostSocket?.readyState === 1 && activeHostSocket !== sock) {
          activeHostSocket.serverClose(4411, 'opened-elsewhere');
        }
        activeHostSocket = sock;
        authOkPing(sock);
      };
    }

    it('stops live tab A with 4411 and Retry when tab B opens and authenticates', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();

      const tabA = loadTab();
      hostAuth(tabA.socket);
      expect(tabA.overlayOpen()).toBe(false);

      const tabB = loadTab();
      hostAuth(tabB.socket);
      expect(tabA.overlayOpen()).toBe(true);
      expect(tabA.overlayTitle()).toBe('Opened on another tab or device');
      expect(tabA.retryButton()?.textContent).toBe('Retry');
      expect(tabB.overlayOpen()).toBe(false);
      expect(FakeSocket.instances).toHaveLength(2);

      // Focus, resume, and other wake events on stopped tab A open no socket; tab B stays live.
      tabA.dispatchWakeBurst();
      jest.advanceTimersByTime(10_000);
      expect(FakeSocket.instances).toHaveLength(2);

      tabB.win.dispatchEvent(new Event('focus'));
      expect(sentPings(tabB.socket)).toEqual([{ type: 'remote:ping', id: 1 }]);
      tabB.socket.receive({ type: 'remote:pong', id: 1 });
      jest.advanceTimersByTime(10_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabB.overlayOpen()).toBe(false);
    });

    it('keeps tab B connected until resumed tab A becomes visible and authenticates', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      setVisibilityState('hidden', tabA.doc);
      tabA.doc.dispatchEvent(new Event('freeze'));
      expect(tabA.socket.readyState).toBe(3);

      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);
      const closeB = jest.spyOn(tabB.socket, 'serverClose');
      dispatchResumeEvents(tabA.doc, tabA.win);
      jest.advanceTimersByTime(11 * 60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(closeB).not.toHaveBeenCalled();
      expect(tabB.socket.readyState).toBe(1);
      expect(tabB.overlayOpen()).toBe(false);

      setVisibilityState('visible', tabA.doc);
      tabA.doc.dispatchEvent(new Event('visibilitychange'));
      expect(FakeSocket.instances).toHaveLength(3);
      expect(closeB).not.toHaveBeenCalled();
      const resumedA = lastSocket();
      hostAuth(resumedA);
      expect(closeB).toHaveBeenCalledWith(4411, 'opened-elsewhere');
      expect(tabB.socket.readyState).toBe(3);
      expect(tabB.overlayOpen()).toBe(true);
      expect(tabB.overlayTitle()).toBe('Opened on another tab or device');
      expect(tabB.retryButton()?.textContent).toBe('Retry');

      tabB.dispatchWakeBurst();
      jest.advanceTimersByTime(60_000);
      tabB.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(3);
      expect(resumedA.readyState).toBe(1);
      expect(tabA.overlayOpen()).toBe(false);
    });

    it('reconnects resumed tab A and stops tab B with 4411, without looping afterward', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();

      const tabA = loadTab();
      hostAuth(tabA.socket);
      const closeSpy = jest.spyOn(tabA.socket, 'close');

      // Tab A freezes (closes with 1000); tab B opens and authenticates.
      tabA.doc.dispatchEvent(new Event('freeze'));
      expect(closeSpy).toHaveBeenCalledWith(1000);
      const tabB = loadTab();
      hostAuth(tabB.socket);
      expect(tabB.overlayOpen()).toBe(false);
      expect(FakeSocket.instances).toHaveLength(2);

      // Tab A resumes visible -> reconnects and displaces B with 4411 + Retry.
      tabA.doc.dispatchEvent(new Event('resume'));
      expect(FakeSocket.instances).toHaveLength(3);
      const tabASocket2 = lastSocket();
      hostAuth(tabASocket2);
      expect(tabA.overlayOpen()).toBe(false);
      expect(tabB.socket.readyState).toBe(3);
      expect(tabB.overlayTitle()).toBe('Opened on another tab or device');
      expect(tabB.retryButton()?.textContent).toBe('Retry');

      // No loop: neither tab reconnects automatically again on wakes or timers.
      tabB.dispatchWakeBurst();
      tabA.dispatchWakeBurst();
      jest.advanceTimersByTime(60_000);
      tabB.dispatchWakeBurst();
      tabA.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(3);
      expect(sentPings(tabASocket2)).toEqual([{ type: 'remote:ping', id: 1 }]);
      tabASocket2.receive({ type: 'remote:pong', id: 1 });
      expect(tabA.overlayOpen()).toBe(false);
      expect(tabB.overlayTitle()).toBe('Opened on another tab or device');

      // Explicit Retry on tab B reconnects and displaces tab A, again with no loop.
      tabB.retryButton()?.click();
      expect(FakeSocket.instances).toHaveLength(4);
      const tabBSocket2 = lastSocket();
      hostAuth(tabBSocket2);
      expect(tabB.overlayOpen()).toBe(false);
      expect(tabA.overlayTitle()).toBe('Opened on another tab or device');

      tabA.dispatchWakeBurst();
      tabB.dispatchWakeBurst();
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(4);
    });

    it('a hidden tab with a pending retry does not take over a tab opened later', async () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      tabA.fetch.mockImplementation(() =>
        sessionReply(200, { status: 'valid' }),
      );
      hostAuth(tabA.socket);

      // Tab A goes hidden, loses its link and arms its 1 s retry; tab B opens and is live.
      setVisibilityState('hidden', tabA.doc);
      tabA.doc.dispatchEvent(new Event('visibilitychange'));
      tabA.socket.serverClose(1006);
      await flush();
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);
      expect(FakeSocket.instances).toHaveLength(2);

      // The retry falls due while hidden: no socket, also not on hidden wake events.
      jest.advanceTimersByTime(60_000);
      tabA.dispatchWakeBurst();
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabB.socket.readyState).toBe(1);
      expect(tabB.overlayOpen()).toBe(false);

      // Visible again: one socket, at once.
      setVisibilityState('visible', tabA.doc);
      tabA.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(3);
      hostAuth(lastSocket());
      expect(tabA.overlayOpen()).toBe(false);
      expect(tabB.overlayTitle()).toBe('Opened on another tab or device');
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(3);
    });

    it('a probe that fails while the tab is hidden does not take over a tab opened later', async () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      tabA.fetch.mockImplementation(() =>
        sessionReply(200, { status: 'valid' }),
      );
      hostAuth(tabA.socket);

      // Tab A sends a probe on a dead link that reports no close, then goes hidden.
      tabA.win.dispatchEvent(new Event('online'));
      expect(sentPings(tabA.socket)).toHaveLength(1);
      setVisibilityState('hidden', tabA.doc);
      tabA.doc.dispatchEvent(new Event('visibilitychange'));

      // The probe deadline (5 s) detaches the dead socket and opens no new one.
      jest.advanceTimersByTime(5_000);
      expect(tabA.socket.readyState).toBe(3);
      expect(FakeSocket.instances).toHaveLength(1);
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);
      jest.advanceTimersByTime(10_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabB.socket.readyState).toBe(1);

      // Visible inside the 30 s cooldown of the failed probe: still one socket, at once.
      setVisibilityState('visible', tabA.doc);
      tabA.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(3);

      // The hidden time did not raise the backoff: a failed attempt retries after 1 s.
      lastSocket().serverClose(1006);
      await flush();
      jest.advanceTimersByTime(999);
      expect(FakeSocket.instances).toHaveLength(3);
      jest.advanceTimersByTime(1);
      expect(FakeSocket.instances).toHaveLength(4);
      hostAuth(lastSocket());
      expect(tabA.overlayOpen()).toBe(false);
    });

    it('a hidden tab refused with 4401 after another tab paired again waits until it is visible', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      setVisibilityState('hidden', tabA.doc);
      tabA.doc.dispatchEvent(new Event('visibilitychange'));

      // Tab B pairs again and is live; the host then refuses the old token of tab A.
      const newToken = 'n'.repeat(43);
      window.localStorage.setItem(TOKEN_KEY, newToken);
      const tabB = loadTab();
      answerPings(tabB.socket);
      authOkPing(tabB.socket);
      tabA.socket.serverClose(4401, 'revoked');
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabB.socket.readyState).toBe(1);
      expect(window.localStorage.getItem(TOKEN_KEY)).toBe(newToken);

      // Visible again: one socket, at once, with the new token. The renderer of tab A
      // still belongs to the old pairing, so the page loads again and stays closed.
      setVisibilityState('visible', tabA.doc);
      tabA.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(3);
      const resumedA = lastSocket();
      expect(tabA.reload).not.toHaveBeenCalled();
      authOkPing(resumedA);
      expect(JSON.parse(resumedA.sent[0])).toMatchObject({ token: newToken });
      expect(tabA.reload).toHaveBeenCalledTimes(1);
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(3);
    });

    it('a tab stopped by 4411 stays stopped when it is hidden and shown again', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      const tabB = loadTab();
      hostAuth(tabB.socket);

      setVisibilityState('hidden', tabA.doc);
      tabA.doc.dispatchEvent(new Event('visibilitychange'));
      jest.advanceTimersByTime(60_000);
      setVisibilityState('visible', tabA.doc);
      tabA.dispatchWakeBurst();
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabA.overlayTitle()).toBe('Opened on another tab or device');
      expect(tabA.retryButton()?.textContent).toBe('Retry');
      expect(tabB.socket.readyState).toBe(1);
    });

    /** Ask window (300 + 0.5 * 250 ms) plus the second ask (100 ms), with Math.random = 0.5. */
    const ASK_MS = 525;

    function hide(tab: TabHandle): void {
      setVisibilityState('hidden', tab.doc);
      tab.doc.dispatchEvent(new Event('visibilitychange'));
    }

    /** Drop an authed link with a code that arms the 1 s retry without a session check. */
    function dropLink(socket: FakeSocket): void {
      socket.serverClose(1000);
    }

    /** A live link: the host answers each ping after 50 ms. */
    function answerPings(socket: FakeSocket): void {
      jest.spyOn(socket, 'send').mockImplementation((raw) => {
        socket.sent.push(raw);
        const frame = JSON.parse(raw) as { type: string; id?: number };
        if (frame.type !== 'remote:ping') return;
        setTimeout(
          () => socket.receive({ type: 'remote:pong', id: frame.id }),
          50,
        );
      });
    }

    it('a hidden page that is alone reconnects without a wake and its calls work again', () => {
      const env = load();
      authOkPing();
      setVisibilityState('hidden');
      document.dispatchEvent(new Event('visibilitychange'));
      dropLink(lastSocket());

      jest.advanceTimersByTime(1_000 + ASK_MS - 1);
      expect(FakeSocket.instances).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(FakeSocket.instances).toHaveLength(2);
      authOkPing();

      const call = {
        type: 'rpc:call',
        payload: { method: 'session:list', correlationId: 'h1', params: {} },
      };
      (
        window as unknown as { vscode: { postMessage(m: unknown): void } }
      ).vscode.postMessage(call);
      expect(lastSocket().sent.map((raw) => JSON.parse(raw))).toContainEqual(
        call,
      );
      lastSocket().receive({ type: 'push', payload: 'hidden' });
      expect(env.messages).toContainEqual({ type: 'push', payload: 'hidden' });
    });

    it('a hidden page stays quiet while another page is visible, or hidden with a live link', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      dropLink(tabA.socket);
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);

      jest.advanceTimersByTime(3 * 60_000);
      hide(tabB);
      jest.advanceTimersByTime(3 * 60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabB.socket.readyState).toBe(1);
      expect(tabB.overlayOpen()).toBe(false);

      // Tab B loses its link too: now one of the hidden pages connects.
      dropLink(tabB.socket);
      jest.advanceTimersByTime(1_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(3);
    });

    it('two pages restored hidden end with one connection and no loop', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      jest.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(1);
      loadTab('hidden');
      loadTab('hidden');
      expect(FakeSocket.instances).toHaveLength(0);

      // The first asks for 300 + 100 ms, the second for 550 ms and then asks again.
      jest.advanceTimersByTime(400);
      expect(FakeSocket.instances).toHaveLength(1);
      const winner = lastSocket();
      answerPings(winner);
      hostAuth(winner);
      jest.advanceTimersByTime(5 * 60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(winner.readyState).toBe(1);
    });

    it('a hidden page that connects makes a page in its last ask window yield', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      // First windows of 300 and 380 ms: tab A connects at 400 ms, tab B would at 480 ms.
      // Tab B sent its last ask at 380 ms, before tab A was linked, so only the announcement
      // can stop it. From 100 ms apart, tab A is linked in time to answer that last ask.
      jest.mocked(Math.random).mockReturnValueOnce(0).mockReturnValueOnce(0.32);
      const tabA = loadTab('hidden');
      const tabB = loadTab('hidden');
      jest.advanceTimersByTime(400);
      expect(FakeSocket.instances).toHaveLength(1);
      const winner = lastSocket();
      answerPings(winner);
      jest.advanceTimersByTime(200);
      hostAuth(winner);

      jest.advanceTimersByTime(5_000);
      expect(FakeSocket.instances).toHaveLength(1);
      jest.advanceTimersByTime(55_000);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(winner.readyState).toBe(1);
      expect(tabA.overlayOpen()).toBe(false);
      expect(tabB.overlayTitle()).toBe('Reconnecting');
    });

    it('a visible page ignores the announcement of a hidden page that connects', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      // First windows of 300 and 380 ms, then the numbers: tab A has the lower one.
      for (const value of [0, 0.32, 0.1, 0.9]) {
        jest.mocked(Math.random).mockReturnValueOnce(value);
      }
      loadTab('hidden');
      const tabB = loadTab('hidden');
      jest.advanceTimersByTime(390);
      // Visible without a wake event: its ask window is still open at the announcement.
      setVisibilityState('visible', tabB.doc);
      jest.advanceTimersByTime(90);
      expect(FakeSocket.instances).toHaveLength(2);
      const live = lastSocket();
      answerPings(live);
      hostAuth(live);

      // The same message does nothing to a visible page with a live link.
      new FakeChannel('ptah-remote-page').postMessage({ t: 'here' });
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(live.readyState).toBe(1);
      expect(tabB.overlayOpen()).toBe(false);
    });

    it.each<[DocumentVisibilityState, number]>([
      ['visible', 0],
      ['hidden', 16_000],
    ])(
      'a newer %s peer cancels a delayed hidden socket (age: %s)',
      (visibility, ageMs) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const hostAuth = hostAuthFactory();
        const waiting = loadTab('hidden');
        jest.advanceTimersByTime(ASK_MS);
        const pending = lastSocket();
        const sentBefore = [...pending.sent];
        jest.advanceTimersByTime(ageMs);

        const newer = loadTab(visibility);
        if (visibility === 'hidden') jest.advanceTimersByTime(ASK_MS);
        const winner = lastSocket();
        const closeWinner = jest.spyOn(winner, 'serverClose');
        hostAuth(winner);
        jest.advanceTimersByTime(1);
        expect(pending.readyState).toBe(3);

        // Queued events from the detached socket cannot send auth, accept auth,
        // or turn the waiting page into a terminal "opened elsewhere" state.
        pending.dispatchEvent(new Event('open'));
        pending.receive({ type: 'auth:ok', v: 1, config: CONFIG });
        pending.serverClose(4411, 'opened-elsewhere');
        expect(pending.sent).toEqual(sentBefore);
        expect(waiting.overlayTitle()).toBe('Reconnecting');
        expect(winner.readyState).toBe(1);
        expect(newer.overlayOpen()).toBe(false);
        expect(closeWinner).not.toHaveBeenCalled();
        expect(FakeSocket.instances).toHaveLength(2);

        // Yield uses the existing 30 s retry; once the newer page leaves, recover.
        newer.win.dispatchEvent(new Event('pagehide'));
        newer.doc.dispatchEvent(new Event('freeze'));
        jest.advanceTimersByTime(29_999);
        expect(FakeSocket.instances).toHaveLength(2);
        jest.advanceTimersByTime(1 + ASK_MS);
        expect(FakeSocket.instances).toHaveLength(3);
        hostAuth(lastSocket());
        expect(waiting.overlayOpen()).toBe(false);
      },
    );

    it('leaves an in-flight authentication for the host to settle', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const waiting = loadTab('hidden');
      jest.advanceTimersByTime(ASK_MS);
      const pending = lastSocket();
      pending.open();
      const { channel } = listenOnChannel();
      channel.postMessage({ t: 'authed', sentAt: Date.now() });
      jest.advanceTimersByTime(10);
      expect(pending.readyState).toBe(1);
      pending.receive({ type: 'auth:ok', v: 1, config: CONFIG });
      expect(waiting.overlayOpen()).toBe(false);
    });

    it('auth announcements leave authenticated and visible pending sockets alone', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const signedIn = loadTab();
      authOkPing(signedIn.socket);
      hide(signedIn);
      const visible = loadTab();
      const { channel } = listenOnChannel();
      channel.postMessage({ t: 'authed', sentAt: Date.now() });
      jest.advanceTimersByTime(10);
      expect(signedIn.socket.readyState).toBe(1);
      expect(signedIn.overlayOpen()).toBe(false);
      expect(visible.socket.readyState).toBe(0);
      visible.socket.open();
      expect(JSON.parse(visible.socket.sent[0])).toMatchObject({
        type: 'auth',
      });
    });

    it('ignores an auth announcement older than the hidden pending socket', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const oldAuthAt = Date.now();
      loadTab('hidden');
      jest.advanceTimersByTime(ASK_MS);
      const pending = lastSocket();
      const { channel } = listenOnChannel();
      channel.postMessage({ t: 'authed', sentAt: oldAuthAt });
      jest.advanceTimersByTime(10);
      expect(pending.readyState).toBe(0);
      authOkPing(pending);
      expect(pending.readyState).toBe(1);
    });

    /** Records what the pages say on the channel, and can speak as another page. */
    function listenOnChannel(): { channel: FakeChannel; heard: string[] } {
      const channel = new FakeChannel('ptah-remote-page');
      const heard: string[] = [];
      channel.onmessage = (event) =>
        heard.push((event.data as { t: string }).t);
      return { channel, heard };
    }

    // Neither 'here' arrives before the other page has left its ask window: the numbers decide.
    // Math.random gives two first windows, then the number of each page, then the redraws. Tab A
    // asks first, so tab B hears the equal number first and redraws first.
    it.each<[string, number[], 'A' | 'B']>([
      ['tab A has the lower number', [0.2, 0.8], 'A'],
      ['tab B has the lower number', [0.8, 0.2], 'B'],
      ['equal numbers are drawn again, A lower', [0.3, 0.3, 0.8, 0.2], 'A'],
      ['equal numbers are drawn again, B lower', [0.3, 0.3, 0.2, 0.8], 'B'],
    ])(
      'of two hidden pages whose windows end in the same tick only one connects: %s',
      (_label, numbers, winnerName) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const hostAuth = hostAuthFactory();
        for (const value of [0.5, 0.5, ...numbers]) {
          jest.mocked(Math.random).mockReturnValueOnce(value);
        }
        const tabA = loadTab('hidden');
        const tabB = loadTab('hidden');
        jest.advanceTimersByTime(ASK_MS);
        expect(FakeSocket.instances).toHaveLength(1);
        const winner = lastSocket();
        answerPings(winner);
        hostAuth(winner);
        const [live, waiting] =
          winnerName === 'A' ? [tabA, tabB] : [tabB, tabA];
        expect(live.overlayOpen()).toBe(false);
        expect(waiting.overlayTitle()).toBe('Reconnecting');

        // The other page yielded at most 100 ms ago: it asks again 30 s after that.
        const { heard } = listenOnChannel();
        jest.advanceTimersByTime(29_800);
        expect(heard).not.toContain('ask');
        jest.advanceTimersByTime(200);
        expect(heard).toContain('ask');

        jest.advanceTimersByTime(5 * 60_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(winner.readyState).toBe(1);
        expect(waiting.overlayTitle()).toBe('Reconnecting');
      },
    );

    it.each<[string, object]>([
      ['no number (an older page)', { t: 'ask' }],
      ['a value that is not a number', { t: 'ask', id: null }],
    ])(
      'a hidden page in its last ask window does not yield to an ask with %s',
      (_label, ask) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        loadTab('hidden');
        const { channel } = listenOnChannel();
        // 450 ms: inside the last ask window (425-525 ms with Math.random = 0.5).
        jest.advanceTimersByTime(450);
        channel.postMessage(ask);
        jest.advanceTimersByTime(ASK_MS - 450);
        expect(FakeSocket.instances).toHaveLength(1);
      },
    );

    it.each<[DocumentVisibilityState, string, boolean]>([
      ['hidden', 'OPEN', true],
      ['hidden', 'CONNECTING', false],
      ['visible', 'OPEN', true],
      ['visible', 'CONNECTING', false],
    ])(
      'a %s page stuck in %s before sign-in answers at 5 s and not at 16 s',
      (visibility, _state, opens) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        loadTab(visibility);
        if (visibility === 'hidden') jest.advanceTimersByTime(ASK_MS);
        if (opens) lastSocket().open();
        const { channel, heard } = listenOnChannel();

        jest.advanceTimersByTime(5_000);
        heard.length = 0;
        channel.postMessage({ t: 'ask' });
        jest.advanceTimersByTime(10);
        expect(heard).toEqual(['here']);

        jest.advanceTimersByTime(11_000 - 10);
        heard.length = 0;
        channel.postMessage({ t: 'ask' });
        jest.advanceTimersByTime(10);
        expect(heard).toEqual([]);
        expect(lastSocket().readyState).toBe(opens ? 1 : 0);
      },
    );

    it.each<[string, boolean]>([
      ['OPEN', true],
      ['CONNECTING', false],
    ])(
      'a hidden peer takes over within 31 s when a visible page stalls in %s before sign-in',
      (_state, opens) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const owner = loadTab();
        if (opens) owner.socket.open();
        const waiting = loadTab('hidden');

        jest.advanceTimersByTime(16_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(waiting.overlayTitle()).toBe('Reconnecting');
        jest.advanceTimersByTime(15_000);
        expect(FakeSocket.instances).toHaveLength(2);
        authOkPing(lastSocket());
        jest.advanceTimersByTime(10);
        expect(waiting.overlayOpen()).toBe(false);
        if (opens) {
          // Authentication was already sent. Only the host can settle it.
          expect(owner.socket.readyState).toBe(1);
        } else {
          // The visible page keeps its slow attempt.
          expect(owner.socket.readyState).toBe(0);
          expect(owner.retryButton()).toBeNull();
        }
      },
    );

    describe('a visible page whose connection is slow while a hidden page signs in', () => {
      function slowVisibleAndLiveHidden() {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const hostAuth = hostAuthFactory();
        const slow = loadTab();
        const other = loadTab('hidden');
        jest.advanceTimersByTime(31_000);
        expect(FakeSocket.instances).toHaveLength(2);
        const otherSocket = lastSocket();
        answerPings(otherSocket);
        hostAuth(otherSocket);
        return { slow, other, otherSocket, hostAuth };
      }

      it('connects late, stops the hidden page, and neither page loops', () => {
        const { slow, other, otherSocket, hostAuth } =
          slowVisibleAndLiveHidden();
        jest.advanceTimersByTime(5_000);
        expect(slow.socket.readyState).toBe(0);
        expect(slow.overlayTitle()).not.toBe('Opened on another tab or device');

        answerPings(slow.socket);
        slow.socket.open();
        hostAuth(slow.socket);
        expect(slow.overlayOpen()).toBe(false);
        expect(otherSocket.readyState).toBe(3);
        expect(other.overlayTitle()).toBe('Opened on another tab or device');

        other.dispatchWakeBurst();
        other.doc.dispatchEvent(new Event('freeze'));
        other.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(11 * 60_000);
        expect(FakeSocket.instances).toHaveLength(2);
        expect(slow.socket.readyState).toBe(1);
      });

      it('retries when the browser gives up on its socket', async () => {
        const { slow, otherSocket, hostAuth } = slowVisibleAndLiveHidden();
        slow.fetch.mockImplementation(() =>
          sessionReply(200, { status: 'valid' }),
        );
        jest.advanceTimersByTime(90_000);
        slow.socket.serverClose(1006);
        await flush();
        jest.advanceTimersByTime(1_000);
        expect(FakeSocket.instances).toHaveLength(3);
        hostAuth(lastSocket());
        expect(slow.overlayOpen()).toBe(false);
        expect(otherSocket.readyState).toBe(3);
      });

      it('offers Retry at the outage limit when its socket hangs for ever', () => {
        const { slow, otherSocket } = slowVisibleAndLiveHidden();
        jest.advanceTimersByTime(10 * 60_000);
        expect(slow.socket.readyState).toBe(3);
        expect(slow.overlayTitle()).toBe('Cannot reach Ptah on the desktop');
        expect(slow.retryButton()?.textContent).toBe('Retry');
        expect(otherSocket.readyState).toBe(1);
        slow.retryButton()?.click();
        expect(FakeSocket.instances).toHaveLength(3);
      });

      it('yields when it becomes hidden after the other page signed in', () => {
        const { slow, other, otherSocket } = slowVisibleAndLiveHidden();
        jest.advanceTimersByTime(10);
        setVisibilityState('visible', other.doc);
        other.dispatchWakeBurst();
        hide(slow);
        expect(slow.socket.readyState).toBe(3);
        slow.socket.dispatchEvent(new Event('open'));
        expect(slow.socket.sent).toHaveLength(0);
        jest.advanceTimersByTime(60_000);
        expect(FakeSocket.instances).toHaveLength(2);
        expect(otherSocket.readyState).toBe(1);
        expect(slow.overlayTitle()).toBe('Reconnecting');
      });

      it('yields when it becomes hidden while the announcement is on its way', () => {
        const { slow } = slowVisibleAndLiveHidden();
        hide(slow);
        expect(slow.socket.readyState).toBe(0);
        jest.advanceTimersByTime(1);
        expect(slow.socket.readyState).toBe(3);
        expect(slow.overlayTitle()).toBe('Reconnecting');

        // Visible again: a new attempt at once, not after the 30 s wait.
        setVisibilityState('visible', slow.doc);
        slow.doc.dispatchEvent(new Event('visibilitychange'));
        expect(FakeSocket.instances).toHaveLength(3);
      });

      it('keeps its attempt when it becomes visible while the announcement is on its way', () => {
        const { slow } = slowVisibleAndLiveHidden();
        hide(slow);
        setVisibilityState('visible', slow.doc);
        slow.doc.dispatchEvent(new Event('visibilitychange'));
        jest.advanceTimersByTime(10);
        expect(slow.socket.readyState).toBe(0);
        expect(FakeSocket.instances).toHaveLength(2);
      });

      it('keeps its attempt when it becomes hidden and no other page signed in', () => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        jest.advanceTimersByTime(5_000);
        hide(tab);
        expect(tab.socket.readyState).toBe(0);
        authOkPing(tab.socket);
        expect(tab.overlayOpen()).toBe(false);
      });
    });

    it('a page that could not verify its peer reconnects on return after that peer closed', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const owner = loadTab();
      authOk(owner.socket);
      const waiting = loadTab('hidden');
      jest.advanceTimersByTime(61_000);
      expect(waiting.overlayTitle()).toBe('Cannot verify the other tab');
      owner.win.dispatchEvent(new Event('pagehide'));
      owner.doc.dispatchEvent(new Event('freeze'));

      waiting.win.dispatchEvent(new Event('online'));
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      setVisibilityState('visible', waiting.doc);
      waiting.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(2);
      authOk(lastSocket());
      expect(waiting.overlayOpen()).toBe(false);
    });

    it.each<[string, boolean]>([
      ['OPEN', true],
      ['CONNECTING', false],
    ])(
      'an initial socket stuck in %s before sign-in reaches Retry at 10 minutes without a close event',
      (_state, opens) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        if (opens) tab.socket.open();

        jest.advanceTimersByTime(10 * 60_000 - 1);
        expect(tab.socket.readyState).toBe(opens ? 1 : 0);
        expect(tab.overlayTitle()).not.toBe('Cannot reach Ptah on the desktop');
        jest.advanceTimersByTime(1);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tab.socket.readyState).toBe(3);
        expect(tab.overlayOpen()).toBe(true);
        expect(tab.overlayTitle()).toBe('Cannot reach Ptah on the desktop');
        expect(tab.retryButton()?.textContent).toBe('Retry');
      },
    );

    it.each(['hidden', 'visible'])(
      'a healthy %s page answers at any age of its link',
      (visibility) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        answerPings(tab.socket);
        authOkPing(tab.socket);
        if (visibility === 'hidden') hide(tab);
        const { channel, heard } = listenOnChannel();
        for (const waitMs of [5_000, 11_000, 10 * 60_000]) {
          jest.advanceTimersByTime(waitMs);
          heard.length = 0;
          channel.postMessage({ t: 'ask' });
          jest.advanceTimersByTime(100);
          expect(heard).toEqual(['here']);
        }
        expect(tab.socket.readyState).toBe(1);
        expect(tab.overlayOpen()).toBe(false);
      },
    );

    it.each(['hidden', 'visible'])(
      'a silent %s legacy owner keeps its link until the user returns to the waiting page',
      (visibility) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const owner = loadTab();
        authOk(owner.socket);
        if (visibility === 'hidden') hide(owner);
        const sentAfterAuth = [...owner.socket.sent];
        const waiting = loadTab('hidden');

        jest.advanceTimersByTime(59_999);
        expect(waiting.overlayTitle()).toBe('Reconnecting');
        jest.advanceTimersByTime(1_001);
        expect(waiting.overlayTitle()).toBe('Cannot verify the other tab');
        jest.advanceTimersByTime(10 * 60_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(owner.socket.readyState).toBe(1);
        expect(owner.socket.sent).toEqual(sentAfterAuth);
        expect(owner.overlayOpen()).toBe(false);
        expect(waiting.overlayOpen()).toBe(true);
        expect(waiting.overlayTitle()).toBe('Cannot verify the other tab');
        expect(waiting.retryButton()?.textContent).toBe('Retry');

        setVisibilityState('visible', waiting.doc);
        waiting.dispatchWakeBurst();
        expect(FakeSocket.instances).toHaveLength(2);
        authOk(lastSocket());
        expect(waiting.overlayOpen()).toBe(false);
      },
    );

    it.each(['hidden', 'visible'])(
      'inbound traffic keeps a %s legacy owner live until it closes',
      (visibility) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const owner = loadTab();
        authOk(owner.socket);
        if (visibility === 'hidden') hide(owner);
        const sentAfterAuth = [...owner.socket.sent];
        const waiting = loadTab('hidden');

        for (let seconds = 0; seconds < 11 * 60; seconds += 10) {
          jest.advanceTimersByTime(10_000);
          owner.socket.receive({ type: 'push', payload: seconds });
        }
        expect(FakeSocket.instances).toHaveLength(1);
        expect(owner.socket.readyState).toBe(1);
        expect(owner.socket.sent).toEqual(sentAfterAuth);
        expect(waiting.overlayTitle()).toBe('Reconnecting');

        owner.win.dispatchEvent(new Event('pagehide'));
        owner.doc.dispatchEvent(new Event('freeze'));
        jest.advanceTimersByTime(31_000);
        expect(FakeSocket.instances).toHaveLength(2);
        authOk(lastSocket());
        expect(waiting.overlayOpen()).toBe(false);
      },
    );

    it('a waiting hidden page connects by its timer after the visible page closes', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      dropLink(tabA.socket);
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);
      jest.advanceTimersByTime(10_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(FakeChannel.open).toHaveLength(2);

      tabB.win.dispatchEvent(new Event('pagehide'));
      tabB.doc.dispatchEvent(new Event('freeze'));
      expect(FakeChannel.open).toHaveLength(1);
      jest.advanceTimersByTime(30_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(3);
      hostAuth(lastSocket());
      expect(tabA.overlayOpen()).toBe(false);

      // A page restored by the back button opens its channel again, once.
      tabB.win.dispatchEvent(new Event('pageshow'));
      expect(FakeChannel.open).toHaveLength(2);
    });

    describe('a hidden page that was frozen and resumes while it is hidden', () => {
      /** Tab A is hidden and waits behind the live tab B, then the browser freezes tab A. */
      function freezeBehindLivePage(): { tabA: TabHandle; tabB: TabHandle } {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tabA = loadTab('hidden');
        const tabB = loadTab();
        answerPings(tabB.socket);
        authOkPing(tabB.socket);
        jest.advanceTimersByTime(10_000);
        expect(FakeSocket.instances).toHaveLength(1);
        tabA.doc.dispatchEvent(new Event('freeze'));
        return { tabA, tabB };
      }

      function closeTab(tab: TabHandle): void {
        tab.win.dispatchEvent(new Event('pagehide'));
        tab.doc.dispatchEvent(new Event('freeze'));
      }

      it('connects when the page it waited for closed during the freeze', () => {
        const { tabA, tabB } = freezeBehindLivePage();
        closeTab(tabB);
        jest.advanceTimersByTime(11 * 60_000);
        expect(FakeSocket.instances).toHaveLength(1);

        tabA.doc.dispatchEvent(new Event('resume'));
        expect(FakeSocket.instances).toHaveLength(1);
        jest.advanceTimersByTime(ASK_MS);
        expect(FakeSocket.instances).toHaveLength(2);
        authOkPing();
        expect(tabA.overlayOpen()).toBe(false);
      });

      it('keeps waiting behind a live page and connects after that page closes', () => {
        const { tabA, tabB } = freezeBehindLivePage();
        tabA.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(2 * 60_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tabB.socket.readyState).toBe(1);
        expect(tabB.overlayOpen()).toBe(false);
        expect(tabA.overlayTitle()).toBe('Reconnecting');

        closeTab(tabB);
        jest.advanceTimersByTime(30_000 + ASK_MS);
        expect(FakeSocket.instances).toHaveLength(2);
      });

      it('ignores a reply from before the freeze that arrives after the resume', () => {
        const { tabA, tabB } = freezeBehindLivePage();
        closeTab(tabB);
        const channel = new FakeChannel('ptah-remote-page');
        const sentAt = Date.now();
        jest.advanceTimersByTime(1_000);
        tabA.doc.dispatchEvent(new Event('resume'));
        channel.postMessage({ t: 'here', sentAt });
        jest.advanceTimersByTime(ASK_MS);
        expect(FakeSocket.instances).toHaveLength(2);
      });

      it.each<[string, (tab: TabHandle) => void]>([
        ['its own live connection', () => undefined],
        ['a retry countdown', (tab) => dropLink(tab.socket)],
        [
          'an open peer ask',
          (tab) => {
            dropLink(tab.socket);
            jest.advanceTimersByTime(1_100);
          },
        ],
      ])('connects again when the freeze ended %s', (_label, prepare) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        authOkPing(tab.socket);
        hide(tab);
        prepare(tab);
        tab.doc.dispatchEvent(new Event('freeze'));
        jest.advanceTimersByTime(60_000);
        expect(FakeSocket.instances).toHaveLength(1);

        tab.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(ASK_MS);
        expect(FakeSocket.instances).toHaveLength(2);
        authOkPing();
        expect(tab.overlayOpen()).toBe(false);
      });

      it('connects once, at once, when it becomes visible during its ask', () => {
        const { tabA } = freezeBehindLivePage();
        tabA.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(50);
        setVisibilityState('visible', tabA.doc);
        tabA.doc.dispatchEvent(new Event('visibilitychange'));
        expect(FakeSocket.instances).toHaveLength(2);
        jest.advanceTimersByTime(5_000);
        expect(FakeSocket.instances).toHaveLength(2);
      });

      it('stops at the outage limit and gets a wake window only when visible', () => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        authOkPing(tab.socket);
        hide(tab);
        dropLink(tab.socket);
        tab.doc.dispatchEvent(new Event('freeze'));
        jest.advanceTimersByTime(11 * 60_000);
        tab.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(60_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tab.overlayTitle()).toBe('Cannot reach Ptah on the desktop');

        setVisibilityState('visible', tab.doc);
        tab.doc.dispatchEvent(new Event('visibilitychange'));
        expect(FakeSocket.instances).toHaveLength(2);
      });

      it('stays stopped after another page took over', () => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const tab = loadTab();
        authOkPing(tab.socket);
        hide(tab);
        tab.socket.serverClose(4411, 'opened-elsewhere');
        tab.doc.dispatchEvent(new Event('freeze'));
        tab.doc.dispatchEvent(new Event('resume'));
        jest.advanceTimersByTime(60_000);
        expect(FakeSocket.instances).toHaveLength(1);
        expect(tab.overlayTitle()).toBe('Opened on another tab or device');
      });
    });

    it('a page that waited 11 minutes behind a live page still connects when that page closes', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      dropLink(tabA.socket);
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);

      jest.advanceTimersByTime(11 * 60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(tabA.overlayTitle()).toBe('Reconnecting');

      tabB.win.dispatchEvent(new Event('pagehide'));
      tabB.doc.dispatchEvent(new Event('freeze'));
      jest.advanceTimersByTime(30_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(3);
      hostAuth(lastSocket());
      expect(tabA.overlayOpen()).toBe(false);
    });

    it('a page that yields inside the 10 s wake window does not stop when the window ends', async () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      tabA.fetch.mockImplementation(() =>
        sessionReply(200, { status: 'valid' }),
      );
      hostAuth(tabA.socket);

      // A real outage of 10 minutes stops tab A; a wake opens the bounded window.
      dropLink(tabA.socket);
      jest.advanceTimersByTime(10 * 60_000);
      expect(tabA.overlayTitle()).toBe('Cannot reach Ptah on the desktop');
      tabA.doc.dispatchEvent(new Event('visibilitychange'));
      const attempts = FakeSocket.instances.length;
      hide(tabA);
      lastSocket().serverClose(1006);
      await flush();
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);

      jest.advanceTimersByTime(60_000);
      expect(tabA.overlayTitle()).toBe('Reconnecting');
      expect(FakeSocket.instances).toHaveLength(attempts + 1);
      tabB.win.dispatchEvent(new Event('pagehide'));
      tabB.doc.dispatchEvent(new Event('freeze'));
      jest.advanceTimersByTime(30_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(attempts + 2);
    });

    it.each([
      ['with', true],
      ['without', false],
    ])(
      'opens one socket when the page turns visible in the ask window %s a wake event',
      (_label, wakes) => {
        load();
        authOkPing();
        setVisibilityState('hidden');
        dropLink(lastSocket());
        jest.advanceTimersByTime(1_100);
        expect(FakeSocket.instances).toHaveLength(1);

        setVisibilityState('visible');
        if (wakes) {
          document.dispatchEvent(new Event('visibilitychange'));
          expect(FakeSocket.instances).toHaveLength(2);
        }
        jest.advanceTimersByTime(ASK_MS);
        expect(FakeSocket.instances).toHaveLength(2);
        authOkPing();
        jest.advanceTimersByTime(60_000);
        expect(FakeSocket.instances).toHaveLength(2);
        expect(overlayOpen()).toBe(false);
      },
    );

    it('ignores an answer that arrives after the page connected', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      dropLink(tabA.socket);
      loadTab();
      FakeChannel.latencyMs = 400;

      // Asked at 1000 ms, connected at 1525 ms, answered at 1800 ms.
      jest.advanceTimersByTime(1_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(3);
      const resumedA = lastSocket();
      hostAuth(resumedA);
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(3);
      expect(resumedA.readyState).toBe(1);
      expect(tabA.overlayOpen()).toBe(false);
    });

    it('accepts the first reply during the final recheck', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const visible = loadTab();
      authOkPing(visible.socket);
      FakeChannel.latencyMs = 225;
      const waiting = loadTab('hidden');
      // The first round trip takes 450 ms. The second finishes after 525 ms.
      jest.advanceTimersByTime(ASK_MS);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(waiting.overlayTitle()).toBe('Reconnecting');
    });

    it.each([0, 450])(
      'ignores an earlier reply and announcement during a later ask at %s ms',
      async (laterAskMs) => {
        window.localStorage.setItem(TOKEN_KEY, TOKEN);
        const post = jest.spyOn(FakeChannel.prototype, 'postMessage');
        const waiting = loadTab('hidden');
        waiting.fetch.mockImplementation(() =>
          sessionReply(200, { status: 'valid' }),
        );
        const firstAsk = post.mock.calls[0][0] as { sentAt: number };
        jest.advanceTimersByTime(ASK_MS);
        const announcement = post.mock.calls
          .map(([data]) => data as { t: string; sentAt: number })
          .find((data) => data.t === 'here');
        expect(announcement).toBeDefined();
        lastSocket().serverClose(1006);
        await flush();

        // A reply queued in the first round arrives during a later first/final ask.
        jest.advanceTimersByTime(1_000 + laterAskMs);
        const { channel } = listenOnChannel();
        channel.postMessage({ t: 'here', sentAt: firstAsk.sentAt });
        channel.postMessage(announcement);
        jest.advanceTimersByTime(ASK_MS - laterAskMs);
        expect(FakeSocket.instances).toHaveLength(2);
        authOkPing(lastSocket());
        expect(waiting.overlayOpen()).toBe(false);
      },
    );

    it('a hidden page with a dead link that reports no close is replaced within one ask cycle', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      const tabB = loadTab('hidden');

      // The first ask of tab B starts the probe. Bound: 8 s probe timeout, both ask windows,
      // 10 ms of messages. The new link must sign in before the 15 s bound of its answers.
      jest.advanceTimersByTime(8_000 + ASK_MS + 10);
      expect(tabA.socket.readyState).toBe(3);
      expect(FakeSocket.instances).toHaveLength(2);
      answerPings(lastSocket());
      hostAuth(lastSocket());
      jest.advanceTimersByTime(3 * 60_000);
      expect(FakeSocket.instances).toHaveLength(2);
      expect(lastSocket().readyState).toBe(1);
      expect([tabA.overlayOpen(), tabB.overlayOpen()].sort()).toEqual([
        false,
        true,
      ]);
    });

    it('a hidden page with a live link keeps its socket over several asks', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      answerPings(tabA.socket);
      hostAuth(tabA.socket);
      hide(tabA);
      loadTab('hidden');

      jest.advanceTimersByTime(5 * 30_000);
      // One probe for each ask: at load and after each 30 s wait.
      expect(sentPings(tabA.socket)).toHaveLength(5);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(tabA.socket.readyState).toBe(1);
      expect(tabA.overlayOpen()).toBe(false);
    });

    it('two hidden pages with a slow sign-in and random windows end with one live page', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      let seed = 1;
      jest.mocked(Math.random).mockImplementation(() => {
        seed = (seed * 16807) % 2147483647;
        return seed / 2147483647;
      });
      let kicked = 0;
      for (let run = 0; run < 30; run += 1) {
        FakeSocket.instances = [];
        const hostAuth = hostAuthFactory();
        const tabs = [loadTab('hidden'), loadTab('hidden')];
        let seen = 0;
        for (let ms = 0; ms < 2_000; ms += 1) {
          jest.advanceTimersByTime(1);
          for (; seen < FakeSocket.instances.length; seen += 1) {
            const sock = FakeSocket.instances[seen];
            answerPings(sock);
            setTimeout(() => hostAuth(sock), 200);
          }
        }
        const live = FakeSocket.instances.filter((s) => s.readyState === 1);
        expect(live).toHaveLength(1);
        expect(tabs.filter((tab) => !tab.overlayOpen())).toHaveLength(1);
        if (
          tabs.some(
            (tab) => tab.overlayTitle() === 'Opened on another tab or device',
          )
        ) {
          kicked += 1;
        }
        for (const tab of tabs) {
          tab.doc.dispatchEvent(new Event('freeze'));
          tab.win.dispatchEvent(new Event('pagehide'));
        }
      }
      // It was 19 of 30 before a page announced its connect: windows that ended within 100 ms
      // of each other collided. Now the announcement or the lower number stops one of them.
      expect(kicked).toBe(0);
    });

    it('a hidden page answers while it connects and stops when the attempt fails', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const tabA = loadTab('hidden');
      tabA.fetch.mockReturnValue(new Promise(() => undefined));
      jest.advanceTimersByTime(ASK_MS);
      const attempt = lastSocket();
      const tabB = loadTab('hidden');
      jest.advanceTimersByTime(25_000);
      expect(FakeSocket.instances).toHaveLength(1);

      // The session check of tab A waits up to 10 s, so the next socket is from tab B.
      attempt.serverClose(1006);
      jest.advanceTimersByTime(5_000 + ASK_MS + 10);
      expect(FakeSocket.instances).toHaveLength(2);
      authOkPing();
      expect(tabB.overlayOpen()).toBe(false);
      expect(tabA.overlayOpen()).toBe(true);
    });

    it('a hidden page shows no countdown while it waits behind a live page', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      hide(tabA);
      dropLink(tabA.socket);
      const tabB = loadTab();
      answerPings(tabB.socket);
      hostAuth(tabB.socket);
      const text = () =>
        tabA.doc.getElementById('ptah-remote-overlay')?.textContent;
      expect(text()).toContain('Next try in');

      jest.advanceTimersByTime(1_000 + 10);
      expect(tabA.overlayTitle()).toBe('Reconnecting');
      for (let second = 0; second < 29; second += 1) {
        expect(text()).not.toContain('Next try');
        jest.advanceTimersByTime(1_000);
      }
    });

    it.each<[string, unknown]>([
      ['is missing', undefined],
      [
        'cannot be created',
        class {
          constructor() {
            throw new DOMException('blocked', 'SecurityError');
          }
        },
      ],
    ])(
      'a hidden page connects at once when BroadcastChannel %s',
      (_label, channel) => {
        setBroadcastChannel(channel);
        load();
        authOkPing();
        setVisibilityState('hidden');
        dropLink(lastSocket());
        jest.advanceTimersByTime(1_000);
        expect(FakeSocket.instances).toHaveLength(2);
      },
    );

    it('a hidden page that is alone retries and stops at the 10-minute outage limit', () => {
      load();
      authOkPing();
      setVisibilityState('hidden');
      dropLink(lastSocket());
      for (let second = 0; second < 599; second += 1) {
        const sock = lastSocket();
        if (sock.readyState === 0) {
          sock.open();
          dropLink(sock);
        }
        jest.advanceTimersByTime(1_000);
      }
      expect(overlayTitle()).toBe('Reconnecting');
      const attempts = FakeSocket.instances.length;
      expect(attempts).toBeGreaterThan(10);
      jest.advanceTimersByTime(1_000);
      expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
      jest.advanceTimersByTime(5 * 60_000);
      expect(FakeSocket.instances.length).toBe(attempts);
    });

    it('a page stopped by 4411 does not answer a hidden page and stays stopped', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      const tabA = loadTab();
      hostAuth(tabA.socket);
      const tabB = loadTab();
      hostAuth(tabB.socket);
      expect(tabA.overlayTitle()).toBe('Opened on another tab or device');

      // Tab A is still visible (side by side) but stopped, so hidden tab B may reconnect.
      hide(tabB);
      dropLink(tabB.socket);
      jest.advanceTimersByTime(1_000 + ASK_MS);
      expect(FakeSocket.instances).toHaveLength(3);
      hostAuth(lastSocket());
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(3);
      expect(tabB.overlayOpen()).toBe(false);
      expect(tabA.overlayTitle()).toBe('Opened on another tab or device');
    });

    it('a page that is first loaded hidden connects when alone and yields to a live page', () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const hostAuth = hostAuthFactory();
      loadTab('hidden');
      expect(FakeSocket.instances).toHaveLength(0);
      jest.advanceTimersByTime(ASK_MS);
      expect(FakeSocket.instances).toHaveLength(1);
      const live = lastSocket();
      answerPings(live);
      hostAuth(live);

      const later = loadTab('hidden');
      jest.advanceTimersByTime(60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(live.readyState).toBe(1);
      setVisibilityState('visible', later.doc);
      later.dispatchWakeBurst();
      expect(FakeSocket.instances).toHaveLength(2);
    });

    it('a visible tab still reconnects by its retry timer without a wake event', async () => {
      window.localStorage.setItem(TOKEN_KEY, TOKEN);
      const tab = loadTab();
      tab.fetch.mockImplementation(() =>
        sessionReply(200, { status: 'valid' }),
      );
      authOkPing(tab.socket);
      tab.socket.serverClose(1006);
      await flush();

      jest.advanceTimersByTime(999);
      expect(FakeSocket.instances).toHaveLength(1);
      jest.advanceTimersByTime(1);
      expect(FakeSocket.instances).toHaveLength(2);
      authOkPing();
      expect(tab.overlayOpen()).toBe(false);
    });

    it('keeps retrying when a single tab reloads while the host is down', async () => {
      load();
      authOkPing();
      document.dispatchEvent(new Event('freeze'));
      for (const cleanup of bridgeCleanups) cleanup();
      bridgeCleanups = [];

      const reloaded = load();
      reloaded.fetch.mockRejectedValue(new Error('offline'));
      lastSocket().serverClose(1006);
      await flush();
      expect(overlayTitle()).toBe('Reconnecting');
      expect(overlayTitle()).not.toBe('Opened on another tab or device');

      jest.advanceTimersByTime(1_000);
      expect(FakeSocket.instances).toHaveLength(3);
      lastSocket().serverClose(1006);
      await flush();
      expect(overlayTitle()).toBe('Reconnecting');

      jest.advanceTimersByTime(2_000);
      expect(FakeSocket.instances).toHaveLength(4);
      authOkPing();
      expect(overlayOpen()).toBe(false);
    });
  });
});

describe('host restart (quit close)', () => {
  const TAILNET = 'desk.example.ts.net';
  const RESTARTING = 'Ptah on your computer is closed or restarting';
  const HOST_QUIT_FLAG = 'ptah.remote.hostQuit.v1';

  /** Fail every reconnect until the host is back; the session check cannot connect. */
  async function failUntilCannotReach(env: Env): Promise<void> {
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );
    for (
      let i = 0;
      i < 40 && overlayTitle() !== 'Cannot reach Ptah on the desktop';
      i += 1
    ) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(31_000);
      await flush();
    }
  }

  it('4410 quit shows the restart text without an action and reconnects by itself', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    expect(overlayTitle()).toBe(RESTARTING);
    expect(visibleAction()).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    expect(env.location.replace).not.toHaveBeenCalled();

    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    jest.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    expect(overlayTitle()).toBe(RESTARTING);
    authOk();
    expect(overlayOpen()).toBe(false);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    expect(window.sessionStorage.getItem(HOST_QUIT_FLAG)).toBeNull();
  });

  it.each(['disabled', 'funnel', ''])(
    '4410 %p keeps O5 with Retry and never retries automatically',
    (reason) => {
      const env = load();
      authOk();
      lastSocket().serverClose(4410, reason);
      expect(overlayTitle()).toBe('Remote access is off on the desktop');
      expect(visibleAction()?.textContent).toBe('Retry');
      jest.advanceTimersByTime(15 * 60_000);
      expect(FakeSocket.instances).toHaveLength(1);
      expect(env.fetch).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem(HOST_QUIT_FLAG)).toBeNull();
    },
  );

  it('Retry from O5 while the desktop answers 502 stays reconnecting and keeps the token', async () => {
    const env = load();
    authOk();
    lastSocket().serverClose(4410, 'disabled');
    env.fetch.mockImplementation(() => sessionReply(502));
    visibleAction()?.click();
    expect(FakeSocket.instances).toHaveLength(2);
    lastSocket().serverClose(1006);
    await flush();
    expect(env.fetch).toHaveBeenCalledTimes(1);
    expect(overlayTitle()).toBe('Reconnecting');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    expect(env.location.replace).not.toHaveBeenCalled();
  });

  it('a 403 from the session check right after a quit keeps reconnecting', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    // The host listens again but has not verified the tailnet address yet.
    env.fetch.mockImplementation(() => sessionReply(403));
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe(RESTARTING);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    jest.advanceTimersByTime(5_000);
    authOk();
    expect(overlayOpen()).toBe(false);
  });

  it('a 403 from the session check without a quit still stops', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    env.fetch.mockImplementation(() => sessionReply(403));
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('This address is not allowed by the desktop');
  });

  it.each([
    ['within 30 minutes of the quit', 'restarted', 15 * 60_000],
    ['more than 30 minutes after the quit', 'revoked', 31 * 60_000],
  ])('a loopback 401 revoked %s says %s', async (_name, expected, wait) => {
    const env = load({ hostname: '127.0.0.1' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    await failUntilCannotReach(env);
    expect(window.sessionStorage.getItem(HOST_QUIT_FLAG)).not.toBeNull();
    jest.advanceTimersByTime(Math.max(0, wait - 11 * 60_000));
    env.fetch.mockImplementation(() =>
      sessionReply(401, { reason: 'revoked' }),
    );
    visibleAction()?.click();
    lastSocket().serverClose(1006);
    await flush();
    expect(env.location.replace).toHaveBeenCalledWith(
      '/pair?reason=' + expected,
    );
  });

  it('keeps tolerating 403 from the session check only for 3 minutes', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    env.fetch.mockImplementation(() => sessionReply(403));
    let elapsed = 0;
    for (
      let i = 0;
      i < 40 && overlayTitle() !== 'This address is not allowed by the desktop';
      i += 1
    ) {
      jest.advanceTimersByTime(31_000);
      elapsed += 31_000;
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
    }
    expect(overlayTitle()).toBe('This address is not allowed by the desktop');
    expect(elapsed).toBeGreaterThanOrEqual(150_000);
    expect(elapsed).toBeLessThanOrEqual(300_000);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it('a backward clock step after a quit keeps the restart text and the restarted redirect', () => {
    const env = load({ hostname: '127.0.0.1' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    jest.setSystemTime(Date.now() - 60 * 60_000);
    expect(overlayTitle()).not.toBe('');
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=restarted');
  });

  it('the 403 grace does not restart on a reload of the tab', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    env.fetch.mockImplementation(() => sessionReply(403));
    let elapsed = 0;
    while (elapsed < 150_000) {
      jest.advanceTimersByTime(31_000);
      elapsed += 31_000;
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
    }
    expect(overlayTitle()).toBe(RESTARTING);
    // The tab reloads: the quit time and the start of the 403 run stay in the tab.
    // The old page goes quiet (its timers stop) before the new one loads.
    document.dispatchEvent(new Event('freeze'));
    for (const cleanup of bridgeCleanups) cleanup();
    bridgeCleanups = [];
    FakeSocket.instances = [];
    const second = load({ hostname: TAILNET });
    second.fetch.mockImplementation(() => sessionReply(403));
    let more = 0;
    for (
      let i = 0;
      i < 8 && overlayTitle() !== 'This address is not allowed by the desktop';
      i += 1
    ) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(31_000);
      more += 31_000;
      await flush();
    }
    // A restarted grace would last 180 s more; the run started 155 s before the reload.
    expect(overlayTitle()).toBe('This address is not allowed by the desktop');
    expect(more).toBeLessThanOrEqual(93_000);
  });

  it('the 403 grace still ends when the tab storage rejects writes', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    jest.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new DOMException('quota', 'QuotaExceededError');
    });
    lastSocket().serverClose(4410, 'quit');
    env.fetch.mockImplementation(() => sessionReply(403));
    for (
      let i = 0;
      i < 10 && overlayTitle() !== 'This address is not allowed by the desktop';
      i += 1
    ) {
      jest.advanceTimersByTime(31_000);
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
    }
    expect(overlayTitle()).toBe('This address is not allowed by the desktop');
  });

  it('a new quit does not inherit the start of an old 403 run', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    window.sessionStorage.setItem(
      'ptah.remote.firstForbidden.v1',
      String(Date.now() - 170_000),
    );
    lastSocket().serverClose(4410, 'quit');
    env.fetch.mockImplementation(() => sessionReply(403));
    jest.advanceTimersByTime(31_000);
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe(RESTARTING);
  });

  it('keeps the quit flag when the outage limit stops the page', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    await failUntilCannotReach(env);
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
    expect(window.sessionStorage.getItem(HOST_QUIT_FLAG)).not.toBeNull();
  });

  it('a definite stop after a quit clears the quit flag', () => {
    load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    expect(Number(window.sessionStorage.getItem(HOST_QUIT_FLAG))).toBe(
      Date.now(),
    );
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(4410, 'disabled');
    expect(overlayTitle()).toBe('Remote access is off on the desktop');
    expect(window.sessionStorage.getItem(HOST_QUIT_FLAG)).toBeNull();
  });

  it('after a quit, a loopback 401 revoked opens /pair?reason=restarted and clears the token', () => {
    const env = load({ hostname: '127.0.0.1' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    jest.advanceTimersByTime(1_000);
    expect(FakeSocket.instances).toHaveLength(2);
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=restarted');
    expect(window.localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it('after a quit, a session-check 401 revoked on loopback opens /pair?reason=restarted', async () => {
    const env = load({ hostname: 'localhost' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    env.fetch.mockImplementation(() =>
      sessionReply(401, { reason: 'revoked' }),
    );
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(1006);
    await flush();
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=restarted');
  });

  it('after a quit, a tailnet 401 revoked keeps reason=revoked', () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
  });

  it('a loopback 401 revoked without a quit keeps reason=revoked', () => {
    const env = load({ hostname: '127.0.0.1' });
    authOk();
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
  });

  it('a quit in the same tab survives a reload: loopback 401 revoked still says restarted', () => {
    const first = load({ hostname: '127.0.0.1' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    expect(first.location.replace).not.toHaveBeenCalled();
    expect(Number(window.sessionStorage.getItem(HOST_QUIT_FLAG))).toBe(
      Date.now(),
    );
    for (const cleanup of bridgeCleanups) cleanup();
    bridgeCleanups = [];
    FakeSocket.instances = [];
    const second = load({ hostname: '127.0.0.1' });
    lastSocket().serverClose(4401, 'revoked');
    expect(second.location.replace).toHaveBeenCalledWith(
      '/pair?reason=restarted',
    );
  });

  it('a reload after a quit still shows the restart text while reconnecting', () => {
    load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    for (const cleanup of bridgeCleanups) cleanup();
    bridgeCleanups = [];
    FakeSocket.instances = [];
    const env = load({ hostname: TAILNET });
    env.fetch.mockImplementation(() => sessionReply(502));
    lastSocket().serverClose(1006);
    expect(overlayTitle()).toBe(RESTARTING);
  });

  it('a hostname that only starts like a loopback address keeps reason=revoked', () => {
    const env = load({ hostname: '127.0.0.1.evil.example' });
    authOk();
    lastSocket().serverClose(4410, 'quit');
    jest.advanceTimersByTime(1_000);
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
  });

  it('an abrupt close (1006, no frame) reconnects a tailnet device like a quit', async () => {
    const env = load({ hostname: TAILNET });
    authOk();
    env.fetch.mockImplementation(() => sessionReply(502));
    lastSocket().serverClose(1006);
    await flush();
    expect(overlayTitle()).toBe('Reconnecting');
    expect(visibleAction()).toBeNull();
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    jest.advanceTimersByTime(2_000);
    expect(FakeSocket.instances.length).toBeGreaterThan(1);
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(5_000);
    authOk();
    expect(overlayOpen()).toBe(false);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  describe('the desktop returns after more than 10 minutes', () => {
    const triggers: Array<[string, () => void]> = [
      ['online', () => window.dispatchEvent(new Event('online'))],
      [
        'focus after the window was away',
        () => {
          window.dispatchEvent(new Event('blur'));
          window.dispatchEvent(new Event('focus'));
        },
      ],
      [
        'visibilitychange',
        () => document.dispatchEvent(new Event('visibilitychange')),
      ],
      ['Retry', () => visibleAction()?.click()],
    ];
    it.each(triggers)(
      '%s reconnects, keeps the token and shows the app',
      async (_name, trigger) => {
        const env = load({ hostname: TAILNET });
        authOk();
        lastSocket().serverClose(4410, 'quit');
        await failUntilCannotReach(env);
        expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
        expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);

        env.fetch.mockImplementation(() =>
          sessionReply(200, { status: 'valid' }),
        );
        const count = FakeSocket.instances.length;
        trigger();
        await flush();
        expect(FakeSocket.instances.length).toBe(count + 1);
        authOk();
        expect(overlayOpen()).toBe(false);
        expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
        expect(env.location.replace).not.toHaveBeenCalled();
      },
    );
  });
});

describe('wake windows after the 10-minute limit', () => {
  const TAILNET = 'desk.example.ts.net';

  /** Run the page into cannot-reach: outage over 10 minutes, hidden, then no answer. */
  async function stopAtOutageLimit(env: Env): Promise<void> {
    authOk();
    env.fetch.mockImplementation(() =>
      Promise.reject(new TypeError('offline')),
    );
    lastSocket().serverClose(1006);
    await flush();
    jest.advanceTimersByTime(11 * 60_000);
    await flush();
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
  }

  /** Let every attempt of a started wake window fail until it stops again. */
  async function failWindow(): Promise<void> {
    for (let i = 0; i < 6; i += 1) {
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      jest.advanceTimersByTime(2_000);
      await flush();
    }
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');
  }

  const hideAndShow = (): void => {
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    setVisibilityState('visible');
    document.dispatchEvent(new Event('visibilitychange'));
  };

  it('a wake an hour later starts a new window after an unsuccessful one, without Retry', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);

    // First wake: window starts and fails.
    let count = FakeSocket.instances.length;
    hideAndShow();
    expect(FakeSocket.instances).toHaveLength(count + 1);
    await failWindow();

    // An hour later the person opens the phone and the desktop is back.
    jest.advanceTimersByTime(60 * 60_000);
    await flush();
    count = FakeSocket.instances.length;
    env.fetch.mockImplementation(() => sessionReply(200, { status: 'valid' }));
    hideAndShow();
    expect(FakeSocket.instances).toHaveLength(count + 1);
    authOk();
    expect(overlayOpen()).toBe(false);
    expect(window.localStorage.getItem(TOKEN_KEY)).toBe(TOKEN);
  });

  it.each([
    [
      'online',
      (): void => {
        window.dispatchEvent(new Event('online'));
      },
    ],
    [
      'focus after the window was in the background',
      (): void => {
        window.dispatchEvent(new Event('blur'));
        window.dispatchEvent(new Event('focus'));
      },
    ],
    [
      'pageshow',
      (): void => {
        window.dispatchEvent(new Event('pageshow'));
      },
    ],
  ])(
    '%s starts a new window after an unsuccessful one',
    async (_name, wake) => {
      const env = load({ hostname: TAILNET });
      await stopAtOutageLimit(env);
      hideAndShow();
      await failWindow();
      jest.advanceTimersByTime(60_000);
      await flush();
      const count = FakeSocket.instances.length;
      wake();
      expect(FakeSocket.instances).toHaveLength(count + 1);
    },
  );

  it('a focus without any earlier hide or blur starts no window', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    await failWindow();
    jest.advanceTimersByTime(60_000);
    await flush();
    const count = FakeSocket.instances.length;
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(count);
  });

  it('starts no window while the page is hidden', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    await failWindow();
    jest.advanceTimersByTime(60_000);
    await flush();
    const count = FakeSocket.instances.length;
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('online'));
    window.dispatchEvent(new Event('pageshow'));
    window.dispatchEvent(new Event('focus'));
    expect(FakeSocket.instances).toHaveLength(count);
  });

  it('repeated visibility changes cannot make a fast loop: at most one window per 15 s', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    const first = FakeSocket.instances.length;
    hideAndShow();
    const windowStart = Date.now();
    expect(FakeSocket.instances).toHaveLength(first + 1);
    await failWindow();
    const afterFirst = FakeSocket.instances.length;

    // Toggle every 500 ms until 14 s after the window start: no new socket.
    while (Date.now() - windowStart < 14_000) {
      jest.advanceTimersByTime(500);
      await flush();
      hideAndShow();
    }
    expect(FakeSocket.instances).toHaveLength(afterFirst);
    expect(overlayTitle()).toBe('Cannot reach Ptah on the desktop');

    // Keep toggling every 500 ms for 2 minutes. A window opens, runs its 10 s and
    // stops again; the next one never starts less than 15 s after the previous start.
    // Inside a window a wake still reconnects at once (as before); that is bounded by
    // the window length and by the person toggling, not by a timer.
    const starts: number[] = [];
    let previousTitle = overlayTitle();
    for (let i = 0; i < 240; i += 1) {
      jest.advanceTimersByTime(500);
      await flush();
      hideAndShow();
      const sock = lastSocket();
      if (sock.readyState !== 3) {
        sock.serverClose(1006);
        await flush();
      }
      const title = overlayTitle();
      if (
        previousTitle === 'Cannot reach Ptah on the desktop' &&
        title !== previousTitle
      ) {
        starts.push(Date.now());
      }
      previousTitle = title;
    }
    expect(starts.length).toBeGreaterThanOrEqual(2);
    expect(starts.length).toBeLessThanOrEqual(8);
    for (let i = 1; i < starts.length; i += 1) {
      expect(starts[i] - starts[i - 1]).toBeGreaterThanOrEqual(15_000);
    }
  });

  it('a real wake denied by the 15 s gap is replayed once when the gap ends', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    const windowStart = Date.now();
    await failWindow();
    // The wake window ended after 10 s; a second real wake 12 s after the start is denied.
    jest.advanceTimersByTime(Math.max(0, windowStart + 12_000 - Date.now()));
    const count = FakeSocket.instances.length;
    hideAndShow();
    expect(FakeSocket.instances).toHaveLength(count);
    // Many denied wakes arm only one replay.
    hideAndShow();
    hideAndShow();
    jest.advanceTimersByTime(Math.max(0, windowStart + 15_000 - Date.now()));
    await flush();
    expect(FakeSocket.instances).toHaveLength(count + 1);
    expect(overlayTitle()).toBe('Reconnecting');
  });

  it('a single real wake after a freeze inside a window still opens a window', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    jest.advanceTimersByTime(3_000);
    document.dispatchEvent(new Event('freeze'));
    jest.advanceTimersByTime(60_000);
    await flush();
    const count = FakeSocket.instances.length;
    // Only one event arrives on resume.
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances.length).toBeGreaterThan(count);
    expect(overlayTitle()).toBe('Reconnecting');
  });

  it('a backward clock step of more than the outage time does not block a window', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    await failWindow();
    jest.setSystemTime(Date.now() - 60 * 60_000);
    const count = FakeSocket.instances.length;
    hideAndShow();
    expect(FakeSocket.instances).toHaveLength(count + 1);
  });

  it('a denied wake is not replayed after a definite stop or when the page is hidden', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    const windowStart = Date.now();
    await failWindow();
    jest.advanceTimersByTime(Math.max(0, windowStart + 12_000 - Date.now()));
    const count = FakeSocket.instances.length;
    hideAndShow();
    setVisibilityState('hidden');
    document.dispatchEvent(new Event('visibilitychange'));
    jest.advanceTimersByTime(30_000);
    await flush();
    expect(FakeSocket.instances).toHaveLength(count);
  });

  it('a backward step of the clock does not block a new window', async () => {
    const env = load({ hostname: TAILNET });
    await stopAtOutageLimit(env);
    hideAndShow();
    await failWindow();
    jest.setSystemTime(Date.now() - 60_000);
    const count = FakeSocket.instances.length;
    hideAndShow();
    expect(FakeSocket.instances).toHaveLength(count + 1);
  });

  it.each([
    ['4410 disabled', 4410, 'disabled'],
    ['4411 opened elsewhere', 4411, 'opened-elsewhere'],
    ['4429 too many tabs', 4429, 'too-many'],
  ])('no window after a definite stop (%s)', (_name, code, reason) => {
    load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(code, reason);
    jest.advanceTimersByTime(60 * 60_000);
    const count = FakeSocket.instances.length;
    hideAndShow();
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(count);
  });

  it('no window after a revoke: the page goes to the pair page and stays', () => {
    const env = load({ hostname: TAILNET });
    authOk();
    lastSocket().serverClose(4401, 'revoked');
    expect(env.location.replace).toHaveBeenCalledWith('/pair?reason=revoked');
    const count = FakeSocket.instances.length;
    jest.advanceTimersByTime(60 * 60_000);
    hideAndShow();
    window.dispatchEvent(new Event('online'));
    expect(FakeSocket.instances).toHaveLength(count);
  });
});

it('silently ignores page state whose serialization is not a string', () => {
  load();
  const vscode = (
    window as unknown as { vscode: { setState(state: unknown): void } }
  ).vscode;
  expect(() => vscode.setState({ toJSON: () => undefined })).not.toThrow();
  expect(window.localStorage.getItem(STATE_KEY)).toBeNull();
});
