import {
  SPACE_BRIDGE_ERROR,
  SPACE_BRIDGE_MAX_MESSAGE_BYTES,
  SPACE_BRIDGE_RATE,
  SPACE_PROMPT_LIMITS,
  type SpacePromptRequest,
} from '@ptah-extension/shared/mcp-apps-contracts';
import {
  FakeApp,
  FakeSpaceHostPort,
  HOST,
  LAUNCH_RESULT,
  ORIGIN,
  SPACE_KEY,
  flush,
  makeLaunch,
} from '../../testing/fake-space-host';
import {
  SPACE_NAVIGATE_TIMEOUT_MS,
  SPACE_TEARDOWN_TIMEOUT_MS,
  SpaceBridge,
} from './space-bridge';
import type { SpaceHostContext } from './space-host-context';

const CONTEXT: SpaceHostContext = {
  theme: 'dark',
  locale: 'en-US',
  styleVariables: { '--color-text-primary': 'oklch(90% 0 0)' },
  chatOpen: false,
};

const LOCATION = 'ptah/space/location-changed';

describe('SpaceBridge', () => {
  let frame: HTMLIFrameElement;
  let port: FakeSpaceHostPort;
  let app: FakeApp;
  let bridge: SpaceBridge;
  let clock: number;
  const onTeardown = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    onTeardown.mockReset();
    clock = 0;
    frame = document.createElement('iframe');
    document.body.append(frame);
    app = new FakeApp(frame.contentWindow as Window);
    port = new FakeSpaceHostPort();
    bridge = new SpaceBridge({
      frame,
      launch: makeLaunch(),
      port,
      context: CONTEXT,
      visible: true,
      onTeardown,
      now: () => clock,
    });
  });

  afterEach(() => {
    bridge.dispose();
    frame.remove();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('rule 1: source', () => {
    it('drops a message that another window or no window sent', () => {
      const other = document.createElement('iframe');
      document.body.append(other);
      const ping = { jsonrpc: '2.0', id: 1, method: 'ping' };
      app.send(ping, { source: other.contentWindow });
      app.send(ping, { source: window });
      app.send(ping, { source: null });
      other.remove();
      expect(app.received).toEqual([]);

      app.send(ping);
      expect(app.reply(1)).toMatchObject({ result: {} });
    });

    it('drops a message with no source after the frame left the page', () => {
      Object.defineProperty(frame, 'contentWindow', { value: null });
      app.send(
        { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} },
        { source: null },
      );
      app.send(
        { jsonrpc: '2.0', id: 1, method: 'ui/initialize', params: {} },
        { source: null },
      );
      expect(onTeardown).not.toHaveBeenCalled();
    });
  });

  it.each([
    'null',
    '',
    'file://',
    'ptah-space://zyxwvutsrqponmlkjihgfedcba',
    `${ORIGIN}/`,
    `https://${HOST}`,
  ])('rule 2: drops a message from the origin %p', (origin) => {
    app.send({ jsonrpc: '2.0', id: 1, method: 'ping' }, { origin });
    expect(app.received).toEqual([]);
    app.request(1, 'ping');
    expect(app.received).toHaveLength(1);
  });

  it('rule 3: drops a message above 256 KiB of UTF-8 JSON with no reply', () => {
    const message = (padding: string) => ({
      jsonrpc: '2.0',
      id: 'big',
      method: 'ping',
      params: { padding },
    });
    const room =
      SPACE_BRIDGE_MAX_MESSAGE_BYTES - JSON.stringify(message('')).length;

    app.send(message('x'.repeat(room + 1)));
    // Fewer characters than the limit, but more bytes.
    app.send(message('ش'.repeat(room / 2 + 1)));
    expect(app.received).toEqual([]);

    app.send(message('x'.repeat(room)));
    expect(app.reply('big')).toMatchObject({ result: {} });
  });

  describe('rule 4: rate', () => {
    it('answers a request over the limit and drops a notification', () => {
      app.open();
      for (let i = 2; i < SPACE_BRIDGE_RATE.burst; i++) app.request(i, 'ping');
      const before = app.received.length;

      app.notify(LOCATION, { path: '/late', title: 'Late' });
      expect(app.received).toHaveLength(before);
      expect(port.reports).toEqual([]);

      app.request('over', 'tools/call', { name: 'list_records' });
      expect(app.reply('over')).toEqual({
        jsonrpc: '2.0',
        id: 'over',
        error: {
          code: SPACE_BRIDGE_ERROR.rateLimited,
          message: 'rate limited',
        },
      });
      expect(port.requests).toEqual([]);

      clock += 1000 / SPACE_BRIDGE_RATE.ratePerSecond;
      app.request('later', 'ping');
      expect(app.reply('later')).toMatchObject({ result: {} });
    });

    it.each([
      ['notifications', () => app.notify('ptah/space/menu-changed')],
      ['requests', () => app.request(1, 'ping')],
      ['oversized messages', () => app.send(new ArrayBuffer(1))],
    ])('tears down on a flood of %s', (kind, send) => {
      const allowed =
        kind === 'oversized messages' ? 1000 : SPACE_BRIDGE_RATE.burst + 1000;
      for (let i = 0; i < allowed; i++) send();
      expect(onTeardown).not.toHaveBeenCalled();
      send();
      send();
      expect(onTeardown).toHaveBeenCalledTimes(1);
      expect(onTeardown).toHaveBeenCalledWith('flood');
    });

    it('keeps the frame when the drops are spread over more than 10 seconds', () => {
      for (let i = 0; i < 1500; i++) {
        clock += 11;
        app.send(new ArrayBuffer(1));
      }
      expect(onTeardown).not.toHaveBeenCalled();
    });
  });

  it('rule 5: checks the shape of each message', () => {
    app.open();
    const before = app.received.length;
    app.send('text');
    app.send({ id: 1, method: 'ping' });
    app.send({ jsonrpc: '1.0', id: 1, method: 'ping' });
    app.notify('unknown/notification');
    app.notify(LOCATION, { path: '//evil.example', title: 'x' });
    app.notify('ptah/space/selection-changed', { items: 'no' });
    expect(app.received).toHaveLength(before);
    expect(port.reports).toEqual([]);

    app.request('shape', 'tools/call', { name: 7 });
    expect(app.reply('shape')?.error?.code).toBe(
      SPACE_BRIDGE_ERROR.invalidParams,
    );
    for (const method of [
      'ui/update-model-context',
      'ui/request-display-mode',
      'ptah/space/save-file',
      'constructor',
    ]) {
      app.request(method, method, {});
      expect(app.reply(method)?.error?.code).toBe(
        SPACE_BRIDGE_ERROR.methodNotFound,
      );
    }
    expect(port.requests).toEqual([]);
  });

  describe('rule 6: order', () => {
    it('drops every other method before initialized', () => {
      const early = () => {
        app.request('tool', 'tools/call', { name: 'list_records' });
        app.request('link', 'ui/open-link', { url: 'https://example.com' });
        app.notify(LOCATION, { path: '/a', title: 'A' });
        app.notify('ptah/space/menu-changed');
      };
      early();
      app.initialize();
      early();
      expect(port.requests).toEqual([]);
      expect(port.links).toEqual([]);
      expect(port.reports).toEqual([]);
      expect(app.reply('tool')).toBeUndefined();

      app.request('ping', 'ping');
      expect(app.reply('ping')).toMatchObject({ result: {} });

      app.notify('ui/notifications/initialized');
      early();
      expect(port.requests).toHaveLength(1);
      expect(port.links).toHaveLength(1);
      expect(port.reports).toHaveLength(2);
    });

    it('ignores initialized without initialize, and a repeat', () => {
      app.notify('ui/notifications/initialized');
      expect(app.received).toEqual([]);
      app.open();
      const count = app.received.length;
      app.notify('ui/notifications/initialized');
      expect(app.received).toHaveLength(count);
    });
  });

  it('rule 7: sends only to the exact origin, and nothing before initialized', async () => {
    // It ends as `closed` when the test disposes the bridge.
    bridge.navigate({ path: '/records' }).catch(() => undefined);
    bridge.setVisible(false);
    bridge.updateContext({ ...CONTEXT, locale: 'ar' });
    app.initialize();
    void bridge.requestTeardown();
    bridge.updateContext({ ...CONTEXT, theme: 'light' });
    expect(app.methods()).toEqual([]);

    app.notify('ui/notifications/initialized');
    app.request('tool', 'tools/call', { name: 'list_records' });
    app.request('bad', 'nope');
    await flush();
    expect(app.received.length).toBeGreaterThan(6);
    expect(new Set(app.targetOrigins)).toEqual(new Set([ORIGIN]));
  });

  describe('rule 8: teardown', () => {
    it('ends on a second ui/initialize and rejects what is pending', async () => {
      app.open();
      const pending = bridge.navigate({ path: '/records' });
      const rejected = expect(pending).rejects.toMatchObject({
        reason: 'closed',
      });
      app.request('again', 'ui/initialize', {});
      await rejected;
      expect(onTeardown).toHaveBeenCalledTimes(1);
      expect(onTeardown).toHaveBeenCalledWith('reloaded');
      expect(app.reply('again')).toBeUndefined();
    });

    it('is silent after dispose', async () => {
      app.open();
      let finish: () => void = () => undefined;
      port.outcome = () =>
        new Promise((resolve) => {
          finish = () => resolve({ ok: true, result: {} });
        });
      app.request('slow', 'tools/call', { name: 'list_records' });
      const count = app.received.length;

      bridge.dispose();
      finish();
      await flush();
      app.request('late', 'ping');
      bridge.setVisible(false);
      bridge.updateContext({ ...CONTEXT, theme: 'light' });
      expect(app.received).toHaveLength(count);
      expect(onTeardown).not.toHaveBeenCalled();
      expect(jest.getTimerCount()).toBe(0);
      await expect(bridge.navigate({ path: '/x' })).rejects.toMatchObject({
        reason: 'closed',
      });
    });
  });

  it('answers ui/initialize with the host capabilities and context', () => {
    Object.defineProperty(frame, 'clientWidth', { value: 800 });
    Object.defineProperty(frame, 'clientHeight', { value: 600 });
    app.initialize();
    expect(app.reply('init')?.result).toEqual({
      protocolVersion: '2026-01-26',
      hostInfo: { name: 'Ptah', version: '2.1.5' },
      hostCapabilities: {
        serverTools: {},
        serverResources: {},
        openLinks: {},
        experimental: { 'ptah.live/space': { version: 1, prompt: true } },
      },
      hostContext: {
        theme: 'dark',
        locale: 'en-US',
        chatOpen: false,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        platform: 'desktop',
        displayMode: 'fullscreen',
        containerDimensions: { width: 800, height: 600 },
        styles: { variables: CONTEXT.styleVariables },
        toolInfo: { tool: { name: 'open_dashboard' } },
      },
    });
  });

  it('gives the launch result to the app unchanged (7.3)', () => {
    const copy = JSON.parse(JSON.stringify(LAUNCH_RESULT));
    app.open();
    expect(app.lastOf('ui/notifications/tool-result')?.params).toEqual(copy);
    expect(app.lastOf('ui/notifications/tool-input')?.params).toEqual({
      arguments: { path: '/overview' },
    });
  });

  describe('navigate', () => {
    it('holds only the newest early request and sends it last (7.2)', async () => {
      const older = bridge.navigate({ path: '/first' });
      const superseded = expect(older).rejects.toMatchObject({
        reason: 'superseded',
        code: SPACE_BRIDGE_ERROR.superseded,
      });
      const newer = bridge.navigate({
        path: '/records',
        highlight: [{ type: 'record', id: 'r-1' }],
      });
      await superseded;

      app.open();
      expect(app.methods()).toEqual([
        'ui/notifications/tool-input',
        'ui/notifications/tool-result',
        'ptah/space/visibility-changed',
        'ptah/space/navigate',
      ]);
      const sent = app.lastOf('ptah/space/navigate');
      expect(sent?.params).toEqual({
        path: '/records',
        highlight: [{ type: 'record', id: 'r-1' }],
      });
      app.send({
        jsonrpc: '2.0',
        id: sent?.id,
        result: { path: '/records', extra: 'app text' },
      });
      await expect(newer).resolves.toEqual({ path: '/records' });
    });

    it('does not send a held request after its timeout', async () => {
      const held = expect(
        bridge.navigate({ path: '/records' }),
      ).rejects.toMatchObject({ reason: 'timeout' });
      jest.advanceTimersByTime(SPACE_NAVIGATE_TIMEOUT_MS);
      await held;
      app.open();
      expect(app.methods()).not.toContain('ptah/space/navigate');
    });

    it.each([
      [{ error: { code: 1, message: 'app text' } }, 'refused'],
      [{ result: { path: 'https://example.com' } }, 'invalid-response'],
      [{ result: null }, 'invalid-response'],
    ])('rejects on the reply %j', async (reply, reason) => {
      app.open();
      const rejected = expect(bridge.navigate({ path: '/a' })).rejects.toEqual(
        expect.objectContaining({
          reason,
          message: expect.not.stringContaining('app text'),
        }),
      );
      const id = app.lastOf('ptah/space/navigate')?.id;
      app.send({ jsonrpc: '2.0', id: 'unknown', result: { path: '/a' } });
      app.send({ jsonrpc: '2.0', id, ...reply });
      await rejected;
    });

    it('refuses a path that is not an app path', async () => {
      app.open();
      await expect(
        bridge.navigate({ path: 'https://example.com' }),
      ).rejects.toThrow();
      expect(app.methods()).not.toContain('ptah/space/navigate');
    });
  });

  describe('app requests', () => {
    beforeEach(() => app.open());

    it('forwards only the known fields, one time', async () => {
      port.outcome = async () => ({ ok: true, result: { content: ['r'] } });
      app.request(1, 'tools/call', {
        name: 'list_records',
        arguments: { page: 2 },
        connectionId: 'other',
      });
      app.request(2, 'resources/read', { uri: 'ui://example/a', extra: 1 });
      await flush();
      expect(port.requests).toEqual([
        {
          method: 'tools/call',
          params: { name: 'list_records', arguments: { page: 2 } },
        },
        { method: 'resources/read', params: { uri: 'ui://example/a' } },
      ]);
      expect(app.reply(1)?.result).toEqual({ content: ['r'] });
      expect(app.reply(2)?.result).toEqual({ content: ['r'] });
    });

    it('passes an error of main unchanged', async () => {
      const error = {
        code: -32001,
        message: 'Unauthorized',
        data: { httpStatus: 401 },
      };
      port.outcome = async () => ({ ok: false, error });
      app.request(1, 'tools/call', { name: 'list_records' });
      await flush();
      expect(app.reply(1)?.error).toEqual(error);
      expect(port.requests).toHaveLength(1);
    });

    it.each([
      ['rejects', () => Promise.reject(new Error('/home/user/secret'))],
      [
        'throws',
        () => {
          throw new Error('/home/user/secret');
        },
      ],
    ])('hides the text of a port that %s', async (_name, outcome) => {
      port.outcome = outcome;
      app.request(1, 'tools/call', { name: 'list_records' });
      await flush();
      expect(app.reply(1)?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.internalError,
        message: 'Internal error',
      });
      expect(port.requests).toHaveLength(1);
    });

    it('answers ui/open-link with an empty result', async () => {
      app.request(1, 'ui/open-link', { url: 'https://example.com/a' });
      await flush();
      expect(port.links).toEqual(['https://example.com/a']);
      expect(app.reply(1)?.result).toEqual({});
    });
  });

  describe('reports', () => {
    beforeEach(() => app.open());

    it('ignores a location that equals the current path (contract point 4)', () => {
      app.notify(LOCATION, { path: '/a', title: 'A' });
      app.notify(LOCATION, { path: '/a', title: 'A again' });
      app.notify(LOCATION, { path: '/b', title: 'B', extra: 1 });
      app.notify(LOCATION, { path: '/a', title: 'A' });
      expect(port.reports).toEqual([
        { kind: 'location', path: '/a', title: 'A' },
        { kind: 'location', path: '/b', title: 'B' },
        { kind: 'location', path: '/a', title: 'A' },
      ]);
    });

    it('reports the selection, an empty selection and a menu change', () => {
      const item = { type: 'record', id: 'r-1', label: 'One' };
      app.notify('ptah/space/selection-changed', {
        items: [{ ...item, extra: 'x' }],
      });
      app.notify('ptah/space/selection-changed', { items: [] });
      app.notify('ptah/space/menu-changed');
      app.notify('ui/notifications/size-changed', { width: 1, height: 1 });
      app.notify('notifications/message', { level: 'info' });
      expect(port.reports).toEqual([
        { kind: 'selection', items: [item] },
        { kind: 'selection', items: [] },
        { kind: 'menu' },
      ]);
    });
  });

  describe('feeds', () => {
    const CONTEXT_CHANGED = 'ui/notifications/host-context-changed';

    it('sends only what changed in the host context', () => {
      app.open();
      bridge.updateContext({ ...CONTEXT });
      expect(app.methods()).not.toContain(CONTEXT_CHANGED);

      const light = { ...CONTEXT, theme: 'light' as const };
      bridge.updateContext(light);
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ theme: 'light' });

      bridge.updateContext({ ...light, locale: 'ar-EG' });
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ locale: 'ar-EG' });

      const styleVariables = { '--color-text-primary': 'oklch(20% 0 0)' };
      bridge.updateContext({ ...light, locale: 'ar-EG', styleVariables });
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({
        styles: { variables: styleVariables },
      });

      bridge.updateContext({
        ...light,
        locale: 'ar-EG',
        styleVariables,
        chatOpen: true,
      });
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ chatOpen: true });

      const beforeUnchanged = app.received.length;
      bridge.updateContext({
        ...light,
        locale: 'ar-EG',
        styleVariables,
        chatOpen: true,
      });
      expect(app.received).toHaveLength(beforeUnchanged);

      bridge.updateContext({
        ...light,
        locale: 'ar-EG',
        styleVariables,
        chatOpen: false,
      });
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ chatOpen: false });
    });

    it('sends a change from between initialize and initialized', () => {
      bridge.updateContext({ ...CONTEXT, locale: 'fr' });
      app.initialize();
      expect(app.reply('init')?.result).toMatchObject({
        hostContext: { locale: 'fr' },
      });
      bridge.updateContext({ ...CONTEXT, locale: 'ar' });
      app.notify('ui/notifications/initialized');
      expect(app.lastOf(CONTEXT_CHANGED)?.params).toEqual({ locale: 'ar' });
    });

    it('sends the current visibility once, then each change', () => {
      bridge.setVisible(false);
      app.open();
      bridge.setVisible(false);
      bridge.setVisible(true);
      expect(
        app.received
          .filter(({ method }) => method === 'ptah/space/visibility-changed')
          .map(({ params }) => params),
      ).toEqual([{ visible: false }, { visible: true }]);
    });
  });

  describe('requestTeardown', () => {
    it('resolves when the app answers', async () => {
      app.open();
      const done = bridge.requestTeardown();
      const sent = app.lastOf('ui/resource-teardown');
      expect(sent?.params).toEqual({});
      app.send({ jsonrpc: '2.0', id: sent?.id, result: {} });
      await done;
      expect(jest.getTimerCount()).toBe(0);
    });

    it('waits at most 2 seconds', async () => {
      app.open();
      const settled = jest.fn();
      void bridge.requestTeardown().then(settled);
      jest.advanceTimersByTime(SPACE_TEARDOWN_TIMEOUT_MS - 1);
      await flush();
      expect(settled).not.toHaveBeenCalled();
      jest.advanceTimersByTime(1);
      await flush();
      expect(settled).toHaveBeenCalled();
    });

    it('does not wait for an app that did not initialize', async () => {
      await bridge.requestTeardown();
      expect(app.received).toEqual([]);
    });
  });

  describe('prompt requests', () => {
    function makePromptBridge(
      onPrompt?: (request: SpacePromptRequest) => boolean,
    ) {
      bridge.dispose();
      const promptBridge = new SpaceBridge({
        frame,
        launch: makeLaunch(),
        port,
        context: CONTEXT,
        visible: true,
        onTeardown,
        onPrompt,
        now: () => clock,
      });
      return promptBridge;
    }

    it('drops ui/message and ptah/space/submit-prompt before initialized', () => {
      const onPrompt = jest.fn(() => true);
      bridge = makePromptBridge(onPrompt);
      app.request('early-msg', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'hi' },
      });
      app.request('early-sub', 'ptah/space/submit-prompt', { prompt: 'hi' });
      app.initialize();
      app.request('greeted-sub', 'ptah/space/submit-prompt', { prompt: 'hi' });
      expect(onPrompt).not.toHaveBeenCalled();
      expect(app.reply('early-msg')).toBeUndefined();
      expect(app.reply('early-sub')).toBeUndefined();
      expect(app.reply('greeted-sub')).toBeUndefined();
      expect(port.requests).toEqual([]);
      expect(port.links).toEqual([]);
      expect(port.reports).toEqual([]);
    });

    it('normalises ui/message and replies { delivered: true } without calling port', () => {
      const onPrompt = jest.fn(() => true);
      bridge = makePromptBridge(onPrompt);
      app.open();
      app.request(1, 'ui/message', {
        role: 'user',
        content: [
          { type: 'image', data: 'ignored' },
          { type: 'text', text: 'First' },
          { type: 'text', text: 'Second' },
        ],
        extra: 'stripped',
      });
      expect(onPrompt).toHaveBeenCalledTimes(1);
      expect(onPrompt).toHaveBeenCalledWith({ prompt: 'First\nSecond' });
      expect(app.reply(1)?.result).toEqual({ delivered: true });
      expect(port.requests).toEqual([]);
      expect(port.links).toEqual([]);
      expect(port.reports).toEqual([]);
    });

    it('normalises ptah/space/submit-prompt and strips loose extras', () => {
      const onPrompt = jest.fn(() => true);
      bridge = makePromptBridge(onPrompt);
      app.open();
      app.request(2, 'ptah/space/submit-prompt', {
        prompt: 'Explain this item',
        path: '/clients/42',
        items: [{ type: 'client', id: '42', label: 'Ana', extraItem: true }],
        extraOuter: 'ignored',
      });
      expect(onPrompt).toHaveBeenCalledTimes(1);
      expect(onPrompt).toHaveBeenCalledWith({
        prompt: 'Explain this item',
        path: '/clients/42',
        items: [{ type: 'client', id: '42', label: 'Ana' }],
      });
      expect(app.reply(2)?.result).toEqual({ delivered: true });
      expect(port.requests).toEqual([]);
      expect(port.links).toEqual([]);
      expect(port.reports).toEqual([]);
    });

    it('replies -32002 when onPrompt returns false or is absent', () => {
      app.open();
      app.request('absent-1', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'hi' },
      });
      app.request('absent-2', 'ptah/space/submit-prompt', { prompt: 'hi' });
      expect(app.reply('absent-1')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });
      expect(app.reply('absent-2')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });

      bridge = makePromptBridge(() => false);
      app.open();
      app.request('refused-1', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'hi' },
      });
      app.request('refused-2', 'ptah/space/submit-prompt', { prompt: 'hi' });
      expect(app.reply('refused-1')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });
      expect(app.reply('refused-2')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.chatUnavailable,
        message: 'Chat unavailable',
      });
      expect(port.requests).toEqual([]);
    });

    it('replies with internalError and hides error text when onPrompt throws', () => {
      bridge = makePromptBridge(() => {
        throw new Error('/home/user/secret');
      });
      app.open();
      app.request('throw-1', 'ptah/space/submit-prompt', { prompt: 'hi' });
      expect(app.reply('throw-1')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.internalError,
        message: 'Internal error',
      });
      expect(port.requests).toEqual([]);
    });

    it('replies -32602 for an oversize prompt without calling onPrompt', () => {
      const onPrompt = jest.fn(() => true);
      bridge = makePromptBridge(onPrompt);
      app.open();
      app.request('over-1', 'ptah/space/submit-prompt', {
        prompt: 'x'.repeat(SPACE_PROMPT_LIMITS.promptMax + 1),
      });
      app.request('over-2', 'ui/message', {
        role: 'user',
        content: {
          type: 'text',
          text: 'x'.repeat(SPACE_PROMPT_LIMITS.promptMax + 1),
        },
      });
      expect(app.reply('over-1')?.error?.code).toBe(
        SPACE_BRIDGE_ERROR.invalidParams,
      );
      expect(app.reply('over-2')?.error?.code).toBe(
        SPACE_BRIDGE_ERROR.invalidParams,
      );
      expect(onPrompt).not.toHaveBeenCalled();
      expect(port.requests).toEqual([]);
    });

    it('rate limits prompt requests to burst 3 and 1/s without counting flood drops', () => {
      const onPrompt = jest.fn(() => true);
      bridge = makePromptBridge(onPrompt);
      app.open();

      app.request('p-1', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'one' },
      });
      app.request('p-2', 'ptah/space/submit-prompt', { prompt: 'two' });
      app.request('p-3', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'three' },
      });
      expect(app.reply('p-1')?.result).toEqual({ delivered: true });
      expect(app.reply('p-2')?.result).toEqual({ delivered: true });
      expect(app.reply('p-3')?.result).toEqual({ delivered: true });
      expect(onPrompt).toHaveBeenCalledTimes(3);

      // Invalid params do not reach submitPrompt or consume prompt tokens,
      // and the 4th valid request gets -32000 without calling onPrompt.
      app.request('p-bad', 'ptah/space/submit-prompt', { prompt: '   ' });
      expect(app.reply('p-bad')?.error?.code).toBe(
        SPACE_BRIDGE_ERROR.invalidParams,
      );
      app.request('p-4', 'ptah/space/submit-prompt', { prompt: 'four' });
      expect(app.reply('p-4')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.rateLimited,
        message: 'rate limited',
      });
      expect(onPrompt).toHaveBeenCalledTimes(3);
      expect(onTeardown).not.toHaveBeenCalled();

      clock += 1_000;
      app.request('p-5', 'ui/message', {
        role: 'user',
        content: { type: 'text', text: 'five' },
      });
      expect(app.reply('p-5')?.result).toEqual({ delivered: true });
      expect(onPrompt).toHaveBeenCalledTimes(4);

      app.request('p-6', 'ptah/space/submit-prompt', { prompt: 'six' });
      expect(app.reply('p-6')?.error).toEqual({
        code: SPACE_BRIDGE_ERROR.rateLimited,
        message: 'rate limited',
      });
      expect(onPrompt).toHaveBeenCalledTimes(4);
      expect(onTeardown).not.toHaveBeenCalled();
    });
  });

  it('refuses a launch with a host that is not a Space host', () => {
    expect(
      () =>
        new SpaceBridge({
          frame,
          launch: makeLaunch({ host: 'example.com', spaceKey: SPACE_KEY }),
          port,
          context: CONTEXT,
          visible: true,
          onTeardown,
        }),
    ).toThrow('Invalid Space host');
  });
});
